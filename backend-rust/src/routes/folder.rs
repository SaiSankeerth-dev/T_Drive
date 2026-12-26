use std::collections::HashMap;

use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Multipart, Path, Query, State},
    http::{header, StatusCode},
    response::Response,
    routing::{delete, get, patch, post},
    Json, Router,
};
use bson::{doc, oid::ObjectId, Binary, DateTime};
use futures_util::TryStreamExt;
use mongodb::options::{Collation, CollationStrength, FindOptions};
use serde::Deserialize;

use crate::{
    crypto::{
        encrypt_cbc_full, random_bytes, sha256_hex, shared_acl_kek, unwrap_key, wrap_bytes,
        wrap_key,
    },
    db::AppState,
    error::AppError,
    middleware::auth::{AuthUser, AuthUserWithKey},
    models::{FileDoc, FileMetadata, FolderDoc, FolderDto, SharedUserGrant, TelegramPart},
    services::chunk_service::{
        delete_file_permanently_with_creds, record_tombstones, regex_escape_prefix,
        resolve_parent_list, stream_zip_archive, unwrap_file_dek_for_owner,
        upload_stream_to_telegram, DeleteFileReport,
    },
    storage::{
        DeleteChunksReport, StorageActions, TelegramCredentials, LOCAL_BOT_API_PART_MAX_BYTES,
        TELEGRAM_PART_MAX_BYTES,
    },
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/folder-service/info/:id", get(get_info))
        .route("/folder-service/list", get(get_folder_list))
        .route("/folder-service/move-folder-list", get(get_move_folder_list))
        .route("/folder-service/download-zip", get(download_zip))
        .route("/folder-service/create", post(create_folder))
        .route("/folder-service/create-tree", post(create_folder_tree))
        .route("/folder-service/dedup-check", post(dedup_check_folder))
        .route(
            "/folder-service/upload",
            post(upload_folder).layer(DefaultBodyLimit::max(128 * 1024 * 1024)),
        )
        .route(
            "/folder-service/upload-pack-batch",
            post(upload_pack_batch).layer(DefaultBodyLimit::max(128 * 1024 * 1024)),
        )
        .route("/folder-service/rename", patch(rename_folder))
        .route("/folder-service/move", patch(move_folder))
        .route("/folder-service/trash", patch(trash_folder))
        .route("/folder-service/restore", patch(restore_folder))
        .route("/folder-service/star", patch(star_folder))
        .route("/folder-service/unstar", patch(unstar_folder))
        .route("/folder-service/color", patch(set_folder_color))
        .route("/folder-service/shared-with-me", get(get_shared_folders))
        .route("/folder-service/share-user/:id", post(share_folder_with_user))
        .route(
            "/folder-service/share-user/:id/:userId",
            delete(unshare_folder_with_user),
        )
        .route("/folder-service/remove", delete(delete_folder))
        .route("/folder-service/remove-all", delete(delete_all))
}

fn validate_safe_folder_segment(raw: &str, label: &str) -> Result<String, AppError> {
    let name = raw.trim();
    if name.is_empty()
        || name.len() >= 256
        || name == "."
        || name == ".."
        || name.chars().any(|c| c.is_control() || matches!(c, '/' | '\\'))
    {
        return Err(AppError::BadRequest(format!(
            "{label} must be 1–255 characters and cannot contain '.', '..', slashes, or control characters"
        )));
    }
    Ok(name.to_string())
}

#[derive(Deserialize)]
struct FolderListQuery {
    parent: Option<String>,
    search: Option<String>,
    #[serde(rename = "sortBy")]
    sort_by: Option<String>,
    #[serde(rename = "trashMode")]
    trash_mode: Option<bool>,
    #[serde(rename = "starredMode")]
    starred_mode: Option<bool>,
    #[serde(rename = "computerId")]
    computer_id: Option<String>,
    #[serde(rename = "projectId")]
    project_id: Option<String>,
}

#[derive(Deserialize)]
struct MoveListQuery {
    parent: Option<String>,
}

#[derive(Deserialize)]
struct DownloadZipQuery {
    #[serde(rename = "folderIDs")]
    folder_ids: Option<String>,
    #[serde(rename = "fileIDs")]
    file_ids: Option<String>,
}

#[derive(Deserialize)]
struct CreateFolderBody {
    name: String,
    parent: Option<String>,
    #[serde(rename = "computerId")]
    computer_id: Option<String>,
}

#[derive(Deserialize)]
struct RenameFolderBody {
    id: String,
    title: String,
}

#[derive(Deserialize)]
struct MoveFolderBody {
    id: String,
    #[serde(rename = "parentID")]
    parent_id: String,
}

#[derive(Deserialize)]
struct IdBody {
    id: String,
}

#[derive(Clone, Deserialize)]
struct FolderFileMeta {
    name: String,
    path: String,
    index: usize,
}

async fn get_info(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> Result<Json<FolderDto>, AppError> {
    let oid = ObjectId::parse_str(&id)?;
    let folder = state
        .folders()
        .find_one(doc! {
            "_id": oid,
            "$or": [
                { "owner": &auth.user_id },
                { "sharedWith.userId": &auth.user_id },
            ]
        })
        .await?
        .ok_or_else(|| AppError::NotFound("Folder Not Found".to_string()))?;

    Ok(Json(FolderDto::from(&folder)))
}

async fn get_folder_list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<FolderListQuery>,
) -> Result<Json<Vec<FolderDto>>, AppError> {
    let mut filter = doc! {};
    let mut explicit_parent = q.parent.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "/").map(str::to_string);
    let mut is_shared_parent = false;

    if let Some(ref pid) = explicit_parent {
        if let Ok(poid) = ObjectId::parse_str(pid) {
            let parent_doc = state
                .folders()
                .find_one(doc! {
                    "_id": poid,
                    "$or": [
                        { "owner": &auth.user_id },
                        { "sharedWith.userId": &auth.user_id },
                    ]
                })
                .await?;
            match parent_doc {
                Some(pf) if pf.owner != auth.user_id => {
                    is_shared_parent = true;
                    filter.insert(
                        "$or",
                        vec![
                            doc! { "owner": &auth.user_id },
                            doc! { "sharedWith.userId": &auth.user_id },
                        ],
                    );
                }
                Some(_) => {
                    filter.insert("owner", &auth.user_id);
                }
                None => {
                    return Ok(Json(Vec::new()));
                }
            }
        } else {
            return Ok(Json(Vec::new()));
        }
    } else {
        filter.insert("owner", &auth.user_id);
    }

    if q.trash_mode.unwrap_or(false) {
        // Trash only ever shows the caller's own trashed folders
        filter.remove("$or");
        filter.insert("owner", &auth.user_id);
        filter.insert("trashed", true);
        is_shared_parent = false;
    } else {
        filter.insert("trashed", bson::Bson::Null);
    }

    if q.starred_mode.unwrap_or(false) {
        filter.insert("starred", true);
    }

    if let Some(cid) = q.computer_id.as_deref().filter(|s| !s.trim().is_empty()) {
        filter.insert("computerId", cid.trim());
    }
    if let Some(prid) = q.project_id.as_deref().filter(|s| !s.trim().is_empty()) {
        filter.insert("projectIds", prid.trim());
    }

    if let Some(search) = q.search.as_deref().filter(|s| !s.trim().is_empty()) {
        let s = search.trim();
        if s.len() > 128 {
            return Err(AppError::BadRequest(
                "Search query exceeds maximum length".to_string(),
            ));
        }
        filter.insert(
            "name",
            doc! { "$regex": regex_escape_prefix(s), "$options": "i" },
        );
        if is_shared_parent {
            if let Some(pid) = explicit_parent.take() {
                filter.insert("parent", pid);
            }
        }
    } else if is_shared_parent
        || (!q.starred_mode.unwrap_or(false)
            && !q.trash_mode.unwrap_or(false)
            && q.computer_id.is_none()
            && q.project_id.is_none())
    {
        filter.insert("parent", explicit_parent.unwrap_or_else(|| "/".to_string()));
    }

    let sort_str = q.sort_by.as_deref().unwrap_or("date_desc");
    let sort_doc = match sort_str {
        "date_asc" => doc! { "createdAt": 1 },
        "alp_asc" => doc! { "name": 1 },
        "alp_desc" => doc! { "name": -1 },
        _ => doc! { "createdAt": -1 },
    };

    let mut opts = FindOptions::builder().sort(sort_doc).build();
    if sort_str.starts_with("alp_") {
        opts.collation = Some(
            Collation::builder()
                .locale("en")
                .strength(CollationStrength::Secondary)
                .build(),
        );
    }

    let cursor = state.folders().find(filter).with_options(opts).await?;
    let docs: Vec<FolderDoc> = cursor.try_collect().await?;
    Ok(Json(docs.iter().map(FolderDto::from).collect()))
}

