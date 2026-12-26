use std::{
    io::{Cursor, Write},
    pin::Pin,
    task::{Context, Poll},
};

use bson::{oid::ObjectId, Binary, DateTime};
use bytes::Bytes;
use futures_util::Stream;
use image::ImageFormat;
use mongodb::bson::doc;
use sha2::{Digest, Sha256};
use tokio::sync::mpsc;

use crate::{
    crypto::{
        decrypt_cbc_full, decrypt_cbc_slice, derive_part_iv, fix_end_chunk_length,
        fix_start_chunk_length, random_bytes, sha256_hex, unwrap_key, wrap_key,
        StreamingCbcDecryptor, StreamingCbcEncryptor,
    },
    db::AppState,
    error::AppError,
    models::{
        DeletedTombstoneDoc, FileDoc, FileMetadata, FolderDoc, TelegramPart, ThumbnailDoc,
    },
    storage::{
        BoxByteStream, DeleteChunksReport, StorageActions, TelegramCredentials, UndeletablePart,
    },
};

pub struct ReceiverByteStream {
    pub rx: mpsc::Receiver<Result<Bytes, AppError>>,
}

impl Stream for ReceiverByteStream {
    type Item = Result<Bytes, AppError>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.rx.poll_recv(cx)
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct DeleteFileReport {
    #[serde(rename = "fileId")]
    pub file_id: String,
    pub filename: String,
    #[serde(rename = "cryptoShredded")]
    pub crypto_shredded: bool,
    #[serde(rename = "tombstonesCreated")]
    pub tombstones_created: usize,
    pub telegram: DeleteChunksReport,
}

pub enum DownloadPayload {
    Buffered(Bytes),
    Stream(BoxByteStream),
}

pub fn unwrap_file_dek_for_owner(
    file: &FileDoc,
    user_key: &[u8; 32],
) -> Result<[u8; 32], AppError> {
    unwrap_key(
        user_key,
        &file.metadata.wrapped_dek.bytes,
        &file.metadata.wrapped_dek_nonce.bytes,
    )
}

pub fn is_image_filename(filename: &str) -> bool {
    let ext = filename
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif")
}

pub fn is_video_filename(filename: &str) -> bool {
    let ext = filename
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(ext.as_str(), "mp4" | "webm" | "mov" | "mkv" | "m4v")
}

pub async fn resolve_parent_list(
    state: &AppState,
    user_id: &str,
    parent: &str,
) -> Result<(String, Vec<String>), AppError> {
    if parent == "/" || parent.is_empty() {
        return Ok(("/".to_string(), vec!["/".to_string()]));
    }
    let oid = ObjectId::parse_str(parent)?;
    let folder = state
        .folders()
        .find_one(doc! { "_id": oid, "owner": user_id, "trashed": { "$ne": true } })
        .await?
        .ok_or_else(|| AppError::NotFound("Parent Folder Not Found".to_string()))?;

    let mut list = folder.parent_list.clone();
    list.push(folder.id.to_hex());
    Ok((folder.id.to_hex(), list))
}

pub async fn record_tombstones(
    state: &AppState,
    owner: &str,
    file_id_ref: &str,
    chat_id: &str,
    undeletable: &[UndeletablePart],
) -> Result<usize, AppError> {
    if undeletable.is_empty() {
        return Ok(0);
    }

    let now = DateTime::now();
    let mut docs = Vec::with_capacity(undeletable.len());
    for part in undeletable {
        let sent_dt = chrono::DateTime::parse_from_rfc3339(&part.sent_at)
            .map(|dt| DateTime::from_chrono(dt.with_timezone(&chrono::Utc)))
            .unwrap_or(now);

        docs.push(DeletedTombstoneDoc {
            id: ObjectId::new(),
            owner: owner.to_string(),
            file_id_ref: file_id_ref.to_string(),
            chat_id: chat_id.to_string(),
            message_id: part.message_id,
            file_id: part.file_id.clone(),
            sent_at: sent_dt,
            reason: part.reason.clone(),
            attempts: 1,
            last_attempt_at: now,
            created_at: now,
        });
    }
    let count = docs.len();
    state.tombstones().insert_many(docs).await?;
    Ok(count)
}

pub async fn upload_stream_to_telegram(
    state: &AppState,
    user_id: &str,
    user_key: &[u8; 32],
    filename: String,
    parent: String,
    declared_mime: Option<String>,
    mut plaintext_stream: BoxByteStream,
) -> Result<FileDoc, AppError> {
    if filename.is_empty() || filename.len() >= 256 {
        return Err(AppError::BadRequest(
            "Filename must be between 1 and 255 characters".to_string(),
        ));
    }

    let creds = state
        .resolve_telegram_creds(Some(user_id), Some(user_key))
        .await?;
    let (resolved_parent, parent_list_vec) = resolve_parent_list(state, user_id, &parent).await?;
    let parent_list_str = parent_list_vec.join(",");

    let file_dek = random_bytes::<32>();
    let iv_bytes = random_bytes::<16>();
    let (wrapped_dek, wrapped_dek_nonce) = wrap_key(user_key, &file_dek)?;
    let (vault_wrapped_dek, vault_wrapped_dek_nonce) =
        crate::services::vault_sync::wrap_dek_for_vault(&creds, &file_dek)?;

    let should_try_image_thumb = is_image_filename(&filename);
    let is_video = is_video_filename(&filename);
    let mime_type = declared_mime.or_else(|| {
        mime_guess::from_path(&filename)
            .first()
            .map(|m| m.essence_str().to_string())
    });

    let (tx, rx) = mpsc::channel::<Result<Bytes, AppError>>(4);
    let file_label = uuid::Uuid::new_v4().to_string();

    let storage = state.storage.clone();
    let creds_for_upload = creds.clone();
    let label_for_upload = file_label.clone();

    let upload_handle = tokio::spawn(async move {
        let stream: BoxByteStream = Box::pin(ReceiverByteStream { rx });
        storage
            .upload_ciphertext_stream(&creds_for_upload, &label_for_upload, stream)
            .await
    });

    let mut plain_hasher = Sha256::new();
    let mut plain_size: u64 = 0;
    let mut encryptor = StreamingCbcEncryptor::new(file_dek, iv_bytes);
    let mut thumb_source_buf: Option<Vec<u8>> = if should_try_image_thumb {
        Some(Vec::new())
    } else {
        None
    };
    let mut index_source_buf: Vec<u8> = Vec::new();

    use futures_util::StreamExt;
    let mut stream_err: Option<AppError> = None;

    while let Some(chunk_res) = plaintext_stream.next().await {
        match chunk_res {
            Ok(chunk) => {
                plain_hasher.update(&chunk);
                plain_size += chunk.len() as u64;

                if let Some(buf) = thumb_source_buf.as_mut() {
                    if buf.len() + chunk.len() <= 15 * 1024 * 1024 {
                        buf.extend_from_slice(&chunk);
                    } else {
                        thumb_source_buf = None;
                    }
                }
                if index_source_buf.len() < 512 * 1024 {
                    let take = (512 * 1024 - index_source_buf.len()).min(chunk.len());
                    index_source_buf.extend_from_slice(&chunk[..take]);
                }

                match encryptor.update(&chunk) {
                    Ok(ct) if !ct.is_empty() => {
                        if tx.send(Ok(Bytes::from(ct))).await.is_err() {
                            stream_err = Some(AppError::TelegramUpstream(
                                "Telegram upload channel closed prematurely".to_string(),
                            ));
                            break;
                        }
                    }
                    Ok(_) => {}
                    Err(e) => {
                        stream_err = Some(e);
                        break;
                    }
                }
            }
            Err(e) => {
                stream_err = Some(e);
                break;
            }
        }
    }

    if let Some(err) = stream_err {
        let _ = tx.send(Err(AppError::BadRequest(err.to_string()))).await;
        drop(tx);
        let _ = upload_handle.await;
        return Err(err);
    }

    let final_ct = encryptor.finalize()?;
    if !final_ct.is_empty() {
        let _ = tx.send(Ok(Bytes::from(final_ct))).await;
    }
    drop(tx);

    let stored = upload_handle
        .await
        .map_err(|e| AppError::Internal(format!("Upload task join error: {e}")))??;

    let sha256_digest = hex::encode(plain_hasher.finalize());
    let file_id = ObjectId::new();

    let mut file_doc = FileDoc {
        id: file_id,
        length: stored.total_ciphertext_bytes,
        upload_date: DateTime::now(),
        filename: filename.clone(),
        metadata: FileMetadata {
            owner: user_id.to_string(),
            parent: resolved_parent,
            parent_list: parent_list_str,
            has_thumbnail: false,
            is_video,
            thumbnail_id: None,
            size: plain_size,
            iv: Binary {
                subtype: bson::spec::BinarySubtype::Generic,
                bytes: iv_bytes.to_vec(),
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
            trashed: None,
            starred: false,
            locked: false,
            description: None,
            shortcut_target_id: None,
            shared_with: Vec::new(),
            last_opened_at: Some(DateTime::now()),
            mime_type,
            sha256: sha256_digest,
            telegram_chat_id: stored.chat_id.clone(),
            telegram_parts: stored.parts.clone(),
            processing_file: None,
            vault_wrapped_dek: Some(vault_wrapped_dek),
            vault_wrapped_dek_nonce: Some(vault_wrapped_dek_nonce),
            sync_id: Some(file_id.to_hex()),
            part_encryption: None,
            compression: None,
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

    // Condition 4: Atomic failure handling — if MongoDB insert fails after Telegram upload, delete Telegram parts immediately.
    if let Err(db_err) = state.files().insert_one(&file_doc).await {
        tracing::error!(error = %db_err, "MongoDB insert failed after Telegram upload; rolling back Telegram messages");
        let cleanup_report = state.storage.remove_chunks(&creds, &stored.parts).await;
        if !cleanup_report.undeletable_parts.is_empty() {
            let _ = record_tombstones(
                state,
                user_id,
                &file_id.to_hex(),
                &creds.chat_id,
                &cleanup_report.undeletable_parts,
            )
            .await;
        }
        return Err(AppError::Internal(format!(
            "Failed saving file metadata after Telegram upload (Telegram rollback attempted): {db_err}"
        )));
    }

    let fid_str = file_doc.id.to_hex();
    if !index_source_buf.is_empty() {
        upsert_file_content_index(
            state,
            &fid_str,
            user_id,
            &file_doc.filename,
            file_doc.metadata.mime_type.as_deref(),
            &index_source_buf,
        )
        .await;
    }
    state.invalidate_storage_cache(user_id).await;

    // Best-effort encrypted thumbnail upload to Telegram
    if let Some(raw_img) = thumb_source_buf {
        if let Ok(Some(thumb_doc)) =
            create_and_upload_thumbnail(state, &creds, user_id, user_key, &filename, &raw_img).await
        {
            let thumb_id_str = thumb_doc.id.to_hex();
            if state
                .files()
                .update_one(
                    doc! { "_id": file_doc.id, "metadata.owner": user_id },
                    doc! {
                        "$set": {
                            "metadata.hasThumbnail": true,
                            "metadata.thumbnailID": &thumb_id_str,
                        }
                    },
                )
                .await
                .is_ok()
            {
                file_doc.metadata.has_thumbnail = true;
                file_doc.metadata.thumbnail_id = Some(thumb_id_str);
            }
        }
    }

    crate::services::vault_sync::trigger_manifest_publish_bg(state, user_id, user_key);
    Ok(file_doc)
}

async fn create_and_upload_thumbnail(
    state: &AppState,
    creds: &TelegramCredentials,
    user_id: &str,
    user_key: &[u8; 32],
    filename: &str,
    raw_img: &[u8],
) -> Result<Option<ThumbnailDoc>, AppError> {
    let raw_owned = raw_img.to_vec();
    let resized_res = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let img = image::load_from_memory(&raw_owned).map_err(|e| e.to_string())?;
        let thumb = img.thumbnail(300, 300);
        let mut out = Cursor::new(Vec::new());
        thumb
            .write_to(&mut out, ImageFormat::Jpeg)
            .map_err(|e| e.to_string())?;
        Ok(out.into_inner())
    })
    .await
    .map_err(|e| AppError::Internal(format!("Thumbnail join error: {e}")))?;

    let thumb_plain = match resized_res {
        Ok(bytes) => bytes,
        Err(_) => return Ok(None),
    };

    let thumb_dek = random_bytes::<32>();
    let thumb_iv = random_bytes::<16>();
    let (wrapped_dek, wrapped_dek_nonce) = wrap_key(user_key, &thumb_dek)?;
    let thumb_ct = crate::crypto::encrypt_cbc_full(&thumb_dek, &thumb_iv, &thumb_plain)?;
    let stored = state
        .storage
        .upload_ciphertext_bytes(
            creds,
            &format!("thumb-{}", uuid::Uuid::new_v4()),
            Bytes::from(thumb_ct),
        )
        .await?;

    let part = stored
        .parts
        .into_iter()
        .next()
        .ok_or_else(|| AppError::Internal("Thumbnail upload produced no parts".to_string()))?;

    let doc = ThumbnailDoc {
        id: ObjectId::new(),
        name: filename.to_string(),
        owner: user_id.to_string(),
        iv: Binary {
            subtype: bson::spec::BinarySubtype::Generic,
            bytes: thumb_iv.to_vec(),
        },
        wrapped_dek: Binary {
            subtype: bson::spec::BinarySubtype::Generic,
            bytes: wrapped_dek,
        },
        wrapped_dek_nonce: Binary {
            subtype: bson::spec::BinarySubtype::Generic,
            bytes: wrapped_dek_nonce.to_vec(),
        },
        telegram_chat_id: stored.chat_id.clone(),
        telegram_message_id: part.message_id,
        telegram_file_id: part.file_id.clone(),
        telegram_file_unique_id: part.file_unique_id.clone(),
        cipher_sha256: part.cipher_sha256.clone(),
        sent_at: part.sent_at,
        created_at: DateTime::now(),
    };

    if let Err(err) = state.thumbnails().insert_one(&doc).await {
        let rep = state.storage.remove_chunks(creds, &[part]).await;
        if !rep.undeletable_parts.is_empty() {
            let _ = record_tombstones(
                state,
                user_id,
                &doc.id.to_hex(),
                &creds.chat_id,
                &rep.undeletable_parts,
            )
            .await;
        }
        return Err(err.into());
    }

    Ok(Some(doc))
}

pub async fn download_decrypted_with_creds(
    state: &AppState,
    file: &FileDoc,
    file_dek: [u8; 32],
    mut creds: TelegramCredentials,
) -> Result<DownloadPayload, AppError> {
    creds.chat_id = file.metadata.telegram_chat_id.clone();

    let iv: [u8; 16] = file
        .metadata
        .iv
        .bytes
        .clone()
        .try_into()
        .map_err(|_| AppError::IntegrityMismatch("Invalid stored file IV".to_string()))?;

    let mut parts = file.metadata.telegram_parts.clone();
    parts.sort_by_key(|p| p.index);

    if parts.is_empty() {
        return Err(AppError::NotFound(
            "File has no Telegram storage parts".to_string(),
        ));
    }

    let is_per_part_cbc = file.metadata.part_encryption.as_deref() == Some("per-part-cbc");

    // Single-part (<=19 MB): verify BOTH cipher_sha256 and plaintext sha256 BEFORE emitting any byte.
    if parts.len() == 1 {
        let ct = state.storage.download_part_verified(&creds, &parts[0]).await?;
        let part_iv = if is_per_part_cbc {
            derive_part_iv(&iv, parts[0].index)
        } else {
            iv
        };
        let decrypted = decrypt_cbc_full(&file_dek, &part_iv, &ct)?;
        let plain = if file.metadata.compression.as_deref() == Some("deflate") {
            use std::io::Read;
            const MAX_INFLATE_BYTES: u64 = 128 * 1024 * 1024;
            let expected_cap = file.metadata.size.min(MAX_INFLATE_BYTES);
            let mut decoder =
                flate2::read::DeflateDecoder::new(&decrypted[..]).take(expected_cap.saturating_add(1));
            let mut out = Vec::with_capacity((expected_cap as usize).min(4 * 1024 * 1024));
            decoder.read_to_end(&mut out).map_err(|e| {
                AppError::IntegrityMismatch(format!("Decompression error: {e}"))
            })?;
            if (out.len() as u64) > expected_cap {
                return Err(AppError::IntegrityMismatch(
                    "Decompressed payload exceeded declared file size".to_string(),
                ));
            }
            out
        } else {
            decrypted
        };
        let actual_plain_sha = sha256_hex(&plain);
        if actual_plain_sha != file.metadata.sha256 {
            return Err(AppError::IntegrityMismatch(format!(
                "Plaintext SHA-256 mismatch (expected {}, got {})",
                file.metadata.sha256, actual_plain_sha
            )));
        }
        return Ok(DownloadPayload::Buffered(Bytes::from(plain)));
    }

    // Multi-part: download up to 4 parts concurrently (strictly ordered via FuturesOrdered),
    // verifying every part's cipher_sha256 BEFORE decrypting and full plaintext SHA-256 at EOF.
    let expected_sha = file.metadata.sha256.clone();
    let total_parts = parts.len();
    let storage = state.storage.clone();
    let (tx, rx) = mpsc::channel::<Result<Bytes, AppError>>(8);

    tokio::spawn(async move {
        use futures_util::{stream::FuturesOrdered, StreamExt};
        let mut decryptor = StreamingCbcDecryptor::new(file_dek, iv);
        let mut plain_hasher = Sha256::new();
        let mut in_flight = FuturesOrdered::new();
        let mut next_idx = 0usize;
        let mut done_idx = 0usize;
        let max_prefetch: usize = std::env::var("TELEGRAM_DOWNLOAD_PREFETCH")
            .ok()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .map(|v| v.clamp(1, 24))
            .unwrap_or_else(|| if creds.is_local_bot_api() { 16 } else { 8 });

        while next_idx < parts.len() && in_flight.len() < max_prefetch {
            let st = storage.clone();
            let cr = creds.clone();
            let pt = parts[next_idx].clone();
            in_flight.push_back(tokio::spawn(async move {
                let bytes = st.download_part_verified(&cr, &pt).await?;
                Ok::<(u32, Bytes), AppError>((pt.index, bytes))
            }));
            next_idx += 1;
        }

        while let Some(joined) = in_flight.next().await {
            while next_idx < parts.len() && in_flight.len() < max_prefetch {
                let st = storage.clone();
                let cr = creds.clone();
                let pt = parts[next_idx].clone();
                in_flight.push_back(tokio::spawn(async move {
                    let bytes = st.download_part_verified(&cr, &pt).await?;
                    Ok::<(u32, Bytes), AppError>((pt.index, bytes))
                }));
                next_idx += 1;
            }

            let (part_index, ct) = match joined {
                Ok(Ok(b)) => b,
                Ok(Err(e)) => {
                    let _ = tx.send(Err(e)).await;
                    return;
                }
                Err(e) => {
                    let _ = tx
                        .send(Err(AppError::Internal(format!("Download task join error: {e}"))))
                        .await;
                    return;
                }
            };

            let is_eof = done_idx + 1 == total_parts;
            done_idx += 1;

            let plain_chunk = if is_per_part_cbc {
                let part_iv = derive_part_iv(&iv, part_index);
                match decrypt_cbc_slice(&file_dek, &part_iv, &ct, is_eof) {
                    Ok(p) => p,
                    Err(e) => {
                        let _ = tx.send(Err(e)).await;
                        return;
                    }
                }
            } else {
                match decryptor.update(&ct) {
                    Ok(p) => p,
                    Err(e) => {
                        let _ = tx.send(Err(e)).await;
                        return;
                    }
                }
            };

            if !plain_chunk.is_empty() {
                plain_hasher.update(&plain_chunk);
                if tx.send(Ok(Bytes::from(plain_chunk))).await.is_err() {
                    return;
                }
            }
        }

        let final_plain = if is_per_part_cbc {
            Vec::new()
        } else {
            match decryptor.finalize() {
                Ok(p) => p,
                Err(e) => {
                    let _ = tx.send(Err(e)).await;
                    return;
                }
            }
        };
        if !final_plain.is_empty() {
            plain_hasher.update(&final_plain);
        }

        let actual_sha = hex::encode(plain_hasher.finalize());
        if actual_sha != expected_sha {
            let _ = tx
                .send(Err(AppError::IntegrityMismatch(format!(
                    "Plaintext SHA-256 mismatch at EOF (expected {expected_sha}, got {actual_sha})"
                ))))
                .await;
            return;
        }

        if !final_plain.is_empty() {
            let _ = tx.send(Ok(Bytes::from(final_plain))).await;
        }
    });

    Ok(DownloadPayload::Stream(Box::pin(ReceiverByteStream { rx })))
}

pub async fn download_decrypted(
    state: &AppState,
    user_id: &str,
    user_key: &[u8; 32],
    file: &FileDoc,
    file_dek: [u8; 32],
) -> Result<DownloadPayload, AppError> {
    let creds = state
        .resolve_telegram_creds(Some(user_id), Some(user_key))
        .await?;
    download_decrypted_with_creds(state, file, file_dek, creds).await
}

pub async fn download_decrypted_buffered_for_zip(
    state: &AppState,
    user_id: &str,
    user_key: &[u8; 32],
    file: &FileDoc,
    file_dek: [u8; 32],
) -> Result<Vec<u8>, AppError> {
    match download_decrypted(state, user_id, user_key, file, file_dek).await? {
        DownloadPayload::Buffered(b) => Ok(b.to_vec()),
        DownloadPayload::Stream(mut stream) => {
            use futures_util::StreamExt;
            let cap = (file.metadata.size as usize).min(16 * 1024 * 1024);
            let mut buf = Vec::with_capacity(cap);
            while let Some(chunk) = stream.next().await {
                let c = chunk?;
                if buf.len().saturating_add(c.len()) > 256 * 1024 * 1024 {
                    return Err(AppError::BadRequest(
                        "File is too large for ZIP archive export (max 256 MB)".to_string(),
                    ));
                }
                buf.extend_from_slice(&c);
            }
            Ok(buf)
        }
    }
}

pub async fn download_range_decrypted(
    state: &AppState,
    user_id: &str,
    user_key: &[u8; 32],
    file: &FileDoc,
    file_dek: [u8; 32],
    start: u64,
    end: u64,
) -> Result<Vec<u8>, AppError> {
    let mut creds = state
        .resolve_telegram_creds(Some(user_id), Some(user_key))
        .await?;
    creds.chat_id = file.metadata.telegram_chat_id.clone();

    let file_size = file.metadata.size;
    if start >= file_size || start > end {
        return Err(AppError::RangeNotSatisfiable(
            "Requested byte range is outside file bounds".to_string(),
        ));
    }
    let clamped_end = end.min(file_size - 1);
    if file.metadata.compression.as_deref() == Some("deflate") {
        let plain = match download_decrypted_with_creds(state, file, file_dek, creds).await? {
            DownloadPayload::Buffered(b) => b.to_vec(),
            DownloadPayload::Stream(mut stream) => {
                use futures_util::StreamExt;
                let mut acc = Vec::with_capacity((file.metadata.size as usize).min(8 * 1024 * 1024));
                while let Some(c) = stream.next().await {
                    let chunk = c?;
                    if acc.len().saturating_add(chunk.len()) > 128 * 1024 * 1024 {
                        return Err(AppError::IntegrityMismatch(
                            "Decompressed range exceeded limit".to_string(),
                        ));
                    }
                    acc.extend_from_slice(&chunk);
                }
                acc
            }
        };
        let s = (start as usize).min(plain.len());
        let e = (clamped_end as usize).saturating_add(1).min(plain.len());
        return Ok(plain[s..e].to_vec());
    }
    let wanted_len = (clamped_end - start + 1) as usize;
    if file.length == 0 {
        return Err(AppError::IntegrityMismatch(
            "Empty ciphertext on non-empty file".to_string(),
        ));
    }

    let fixed_start = fix_start_chunk_length(start);
    let fixed_end = fix_end_chunk_length(clamped_end, file.length).saturating_sub(1);
    let file_iv: [u8; 16] = file
        .metadata
        .iv
        .bytes
        .clone()
        .try_into()
        .map_err(|_| AppError::IntegrityMismatch("Invalid stored file IV".to_string()))?;

    let plain: Vec<u8> = if file.metadata.part_encryption.as_deref() == Some("per-part-cbc") {
        let mut parts = file.metadata.telegram_parts.clone();
        parts.sort_by_key(|p| p.index);
        let mut out = Vec::new();
        for (i, part) in parts.iter().enumerate() {
            if part.end_offset < fixed_start || part.start_offset > fixed_end {
                continue;
            }
            let slice_start = fixed_start.max(part.start_offset);
            let slice_end = fixed_end.min(part.end_offset);
            let iv = if slice_start == part.start_offset {
                derive_part_iv(&file_iv, part.index)
            } else {
                state
                    .storage
                    .get_prev_iv(&creds, &parts, slice_start - 16)
                    .await?
            };
            let ct = state
                .storage
                .download_range_bytes(&creds, &parts, slice_start, slice_end)
                .await?;
            let is_part_eof = i + 1 == parts.len() && slice_end >= part.end_offset;
            let decoded = decrypt_cbc_slice(&file_dek, &iv, &ct, is_part_eof)?;
            out.extend_from_slice(&decoded);
        }
        out
    } else {
        let iv: [u8; 16] = if fixed_start == 0 {
            file_iv
        } else {
            state
                .storage
                .get_prev_iv(&creds, &file.metadata.telegram_parts, fixed_start - 16)
                .await?
        };
        let ct = state
            .storage
            .download_range_bytes(&creds, &file.metadata.telegram_parts, fixed_start, fixed_end)
            .await?;
        let is_eof = fixed_end + 1 >= file.length;
        decrypt_cbc_slice(&file_dek, &iv, &ct, is_eof)?
    };
    let skip = (start - fixed_start) as usize;
    if skip >= plain.len() {
        return Err(AppError::IntegrityMismatch(
            "Decrypted range shorter than expected offset".to_string(),
        ));
    }
    let available = plain.len() - skip;
    let take = wanted_len.min(available);
    Ok(plain[skip..skip + take].to_vec())
}

pub async fn download_thumbnail_decrypted(
    state: &AppState,
    user_id: &str,
    user_key: &[u8; 32],
    thumbnail_id: &str,
) -> Result<Vec<u8>, AppError> {
    let oid = ObjectId::parse_str(thumbnail_id)?;
    let thumb = state
        .thumbnails()
        .find_one(doc! { "_id": oid, "owner": user_id })
        .await?
        .ok_or_else(|| AppError::NotFound("Thumbnail Not Found".to_string()))?;

    let mut creds = state
        .resolve_telegram_creds(Some(user_id), Some(user_key))
        .await?;
    creds.chat_id = thumb.telegram_chat_id.clone();

    let part = TelegramPart {
        index: 0,
        message_id: thumb.telegram_message_id,
        file_id: thumb.telegram_file_id.clone(),
        file_unique_id: thumb.telegram_file_unique_id.clone(),
        size: 0,
        start_offset: 0,
        end_offset: 0,
        cipher_sha256: thumb.cipher_sha256.clone(),
        sent_at: thumb.sent_at,
        pack_offset: None,
        pack_length: None,
    };

    let ct = state.storage.download_part_verified(&creds, &part).await?;
    let thumb_dek = unwrap_key(
        user_key,
        &thumb.wrapped_dek.bytes,
        &thumb.wrapped_dek_nonce.bytes,
    )?;
    let iv: [u8; 16] = thumb
        .iv
        .bytes
        .try_into()
        .map_err(|_| AppError::IntegrityMismatch("Invalid thumbnail IV".to_string()))?;

    decrypt_cbc_full(&thumb_dek, &iv, &ct)
}

pub async fn delete_file_permanently_with_creds(
    state: &AppState,
    user_id: &str,
    file: &FileDoc,
    mut creds: TelegramCredentials,
) -> Result<DeleteFileReport, AppError> {
    creds.chat_id = file.metadata.telegram_chat_id.clone();

    let mut file_report = DeleteChunksReport {
        attempted_parts: 0,
        deleted_parts: 0,
        deleted_from_telegram: true,
        undeletable_parts: vec![],
    };
    let mut total_tombstones = 0usize;

    let file_id_hex = file.id.to_hex();

    // 1. Crypto-shred this file's DEK, IV, and share-link key material before deleting metadata doc
    let zero_32 = Binary {
        subtype: bson::spec::BinarySubtype::Generic,
        bytes: vec![0u8; 32],
    };
    let zero_16 = Binary {
        subtype: bson::spec::BinarySubtype::Generic,
        bytes: vec![0u8; 16],
    };
    state
        .files()
        .update_one(
            doc! { "_id": file.id, "metadata.owner": user_id },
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
        .delete_one(doc! { "_id": file.id, "metadata.owner": user_id })
        .await?;

    // Collect parts from versions being deleted alongside the main file's parts
    use futures_util::TryStreamExt;
    let version_docs: Vec<crate::models::FileVersionDoc> = state
        .versions()
        .find(doc! { "fileId": &file_id_hex, "owner": user_id })
        .await?
        .try_collect()
        .await?;
    let mut candidate_parts = file.metadata.telegram_parts.clone();
    for v in &version_docs {
        candidate_parts.extend(v.telegram_parts.iter().cloned());
    }

    let _ = state
        .versions()
        .delete_many(doc! { "fileId": &file_id_hex, "owner": user_id })
        .await;
    let _ = state
        .comments()
        .delete_many(doc! { "fileId": &file_id_hex })
        .await;
    let _ = state
        .form_responses()
        .delete_many(doc! { "fileId": &file_id_hex })
        .await;
    let _ = state
        .activities()
        .delete_many(doc! { "itemId": &file_id_hex })
        .await;

    // 2. Reference-counted Telegram thumbnail deletion (only if no remaining FileDoc references it)
    if let Some(thumb_id_str) = &file.metadata.thumbnail_id {
        let thumb_refs = state
            .files()
            .count_documents(doc! { "metadata.thumbnailID": thumb_id_str })
            .await?;
        if thumb_refs == 0 {
            if let Ok(thumb_oid) = ObjectId::parse_str(thumb_id_str) {
                if let Ok(Some(thumb)) = state
                    .thumbnails()
                    .find_one(doc! { "_id": thumb_oid, "owner": user_id })
                    .await
                {
                    let mut thumb_creds = creds.clone();
                    thumb_creds.chat_id = thumb.telegram_chat_id.clone();
                    let thumb_part = TelegramPart {
                        index: 0,
                        message_id: thumb.telegram_message_id,
                        file_id: thumb.telegram_file_id.clone(),
                        file_unique_id: thumb.telegram_file_unique_id.clone(),
                        size: 0,
                        start_offset: 0,
                        end_offset: 0,
                        cipher_sha256: thumb.cipher_sha256.clone(),
                        sent_at: thumb.sent_at,
                        pack_offset: None,
                        pack_length: None,
                    };
                    let thumb_rep = state.storage.remove_chunks(&thumb_creds, &[thumb_part]).await;
                    file_report.attempted_parts += thumb_rep.attempted_parts;
                    file_report.deleted_parts += thumb_rep.deleted_parts;
                    if !thumb_rep.undeletable_parts.is_empty() {
                        file_report.deleted_from_telegram = false;
                        total_tombstones += record_tombstones(
                            state,
                            user_id,
                            &thumb.id.to_hex(),
                            &thumb_creds.chat_id,
                            &thumb_rep.undeletable_parts,
                        )
                        .await?;
                        file_report.undeletable_parts.extend(thumb_rep.undeletable_parts);
                    }

                    let zero_bin = Binary {
                        subtype: bson::spec::BinarySubtype::Generic,
                        bytes: vec![0u8; 32],
                    };
                    let _ = state
                        .thumbnails()
                        .update_one(
                            doc! { "_id": thumb.id, "owner": user_id },
                            doc! { "$set": { "wrappedDek": &zero_bin, "IV": &zero_bin } },
                        )
                        .await;
                    let _ = state
                        .thumbnails()
                        .delete_one(doc! { "_id": thumb.id, "owner": user_id })
                        .await;
                }
            }
        }
    }

    // 3. Delete underlying Telegram messages only when zero remaining FileDocs OR FileVersionDocs reference those fileIds
    // (preserves shared packed bundles, active versions, and SHA-256 deduplicated copies cleanly).
    if !candidate_parts.is_empty() {
        let mut seen_fids = std::collections::HashSet::new();
        let mut unreferenced = Vec::new();
        for p in &candidate_parts {
            if seen_fids.insert(p.file_id.clone()) {
                let remaining_files = state
                    .files()
                    .count_documents(doc! { "metadata.telegramParts.fileId": &p.file_id })
                    .await?;
                let remaining_versions = if remaining_files == 0 {
                    state
                        .versions()
                        .count_documents(doc! { "telegramParts.fileId": &p.file_id })
                        .await?
                } else {
                    1
                };
                if remaining_files == 0 && remaining_versions == 0 {
                    unreferenced.push(p.clone());
                }
            }
        }
        if !unreferenced.is_empty() {
            let parts_rep = state.storage.remove_chunks(&creds, &unreferenced).await;
            file_report.attempted_parts += parts_rep.attempted_parts;
            file_report.deleted_parts += parts_rep.deleted_parts;
            if !parts_rep.undeletable_parts.is_empty() {
                file_report.deleted_from_telegram = false;
                total_tombstones += record_tombstones(
                    state,
                    user_id,
                    &file_id_hex,
                    &creds.chat_id,
                    &parts_rep.undeletable_parts,
                )
                .await?;
                file_report.undeletable_parts.extend(parts_rep.undeletable_parts);
            }
        }
    }

    Ok(DeleteFileReport {
        file_id: file_id_hex,
        filename: file.filename.clone(),
        crypto_shredded: true,
        tombstones_created: total_tombstones,
        telegram: file_report,
    })
}

pub async fn delete_file_permanently(
    state: &AppState,
    user_id: &str,
    file: &FileDoc,
) -> Result<DeleteFileReport, AppError> {
    let creds = state.require_telegram_creds()?;
    delete_file_permanently_with_creds(state, user_id, file, creds).await
}

pub async fn stream_zip_archive(
    state: AppState,
    user_id: String,
    user_key: [u8; 32],
    folder_ids: Vec<String>,
    file_ids: Vec<String>,
) -> Result<crate::storage::BoxByteStream, AppError> {
    const MAX_ZIP_FILES: usize = 5_000;
    const MAX_ZIP_TOTAL_BYTES: u64 = 4 * 1024 * 1024 * 1024; // 4 GB streamed cap

    let mut unique_file_ids = Vec::new();
    let mut seen_fids = std::collections::HashSet::new();
    for fid in file_ids {
        if seen_fids.insert(fid.clone()) {
            unique_file_ids.push(fid);
        }
    }
    let mut unique_folder_ids = Vec::new();
    let mut seen_folds = std::collections::HashSet::new();
    for folder_id in folder_ids {
        if seen_folds.insert(folder_id.clone()) {
            unique_folder_ids.push(folder_id);
        }
    }

    // Collect candidate files & validate limits before starting stream
    let mut entries: Vec<(String, FileDoc)> = Vec::new();
    let mut added_file_ids = std::collections::HashSet::<ObjectId>::new();
    let mut total_plain_bytes: u64 = 0;

    for fid in &unique_file_ids {
        let oid = ObjectId::parse_str(fid)?;
        if !added_file_ids.insert(oid) {
            continue;
        }
        let file = state
            .files()
            .find_one(doc! {
                "_id": oid,
                "metadata.owner": &user_id,
                "metadata.trashed": { "$ne": true },
                "metadata.spam": { "$ne": true },
            })
            .await?
            .ok_or_else(|| AppError::NotFound("File Info Not Found Error".to_string()))?;

        total_plain_bytes = total_plain_bytes.saturating_add(file.metadata.size);
        if added_file_ids.len() > MAX_ZIP_FILES || total_plain_bytes > MAX_ZIP_TOTAL_BYTES {
            return Err(AppError::BadRequest(
                "ZIP archive selection exceeds limit (max 5,000 files or 4 GB)".to_string(),
            ));
        }
        entries.push((sanitize_zip_segment(&file.filename), file));
    }

    for folder_id in &unique_folder_ids {
        let foid = ObjectId::parse_str(folder_id)?;
        let folder: FolderDoc = state
            .folders()
            .find_one(doc! { "_id": foid, "owner": &user_id, "trashed": { "$ne": true } })
            .await?
            .ok_or_else(|| AppError::NotFound("Folder Info Not Found Error".to_string()))?;

        let mut parent_chain = folder.parent_list.clone();
        parent_chain.push(folder.id.to_hex());
        let parent_prefix = parent_chain.join(",");
        let anchored_rx = format!("^{}(,|$)", regex_escape_prefix(&parent_prefix));

        let mut cursor_files = state
            .files()
            .find(doc! {
                "metadata.owner": &user_id,
                "metadata.trashed": { "$ne": true },
                "metadata.spam": { "$ne": true },
                "metadata.parentList": { "$regex": anchored_rx }
            })
            .await?;

        use futures_util::TryStreamExt;
        while let Some(file) = cursor_files.try_next().await? {
            if !added_file_ids.insert(file.id) {
                continue;
            }
            total_plain_bytes = total_plain_bytes.saturating_add(file.metadata.size);
            if added_file_ids.len() > MAX_ZIP_FILES || total_plain_bytes > MAX_ZIP_TOTAL_BYTES {
                return Err(AppError::BadRequest(
                    "ZIP archive selection exceeds limit (max 5,000 files or 4 GB)".to_string(),
                ));
            }
            let path = format!(
                "{}/{}",
                sanitize_zip_segment(&folder.name),
                sanitize_zip_segment(&file.filename)
            );
            entries.push((path, file));
        }
    }

    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Bytes, AppError>>(16);
    tokio::spawn(async move {
        let tmp_path = std::env::temp_dir().join(format!("tdrive-zip-{}.zip", uuid::Uuid::new_v4()));
        let tmp_file = match std::fs::File::create(&tmp_path) {
            Ok(f) => f,
            Err(e) => {
                let _ = tx.send(Err(AppError::Internal(format!("Zip temp file error: {e}")))).await;
                return;
            }
        };
        let mut zip_writer = zip::ZipWriter::new(std::io::BufWriter::new(tmp_file));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .large_file(true);
        let mut used_names = std::collections::HashMap::<String, usize>::new();

        for (raw_path, file) in entries {
            let clean_name = unique_zip_entry(&mut used_names, &raw_path);
            let Ok(dek) = unwrap_file_dek_for_owner(&file, &user_key) else {
                continue;
            };
            let Ok(creds) = state.resolve_telegram_creds(Some(&user_id), Some(&user_key)).await else {
                continue;
            };
            let Ok(payload) = download_decrypted_with_creds(&state, &file, dek, creds).await else {
                continue;
            };

            if let Err(e) = zip_writer.start_file(&clean_name, options) {
                let _ = std::fs::remove_file(&tmp_path);
                let _ = tx.send(Err(AppError::Internal(format!("Zip start error: {e}")))).await;
                return;
            }
            match payload {
                DownloadPayload::Buffered(bytes) => {
                    if let Err(e) = zip_writer.write_all(&bytes) {
                        let _ = std::fs::remove_file(&tmp_path);
                        let _ = tx.send(Err(AppError::Internal(format!("Zip write error: {e}")))).await;
                        return;
                    }
                }
                DownloadPayload::Stream(mut st) => {
                    use futures_util::StreamExt;
                    while let Some(chunk_res) = st.next().await {
                        match chunk_res {
                            Ok(chunk) => {
                                if let Err(e) = zip_writer.write_all(&chunk) {
                                    let _ = std::fs::remove_file(&tmp_path);
                                    let _ = tx.send(Err(AppError::Internal(format!("Zip write error: {e}")))).await;
                                    return;
                                }
                            }
                            Err(e) => {
                                let _ = std::fs::remove_file(&tmp_path);
                                let _ = tx.send(Err(e)).await;
                                return;
                            }
                        }
                    }
                }
            }
        }

        let fin_res = (|| -> std::io::Result<()> {
            let mut bw = zip_writer.finish()?;
            bw.flush()?;
            Ok(())
        })();
        if let Err(e) = fin_res {
            let _ = std::fs::remove_file(&tmp_path);
            let _ = tx.send(Err(AppError::Internal(format!("Zip finish error: {e}")))).await;
            return;
        }

        if let Ok(mut reader) = tokio::fs::File::open(&tmp_path).await {
            use tokio::io::AsyncReadExt;
            let mut buf = vec![0u8; 256 * 1024];
            loop {
                match reader.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => {
                        if tx.send(Ok(Bytes::copy_from_slice(&buf[..n]))).await.is_err() {
                            break;
                        }
                    }
                    Err(e) => {
                        let _ = tx.send(Err(AppError::Internal(format!("Zip read error: {e}")))).await;
                        break;
                    }
                }
            }
        }
        let _ = std::fs::remove_file(&tmp_path);
    });

    Ok(Box::pin(ReceiverByteStream { rx }))
}

/// Extract searchable plaintext (up to 256 KB) from UTF-8 text/code/docs or PDF streams.
pub fn extract_indexable_text(
    filename: &str,
    mime_type: Option<&str>,
    data: &[u8],
) -> Option<String> {
    const MAX_TEXT_CHARS: usize = 256 * 1024;
    let lower = filename.to_ascii_lowercase();
    let mime = mime_type.unwrap_or("").to_ascii_lowercase();
    let is_pdf = lower.ends_with(".pdf") || mime.contains("pdf");

    if is_pdf {
        let txt = extract_pdf_text_lightweight(data, MAX_TEXT_CHARS);
        let clean = txt.trim().to_string();
        return if clean.is_empty() { None } else { Some(clean) };
    }

    let is_text_like = mime.starts_with("text/")
        || mime.starts_with("application/vnd.tdrive-")
        || mime == "application/json"
        || [
            ".txt", ".md", ".markdown", ".csv", ".json", ".log", ".yml", ".yaml", ".toml",
            ".xml", ".html", ".css", ".js", ".jsx", ".ts", ".tsx", ".rs", ".py", ".go",
            ".java", ".c", ".cpp", ".h", ".sh", ".sql", ".tdoc", ".tsheet", ".tslide",
            ".tform", ".tdraw", ".tvid",
        ]
        .iter()
        .any(|ext| lower.ends_with(ext));

    if !is_text_like {
        return None;
    }

    let slice = &data[..data.len().min(512 * 1024)];
    let raw = String::from_utf8_lossy(slice);
    let mut out: String = raw.chars().take(MAX_TEXT_CHARS).collect();
    out = out.trim().to_string();
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn extract_pdf_text_lightweight(pdf_bytes: &[u8], max_chars: usize) -> String {
    let mut out = String::new();
    let mut pos = 0usize;
    while pos < pdf_bytes.len() && out.len() < max_chars {
        let Some(rel_start) = pdf_bytes[pos..].windows(6).position(|w| w == b"stream") else {
            break;
        };
        let s_idx = pos + rel_start + 6;
        let stream_start = if pdf_bytes.get(s_idx..s_idx + 2) == Some(b"\r\n") {
            s_idx + 2
        } else if pdf_bytes.get(s_idx) == Some(&b'\n') || pdf_bytes.get(s_idx) == Some(&b'\r') {
            s_idx + 1
        } else {
            pos = s_idx;
            continue;
        };
        let Some(rel_end) = pdf_bytes[stream_start..].windows(9).position(|w| w == b"endstream") else {
            break;
        };
        let stream_end = stream_start + rel_end;
        let raw_stream = &pdf_bytes[stream_start..stream_end];

        // Try zlib inflate (/FlateDecode), otherwise inspect raw stream if ASCII PDF operators
        let mut decoded = Vec::new();
        let mut decoder = flate2::read::ZlibDecoder::new(raw_stream);
        let content: &[u8] = if std::io::Read::read_to_end(&mut decoder, &mut decoded).is_ok() && !decoded.is_empty() {
            &decoded
        } else {
            raw_stream
        };

        extract_pdf_parenthesized_strings(content, &mut out, max_chars);
        pos = stream_end + 9;
    }
    if out.is_empty() {
        extract_pdf_parenthesized_strings(pdf_bytes, &mut out, max_chars);
    }
    out
}

fn extract_pdf_parenthesized_strings(buf: &[u8], out: &mut String, max_chars: usize) {
    let mut i = 0usize;
    while i < buf.len() && out.len() < max_chars {
        if buf[i] == b'(' {
            i += 1;
            let mut depth = 1u32;
            let mut token = String::new();
            while i < buf.len() && depth > 0 {
                let b = buf[i];
                if b == b'\\' && i + 1 < buf.len() {
                    let next = buf[i + 1];
                    match next {
                        b'n' => token.push('\n'),
                        b'r' | b't' => token.push(' '),
                        b'(' | b')' | b'\\' => token.push(next as char),
                        _ => {}
                    }
                    i += 2;
                    continue;
                }
                if b == b'(' {
                    depth += 1;
                } else if b == b')' {
                    depth -= 1;
                    if depth == 0 {
                        i += 1;
                        break;
                    }
                } else if b >= 0x20 && b <= 0x7E {
                    token.push(b as char);
                }
                i += 1;
            }
            let trimmed = token.trim();
            if trimmed.len() >= 2 && trimmed.chars().any(|c| c.is_alphanumeric()) {
                if !out.is_empty() {
                    out.push(' ');
                }
                out.push_str(trimmed);
            }
        } else {
            i += 1;
        }
    }
}

pub async fn upsert_file_content_index(
    state: &AppState,
    file_id: &str,
    owner: &str,
    filename: &str,
    mime_type: Option<&str>,
    plain_bytes: &[u8],
) {
    let Some(text) = extract_indexable_text(filename, mime_type, plain_bytes) else {
        return;
    };
    let doc_id = ObjectId::new();
    let _ = state
        .file_contents()
        .update_one(
            doc! { "fileId": file_id },
            doc! {
                "$set": {
                    "owner": owner,
                    "filename": filename,
                    "text": text,
                    "updatedAt": DateTime::now(),
                },
                "$setOnInsert": {
                    "_id": doc_id,
                    "fileId": file_id,
                }
            },
        )
        .upsert(true)
        .await;
}

pub async fn build_zip_bytes(
    state: &AppState,
    user_id: &str,
    user_key: &[u8; 32],
    folder_ids: &[String],
    file_ids: &[String],
) -> Result<Vec<u8>, AppError> {
    const MAX_ZIP_FILES: usize = 1_000;
    const MAX_ZIP_TOTAL_BYTES: u64 = 256 * 1024 * 1024;

    let mut unique_file_ids = Vec::new();
    let mut seen_fids = std::collections::HashSet::new();
    for fid in file_ids {
        if seen_fids.insert(fid.clone()) {
            unique_file_ids.push(fid.clone());
        }
    }
    let mut unique_folder_ids = Vec::new();
    let mut seen_folds = std::collections::HashSet::new();
    for folder_id in folder_ids {
        if seen_folds.insert(folder_id.clone()) {
            unique_folder_ids.push(folder_id.clone());
        }
    }

    let cursor = Cursor::new(Vec::new());
    let mut zip_writer = zip::ZipWriter::new(cursor);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    let mut used_names = std::collections::HashMap::<String, usize>::new();
    let mut added_file_ids = std::collections::HashSet::<ObjectId>::new();
    let mut total_plain_bytes: u64 = 0;

    for fid in &unique_file_ids {
        let oid = ObjectId::parse_str(fid)?;
        if !added_file_ids.insert(oid) {
            continue;
        }
        let file = state
            .files()
            .find_one(doc! {
                "_id": oid,
                "metadata.owner": user_id,
                "metadata.trashed": { "$ne": true },
                "metadata.spam": { "$ne": true },
            })
            .await?
            .ok_or_else(|| AppError::NotFound("File Info Not Found Error".to_string()))?;

        total_plain_bytes = total_plain_bytes.saturating_add(file.metadata.size);
        if added_file_ids.len() > MAX_ZIP_FILES || total_plain_bytes > MAX_ZIP_TOTAL_BYTES {
            return Err(AppError::BadRequest(
                "ZIP archive selection exceeds limit (max 1,000 files or 256 MB)".to_string(),
            ));
        }

        let dek = unwrap_file_dek_for_owner(&file, user_key)?;
        let bytes =
            download_decrypted_buffered_for_zip(state, user_id, user_key, &file, dek).await?;
        let clean_name = unique_zip_entry(&mut used_names, &sanitize_zip_segment(&file.filename));
        zip_writer
            .start_file(&clean_name, options)
            .map_err(|e| AppError::Internal(format!("Zip start file error: {e}")))?;
        zip_writer
            .write_all(&bytes)
            .map_err(|e| AppError::Internal(format!("Zip write error: {e}")))?;
    }

    for folder_id in &unique_folder_ids {
        let foid = ObjectId::parse_str(folder_id)?;
        let folder: FolderDoc = state
            .folders()
            .find_one(doc! { "_id": foid, "owner": user_id, "trashed": { "$ne": true } })
            .await?
            .ok_or_else(|| AppError::NotFound("Folder Info Not Found Error".to_string()))?;

        let mut parent_chain = folder.parent_list.clone();
        parent_chain.push(folder.id.to_hex());
        let parent_prefix = parent_chain.join(",");
        let anchored_rx = format!("^{}(,|$)", regex_escape_prefix(&parent_prefix));

        let mut cursor_files = state
            .files()
            .find(doc! {
                "metadata.owner": user_id,
                "metadata.trashed": { "$ne": true },
                "metadata.spam": { "$ne": true },
                "metadata.parentList": { "$regex": anchored_rx }
            })
            .await?;

        use futures_util::TryStreamExt;
        while let Some(file) = cursor_files.try_next().await? {
            if !added_file_ids.insert(file.id) {
                continue;
            }
            total_plain_bytes = total_plain_bytes.saturating_add(file.metadata.size);
            if added_file_ids.len() > MAX_ZIP_FILES || total_plain_bytes > MAX_ZIP_TOTAL_BYTES {
                return Err(AppError::BadRequest(
                    "ZIP archive selection exceeds limit (max 1,000 files or 256 MB)".to_string(),
                ));
            }
            let dek = unwrap_file_dek_for_owner(&file, user_key)?;
            let bytes =
                download_decrypted_buffered_for_zip(state, user_id, user_key, &file, dek).await?;
            let path = format!(
                "{}/{}",
                sanitize_zip_segment(&folder.name),
                sanitize_zip_segment(&file.filename)
            );
            let clean_path = unique_zip_entry(&mut used_names, &path);
            zip_writer
                .start_file(&clean_path, options)
                .map_err(|e| AppError::Internal(format!("Zip start file error: {e}")))?;
            zip_writer
                .write_all(&bytes)
                .map_err(|e| AppError::Internal(format!("Zip write error: {e}")))?;
        }
    }

    let finished = zip_writer
        .finish()
        .map_err(|e| AppError::Internal(format!("Zip finalize error: {e}")))?;
    Ok(finished.into_inner())
}

fn sanitize_zip_segment(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | '?' | '%' | '*' | ':' | '|' | '"' | '<' | '>') {
                '-'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_start_matches('.');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." || trimmed.chars().all(|c| c == '.') {
        "file".to_string()
    } else {
        trimmed.to_string()
    }
}

fn unique_zip_entry(used: &mut std::collections::HashMap<String, usize>, path: &str) -> String {
    let count = used.entry(path.to_string()).or_insert(0);
    *count += 1;
    if *count == 1 {
        path.to_string()
    } else {
        format!("{path} ({})", *count)
    }
}

pub fn regex_escape_prefix(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 4);
    for ch in s.chars() {
        if matches!(
            ch,
            '.' | '+' | '*' | '?' | '^' | '$' | '(' | ')' | '[' | ']' | '{' | '}' | '|' | '\\'
        ) {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}
