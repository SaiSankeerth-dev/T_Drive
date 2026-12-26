use std::collections::{HashMap, HashSet};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use bson::{doc, oid::ObjectId, Binary, DateTime};
use bytes::Bytes;
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};

use crate::{
    crypto::{random_bytes, telegram_vault_kek, unwrap_bytes, unwrap_key, wrap_bytes, wrap_key},
    db::AppState,
    error::AppError,
    models::{FileDoc, FileMetadata, FolderDoc, TelegramPart},
    storage::TelegramCredentials,
};

pub const VAULT_MANIFEST_CAPTION: &str = "TDRIVE_VAULT_MANIFEST_V1";
pub const VAULT_MANIFEST_FILENAME: &str = "tdrive-vault-manifest.enc";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ManifestPart {
    index: u32,
    message_id: i64,
    file_id: String,
    file_unique_id: String,
    size: u64,
    start_offset: u64,
    end_offset: u64,
    cipher_sha256: String,
    sent_at_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pack_offset: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pack_length: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ManifestFolder {
    sync_id: String,
    name: String,
    parent_sync_id: String,
    trashed: Option<bool>,
    starred: bool,
    color: Option<String>,
    created_at_ms: i64,
    updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ManifestFile {
    sync_id: String,
    filename: String,
    parent_sync_id: String,
    has_thumbnail: bool,
    is_video: bool,
    size: u64,
    length: u64,
    mime_type: Option<String>,
    sha256: String,
    upload_date_ms: i64,
    iv_b64: String,
    vault_wrapped_dek_b64: String,
    vault_wrapped_dek_nonce_b64: String,
    starred: bool,
    locked: bool,
    description: Option<String>,
    shortcut_target_sync_id: Option<String>,
    trashed: Option<bool>,
    telegram_chat_id: String,
    telegram_parts: Vec<ManifestPart>,
    #[serde(default)]
    part_encryption: Option<String>,
    #[serde(default)]
    compression: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct VaultManifest {
    version: u32,
    chat_id: String,
    updated_at_ms: i64,
    folders: Vec<ManifestFolder>,
    files: Vec<ManifestFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct EncryptedManifestEnvelope {
    version: u32,
    nonce_b64: String,
    payload_b64: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct VaultSyncResult {
    #[serde(rename = "syncedFiles")]
    pub synced_files: usize,
    #[serde(rename = "syncedFolders")]
    pub synced_folders: usize,
    #[serde(rename = "totalManifestFiles")]
    pub total_manifest_files: usize,
    #[serde(rename = "hasPinnedManifest")]
    pub has_pinned_manifest: bool,
}

/// Wraps a file DEK under the Telegram vault key so any device with the same
/// Bot Token and Chat ID can unwrap & re-wrap it for its local userKey.
pub fn wrap_dek_for_vault(
    creds: &TelegramCredentials,
    file_dek: &[u8; 32],
) -> Result<(Binary, Binary), AppError> {
    let vault_kek = telegram_vault_kek(&creds.bot_token, &creds.chat_id);
    let (wrapped, nonce) = wrap_key(&vault_kek, file_dek)?;
    Ok((
        Binary {
            subtype: bson::spec::BinarySubtype::Generic,
            bytes: wrapped,
        },
        Binary {
            subtype: bson::spec::BinarySubtype::Generic,
            bytes: nonce.to_vec(),
        },
    ))
}

fn spawn_publish_manifest(
    state: AppState,
    user_id: String,
    user_key: [u8; 32],
    creds: TelegramCredentials,
) {
    tokio::spawn(async move {
        if let Err(err) = publish_vault_manifest(&state, &user_id, &user_key, &creds).await {
            tracing::warn!(error = %err, "Background Telegram vault manifest publish skipped/failed");
        }
    });
}

pub fn trigger_manifest_publish_bg(state: &AppState, user_id: &str, user_key: &[u8; 32]) {
    let st = state.clone();
    let uid = user_id.to_string();
    let ukey = *user_key;
    tokio::spawn(async move {
        let my_gen = {
            let mut map = st.vault_sync_gen.lock().await;
            let next = map.get(&uid).copied().unwrap_or(0).saturating_add(1);
            map.insert(uid.clone(), next);
            next
        };
        // Coalesce burst folder/batch uploads into a single manifest publish
        tokio::time::sleep(std::time::Duration::from_secs(12)).await;
        {
            let map = st.vault_sync_gen.lock().await;
            if map.get(&uid).copied().unwrap_or(0) != my_gen {
                return;
            }
        }
        match st.resolve_telegram_creds(Some(&uid), Some(&ukey)).await {
            Ok(creds) => {
                spawn_publish_manifest(st, uid, ukey, creds);
            }
            Err(err) => {
                tracing::debug!(error = %err, "Vault manifest publish skipped (no creds)");
            }
        }
    });
}

/// Publishes an encrypted snapshot of the user's folders and files into the Telegram group
/// and pins it silently so other devices with the same Bot Token + Chat ID can sync anytime.
pub async fn publish_vault_manifest(
    state: &AppState,
    user_id: &str,
    user_key: &[u8; 32],
    creds: &TelegramCredentials,
) -> Result<bool, AppError> {
    if creds.bot_token.trim().is_empty() || creds.chat_id.trim().is_empty() {
        return Ok(false);
    }

    let _guard = state.vault_sync_lock.lock().await;
    let vault_kek = telegram_vault_kek(&creds.bot_token, &creds.chat_id);

    let mut folder_docs: Vec<FolderDoc> = state
        .folders()
        .find(doc! { "owner": user_id })
        .await?
        .try_collect()
        .await?;

    let mut folder_id_to_sync: HashMap<String, String> = HashMap::new();
    for f in &mut folder_docs {
        let sid = if let Some(s) = &f.sync_id {
            s.clone()
        } else {
            let s = f.id.to_hex();
            let _ = state
                .folders()
                .update_one(doc! { "_id": f.id }, doc! { "$set": { "syncId": &s } })
                .await;
            f.sync_id = Some(s.clone());
            s
        };
        folder_id_to_sync.insert(f.id.to_hex(), sid);
    }

    let manifest_folders: Vec<ManifestFolder> = folder_docs
        .iter()
        .map(|f| ManifestFolder {
            sync_id: f.sync_id.clone().unwrap_or_else(|| f.id.to_hex()),
            name: f.name.clone(),
            parent_sync_id: if f.parent == "/" {
                "/".to_string()
            } else {
                folder_id_to_sync
                    .get(&f.parent)
                    .cloned()
                    .unwrap_or_else(|| "/".to_string())
            },
            trashed: f.trashed,
            starred: f.starred,
            color: f.color.clone(),
            created_at_ms: f.created_at.timestamp_millis(),
            updated_at_ms: f.updated_at.timestamp_millis(),
        })
        .collect();

    let mut file_docs: Vec<FileDoc> = state
        .files()
        .find(doc! { "metadata.owner": user_id })
        .await?
        .try_collect()
        .await?;

    let mut file_id_to_sync: HashMap<String, String> = HashMap::new();
    for file in &mut file_docs {
        let sid = if let Some(s) = &file.metadata.sync_id {
            s.clone()
        } else {
            let s = file.id.to_hex();
            let _ = state
                .files()
                .update_one(
                    doc! { "_id": file.id },
                    doc! { "$set": { "metadata.syncId": &s } },
                )
                .await;
            file.metadata.sync_id = Some(s.clone());
            s
        };
        file_id_to_sync.insert(file.id.to_hex(), sid);
    }

    let mut manifest_files = Vec::new();
    for file in &file_docs {
        let is_shortcut = file.metadata.shortcut_target_id.is_some();
        if !is_shortcut && file.metadata.telegram_chat_id != creds.chat_id {
            continue;
        }
        if !is_shortcut && file.metadata.telegram_parts.is_empty() {
            continue;
        }

        let (vw_dek, vw_nonce) = match (
            file.metadata.vault_wrapped_dek.as_ref(),
            file.metadata.vault_wrapped_dek_nonce.as_ref(),
        ) {
            (Some(d), Some(n)) => (d.bytes.clone(), n.bytes.clone()),
            _ => {
                let Ok(file_dek) = unwrap_key(
                    user_key,
                    &file.metadata.wrapped_dek.bytes,
                    &file.metadata.wrapped_dek_nonce.bytes,
                ) else {
                    continue;
                };
                let (d_bin, n_bin) = wrap_dek_for_vault(creds, &file_dek)?;
                let _ = state
                    .files()
                    .update_one(
                        doc! { "_id": file.id },
                        doc! {
                            "$set": {
                                "metadata.vaultWrappedDek": &d_bin,
                                "metadata.vaultWrappedDekNonce": &n_bin,
                            }
                        },
                    )
                    .await;
                (d_bin.bytes, n_bin.bytes)
            }
        };

        let parts: Vec<ManifestPart> = file
            .metadata
            .telegram_parts
            .iter()
            .map(|p| ManifestPart {
                index: p.index,
                message_id: p.message_id,
                file_id: p.file_id.clone(),
                file_unique_id: p.file_unique_id.clone(),
                size: p.size,
                start_offset: p.start_offset,
                end_offset: p.end_offset,
                cipher_sha256: p.cipher_sha256.clone(),
                sent_at_ms: p.sent_at.timestamp_millis(),
                pack_offset: p.pack_offset,
                pack_length: p.pack_length,
            })
            .collect();

        manifest_files.push(ManifestFile {
            sync_id: file
                .metadata
                .sync_id
                .clone()
                .unwrap_or_else(|| file.id.to_hex()),
            filename: file.filename.clone(),
            parent_sync_id: if file.metadata.parent == "/" {
                "/".to_string()
            } else {
                folder_id_to_sync
                    .get(&file.metadata.parent)
                    .cloned()
                    .unwrap_or_else(|| "/".to_string())
            },
            has_thumbnail: false,
            is_video: file.metadata.is_video,
            size: file.metadata.size,
            length: file.length,
            mime_type: file.metadata.mime_type.clone(),
            sha256: file.metadata.sha256.clone(),
            upload_date_ms: file.upload_date.timestamp_millis(),
            iv_b64: B64.encode(&file.metadata.iv.bytes),
            vault_wrapped_dek_b64: B64.encode(&vw_dek),
            vault_wrapped_dek_nonce_b64: B64.encode(&vw_nonce),
            starred: file.metadata.starred,
            locked: file.metadata.locked,
            description: file.metadata.description.clone(),
            shortcut_target_sync_id: file
                .metadata
                .shortcut_target_id
                .as_ref()
                .and_then(|tid| file_id_to_sync.get(tid).cloned()),
            trashed: file.metadata.trashed,
            telegram_chat_id: file.metadata.telegram_chat_id.clone(),
            telegram_parts: parts,
            part_encryption: file.metadata.part_encryption.clone(),
            compression: file.metadata.compression.clone(),
        });
    }

    let manifest = VaultManifest {
        version: 1,
        chat_id: creds.chat_id.clone(),
        updated_at_ms: chrono::Utc::now().timestamp_millis(),
        folders: manifest_folders,
        files: manifest_files,
    };

    let json_bytes = serde_json::to_vec(&manifest)
        .map_err(|e| AppError::Internal(format!("Manifest serialize error: {e}")))?;
    let (enc_payload, enc_nonce) = wrap_bytes(&vault_kek, &json_bytes)?;
    let envelope = EncryptedManifestEnvelope {
        version: 1,
        nonce_b64: B64.encode(enc_nonce),
        payload_b64: B64.encode(enc_payload),
    };
    let envelope_bytes = serde_json::to_vec(&envelope)
        .map_err(|e| AppError::Internal(format!("Envelope serialize error: {e}")))?;

    let prev_pinned_manifest_id = match state
        .storage
        .client()
        .get_chat(&creds.api_base, &creds.bot_token, &creds.chat_id)
        .await
    {
        Ok(c) if c.pinned_caption.as_deref() == Some(VAULT_MANIFEST_CAPTION) => c.pinned_message_id,
        _ => None,
    };

    let (new_msg_id, _, _, _) = state
        .storage
        .client()
        .send_document_with_options(
            creds,
            VAULT_MANIFEST_FILENAME,
            Bytes::from(envelope_bytes),
            Some(VAULT_MANIFEST_CAPTION.to_string()),
            true,
        )
        .await?;

    let pinned = match state
        .storage
        .client()
        .pin_chat_message(creds, new_msg_id)
        .await
    {
        Ok(()) => true,
        Err(err) => {
            tracing::warn!(error = %err, "Failed pinning vault manifest (ensure bot has Pin Messages permission)");
            false
        }
    };

    if pinned {
        if let Some(old_id) = prev_pinned_manifest_id {
            if old_id != new_msg_id {
                let _ = state.storage.client().delete_message(creds, old_id).await;
            }
        }
    }

    Ok(pinned)
}

fn is_valid_manifest_name(name: &str) -> bool {
    let trimmed = name.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 255
        && trimmed != "."
        && trimmed != ".."
        && !trimmed.chars().any(|c| c.is_control() || matches!(c, '/' | '\\'))
}

/// Syncs missing folders and files from either the pinned encrypted Telegram manifest
/// or compatible vault records in the shared database into the current user's T-Drive.
pub async fn sync_vault_from_telegram(
    state: &AppState,
    user_id: &str,
    user_key: &[u8; 32],
    creds: &TelegramCredentials,
) -> Result<VaultSyncResult, AppError> {
    if creds.bot_token.trim().is_empty() || creds.chat_id.trim().is_empty() {
        return Ok(VaultSyncResult {
            synced_files: 0,
            synced_folders: 0,
            total_manifest_files: 0,
            has_pinned_manifest: false,
        });
    }

    let _guard = state.vault_sync_lock.lock().await;
    let vault_kek = telegram_vault_kek(&creds.bot_token, &creds.chat_id);

    let mut synced_folders = 0usize;
    let mut synced_files = 0usize;
    let mut total_manifest_files = 0usize;
    let mut has_pinned_manifest = false;

    // Load current user's existing folders and files to avoid duplicates
    let existing_folders: Vec<FolderDoc> = state
        .folders()
        .find(doc! { "owner": user_id })
        .await?
        .try_collect()
        .await?;
    let mut folder_sync_to_doc: HashMap<String, FolderDoc> = HashMap::new();
    for fld in existing_folders {
        let key = fld.sync_id.clone().unwrap_or_else(|| fld.id.to_hex());
        folder_sync_to_doc.insert(key, fld);
    }

    let existing_files: Vec<FileDoc> = state
        .files()
        .find(doc! { "metadata.owner": user_id })
        .await?
        .try_collect()
        .await?;
    let mut seen_sync_ids: HashSet<String> = HashSet::new();
    let mut seen_part_keys: HashSet<String> = HashSet::new();
    let mut file_sync_to_local_id: HashMap<String, String> = HashMap::new();
    for f in &existing_files {
        let sid = f.metadata.sync_id.clone().unwrap_or_else(|| f.id.to_hex());
        seen_sync_ids.insert(sid.clone());
        file_sync_to_local_id.insert(sid, f.id.to_hex());
        if let Some(p0) = f.metadata.telegram_parts.first() {
            seen_part_keys.insert(format!("{}:{}", f.metadata.telegram_chat_id, p0.file_unique_id));
        }
    }

    // 1. Check Telegram group's pinned encrypted Vault Manifest
    if let Ok(chat_info) = state
        .storage
        .client()
        .get_chat(&creds.api_base, &creds.bot_token, &creds.chat_id)
        .await
    {
        if chat_info.pinned_caption.as_deref() == Some(VAULT_MANIFEST_CAPTION) {
            if let Some(pinned_file_id) = chat_info.pinned_document_file_id {
                if let Ok(raw_env) = state
                    .storage
                    .client()
                    .get_file_bytes(creds, &pinned_file_id)
                    .await
                {
                    if let Ok(env) = serde_json::from_slice::<EncryptedManifestEnvelope>(&raw_env) {
                        if let (Ok(nonce), Ok(payload)) =
                            (B64.decode(&env.nonce_b64), B64.decode(&env.payload_b64))
                        {
                            if let Ok(plain_manifest) = unwrap_bytes(&vault_kek, &payload, &nonce) {
                                if let Ok(manifest) =
                                    serde_json::from_slice::<VaultManifest>(&plain_manifest)
                                {
                                    has_pinned_manifest = true;
                                    total_manifest_files = manifest.files.len().min(100_000);

                                    // Sync folders topologically (parents before children)
                                    let max_passes = manifest.folders.len().clamp(1, 50_000);
                                    let mut pending_folders: Vec<_> = manifest
                                        .folders
                                        .iter()
                                        .filter(|mf| is_valid_manifest_name(&mf.name))
                                        .take(50_000)
                                        .cloned()
                                        .collect();
                                    for _pass in 0..max_passes {
                                        if pending_folders.is_empty() {
                                            break;
                                        }
                                        let mut next_pending = Vec::new();
                                        let mut progressed = false;
                                        for mf in pending_folders {
                                            if folder_sync_to_doc.contains_key(&mf.sync_id) {
                                                continue;
                                            }
                                            let (local_parent, parent_list) =
                                                if mf.parent_sync_id == "/" {
                                                    ("/".to_string(), vec!["/".to_string()])
                                                } else if let Some(pf) =
                                                    folder_sync_to_doc.get(&mf.parent_sync_id)
                                                {
                                                    let mut pl = pf.parent_list.clone();
                                                    pl.push(pf.id.to_hex());
                                                    (pf.id.to_hex(), pl)
                                                } else {
                                                    next_pending.push(mf);
                                                    continue;
                                                };

                                            let new_folder = FolderDoc {
                                                id: ObjectId::new(),
                                                name: mf.name.trim().to_string(),
                                                parent: local_parent,
                                                owner: user_id.to_string(),
                                                parent_list,
                                                trashed: mf.trashed,
                                                starred: mf.starred,
                                                color: mf.color,
                                                sync_id: Some(mf.sync_id.clone()),
                                                trashed_at: None,
                                                project_ids: vec![],
                                                computer_id: None,
                                                shared_drive_id: None,
                                                shared_with: vec![],
                                                created_at: DateTime::from_millis(mf.created_at_ms),
                                                updated_at: DateTime::from_millis(mf.updated_at_ms),
                                            };
                                            state.folders().insert_one(&new_folder).await?;
                                            folder_sync_to_doc.insert(mf.sync_id, new_folder);
                                            synced_folders += 1;
                                            progressed = true;
                                        }
                                        pending_folders = next_pending;
                                        if !progressed {
                                            break;
                                        }
                                    }

                                    // Sync regular files first, then shortcuts
                                    let mut shortcut_queue = Vec::new();
                                    for mf in manifest.files.iter().take(100_000) {
                                        if !is_valid_manifest_name(&mf.filename) {
                                            continue;
                                        }
                                        if mf.shortcut_target_sync_id.is_none()
                                            && mf.telegram_chat_id != creds.chat_id
                                        {
                                            continue;
                                        }
                                        if mf.shortcut_target_sync_id.is_some() {
                                            shortcut_queue.push(mf);
                                            continue;
                                        }
                                        if seen_sync_ids.contains(&mf.sync_id) {
                                            continue;
                                        }
                                        if let Some(p0) = mf.telegram_parts.first() {
                                            let pk = format!(
                                                "{}:{}",
                                                mf.telegram_chat_id, p0.file_unique_id
                                            );
                                            if seen_part_keys.contains(&pk) {
                                                continue;
                                            }
                                        }

                                        let Ok(iv_bytes) = B64.decode(&mf.iv_b64) else {
                                            continue;
                                        };
                                        let Ok(vw_dek) = B64.decode(&mf.vault_wrapped_dek_b64) else {
                                            continue;
                                        };
                                        let Ok(vw_nonce) = B64.decode(&mf.vault_wrapped_dek_nonce_b64)
                                        else {
                                            continue;
                                        };
                                        let Ok(file_dek) = unwrap_key(&vault_kek, &vw_dek, &vw_nonce)
                                        else {
                                            continue;
                                        };
                                        let (wrapped_dek, wrapped_dek_nonce) =
                                            wrap_key(user_key, &file_dek)?;

                                        let (local_parent, parent_list) =
                                            if mf.parent_sync_id == "/" {
                                                ("/".to_string(), "/".to_string())
                                            } else if let Some(pf) =
                                                folder_sync_to_doc.get(&mf.parent_sync_id)
                                            {
                                                let mut pl = pf.parent_list.clone();
                                                pl.push(pf.id.to_hex());
                                                (pf.id.to_hex(), pl.join(","))
                                            } else {
                                                ("/".to_string(), "/".to_string())
                                            };

                                        let parts: Vec<TelegramPart> = mf
                                            .telegram_parts
                                            .iter()
                                            .map(|p| TelegramPart {
                                                index: p.index,
                                                message_id: p.message_id,
                                                file_id: p.file_id.clone(),
                                                file_unique_id: p.file_unique_id.clone(),
                                                size: p.size,
                                                start_offset: p.start_offset,
                                                end_offset: p.end_offset,
                                                cipher_sha256: p.cipher_sha256.clone(),
                                                sent_at: DateTime::from_millis(p.sent_at_ms),
                                                pack_offset: p.pack_offset,
                                                pack_length: p.pack_length,
                                            })
                                            .collect();
                                        let first_part_key = parts.first().map(|p0| {
                                            format!("{}:{}", mf.telegram_chat_id, p0.file_unique_id)
                                        });

                                        let new_id = ObjectId::new();
                                        let new_file = FileDoc {
                                            id: new_id,
                                            length: mf.length,
                                            upload_date: DateTime::from_millis(mf.upload_date_ms),
                                            filename: mf.filename.clone(),
                                            metadata: FileMetadata {
                                                owner: user_id.to_string(),
                                                parent: local_parent,
                                                parent_list,
                                                has_thumbnail: false,
                                                is_video: mf.is_video,
                                                thumbnail_id: None,
                                                size: mf.size,
                                                iv: Binary {
                                                    subtype: bson::spec::BinarySubtype::Generic,
                                                    bytes: iv_bytes,
                                                },
                                                wrapped_dek: Binary {
                                                    subtype: bson::spec::BinarySubtype::Generic,
                                                    bytes: wrapped_dek,
                                                },
                                                wrapped_dek_nonce: Binary {
                                                    subtype: bson::spec::BinarySubtype::Generic,
                                                    bytes: wrapped_dek_nonce.to_vec(),
                                                },
                                                link_type: None,
                                                link_hash: None,
                                                share_wrapped_dek: None,
                                                share_wrapped_dek_nonce: None,
                                                link_expires_at: None,
                                                link_password_hash: None,
                                                trashed: mf.trashed,
                                                starred: mf.starred,
                                                locked: mf.locked,
                                                description: mf.description.clone(),
                                                shortcut_target_id: None,
                                                shared_with: Vec::new(),
                                                last_opened_at: Some(DateTime::now()),
                                                mime_type: mf.mime_type.clone(),
                                                sha256: mf.sha256.clone(),
                                                telegram_chat_id: mf.telegram_chat_id.clone(),
                                                telegram_parts: parts,
                                                processing_file: None,
                                                vault_wrapped_dek: Some(Binary {
                                                    subtype: bson::spec::BinarySubtype::Generic,
                                                    bytes: vw_dek,
                                                }),
                                                vault_wrapped_dek_nonce: Some(Binary {
                                                    subtype: bson::spec::BinarySubtype::Generic,
                                                    bytes: vw_nonce,
                                                }),
                                                sync_id: Some(mf.sync_id.clone()),
                                                part_encryption: mf.part_encryption.clone(),
                                                compression: mf.compression.clone(),
                                                editors_can_share: true,
                                                viewers_can_download: true,
                                                trashed_at: None,
                                                spam: None,
                                                dismissed_suggestion: false,
                                                project_ids: vec![],
                                                computer_id: None,
                                                shared_drive_id: None,
                                            },
                                        };
                                        state.files().insert_one(&new_file).await?;
                                        seen_sync_ids.insert(mf.sync_id.clone());
                                        file_sync_to_local_id
                                            .insert(mf.sync_id.clone(), new_id.to_hex());
                                        if let Some(pk) = first_part_key {
                                            seen_part_keys.insert(pk);
                                        }
                                        synced_files += 1;
                                    }

                                    // Import shortcuts now that target files exist locally
                                    for mf in shortcut_queue {
                                        if seen_sync_ids.contains(&mf.sync_id) {
                                            continue;
                                        }
                                        let Some(target_sync) = mf.shortcut_target_sync_id.as_ref()
                                        else {
                                            continue;
                                        };
                                        let Some(local_target) =
                                            file_sync_to_local_id.get(target_sync).cloned()
                                        else {
                                            continue;
                                        };
                                        let (local_parent, parent_list) =
                                            if mf.parent_sync_id == "/" {
                                                ("/".to_string(), "/".to_string())
                                            } else if let Some(pf) =
                                                folder_sync_to_doc.get(&mf.parent_sync_id)
                                            {
                                                let mut pl = pf.parent_list.clone();
                                                pl.push(pf.id.to_hex());
                                                (pf.id.to_hex(), pl.join(","))
                                            } else {
                                                ("/".to_string(), "/".to_string())
                                            };
                                        let dummy_iv = random_bytes::<16>();
                                        let dummy_dek = random_bytes::<32>();
                                        let (wd, wdn) = wrap_key(user_key, &dummy_dek)?;
                                        let sc_doc = FileDoc {
                                            id: ObjectId::new(),
                                            length: 0,
                                            upload_date: DateTime::from_millis(mf.upload_date_ms),
                                            filename: mf.filename.clone(),
                                            metadata: FileMetadata {
                                                owner: user_id.to_string(),
                                                parent: local_parent,
                                                parent_list,
                                                has_thumbnail: false,
                                                is_video: false,
                                                thumbnail_id: None,
                                                size: mf.size,
                                                iv: Binary {
                                                    subtype: bson::spec::BinarySubtype::Generic,
                                                    bytes: dummy_iv.to_vec(),
                                                },
                                                wrapped_dek: Binary {
                                                    subtype: bson::spec::BinarySubtype::Generic,
                                                    bytes: wd,
                                                },
                                                wrapped_dek_nonce: Binary {
                                                    subtype: bson::spec::BinarySubtype::Generic,
                                                    bytes: wdn.to_vec(),
                                                },
                                                link_type: None,
                                                link_hash: None,
                                                share_wrapped_dek: None,
                                                share_wrapped_dek_nonce: None,
                                                link_expires_at: None,
                                                link_password_hash: None,
                                                trashed: mf.trashed,
                                                starred: mf.starred,
                                                locked: mf.locked,
                                                description: mf.description.clone(),
                                                shortcut_target_id: Some(local_target),
                                                shared_with: Vec::new(),
                                                last_opened_at: Some(DateTime::now()),
                                                mime_type: mf.mime_type.clone(),
                                                sha256: mf.sha256.clone(),
                                                telegram_chat_id: String::new(),
                                                telegram_parts: Vec::new(),
                                                processing_file: None,
                                                vault_wrapped_dek: None,
                                                vault_wrapped_dek_nonce: None,
                                                sync_id: Some(mf.sync_id.clone()),
                                                part_encryption: None,
                                                compression: mf.compression.clone(),
                                                editors_can_share: true,
                                                viewers_can_download: true,
                                                trashed_at: None,
                                                spam: None,
                                                dismissed_suggestion: false,
                                                project_ids: vec![],
                                                computer_id: None,
                                                shared_drive_id: None,
                                            },
                                        };
                                        state.files().insert_one(&sc_doc).await?;
                                        seen_sync_ids.insert(mf.sync_id.clone());
                                        synced_files += 1;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(VaultSyncResult {
        synced_files,
        synced_folders,
        total_manifest_files,
        has_pinned_manifest,
    })
}