async fn get_move_folder_list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<MoveListQuery>,
) -> Result<Json<Vec<FolderDto>>, AppError> {
    let parent = q.parent.unwrap_or_else(|| "/".to_string());
    let cursor = state
        .folders()
        .find(doc! {
            "owner": &auth.user_id,
            "parent": parent,
            "trashed": bson::Bson::Null,
        })
        .await?;
    let docs: Vec<FolderDoc> = cursor.try_collect().await?;
    Ok(Json(docs.iter().map(FolderDto::from).collect()))
}

async fn create_folder(
    State(state): State<AppState>,
    auth: AuthUserWithKey,
    Json(body): Json<CreateFolderBody>,
) -> Result<Json<FolderDto>, AppError> {
    let name = validate_safe_folder_segment(&body.name, "Folder name")?;

    let parent_req = body.parent.as_deref().unwrap_or("/");
    let (resolved_parent, parent_list) =
        resolve_parent_list(&state, &auth.user_id, parent_req).await?;

    let now = DateTime::now();
    let folder_id = ObjectId::new();
    let folder = FolderDoc {
        id: folder_id,
        name: name.to_string(),
        parent: resolved_parent,
        owner: auth.user_id.clone(),
        parent_list,
        trashed: None,
        starred: false,
        color: None,
        sync_id: Some(folder_id.to_hex()),
        trashed_at: None,
        project_ids: vec![],
        computer_id: body.computer_id,
        shared_drive_id: None,
        shared_with: vec![],
        created_at: now,
        updated_at: now,
    };

    state.folders().insert_one(&folder).await?;
    state.invalidate_storage_cache(&auth.user_id).await;
    crate::services::vault_sync::trigger_manifest_publish_bg(&state, &auth.user_id, &auth.user_key);
    Ok(Json(FolderDto::from(&folder)))
}

async fn upload_folder(
    State(state): State<AppState>,
    auth: AuthUserWithKey,
    mut multipart: Multipart,
) -> Result<Json<serde_json::Value>, AppError> {
    let _ = state
        .resolve_telegram_creds(Some(&auth.user_id), Some(&auth.user_key))
        .await?;

    let mut parent = "/".to_string();
    let mut meta_by_index = HashMap::<usize, FolderFileMeta>::new();
    let mut created_folders = HashMap::<String, FolderDoc>::new();
    let mut uploaded_count = 0usize;

    let (base_parent_id, base_parent_list) =
        resolve_parent_list(&state, &auth.user_id, &parent).await?;
    let _ = (base_parent_id, base_parent_list);

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        let name = field.name().unwrap_or("").to_string();
        if name == "parent" {
            if let Ok(val) = field.text().await {
                if !val.trim().is_empty() {
                    parent = val.trim().to_string();
                }
            }
            continue;
        }
        if name == "file-data" {
            if meta_by_index.len() >= 2_000 {
                return Err(AppError::BadRequest(
                    "Too many file metadata entries in folder upload".to_string(),
                ));
            }
            if let Ok(val) = field.text().await {
                if val.len() <= 8192 {
                    if let Ok(meta) = serde_json::from_str::<FolderFileMeta>(&val) {
                        meta_by_index.insert(meta.index, meta);
                    }
                }
            }
            continue;
        }
        if name == "total-files" {
            let _ = field.text().await;
            continue;
        }

        if name == "file" || field.file_name().is_some() {
            if uploaded_count >= 2_000 {
                return Err(AppError::BadRequest(
                    "Folder upload exceeds 2,000 file limit per request".to_string(),
                ));
            }
            let idx_str = field.file_name().unwrap_or("0").to_string();
            let idx = idx_str.parse::<usize>().unwrap_or(0);
            let meta = meta_by_index.get(&idx).cloned().unwrap_or(FolderFileMeta {
                name: idx_str.clone(),
                path: idx_str,
                index: idx,
            });
            let safe_file_name = validate_safe_folder_segment(&meta.name, "File name")?;
            let mime = field.content_type().map(|s| s.to_string());

            let segments: Vec<&str> = meta.path.split(['/', '\\']).filter(|s| !s.is_empty()).collect();
            if segments.len() > 64 {
                return Err(AppError::BadRequest(
                    "Folder nesting depth exceeds maximum of 64".to_string(),
                ));
            }
            let mut cur_parent = parent.clone();
            if segments.len() > 1 {
                let mut acc_path = String::new();
                for dir_name in &segments[..segments.len() - 1] {
                    let clean_dir = validate_safe_folder_segment(dir_name, "Folder name")?;
                    if !acc_path.is_empty() {
                        acc_path.push('/');
                    }
                    acc_path.push_str(&clean_dir);
                    if let Some(existing) = created_folders.get(&acc_path) {
                        cur_parent = existing.id.to_hex();
                    } else {
                        let (rp, plist) =
                            resolve_parent_list(&state, &auth.user_id, &cur_parent).await?;
                        let now = DateTime::now();
                        let new_fid = ObjectId::new();
                        let new_folder = FolderDoc {
                            id: new_fid,
                            name: clean_dir,
                            parent: rp,
                            owner: auth.user_id.clone(),
                            parent_list: plist,
                            trashed: None,
                            starred: false,
                            color: None,
                            sync_id: Some(new_fid.to_hex()),
                            trashed_at: None,
                            project_ids: vec![],
                            computer_id: None,
                            shared_drive_id: None,
                            shared_with: vec![],
                            created_at: now,
                            updated_at: now,
                        };
                        state.folders().insert_one(&new_folder).await?;
                        cur_parent = new_folder.id.to_hex();
                        created_folders.insert(acc_path.clone(), new_folder);
                    }
                }
            }

            let (tx, rx) = tokio::sync::mpsc::channel::<Result<bytes::Bytes, AppError>>(4);
            let stream: crate::storage::BoxByteStream =
                Box::pin(crate::services::chunk_service::ReceiverByteStream { rx });

            let state_c = state.clone();
            let uid = auth.user_id.clone();
            let ukey = auth.user_key;
            let upload_fut = upload_stream_to_telegram(
                &state_c,
                &uid,
                &ukey,
                safe_file_name,
                cur_parent,
                mime,
                stream,
            );

            let mut field = field;
            let pump_fut = async move {
                while let Some(chunk) = field
                    .chunk()
                    .await
                    .map_err(|e| AppError::BadRequest(format!("Upload stream error: {e}")))?
                {
                    if tx.send(Ok(chunk)).await.is_err() {
                        break;
                    }
                }
                Ok::<(), AppError>(())
            };

            let (pump_res, upload_res) = tokio::join!(pump_fut, upload_fut);
            pump_res?;
            upload_res?;
            uploaded_count += 1;
        }
    }

    Ok(Json(serde_json::json!({
        "ok": true,
        "uploadedFiles": uploaded_count,
        "createdFolders": created_folders.len(),
    })))
}

#[derive(Deserialize)]
struct CreateTreeBody {
    parent: Option<String>,
    paths: Vec<String>,
}

/// Bulk-creates all unique relative folder paths before uploading files in parallel.
async fn create_folder_tree(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<CreateTreeBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    let base_parent = body
        .parent
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("/")
        .to_string();
    let (base_parent_id, _) = resolve_parent_list(&state, &auth.user_id, &base_parent).await?;

    let mut folder_id_by_path = HashMap::<String, String>::new();
    folder_id_by_path.insert(String::new(), base_parent_id.clone());

    let mut parent_list_cache = HashMap::<String, Vec<String>>::new();
    let (_, base_list) = resolve_parent_list(&state, &auth.user_id, &base_parent_id).await?;
    parent_list_cache.insert(base_parent_id.clone(), base_list);

    let mut created_count = 0usize;
    if body.paths.len() > 10_000 {
        return Err(AppError::BadRequest(
            "Folder tree exceeds 10,000 paths per request".to_string(),
        ));
    }
    let mut unique_paths: Vec<String> = body
        .paths
        .into_iter()
        .map(|p| {
            p.replace('\\', "/")
                .trim_matches('/')
                .to_string()
        })
        .filter(|p| !p.is_empty())
        .collect();
    unique_paths.sort_by_key(|p| p.matches('/').count());
    unique_paths.dedup();

    for rel in unique_paths {
        let mut cur_path = String::new();
        let mut cur_parent_id = base_parent_id.clone();
        let segs: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
        if segs.len() > 64 {
            return Err(AppError::BadRequest(
                "Folder path depth exceeds maximum of 64".to_string(),
            ));
        }
        for raw_seg in segs {
            let clean_seg = validate_safe_folder_segment(raw_seg, "Folder name")?;
            let seg = clean_seg.as_str();
            if !cur_path.is_empty() {
                cur_path.push('/');
            }
            cur_path.push_str(seg);

            if let Some(existing_id) = folder_id_by_path.get(&cur_path) {
                cur_parent_id = existing_id.clone();
                continue;
            }

            if let Some(found) = state
                .folders()
                .find_one(doc! {
                    "owner": &auth.user_id,
                    "parent": &cur_parent_id,
                    "name": seg,
                    "trashed": { "$ne": true }
                })
                .await?
            {
                let fid_hex = found.id.to_hex();
                parent_list_cache.insert(fid_hex.clone(), found.parent_list.clone());
                folder_id_by_path.insert(cur_path.clone(), fid_hex.clone());
                cur_parent_id = fid_hex;
                continue;
            }

            let mut plist = if let Some(cached) = parent_list_cache.get(&cur_parent_id) {
                cached.clone()
            } else {
                let (_, resolved) = resolve_parent_list(&state, &auth.user_id, &cur_parent_id).await?;
                parent_list_cache.insert(cur_parent_id.clone(), resolved.clone());
                resolved
            };
            let new_fid = ObjectId::new();
            let now = DateTime::now();
            let fid_hex = new_fid.to_hex();
            let new_folder = FolderDoc {
                id: new_fid,
                name: seg.to_string(),
                parent: cur_parent_id.clone(),
                owner: auth.user_id.clone(),
                parent_list: plist.clone(),
                trashed: None,
                starred: false,
                color: None,
                sync_id: Some(fid_hex.clone()),
                trashed_at: None,
                project_ids: vec![],
                computer_id: None,
                shared_drive_id: None,
                shared_with: vec![],
                created_at: now,
                updated_at: now,
            };
            state.folders().insert_one(&new_folder).await?;
            plist.push(fid_hex.clone());
            parent_list_cache.insert(fid_hex.clone(), plist);
            folder_id_by_path.insert(cur_path.clone(), fid_hex.clone());
            cur_parent_id = fid_hex;
            created_count += 1;
        }
    }

    Ok(Json(serde_json::json!({
        "ok": true,
        "createdCount": created_count,
        "folderIdByPath": folder_id_by_path,
    })))
}

#[derive(Deserialize)]
struct PackBatchItemMeta {
    index: usize,
    name: String,
    #[serde(rename = "parentId")]
    parent_id: String,
    #[serde(rename = "mimeType")]
    mime_type: Option<String>,
}

/// Packs dozens/hundreds of small files into <=16 MB encrypted Telegram pack container(s)
/// while keeping per-file AES-256-CBC DEK/IV, SHA-256, metadata, and individual crypto-shredding.
async fn upload_pack_batch(
    State(state): State<AppState>,
    auth: AuthUserWithKey,
    mut multipart: Multipart,
) -> Result<Json<serde_json::Value>, AppError> {
    let creds = state
        .resolve_telegram_creds(Some(&auth.user_id), Some(&auth.user_key))
        .await?;

    let mut meta_by_index = HashMap::<usize, PackBatchItemMeta>::new();
    let mut raw_files: Vec<(usize, Option<String>, Vec<u8>)> = Vec::new();
    let mut total_raw_bytes: usize = 0;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("Multipart error: {e}")))?
    {
        let fname_field = field.name().unwrap_or("").to_string();
        if fname_field == "manifest" {
            let text = field
                .text()
                .await
                .map_err(|e| AppError::BadRequest(format!("Manifest read error: {e}")))?;
            if text.len() > 4 * 1024 * 1024 {
                return Err(AppError::BadRequest("Pack batch manifest too large".to_string()));
            }
            let items: Vec<PackBatchItemMeta> = serde_json::from_str(&text)
                .map_err(|e| AppError::BadRequest(format!("Invalid manifest JSON: {e}")))?;
            if items.len() > 2_000 {
                return Err(AppError::BadRequest(
                    "Pack batch exceeds maximum of 2,000 items".to_string(),
                ));
            }
            for item in items {
                meta_by_index.insert(item.index, item);
            }
            continue;
        }

        if fname_field == "file" || field.file_name().is_some() {
            if raw_files.len() >= 2_000 {
                return Err(AppError::BadRequest(
                    "Pack batch exceeds maximum of 2,000 files".to_string(),
                ));
            }
            let idx = field
                .file_name()
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(raw_files.len());
            let mime = field.content_type().map(|s| s.to_string());
            let bytes = field
                .bytes()
                .await
                .map_err(|e| AppError::BadRequest(format!("File field read error: {e}")))?;
            total_raw_bytes = total_raw_bytes.saturating_add(bytes.len());
            if total_raw_bytes > 96 * 1024 * 1024 {
                return Err(AppError::BadRequest(
                    "Pack batch total bytes exceeds 96 MB limit".to_string(),
                ));
            }
            raw_files.push((idx, mime, bytes.to_vec()));
        }
    }

    if raw_files.is_empty() {
        return Ok(Json(serde_json::json!({
            "ok": true,
            "uploadedFiles": 0,
            "packCount": 0,
        })));
    }

    // Resolve parent_list strings once per unique target folder
    let mut parent_resolved = HashMap::<String, (String, String)>::new();
    for item in meta_by_index.values() {
        if !parent_resolved.contains_key(&item.parent_id) {
            let (rp, plist) = resolve_parent_list(&state, &auth.user_id, &item.parent_id).await?;
            parent_resolved.insert(item.parent_id.clone(), (rp, plist.join(",")));
        }
    }

    let max_pack_bytes = if creds.is_local_bot_api() {
        LOCAL_BOT_API_PART_MAX_BYTES.min(64 * 1024 * 1024)
    } else {
        TELEGRAM_PART_MAX_BYTES - 1024 * 1024 // 18 MB headroom
    };

    struct PreparedEntry {
        filename: String,
        parent: String,
        parent_list: String,
        mime_type: Option<String>,
        plain_size: u64,
        plain_sha256: String,
        cipher_sha256: String,
        iv: Binary,
        wrapped_dek: Binary,
        wrapped_dek_nonce: Binary,
        vault_wrapped_dek: Binary,
        vault_wrapped_dek_nonce: Binary,
        compression: Option<String>,
        ciphertext: Vec<u8>,
    }

    fn is_incompressible_ext(filename: &str) -> bool {
        let ext = filename
            .rsplit('.')
            .next()
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        matches!(
            ext.as_str(),
            "mp4"
                | "mkv"
                | "webm"
                | "avi"
                | "mov"
                | "m4v"
                | "jpg"
                | "jpeg"
                | "png"
                | "webp"
                | "gif"
                | "zip"
                | "gz"
                | "bz2"
                | "xz"
                | "7z"
                | "rar"
                | "pdf"
                | "woff"
                | "woff2"
                | "mp3"
                | "aac"
                | "ogg"
                | "flac"
                | "pack"
        )
    }

    let mut prepared = Vec::with_capacity(raw_files.len());
    for (idx, field_mime, plain) in raw_files {
        let meta = meta_by_index.remove(&idx).ok_or_else(|| {
            AppError::BadRequest(format!("Missing manifest entry for index {idx}"))
        })?;
        let filename = meta.name.trim().to_string();
        if filename.is_empty() || filename.len() >= 256 {
            return Err(AppError::BadRequest(format!(
                "Invalid filename length in batch: '{}'",
                meta.name
            )));
        }

        let (resolved_parent, parent_list) =
            if let Some(cached) = parent_resolved.get(&meta.parent_id) {
                cached.clone()
            } else {
                let (rp, plist) =
                    resolve_parent_list(&state, &auth.user_id, &meta.parent_id).await?;
                (rp, plist.join(","))
            };

        let plain_size = plain.len() as u64;
        let plain_sha256 = sha256_hex(&plain);

        let (payload_to_encrypt, compression) =
            if plain.len() >= 128 && !is_incompressible_ext(&filename) {
                use std::io::Write;
                let mut enc =
                    flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::fast());
                if enc.write_all(&plain).is_ok() {
                    if let Ok(comp) = enc.finish() {
                        if comp.len() + 32 < plain.len() {
                            (comp, Some("deflate".to_string()))
                        } else {
                            (plain, None)
                        }
                    } else {
                        (plain, None)
                    }
                } else {
                    (plain, None)
                }
            } else {
                (plain, None)
            };

        let dek: [u8; 32] = random_bytes();
        let iv_bytes: [u8; 16] = random_bytes();
        let ciphertext = encrypt_cbc_full(&dek, &iv_bytes, &payload_to_encrypt)?;
        let cipher_sha256 = sha256_hex(&ciphertext);

        let (wrapped_dek_vec, wrapped_dek_nonce_arr) = wrap_key(&auth.user_key, &dek)?;
        let (vault_wrapped_dek, vault_wrapped_dek_nonce) =
            crate::services::vault_sync::wrap_dek_for_vault(&creds, &dek)?;

        prepared.push(PreparedEntry {
            filename,
            parent: resolved_parent,
            parent_list,
            mime_type: meta.mime_type.or(field_mime),
            plain_size,
            plain_sha256,
            cipher_sha256,
            iv: Binary {
                subtype: bson::spec::BinarySubtype::Generic,
                bytes: iv_bytes.to_vec(),
            },
            wrapped_dek: Binary {
                subtype: bson::spec::BinarySubtype::Generic,
                bytes: wrapped_dek_vec,
            },
            wrapped_dek_nonce: Binary {
                subtype: bson::spec::BinarySubtype::Generic,
                bytes: wrapped_dek_nonce_arr.to_vec(),
            },
            vault_wrapped_dek,
            vault_wrapped_dek_nonce,
            compression,
            ciphertext,
        });
    }

    // Group prepared ciphertexts into <= max_pack_bytes sub-packs
    let mut subpacks: Vec<(Vec<u8>, Vec<(PreparedEntry, u64, u64)>)> = Vec::new();
    let mut cur_buf = Vec::<u8>::new();
    let mut cur_items = Vec::<(PreparedEntry, u64, u64)>::new();

    for entry in prepared {
        let ct_len = entry.ciphertext.len() as u64;
        if entry.ciphertext.len() > max_pack_bytes {
            return Err(AppError::BadRequest(format!(
                "Packed file '{}' exceeds single Telegram pack part size ({} bytes); use chunked upload",
                entry.filename, max_pack_bytes
            )));
        }
        if !cur_items.is_empty() && cur_buf.len() + entry.ciphertext.len() > max_pack_bytes {
            subpacks.push((std::mem::take(&mut cur_buf), std::mem::take(&mut cur_items)));
        }
        let off = cur_buf.len() as u64;
        cur_buf.extend_from_slice(&entry.ciphertext);
        cur_items.push((entry, off, ct_len));
    }
    if !cur_items.is_empty() {
        subpacks.push((cur_buf, cur_items));
    }

    let mut uploaded_pack_parts = Vec::<TelegramPart>::new();
    let mut file_docs = Vec::<FileDoc>::new();
    let pack_count = subpacks.len();

    for (pack_bytes, items) in subpacks {
        let pack_name = format!("tdrive-pack-{}.enc", uuid::Uuid::new_v4());
        let (message_id, file_id, file_unique_id, sent_at) = match state
            .storage
            .client()
            .send_document(&creds, &pack_name, bytes::Bytes::from(pack_bytes), None)
            .await
        {
            Ok(v) => v,
            Err(err) => {
                if !uploaded_pack_parts.is_empty() {
                    let rep = state.storage.remove_chunks(&creds, &uploaded_pack_parts).await;
                    if !rep.undeletable_parts.is_empty() {
                        let _ = crate::services::chunk_service::record_tombstones(
                            &state,
                            &auth.user_id,
                            "pack-rollback",
                            &creds.chat_id,
                            &rep.undeletable_parts,
                        )
                        .await;
                    }
                }
                return Err(err);
            }
        };

        uploaded_pack_parts.push(TelegramPart {
            index: 0,
            message_id,
            file_id: file_id.clone(),
            file_unique_id: file_unique_id.clone(),
            size: 0,
            start_offset: 0,
            end_offset: 0,
            cipher_sha256: String::new(),
            sent_at,
            pack_offset: None,
            pack_length: None,
        });

        let now = DateTime::now();
        for (entry, off, ct_len) in items {
            let file_oid = ObjectId::new();
            let ext = entry
                .filename
                .rsplit('.')
                .next()
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            let is_video = matches!(ext.as_str(), "mp4" | "mkv" | "webm" | "mov" | "avi" | "m4v");
            let part = TelegramPart {
                index: 0,
                message_id,
                file_id: file_id.clone(),
                file_unique_id: file_unique_id.clone(),
                size: ct_len,
                start_offset: 0,
                end_offset: ct_len.saturating_sub(1),
                cipher_sha256: entry.cipher_sha256,
                sent_at,
                pack_offset: Some(off),
                pack_length: Some(ct_len),
            };

            file_docs.push(FileDoc {
                id: file_oid,
                length: ct_len,
                upload_date: now,
                filename: entry.filename,
                metadata: FileMetadata {
                    owner: auth.user_id.clone(),
                    parent: entry.parent,
                    parent_list: entry.parent_list,
                    has_thumbnail: false,
                    is_video,
                    thumbnail_id: None,
                    size: entry.plain_size,
                    iv: entry.iv,
                    wrapped_dek: entry.wrapped_dek,
                    wrapped_dek_nonce: entry.wrapped_dek_nonce,
                    link_type: None,
                    link_hash: None,
                    share_wrapped_dek: None,
                    share_wrapped_dek_nonce: None,
                    link_expires_at: None,
                    link_password_hash: None,
                    trashed: None,
                    starred: false,
                    locked: false,
                    description: None,
                    shortcut_target_id: None,
                    shared_with: Vec::new(),
                    last_opened_at: Some(now),
                    mime_type: entry.mime_type,
                    sha256: entry.plain_sha256,
                    telegram_chat_id: creds.chat_id.clone(),
                    telegram_parts: vec![part],
                    processing_file: None,
                    vault_wrapped_dek: Some(entry.vault_wrapped_dek),
                    vault_wrapped_dek_nonce: Some(entry.vault_wrapped_dek_nonce),
                    sync_id: Some(file_oid.to_hex()),
                    part_encryption: None,
                    compression: entry.compression,
                    editors_can_share: true,
                    viewers_can_download: true,
                    trashed_at: None,
                    spam: None,
                    dismissed_suggestion: false,
                    project_ids: vec![],
                    computer_id: None,
                    shared_drive_id: None,
                },
            });
        }
    }

    let uploaded_files = file_docs.len();
    if let Err(db_err) = state.files().insert_many(&file_docs).await {
        let rep = state.storage.remove_chunks(&creds, &uploaded_pack_parts).await;
        if !rep.undeletable_parts.is_empty() {
            let _ = crate::services::chunk_service::record_tombstones(
                &state,
                &auth.user_id,
                "pack-rollback",
                &creds.chat_id,
                &rep.undeletable_parts,
            )
            .await;
        }
        return Err(AppError::Internal(format!(
            "Failed saving packed batch files to MongoDB: {db_err}"
        )));
    }

    state.invalidate_storage_cache(&auth.user_id).await;
    crate::services::vault_sync::trigger_manifest_publish_bg(&state, &auth.user_id, &auth.user_key);

    Ok(Json(serde_json::json!({
        "ok": true,
        "uploadedFiles": uploaded_files,
        "packCount": pack_count,
    })))
}

#[derive(Deserialize)]
struct DedupEntry {
    index: usize,
    name: String,
    #[serde(rename = "parentId")]
    parent_id: String,
    #[serde(rename = "mimeType")]
    mime_type: Option<String>,
    sha256: String,
    size: u64,
}

#[derive(Deserialize)]
struct DedupCheckBody {
    entries: Vec<DedupEntry>,
}

/// Content-addressed deduplication for batch/folder uploads:
/// Clones existing FileDocs owned by the same user in the same Telegram chat with 0 bytes transferred.
async fn dedup_check_folder(
    State(state): State<AppState>,
    auth: AuthUserWithKey,
    Json(body): Json<DedupCheckBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    if body.entries.is_empty() {
        return Ok(Json(serde_json::json!({
            "ok": true,
            "clonedIndices": [],
            "uploadedFiles": 0,
        })));
    }
    if body.entries.len() > 2_000 {
        return Err(AppError::BadRequest(
            "dedup-check exceeds maximum of 2,000 entries per request".to_string(),
        ));
    }

    let creds = state
        .resolve_telegram_creds(Some(&auth.user_id), Some(&auth.user_key))
        .await?;

    let mut shas: Vec<String> = body
        .entries
        .iter()
        .map(|e| e.sha256.trim().to_ascii_lowercase())
        .filter(|s| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()))
        .collect();
    shas.sort();
    shas.dedup();

    if shas.is_empty() {
        return Ok(Json(serde_json::json!({
            "ok": true,
            "clonedIndices": [],
            "uploadedFiles": 0,
        })));
    }

    let existing_docs: Vec<FileDoc> = state
        .files()
        .find(doc! {
            "metadata.owner": &auth.user_id,
            "metadata.telegramChatId": &creds.chat_id,
            "metadata.sha256": { "$in": &shas },
            "metadata.trashed": { "$ne": true },
            "metadata.spam": { "$ne": true },
            "metadata.telegramParts.0": { "$exists": true },
        })
        .await?
        .try_collect()
        .await?;

    let mut by_key: HashMap<(String, u64), FileDoc> = HashMap::new();
    for doc_item in existing_docs {
        let key = (doc_item.metadata.sha256.clone(), doc_item.metadata.size);
        by_key.entry(key).or_insert_with(|| doc_item);
    }

    if by_key.is_empty() {
        return Ok(Json(serde_json::json!({
            "ok": true,
            "clonedIndices": [],
            "uploadedFiles": 0,
        })));
    }

    let mut parent_cache = HashMap::<String, (String, String)>::new();
    let mut cloned_docs = Vec::<FileDoc>::new();
    let mut cloned_indices = Vec::<usize>::new();
    let now = DateTime::now();

    for entry in body.entries {
        let sha_low = entry.sha256.trim().to_ascii_lowercase();
        let Some(src) = by_key.get(&(sha_low, entry.size)) else {
            continue;
        };
        if unwrap_key(
            &auth.user_key,
            &src.metadata.wrapped_dek.bytes,
            &src.metadata.wrapped_dek_nonce.bytes,
        )
        .is_err()
        {
            continue;
        }
        let filename = entry.name.trim().to_string();
        if filename.is_empty() || filename.len() >= 256 {
            continue;
        }
        let (rp, plist_str) = if let Some(c) = parent_cache.get(&entry.parent_id) {
            c.clone()
        } else {
            let (rp, plist) =
                resolve_parent_list(&state, &auth.user_id, &entry.parent_id).await?;
            let pair = (rp, plist.join(","));
            parent_cache.insert(entry.parent_id.clone(), pair.clone());
            pair
        };

        let new_id = ObjectId::new();
        let mut cloned_meta = src.metadata.clone();
        cloned_meta.parent = rp;
        cloned_meta.parent_list = plist_str;
        cloned_meta.mime_type = entry.mime_type.or(cloned_meta.mime_type);
        cloned_meta.last_opened_at = Some(now);
        cloned_meta.sync_id = Some(new_id.to_hex());
        cloned_meta.trashed = None;
        cloned_meta.trashed_at = None;
        cloned_meta.spam = None;
        cloned_meta.starred = false;
        cloned_meta.locked = false;
        cloned_meta.shared_with = Vec::new();
        cloned_meta.link_type = None;
        cloned_meta.link_hash = None;
        cloned_meta.share_wrapped_dek = None;
        cloned_meta.share_wrapped_dek_nonce = None;
        cloned_meta.link_expires_at = None;
        cloned_meta.link_password_hash = None;

        cloned_docs.push(FileDoc {
            id: new_id,
            length: src.length,
            upload_date: now,
            filename,
            metadata: cloned_meta,
        });
        cloned_indices.push(entry.index);
    }

    let uploaded_files = cloned_docs.len();
    if !cloned_docs.is_empty() {
        state.files().insert_many(&cloned_docs).await?;
        crate::services::vault_sync::trigger_manifest_publish_bg(
            &state,
            &auth.user_id,
            &auth.user_key,
        );
    }

    Ok(Json(serde_json::json!({
        "ok": true,
        "clonedIndices": cloned_indices,
        "uploadedFiles": uploaded_files,
    })))
}

async fn download_zip(
    State(state): State<AppState>,
    auth: AuthUserWithKey,
    Query(q): Query<DownloadZipQuery>,
) -> Result<Response, AppError> {
    let folder_ids: Vec<String> = q
        .folder_ids
        .as_deref()
        .unwrap_or("")
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    let file_ids: Vec<String> = q
        .file_ids
        .as_deref()
        .unwrap_or("")
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();

    let stream =
        stream_zip_archive(state, auth.user_id, auth.user_key, folder_ids, file_ids).await?;

    let filename = format!("T-Drive-{}.zip", chrono::Utc::now().format("%Y%m%d-%H%M%S"));
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/zip")
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{filename}\""),
        )
        .body(Body::from_stream(stream))
        .map_err(|e| AppError::Internal(format!("Zip response build error: {e}")))
}

async fn rename_folder(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<RenameFolderBody>,
) -> Result<Json<FolderDto>, AppError> {
    let title = validate_safe_folder_segment(&body.title, "Folder name")?;
    let oid = ObjectId::parse_str(&body.id)?;
    let updated = state
        .folders()
        .find_one_and_update(
            doc! { "_id": oid, "owner": &auth.user_id },
            doc! { "$set": { "name": title, "updatedAt": DateTime::now() } },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::NotFound("Folder Not Found".to_string()))?;

    Ok(Json(FolderDto::from(&updated)))
}

async fn move_folder(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<MoveFolderBody>,
) -> Result<Json<FolderDto>, AppError> {
    if body.id == body.parent_id {
        return Err(AppError::BadRequest(
            "Cannot move a folder into itself".to_string(),
        ));
    }
    let oid = ObjectId::parse_str(&body.id)?;
    let existing = state
        .folders()
        .find_one(doc! { "_id": oid, "owner": &auth.user_id })
        .await?
        .ok_or_else(|| AppError::NotFound("Folder Not Found".to_string()))?;

    let (resolved_parent, parent_list) =
        resolve_parent_list(&state, &auth.user_id, &body.parent_id).await?;
    if parent_list.contains(&body.id) {
        return Err(AppError::BadRequest(
            "Cannot move a folder into its own descendant".to_string(),
        ));
    }

    let updated = state
        .folders()
        .find_one_and_update(
            doc! { "_id": oid, "owner": &auth.user_id },
            doc! {
                "$set": {
                    "parent": &resolved_parent,
                    "parentList": &parent_list,
                    "updatedAt": DateTime::now(),
                }
            },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::NotFound("Folder Not Found".to_string()))?;

    // Propagate updated ancestor chain to all descendant folders and files so
    // cycle detection, subtree delete, unsharing, and ZIP export never go stale.
    let fid = oid.to_hex();
    let old_prefix_len = existing.parent_list.len();
    let mut new_chain = parent_list;
    new_chain.push(fid.clone());

    let desc_folders: Vec<FolderDoc> = state
        .folders()
        .find(doc! { "owner": &auth.user_id, "parentList": &fid })
        .await?
        .try_collect()
        .await?;
    for df in desc_folders {
        if let Some(pos) = df.parent_list.iter().position(|x| x == &fid) {
            let mut next_pl = new_chain.clone();
            next_pl.extend(df.parent_list[pos + 1..].iter().cloned());
            let _ = state
                .folders()
                .update_one(
                    doc! { "_id": df.id, "owner": &auth.user_id },
                    doc! { "$set": { "parentList": next_pl } },
                )
                .await;
        } else if df.parent_list.len() >= old_prefix_len {
            let next_pl = new_chain.clone();
            let _ = state
                .folders()
                .update_one(
                    doc! { "_id": df.id, "owner": &auth.user_id },
                    doc! { "$set": { "parentList": next_pl } },
                )
                .await;
        }
    }

    let desc_files: Vec<FileDoc> = state
        .files()
        .find(doc! {
            "metadata.owner": &auth.user_id,
            "metadata.parentList": { "$regex": format!("(^|,){}(,|$)", regex_escape_prefix(&fid)) }
        })
        .await?
        .try_collect()
        .await?;
    for dfile in desc_files {
        let segs: Vec<&str> = dfile.metadata.parent_list.split(',').collect();
        if let Some(pos) = segs.iter().position(|x| *x == fid) {
            let mut next_pl: Vec<String> = new_chain.clone();
            next_pl.extend(segs[pos + 1..].iter().map(|s| s.to_string()));
            let _ = state
                .files()
                .update_one(
                    doc! { "_id": dfile.id, "metadata.owner": &auth.user_id },
                    doc! { "$set": { "metadata.parentList": next_pl.join(",") } },
                )
                .await;
        }
    }

    Ok(Json(FolderDto::from(&updated)))
}

async fn trash_folder(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<IdBody>,
) -> Result<Json<FolderDto>, AppError> {
    let oid = ObjectId::parse_str(&body.id)?;
    let fid = oid.to_hex();
    let has_locked = state
        .files()
        .find_one(doc! {
            "metadata.owner": &auth.user_id,
            "metadata.locked": true,
            "metadata.parentList": { "$regex": format!("(^|,){}(,|$)", regex_escape_prefix(&fid)) }
        })
        .await?
        .is_some();
    if has_locked {
        return Err(AppError::Forbidden(
            "Folder contains a locked file. Unlock it before moving to Trash.".to_string(),
        ));
    }
    let updated = state
        .folders()
        .find_one_and_update(
            doc! { "_id": oid, "owner": &auth.user_id },
            doc! { "$set": { "trashed": true, "trashedAt": DateTime::now(), "updatedAt": DateTime::now() } },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::NotFound("Folder Not Found".to_string()))?;

    Ok(Json(FolderDto::from(&updated)))
}

async fn restore_folder(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<IdBody>,
) -> Result<Json<FolderDto>, AppError> {
    let oid = ObjectId::parse_str(&body.id)?;
    let updated = state
        .folders()
        .find_one_and_update(
            doc! { "_id": oid, "owner": &auth.user_id },
            doc! { "$unset": { "trashed": "", "trashedAt": "" }, "$set": { "updatedAt": DateTime::now() } },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::NotFound("Folder Not Found".to_string()))?;

    Ok(Json(FolderDto::from(&updated)))
}

async fn star_folder(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<IdBody>,
) -> Result<Json<FolderDto>, AppError> {
    let oid = ObjectId::parse_str(&body.id)?;
    let updated = state
        .folders()
        .find_one_and_update(
            doc! { "_id": oid, "owner": &auth.user_id },
            doc! { "$set": { "starred": true, "updatedAt": DateTime::now() } },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::NotFound("Folder Not Found".to_string()))?;

    Ok(Json(FolderDto::from(&updated)))
}

async fn unstar_folder(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<IdBody>,
) -> Result<Json<FolderDto>, AppError> {
    let oid = ObjectId::parse_str(&body.id)?;
    let updated = state
        .folders()
        .find_one_and_update(
            doc! { "_id": oid, "owner": &auth.user_id },
            doc! { "$set": { "starred": false, "updatedAt": DateTime::now() } },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::NotFound("Folder Not Found".to_string()))?;

    Ok(Json(FolderDto::from(&updated)))
}

#[derive(Deserialize)]
struct FolderColorBody {
    id: String,
    color: Option<String>,
}

async fn set_folder_color(
    State(state): State<AppState>,
    auth: AuthUserWithKey,
    Json(body): Json<FolderColorBody>,
) -> Result<Json<FolderDto>, AppError> {
    let oid = ObjectId::parse_str(&body.id)?;
    let clean_color = body
        .color
        .as_deref()
        .map(str::trim)
        .filter(|c| !c.is_empty())
        .map(|c| c.to_string());
    if let Some(c) = &clean_color {
        if !matches!(
            c.as_str(),
            "#D93025" | "#F29900" | "#188038" | "#0B57D0" | "#8430CE"
        ) {
            return Err(AppError::BadRequest("Unsupported folder color".to_string()));
        }
    }
    let update = match &clean_color {
        Some(c) => doc! { "$set": { "color": c, "updatedAt": DateTime::now() } },
        None => doc! { "$unset": { "color": "" }, "$set": { "updatedAt": DateTime::now() } },
    };
    let updated = state
        .folders()
        .find_one_and_update(doc! { "_id": oid, "owner": &auth.user_id }, update)
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::NotFound("Folder Not Found".to_string()))?;

    state.invalidate_storage_cache(&auth.user_id).await;
    crate::services::vault_sync::trigger_manifest_publish_bg(&state, &auth.user_id, &auth.user_key);
    Ok(Json(FolderDto::from(&updated)))
}

#[derive(Deserialize)]
struct ShareFolderBody {
    email: String,
    role: Option<String>,
}

async fn get_shared_folders(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<Vec<FolderDto>>, AppError> {
    let opts = FindOptions::builder().sort(doc! { "updatedAt": -1 }).limit(200).build();
    let docs: Vec<FolderDoc> = state
        .folders()
        .find(doc! {
            "sharedWith.userId": &auth.user_id,
            "trashed": bson::Bson::Null,
        })
        .with_options(opts)
        .await?
        .try_collect()
        .await?;
    Ok(Json(docs.iter().map(FolderDto::from).collect()))
}

async fn share_folder_with_user(
    State(state): State<AppState>,
    auth: AuthUserWithKey,
    Path(id): Path<String>,
    Json(body): Json<ShareFolderBody>,
) -> Result<Json<FolderDto>, AppError> {
    let oid = ObjectId::parse_str(&id)?;
    let _folder = state
        .folders()
        .find_one(doc! { "_id": oid, "owner": &auth.user_id })
        .await?
        .ok_or_else(|| AppError::NotFound("Folder Not Found".to_string()))?;

    let role = body
        .role
        .as_deref()
        .unwrap_or("viewer")
        .trim()
        .to_ascii_lowercase();
    if !matches!(role.as_str(), "viewer" | "commenter" | "editor") {
        return Err(AppError::BadRequest(
            "Role must be 'viewer', 'commenter', or 'editor'".to_string(),
        ));
    }

    let email = body.email.trim().to_ascii_lowercase();
    let target = state
        .users()
        .find_one(doc! { "email": &email })
        .await?
        .ok_or_else(|| AppError::NotFound(format!("No T-Drive user found with email {email}")))?;
    let target_uid = target.id.to_hex();
    if target_uid == auth.user_id {
        return Err(AppError::BadRequest("Folder is already owned by you".to_string()));
    }

    let grant = SharedUserGrant {
        user_id: target_uid.clone(),
        email: target.email.clone(),
        role: role.clone(),
        granted_at: DateTime::now(),
        wrapped_bundle: Binary {
            subtype: bson::spec::BinarySubtype::Generic,
            bytes: vec![],
        },
        wrapped_nonce: Binary {
            subtype: bson::spec::BinarySubtype::Generic,
            bytes: vec![],
        },
    };
    let grant_bson = bson::to_bson(&grant).map_err(|e| AppError::Internal(e.to_string()))?;

    state
        .folders()
        .update_one(
            doc! { "_id": oid },
            doc! { "$pull": { "sharedWith": { "userId": &target_uid } } },
        )
        .await?;
    let updated = state
        .folders()
        .find_one_and_update(
            doc! { "_id": oid },
            doc! { "$push": { "sharedWith": &grant_bson }, "$set": { "updatedAt": DateTime::now() } },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::NotFound("Folder Not Found".to_string()))?;

    // Recursively propagate grant + wrapped file DEK onto all files in this folder subtree
    let fid = oid.to_hex();
    let subtree_folders: Vec<FolderDoc> = state
        .folders()
        .find(doc! {
            "owner": &auth.user_id,
            "$or": [
                { "_id": oid },
                { "parent": &fid },
                { "parentList": &fid },
            ]
        })
        .await?
        .try_collect()
        .await?;
    let mut folder_ids: Vec<String> = subtree_folders.into_iter().map(|sf| sf.id.to_hex()).collect();
    if !folder_ids.contains(&fid) {
        folder_ids.push(fid.clone());
    }
    for sub_fid in &folder_ids {
        if sub_fid != &fid {
            if let Ok(sf_oid) = ObjectId::parse_str(sub_fid) {
                let _ = state
                    .folders()
                    .update_one(
                        doc! { "_id": sf_oid },
                        doc! { "$pull": { "sharedWith": { "userId": &target_uid } } },
                    )
                    .await;
                let _ = state
                    .folders()
                    .update_one(
                        doc! { "_id": sf_oid },
                        doc! { "$push": { "sharedWith": &grant_bson } },
                    )
                    .await;
            }
        }
    }

    let creds = state
        .resolve_telegram_creds(Some(&auth.user_id), Some(&auth.user_key))
        .await?;
    let child_files: Vec<FileDoc> = state
        .files()
        .find(doc! {
            "metadata.owner": &auth.user_id,
            "metadata.parent": { "$in": &folder_ids },
            "metadata.trashed": bson::Bson::Null,
        })
        .await?
        .try_collect()
        .await?;

    for cf in child_files {
        if let Ok(dek) = unwrap_file_dek_for_owner(&cf, &auth.user_key) {
            let mut bundle = Vec::with_capacity(32 + creds.bot_token.len());
            bundle.extend_from_slice(&dek);
            bundle.extend_from_slice(creds.bot_token.as_bytes());
            let akek = shared_acl_kek(&state.config.server_key, &target_uid, &cf.id.to_hex());
            if let Ok((wrapped_bundle, wrapped_nonce)) = wrap_bytes(&akek, &bundle) {
                let fgrant_doc = doc! {
                    "userId": &target_uid,
                    "email": &target.email,
                    "role": &role,
                    "wrappedBundle": Binary { subtype: bson::spec::BinarySubtype::Generic, bytes: wrapped_bundle },
                    "wrappedNonce": Binary { subtype: bson::spec::BinarySubtype::Generic, bytes: wrapped_nonce.to_vec() },
                    "grantedAt": DateTime::now(),
                };
                let _ = state
                    .files()
                    .update_one(
                        doc! { "_id": cf.id },
                        doc! { "$pull": { "metadata.sharedWith": { "userId": &target_uid } } },
                    )
                    .await;
                let _ = state
                    .files()
                    .update_one(
                        doc! { "_id": cf.id },
                        doc! { "$push": { "metadata.sharedWith": fgrant_doc } },
                    )
                    .await;
            }
        }
    }

    Ok(Json(FolderDto::from(&updated)))
}

async fn unshare_folder_with_user(
    State(state): State<AppState>,
    auth: AuthUserWithKey,
    Path((id, target_uid)): Path<(String, String)>,
) -> Result<Json<FolderDto>, AppError> {
    let oid = ObjectId::parse_str(&id)?;
    let updated = state
        .folders()
        .find_one_and_update(
            doc! { "_id": oid, "owner": &auth.user_id },
            doc! { "$pull": { "sharedWith": { "userId": &target_uid } }, "$set": { "updatedAt": DateTime::now() } },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::NotFound("Folder Not Found".to_string()))?;

    let fid = oid.to_hex();
    let subtree_folders: Vec<FolderDoc> = state
        .folders()
        .find(doc! {
            "owner": &auth.user_id,
            "$or": [ { "_id": oid }, { "parent": &fid }, { "parentList": &fid } ]
        })
        .await?
        .try_collect()
        .await?;
    let subtree_oids: Vec<ObjectId> = subtree_folders.iter().map(|sf| sf.id).collect();
    let folder_ids: Vec<String> = subtree_folders.into_iter().map(|sf| sf.id.to_hex()).collect();
    let _ = state
        .folders()
        .update_many(
            doc! { "owner": &auth.user_id, "_id": { "$in": &subtree_oids } },
            doc! { "$pull": { "sharedWith": { "userId": &target_uid } } },
        )
        .await;
    let _ = state
        .files()
        .update_many(
            doc! { "metadata.owner": &auth.user_id, "metadata.parent": { "$in": &folder_ids } },
            doc! { "$pull": { "metadata.sharedWith": { "userId": &target_uid } } },
        )
        .await;

    Ok(Json(FolderDto::from(&updated)))
}

pub async fn delete_folder_tree_with_creds(
    state: &AppState,
    user_id: &str,
    folder_id: &str,
    creds: TelegramCredentials,
) -> Result<Vec<DeleteFileReport>, AppError> {
    let oid = ObjectId::parse_str(folder_id)?;
    let folder = state
        .folders()
        .find_one(doc! { "_id": oid, "owner": user_id })
        .await?
        .ok_or_else(|| AppError::NotFound("Delete Folder Not Found Error".to_string()))?;

    let mut parent_chain = folder.parent_list.clone();
    parent_chain.push(folder.id.to_hex());
    let prefix = parent_chain.join(",");

    let files: Vec<FileDoc> = state
        .files()
        .find(doc! {
            "metadata.owner": user_id,
            "metadata.parentList": { "$regex": format!("{}(,|$)", regex_escape_prefix(&prefix)) },
        })
        .await?
        .try_collect()
        .await?;

    let mut reports = Vec::with_capacity(files.len());
    if !files.is_empty() {
        if let Some(locked_file) = files.iter().find(|f| f.metadata.locked) {
            return Err(AppError::Forbidden(format!(
                "Folder contains locked file '{}'. Unlock it before permanently deleting.",
                locked_file.filename
            )));
        }
        let file_oids: Vec<ObjectId> = files.iter().map(|f| f.id).collect();
        let zero_32 = Binary {
            subtype: bson::spec::BinarySubtype::Generic,
            bytes: vec![0u8; 32],
        };
        let zero_16 = Binary {
            subtype: bson::spec::BinarySubtype::Generic,
            bytes: vec![0u8; 16],
        };

        // 1. Bulk crypto-shred + delete all FileDocs in subtree (2 queries instead of 3*N)
        state
            .files()
            .update_many(
                doc! { "_id": { "$in": &file_oids }, "metadata.owner": user_id },
                doc! {
                    "$set": {
                        "metadata.wrappedDek": &zero_32,
                        "metadata.wrappedDekNonce": &zero_16,
                        "metadata.IV": &zero_16,
                    },
                    "$unset": {
                        "metadata.linkType": "",
                        "metadata.linkHash": "",
                        "metadata.shareWrappedDek": "",
                        "metadata.shareWrappedDekNonce": "",
                    }
                },
            )
            .await?;

        state
            .files()
            .delete_many(doc! { "_id": { "$in": &file_oids }, "metadata.owner": user_id })
            .await?;

        let file_hex_ids: Vec<String> = file_oids.iter().map(|o| o.to_hex()).collect();
        let _ = state
            .versions()
            .delete_many(doc! { "fileId": { "$in": &file_hex_ids }, "owner": user_id })
            .await;
        let _ = state
            .comments()
            .delete_many(doc! { "fileId": { "$in": &file_hex_ids } })
            .await;
        let _ = state
            .form_responses()
            .delete_many(doc! { "fileId": { "$in": &file_hex_ids } })
            .await;
        let _ = state
            .activities()
            .delete_many(doc! { "itemId": { "$in": &file_hex_ids } })
            .await;

        // 2. Collect unique Telegram objects referenced by these deleted files & thumbnails
        let mut by_chat: HashMap<String, Vec<TelegramPart>> = HashMap::new();
        let mut seen_file_ids = std::collections::HashSet::new();
        for f in &files {
            for p in &f.metadata.telegram_parts {
                if seen_file_ids.insert((f.metadata.telegram_chat_id.clone(), p.file_id.clone())) {
                    by_chat
                        .entry(f.metadata.telegram_chat_id.clone())
                        .or_default()
                        .push(p.clone());
                }
            }
        }

        let thumb_oids: Vec<ObjectId> = files
            .iter()
            .filter_map(|f| f.metadata.thumbnail_id.as_deref())
            .filter_map(|s| ObjectId::parse_str(s).ok())
            .collect();
        if !thumb_oids.is_empty() {
            let thumbs: Vec<crate::models::ThumbnailDoc> = state
                .thumbnails()
                .find(doc! { "_id": { "$in": &thumb_oids }, "owner": user_id })
                .await?
                .try_collect()
                .await?;
            for t in &thumbs {
                by_chat
                    .entry(t.telegram_chat_id.clone())
                    .or_default()
                    .push(TelegramPart {
                        index: 0,
                        message_id: t.telegram_message_id,
                        file_id: t.telegram_file_id.clone(),
                        file_unique_id: t.telegram_file_unique_id.clone(),
                        size: 0,
                        start_offset: 0,
                        end_offset: 0,
                        cipher_sha256: t.cipher_sha256.clone(),
                        sent_at: t.sent_at,
                        pack_offset: None,
                        pack_length: None,
                    });
            }
            let _ = state
                .thumbnails()
                .delete_many(doc! { "_id": { "$in": &thumb_oids }, "owner": user_id })
                .await;
        }

        let mut agg_report = DeleteChunksReport {
            attempted_parts: 0,
            deleted_parts: 0,
            deleted_from_telegram: true,
            undeletable_parts: Vec::new(),
        };
        let mut tombstones_created = 0usize;
        for (chat_id, parts) in by_chat {
            let mut unreferenced = Vec::new();
            for p in parts {
                let remaining = state
                    .files()
                    .count_documents(doc! { "metadata.telegramParts.fileId": &p.file_id })
                    .await?;
                if remaining == 0 {
                    unreferenced.push(p);
                }
            }
            if !unreferenced.is_empty() {
                let mut chat_creds = creds.clone();
                chat_creds.chat_id = chat_id.clone();
                let rep = state.storage.remove_chunks(&chat_creds, &unreferenced).await;
                agg_report.attempted_parts += rep.attempted_parts;
                agg_report.deleted_parts += rep.deleted_parts;
                if !rep.undeletable_parts.is_empty() {
                    agg_report.deleted_from_telegram = false;
                    tombstones_created += record_tombstones(
                        state,
                        user_id,
                        folder_id,
                        &chat_id,
                        &rep.undeletable_parts,
                    )
                    .await?;
                    agg_report.undeletable_parts.extend(rep.undeletable_parts);
                }
            }
        }

        for (i, f) in files.iter().enumerate() {
            reports.push(DeleteFileReport {
                file_id: f.id.to_hex(),
                filename: f.filename.clone(),
                crypto_shredded: true,
                tombstones_created: if i == 0 { tombstones_created } else { 0 },
                telegram: if i == 0 {
                    agg_report.clone()
                } else {
                    DeleteChunksReport {
                        attempted_parts: 0,
                        deleted_parts: 0,
                        deleted_from_telegram: agg_report.deleted_from_telegram,
                        undeletable_parts: vec![],
                    }
                },
            });
        }
    }

    state
        .folders()
        .delete_many(doc! { "owner": user_id, "parentList": &folder.id.to_hex() })
        .await?;
    state
        .folders()
        .delete_one(doc! { "_id": oid, "owner": user_id })
        .await?;

    Ok(reports)
}

async fn delete_folder(
    State(state): State<AppState>,
    auth: AuthUserWithKey,
    Json(body): Json<IdBody>,
) -> Result<Json<Vec<DeleteFileReport>>, AppError> {
    let creds = state
        .resolve_telegram_creds(Some(&auth.user_id), Some(&auth.user_key))
        .await?;
    let reports = delete_folder_tree_with_creds(&state, &auth.user_id, &body.id, creds).await?;
    state.invalidate_storage_cache(&auth.user_id).await;
    crate::services::vault_sync::trigger_manifest_publish_bg(&state, &auth.user_id, &auth.user_key);
    Ok(Json(reports))
}

async fn delete_all(
    State(state): State<AppState>,
    auth: AuthUserWithKey,
) -> Result<Json<Vec<DeleteFileReport>>, AppError> {
    let creds = state
        .resolve_telegram_creds(Some(&auth.user_id), Some(&auth.user_key))
        .await?;

    // First delete trashed folder trees (which also cleans up any nested children inside trashed folders)
    let trashed_folder_cursor = state
        .folders()
        .find(doc! { "owner": &auth.user_id, "trashed": true })
        .await?;
    let trashed_folders: Vec<FolderDoc> = trashed_folder_cursor.try_collect().await?;
    let mut reports = Vec::new();
    for folder in &trashed_folders {
        let fid = folder.id.to_hex();
        if state
            .folders()
            .find_one(doc! { "_id": folder.id, "owner": &auth.user_id })
            .await?
            .is_some()
        {
            let folder_reports =
                delete_folder_tree_with_creds(&state, &auth.user_id, &fid, creds.clone()).await?;
            reports.extend(folder_reports);
        }
    }

    // Then delete all individually trashed files (NEVER active non-trashed or locked files)
    let cursor = state
        .files()
        .find(doc! {
            "metadata.owner": &auth.user_id,
            "metadata.trashed": true,
            "metadata.locked": { "$ne": true },
        })
        .await?;
    let files: Vec<FileDoc> = cursor.try_collect().await?;

    for file in &files {
        reports.push(
            delete_file_permanently_with_creds(&state, &auth.user_id, file, creds.clone()).await?,
        );
    }

    Ok(Json(reports))
}
