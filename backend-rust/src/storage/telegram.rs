use async_trait::async_trait;
use bson::DateTime;
use bytes::{Bytes, BytesMut};
use futures_util::StreamExt;
use reqwest::multipart::{Form, Part};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr},
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::{RwLock, Semaphore};

use crate::{
    crypto::sha256_hex,
    error::AppError,
    models::TelegramPart,
    storage::{
        is_older_than_48h, BoxByteStream, DeleteChunksReport, StorageActions, StoredObject,
        TelegramCredentials, UndeletablePart, LOCAL_BOT_API_PART_MAX_BYTES,
        TELEGRAM_FAST_CHUNK_BYTES, TELEGRAM_PART_MAX_BYTES,
    },
};

const MAX_PARALLEL_TELEGRAM_UPLOADS_CLOUD: usize = 8;
const MAX_PARALLEL_TELEGRAM_UPLOADS_LOCAL: usize = 16;
const FILE_PATH_CACHE_TTL: Duration = Duration::from_secs(45 * 60);
const MAX_TELEGRAM_DOWNLOAD_BYTES: usize = LOCAL_BOT_API_PART_MAX_BYTES + 4 * 1024 * 1024;

fn effective_parallel_uploads(is_local_bot_api: bool) -> usize {
    if let Ok(raw) = std::env::var("TELEGRAM_PARALLEL_UPLOADS") {
        if let Ok(v) = raw.trim().parse::<usize>() {
            return v.clamp(1, 24);
        }
    }
    if is_local_bot_api {
        MAX_PARALLEL_TELEGRAM_UPLOADS_LOCAL
    } else {
        MAX_PARALLEL_TELEGRAM_UPLOADS_CLOUD
    }
}

fn validate_token_for_url(token: &str) -> Result<(), AppError> {
    if token.is_empty()
        || token.len() > 200
        || token
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '/' | '\\' | '?' | '#' | '@'))
    {
        return Err(AppError::BadRequest("Invalid Telegram bot token format".to_string()));
    }
    Ok(())
}

fn validate_tg_file_path(path: &str) -> Result<(), AppError> {
    let clean = path.trim();
    if clean.is_empty()
        || clean.starts_with('/')
        || clean.contains('\\')
        || clean.contains('?')
        || clean.contains('#')
        || clean.contains('@')
        || clean.contains("//")
        || clean.chars().any(|c| c.is_control() || c.is_whitespace())
        || clean.split('/').any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return Err(AppError::TelegramUpstream(
            "Telegram returned an unsafe file_path".to_string(),
        ));
    }
    Ok(())
}

async fn read_limited_response_bytes(
    resp: reqwest::Response,
    max_bytes: usize,
) -> Result<Bytes, AppError> {
    if let Some(len) = resp.content_length() {
        if len as usize > max_bytes {
            return Err(AppError::TelegramUpstream(
                "Upstream file exceeded maximum allowed download size".to_string(),
            ));
        }
    }
    let mut stream = resp.bytes_stream();
    let mut buf = BytesMut::new();
    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| {
            AppError::TelegramUpstream(format!(
                "Failed reading Telegram bytes: {}",
                clean_reqwest_err(e)
            ))
        })?;
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(AppError::TelegramUpstream(
                "Upstream file exceeded maximum allowed download size".to_string(),
            ));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf.freeze())
}

/// Strip request URL (which embeds `/bot<TOKEN>/...`) before surfacing any reqwest error.
fn clean_reqwest_err(err: reqwest::Error) -> String {
    let scrubbed = err.without_url().to_string();
    if let Some(pos) = scrubbed.find("/bot") {
        let after = &scrubbed[pos + 4..];
        if let Some(slash) = after.find('/') {
            return format!("{}/bot[REDACTED]{}", &scrubbed[..pos], &after[slash..]);
        }
        return format!("{}/bot[REDACTED]", &scrubbed[..pos]);
    }
    scrubbed
}

fn adaptive_part_limit(part_index: u32, is_local_bot_api: bool) -> usize {
    if is_local_bot_api {
        return match part_index {
            0..=3 => 16 * 1024 * 1024,
            _ => LOCAL_BOT_API_PART_MAX_BYTES,
        };
    }
    match part_index {
        0..=3 => TELEGRAM_FAST_CHUNK_BYTES,
        4..=7 => 8 * 1024 * 1024,
        _ => TELEGRAM_PART_MAX_BYTES,
    }
}

#[derive(Debug, Deserialize)]
struct TgEnvelope<T> {
    ok: bool,
    result: Option<T>,
    description: Option<String>,
    error_code: Option<i64>,
    parameters: Option<TgParameters>,
}

#[derive(Debug, Deserialize)]
struct TgParameters {
    retry_after: Option<u64>,
}

#[derive(Debug, Deserialize)]
pub struct TgBotUser {
    pub id: i64,
    pub username: Option<String>,
    pub first_name: String,
}

#[derive(Debug, Deserialize)]
struct TgDocument {
    file_id: String,
    file_unique_id: String,
    #[allow(dead_code)]
    file_size: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct TgMessage {
    message_id: i64,
    document: Option<TgDocument>,
}

#[derive(Debug, Deserialize)]
struct TgFile {
    #[allow(dead_code)]
    file_id: String,
    file_path: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TgUpdate {
    message: Option<TgUpdateMessage>,
    channel_post: Option<TgUpdateMessage>,
    my_chat_member: Option<TgChatMemberUpdate>,
}

#[derive(Debug, Deserialize)]
struct TgUpdateMessage {
    chat: TgChat,
    migrate_to_chat_id: Option<i64>,
}

/// Normalizes user-supplied chat IDs, Telegram Web hashes, and t.me links into
/// ordered Bot API `chat_id` candidates (including `-100...` supergroup forms).
pub fn normalize_chat_id_candidates(raw: &str) -> Vec<String> {
    let mut s = raw
        .trim()
        .trim_matches(|c| c == '"' || c == '\'' || c == '`')
        .trim()
        .to_string();
    if s.is_empty() {
        return Vec::new();
    }

    // Extract fragment/path from web.telegram.org URLs (e.g. https://web.telegram.org/k/#-1234567890)
    if let Some(idx) = s.find('#') {
        s = s[idx + 1..].trim().to_string();
    }
    if let Some(rest) = s
        .strip_prefix("https://t.me/")
        .or_else(|| s.strip_prefix("http://t.me/"))
        .or_else(|| s.strip_prefix("t.me/"))
    {
        let clean = rest.trim_start_matches('/');
        if let Some(c_rest) = clean.strip_prefix("c/") {
            let id_part = c_rest.split('/').next().unwrap_or("").trim();
            if !id_part.is_empty() && id_part.chars().all(|c| c.is_ascii_digit()) {
                s = format!("-100{id_part}");
            }
        } else {
            let uname = clean.split(['/', '?']).next().unwrap_or("").trim();
            if !uname.is_empty() && !uname.starts_with('+') {
                s = if uname.starts_with('@') {
                    uname.to_string()
                } else {
                    format!("@{uname}")
                };
            }
        }
    }

    let mut out = Vec::new();
    let mut push_unique = |cand: String| {
        if !cand.is_empty() && !out.contains(&cand) {
            out.push(cand);
        }
    };

    push_unique(s.clone());

    if let Some(digits) = s.strip_prefix('-') {
        if !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()) && !s.starts_with("-100") {
            push_unique(format!("-100{digits}"));
        }
    } else if s.chars().all(|c| c.is_ascii_digit()) {
        push_unique(format!("-100{s}"));
        push_unique(format!("-{s}"));
    }

    out
}

fn friendly_chat_not_found(raw_desc: &str) -> String {
    if raw_desc.to_ascii_lowercase().contains("chat not found") {
        "Telegram returned 'Bad Request: chat not found'. Make sure: (1) you added this bot as an Administrator inside your private Telegram group, (2) you sent /start in that group or entered the `-100...` supergroup Chat ID (not a bare link), and (3) the group was not deleted.".to_string()
    } else {
        raw_desc.to_string()
    }
}

#[derive(Debug, Deserialize)]
struct TgChatMemberUpdate {
    chat: TgChat,
}

#[derive(Debug, Deserialize)]
struct TgPinnedMessage {
    message_id: i64,
    document: Option<TgDocument>,
    caption: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TgChat {
    id: i64,
    #[serde(rename = "type")]
    chat_type: String,
    title: Option<String>,
    username: Option<String>,
    pinned_message: Option<Box<TgPinnedMessage>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DetectedChat {
    #[serde(rename = "chatId")]
    pub chat_id: String,
    #[serde(rename = "type")]
    pub chat_type: String,
    pub title: String,
    #[serde(skip_serializing)]
    pub pinned_message_id: Option<i64>,
    #[serde(skip_serializing)]
    pub pinned_document_file_id: Option<String>,
    #[serde(skip_serializing)]
    pub pinned_caption: Option<String>,
}

#[derive(Clone)]
pub struct TelegramClient {
    http: reqwest::Client,
    file_path_cache: Arc<RwLock<HashMap<String, (String, Instant)>>>,
    pack_cache: Arc<RwLock<HashMap<String, (Bytes, Instant)>>>,
}

impl TelegramClient {
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .local_address(IpAddr::V4(Ipv4Addr::UNSPECIFIED))
            .connect_timeout(Duration::from_secs(30))
            .timeout(Duration::from_secs(600))
            .tcp_nodelay(true)
            .tcp_keepalive(Some(Duration::from_secs(30)))
            .http1_only()
            .pool_max_idle_per_host(32)
            .pool_idle_timeout(Duration::from_secs(120))
            .build()
            .expect("Failed to build reqwest client");
        Self {
            http,
            file_path_cache: Arc::new(RwLock::new(HashMap::new())),
            pack_cache: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub async fn get_pack_bytes_cached(
        &self,
        creds: &TelegramCredentials,
        file_id: &str,
    ) -> Result<Bytes, AppError> {
        let cache_key = format!("{}:{file_id}", sha256_hex(creds.bot_token.as_bytes()));
        if let Some(hit) = {
            let guard = self.pack_cache.read().await;
            guard.get(&cache_key).and_then(|(b, ts)| {
                if ts.elapsed() < Duration::from_secs(10 * 60) {
                    Some(b.clone())
                } else {
                    None
                }
            })
        } {
            return Ok(hit);
        }

        let full = self.get_file_bytes(creds, file_id).await?;
        let mut guard = self.pack_cache.write().await;
        if guard.len() >= 8 {
            guard.clear();
        }
        guard.insert(cache_key, (full.clone(), Instant::now()));
        Ok(full)
    }

    pub async fn get_me(&self, api_base: &str, token: &str) -> Result<TgBotUser, AppError> {
        validate_token_for_url(token)?;
        let url = format!("{api_base}/bot{token}/getMe");
        let resp = self
            .http
            .get(&url)
            .send()
            .await
            .map_err(|e| AppError::TelegramUpstream(format!("Telegram getMe failed: {}", clean_reqwest_err(e))))?;

        let body: TgEnvelope<TgBotUser> = resp
            .json()
            .await
            .map_err(|e| AppError::TelegramUpstream(format!("Invalid Telegram getMe JSON: {}", clean_reqwest_err(e))))?;

        if !body.ok {
            return Err(AppError::TelegramUpstream(
                body.description
                    .unwrap_or_else(|| "Telegram getMe rejected token".to_string()),
            ));
        }

        body.result
            .ok_or_else(|| AppError::TelegramUpstream("Missing getMe result".to_string()))
    }

    pub async fn get_chat(
        &self,
        api_base: &str,
        token: &str,
        chat_id: &str,
    ) -> Result<DetectedChat, AppError> {
        validate_token_for_url(token)?;
        let candidates = normalize_chat_id_candidates(chat_id);
        if candidates.is_empty() {
            return Err(AppError::BadRequest(
                "Please enter a valid Telegram group Chat ID (for example -1001234567890).".to_string(),
            ));
        }

        let url = format!("{api_base}/bot{token}/getChat");
        let mut last_err = "Telegram bot cannot access that chat_id".to_string();

        for cand in candidates {
            let resp = self
                .http
                .get(&url)
                .query(&[("chat_id", cand.as_str())])
                .send()
                .await
                .map_err(|e| AppError::TelegramUpstream(format!("Telegram getChat failed: {}", clean_reqwest_err(e))))?;

            let body: TgEnvelope<TgChat> = resp
                .json()
                .await
                .map_err(|e| AppError::TelegramUpstream(format!("Invalid Telegram getChat JSON: {}", clean_reqwest_err(e))))?;

            if body.ok {
                let chat = body
                    .result
                    .ok_or_else(|| AppError::TelegramUpstream("Missing getChat result".to_string()))?;
                let pinned_message_id = chat.pinned_message.as_ref().map(|p| p.message_id);
                let pinned_document_file_id = chat
                    .pinned_message
                    .as_ref()
                    .and_then(|p| p.document.as_ref().map(|d| d.file_id.clone()));
                let pinned_caption = chat.pinned_message.as_ref().and_then(|p| p.caption.clone());
                let title = chat
                    .title
                    .or(chat.username)
                    .unwrap_or_else(|| format!("Chat {}", chat.id));
                return Ok(DetectedChat {
                    chat_id: chat.id.to_string(),
                    chat_type: chat.chat_type,
                    title,
                    pinned_message_id,
                    pinned_document_file_id,
                    pinned_caption,
                });
            }

            if let Some(desc) = body.description {
                last_err = desc;
            }
        }

        Err(AppError::BadRequest(friendly_chat_not_found(&last_err)))
    }

    pub async fn get_updates(
        &self,
        api_base: &str,
        token: &str,
    ) -> Result<Vec<DetectedChat>, AppError> {
        validate_token_for_url(token)?;
        let url = format!("{api_base}/bot{token}/getUpdates");
        let resp = self
            .http
            .get(&url)
            .send()
            .await
            .map_err(|e| AppError::TelegramUpstream(format!("Telegram getUpdates failed: {}", clean_reqwest_err(e))))?;

        let body: TgEnvelope<Vec<TgUpdate>> = resp.json().await.map_err(|e| {
            AppError::TelegramUpstream(format!("Invalid Telegram getUpdates JSON: {}", clean_reqwest_err(e)))
        })?;

        if !body.ok {
            return Err(AppError::TelegramUpstream(
                body.description
                    .unwrap_or_else(|| "Telegram getUpdates failed".to_string()),
            ));
        }

        let mut seen = std::collections::HashSet::new();
        let mut chats = Vec::new();
        for upd in body.result.unwrap_or_default() {
            if let Some(msg) = upd.message.as_ref() {
                if let Some(migrated_id) = msg.migrate_to_chat_id {
                    let mid = migrated_id.to_string();
                    if seen.insert(mid.clone()) {
                        let title = msg
                            .chat
                            .title
                            .clone()
                            .unwrap_or_else(|| format!("Supergroup {migrated_id}"));
                        chats.push(DetectedChat {
                            chat_id: mid,
                            chat_type: "supergroup".to_string(),
                            title,
                            pinned_message_id: None,
                            pinned_document_file_id: None,
                            pinned_caption: None,
                        });
                    }
                }
            }
            let chat_opt = upd
                .message
                .map(|m| m.chat)
                .or_else(|| upd.channel_post.map(|c| c.chat))
                .or_else(|| upd.my_chat_member.map(|m| m.chat));
            if let Some(chat) = chat_opt {
                let cid = chat.id.to_string();
                if seen.insert(cid.clone()) {
                    let title = chat
                        .title
                        .or(chat.username)
                        .unwrap_or_else(|| format!("Chat {}", chat.id));
                    chats.push(DetectedChat {
                        chat_id: cid,
                        chat_type: chat.chat_type,
                        title,
                        pinned_message_id: None,
                        pinned_document_file_id: None,
                        pinned_caption: None,
                    });
                }
            }
        }
        Ok(chats)
    }

    pub async fn get_updates_raw(
        &self,
        creds: &TelegramCredentials,
        offset: i64,
        limit: i64,
    ) -> Result<Vec<serde_json::Value>, AppError> {
        validate_token_for_url(&creds.bot_token)?;
        let url = format!("{}/bot{}/getUpdates", creds.api_base, creds.bot_token);
        let mut params = vec![("limit", limit.clamp(1, 100).to_string())];
        if offset > 0 {
            params.push(("offset", offset.to_string()));
        }
        let resp = self
            .http
            .get(&url)
            .query(&params)
            .send()
            .await
            .map_err(|e| AppError::TelegramUpstream(format!("Telegram getUpdates failed: {}", clean_reqwest_err(e))))?;
        let val: serde_json::Value = resp.json().await.map_err(|e| {
            AppError::TelegramUpstream(format!("Invalid Telegram getUpdates response: {}", clean_reqwest_err(e)))
        })?;
        if val["ok"].as_bool() != Some(true) {
            return Err(AppError::TelegramUpstream(
                val["description"].as_str().unwrap_or("Telegram getUpdates failed").to_string(),
            ));
        }
        Ok(val["result"].as_array().cloned().unwrap_or_default())
    }

    pub async fn send_text_message(
        &self,
        creds: &TelegramCredentials,
        chat_id: &str,
        text: &str,
    ) -> Result<(), AppError> {
        validate_token_for_url(&creds.bot_token)?;
        let url = format!("{}/bot{}/sendMessage", creds.api_base, creds.bot_token);
        let truncated: String = text.chars().take(4000).collect();
        let _ = self
            .http
            .post(&url)
            .json(&serde_json::json!({
                "chat_id": chat_id,
                "text": truncated,
            }))
            .send()
            .await;
        Ok(())
    }

    pub async fn send_document(
        &self,
        creds: &TelegramCredentials,
        filename: &str,
        bytes: Bytes,
        caption: Option<String>,
    ) -> Result<(i64, String, String, DateTime), AppError> {
        self.send_document_with_options(creds, filename, bytes, caption, false)
            .await
    }

    pub async fn send_document_with_options(
        &self,
        creds: &TelegramCredentials,
        filename: &str,
        bytes: Bytes,
        caption: Option<String>,
        disable_notification: bool,
    ) -> Result<(i64, String, String, DateTime), AppError> {
        validate_token_for_url(&creds.bot_token)?;
        let url = format!("{}/bot{}/sendDocument", creds.api_base, creds.bot_token);

        for attempt in 0..4 {
            let byte_len = bytes.len() as u64;
            let part = Part::stream_with_length(reqwest::Body::from(bytes.clone()), byte_len)
                .file_name(filename.to_string())
                .mime_str("application/octet-stream")
                .map_err(|e| AppError::Internal(format!("Multipart error: {e}")))?;

            let mut form = Form::new()
                .text("chat_id", creds.chat_id.clone())
                .part("document", part);

            if disable_notification {
                form = form.text("disable_notification", "true");
            }

            if let Some(cap) = &caption {
                form = form.text("caption", cap.clone());
            }

            let resp = match self.http.post(&url).multipart(form).send().await {
                Ok(r) => r,
                Err(e) => {
                    if attempt < 3 {
                        tokio::time::sleep(Duration::from_secs(1 + attempt as u64)).await;
                        continue;
                    }
                    return Err(AppError::TelegramUpstream(format!(
                        "Telegram sendDocument network error: {}",
                        clean_reqwest_err(e)
                    )));
                }
            };

            let status = resp.status();
            let body: TgEnvelope<TgMessage> = resp.json().await.map_err(|e| {
                AppError::TelegramUpstream(format!(
                    "Telegram sendDocument invalid response: {}",
                    clean_reqwest_err(e)
                ))
            })?;

            if body.ok {
                let msg = body.result.ok_or_else(|| {
                    AppError::TelegramUpstream("Telegram sendDocument missing message".to_string())
                })?;
                let doc = msg.document.ok_or_else(|| {
                    AppError::TelegramUpstream(
                        "Telegram sendDocument missing document metadata".to_string(),
                    )
                })?;
                return Ok((
                    msg.message_id,
                    doc.file_id,
                    doc.file_unique_id,
                    DateTime::now(),
                ));
            }

            let retry_after = body
                .parameters
                .and_then(|p| p.retry_after)
                .filter(|_| status.as_u16() == 429 || body.error_code == Some(429));

            if let Some(secs) = retry_after {
                if attempt < 3 {
                    tokio::time::sleep(Duration::from_secs(secs.min(30) + 1)).await;
                    continue;
                }
            }

            let desc = body
                .description
                .unwrap_or_else(|| format!("Telegram sendDocument error ({status})"));
            return Err(AppError::TelegramUpstream(friendly_chat_not_found(&desc)));
        }

        Err(AppError::TelegramUpstream(
            "Telegram sendDocument exceeded retry attempts".to_string(),
        ))
    }

    pub async fn get_file_bytes(
        &self,
        creds: &TelegramCredentials,
        file_id: &str,
    ) -> Result<Bytes, AppError> {
        validate_token_for_url(&creds.bot_token)?;
        let cache_key = format!("{}:{file_id}", sha256_hex(creds.bot_token.as_bytes()));
        let cached_path = {
            let guard = self.file_path_cache.read().await;
            guard.get(&cache_key).and_then(|(path, ts)| {
                if ts.elapsed() < FILE_PATH_CACHE_TTL {
                    Some(path.clone())
                } else {
                    None
                }
            })
        };

        if let Some(path) = cached_path {
            if validate_tg_file_path(&path).is_ok() {
                let download_url = format!("{}/file/bot{}/{}", creds.api_base, creds.bot_token, path);
                if let Ok(bytes_resp) = self.http.get(&download_url).send().await {
                    if bytes_resp.status().is_success() {
                        if let Ok(bytes) =
                            read_limited_response_bytes(bytes_resp, MAX_TELEGRAM_DOWNLOAD_BYTES).await
                        {
                            return Ok(bytes);
                        }
                    }
                }
            }
            self.file_path_cache.write().await.remove(&cache_key);
        }

        let meta_url = format!("{}/bot{}/getFile", creds.api_base, creds.bot_token);
        let resp = self
            .http
            .get(&meta_url)
            .query(&[("file_id", file_id)])
            .send()
            .await
            .map_err(|e| AppError::TelegramUpstream(format!("Telegram getFile failed: {}", clean_reqwest_err(e))))?;

        let body: TgEnvelope<TgFile> = resp.json().await.map_err(|e| {
            AppError::TelegramUpstream(format!(
                "Invalid Telegram getFile response: {}",
                clean_reqwest_err(e)
            ))
        })?;

        if !body.ok {
            return Err(AppError::TelegramUpstream(
                body.description
                    .unwrap_or_else(|| "Telegram getFile failed".to_string()),
            ));
        }

        let file_path = body
            .result
            .and_then(|f| f.file_path)
            .ok_or_else(|| AppError::TelegramUpstream("Telegram getFile missing file_path".to_string()))?;
        validate_tg_file_path(&file_path)?;

        {
            let mut guard = self.file_path_cache.write().await;
            if guard.len() > 2048 {
                guard.clear();
            }
            guard.insert(cache_key, (file_path.clone(), Instant::now()));
        }

        let download_url = format!(
            "{}/file/bot{}/{}",
            creds.api_base, creds.bot_token, file_path
        );

        let bytes_resp = self.http.get(&download_url).send().await.map_err(|e| {
            AppError::TelegramUpstream(format!(
                "Telegram file download failed: {}",
                clean_reqwest_err(e)
            ))
        })?;

        if !bytes_resp.status().is_success() {
            return Err(AppError::TelegramUpstream(format!(
                "Telegram file download returned HTTP {}",
                bytes_resp.status()
            )));
        }

        read_limited_response_bytes(bytes_resp, MAX_TELEGRAM_DOWNLOAD_BYTES).await
    }

    pub async fn pin_chat_message(
        &self,
        creds: &TelegramCredentials,
        message_id: i64,
    ) -> Result<(), String> {
        if validate_token_for_url(&creds.bot_token).is_err() {
            return Err("Invalid Telegram bot token".to_string());
        }
        let url = format!("{}/bot{}/pinChatMessage", creds.api_base, creds.bot_token);
        let payload = serde_json::json!({
            "chat_id": creds.chat_id,
            "message_id": message_id,
            "disable_notification": true,
        });
        let resp = self
            .http
            .post(&url)
            .json(&payload)
            .send()
            .await
            .map_err(|e| format!("Network error calling pinChatMessage: {}", clean_reqwest_err(e)))?;
        let body: TgEnvelope<serde_json::Value> = resp
            .json()
            .await
            .map_err(|e| format!("Invalid pinChatMessage JSON: {}", clean_reqwest_err(e)))?;
        if body.ok {
            Ok(())
        } else {
            Err(body
                .description
                .unwrap_or_else(|| "pinChatMessage failed".to_string()))
        }
    }

    pub async fn delete_message(
        &self,
        creds: &TelegramCredentials,
        message_id: i64,
    ) -> Result<(), String> {
        if validate_token_for_url(&creds.bot_token).is_err() {
            return Err("Invalid Telegram bot token".to_string());
        }
        let url = format!("{}/bot{}/deleteMessage", creds.api_base, creds.bot_token);
        let payload = serde_json::json!({
            "chat_id": creds.chat_id,
            "message_id": message_id,
        });

        for attempt in 0..3 {
            let resp = match self.http.post(&url).json(&payload).send().await {
                Ok(r) => r,
                Err(e) => {
                    if attempt < 2 {
                        tokio::time::sleep(Duration::from_secs(1 + attempt as u64)).await;
                        continue;
                    }
                    return Err(format!("Network error calling deleteMessage: {}", clean_reqwest_err(e)));
                }
            };

            let status = resp.status();
            let body: TgEnvelope<serde_json::Value> = match resp.json().await {
                Ok(b) => b,
                Err(e) => return Err(format!("Invalid deleteMessage JSON: {}", clean_reqwest_err(e))),
            };

            if body.ok {
                return Ok(());
            }

            if (status.as_u16() == 429 || body.error_code == Some(429)) && attempt < 2 {
                if let Some(secs) = body.parameters.and_then(|p| p.retry_after) {
                    tokio::time::sleep(Duration::from_secs(secs.min(15) + 1)).await;
                    continue;
                }
            }

            return Err(body
                .description
                .unwrap_or_else(|| format!("deleteMessage failed ({status})")));
        }

        Err("deleteMessage exceeded retries".to_string())
    }
}

#[derive(Clone)]
pub struct TelegramStorage {
    client: TelegramClient,
}

impl TelegramStorage {
    pub fn new() -> Self {
        Self {
            client: TelegramClient::new(),
        }
    }

    pub fn client(&self) -> &TelegramClient {
        &self.client
    }

    pub async fn get_updates_raw(
        &self,
        creds: &TelegramCredentials,
        offset: i64,
        limit: i64,
    ) -> Result<Vec<serde_json::Value>, AppError> {
        self.client.get_updates_raw(creds, offset, limit).await
    }

    pub async fn send_text_message(
        &self,
        creds: &TelegramCredentials,
        chat_id: &str,
        text: &str,
    ) -> Result<(), AppError> {
        self.client.send_text_message(creds, chat_id, text).await
    }

    pub async fn send_document(
        &self,
        creds: &TelegramCredentials,
        filename: &str,
        bytes: Bytes,
        caption: Option<String>,
    ) -> Result<(i64, String, String, DateTime), AppError> {
        self.client.send_document(creds, filename, bytes, caption).await
    }

    pub async fn get_file_bytes(
        &self,
        creds: &TelegramCredentials,
        file_id: &str,
    ) -> Result<Bytes, AppError> {
        self.client.get_file_bytes(creds, file_id).await
    }

    async fn rollback_parts(&self, creds: &TelegramCredentials, parts: &[TelegramPart]) {
        for part in parts {
            if let Err(err) = self.client.delete_message(creds, part.message_id).await {
                tracing::error!(
                    message_id = part.message_id,
                    error = %err,
                    "Failed to roll back uploaded Telegram part"
                );
            }
        }
    }
}

#[async_trait]
impl StorageActions for TelegramStorage {
    async fn upload_ciphertext_stream(
        &self,
        creds: &TelegramCredentials,
        file_label: &str,
        mut stream: BoxByteStream,
    ) -> Result<StoredObject, AppError> {
        let is_local = creds.is_local_bot_api();
        let sem = Arc::new(Semaphore::new(effective_parallel_uploads(is_local)));
        let mut handles: Vec<tokio::task::JoinHandle<Result<TelegramPart, AppError>>> = Vec::new();
        let mut part_index: u32 = 0;
        let mut total_offset: u64 = 0;
        let mut current_limit = adaptive_part_limit(part_index, is_local);
        let mut buf = BytesMut::with_capacity(current_limit);

        let spawn_part = |client: TelegramClient,
                          creds: TelegramCredentials,
                          permit: tokio::sync::OwnedSemaphorePermit,
                          idx: u32,
                          start_offset: u64,
                          part_name: String,
                          part_bytes: Bytes| {
            tokio::spawn(async move {
                let _permit = permit;
                let part_len = part_bytes.len() as u64;
                let cipher_sha256 = sha256_hex(&part_bytes);
                let (message_id, file_id, file_unique_id, sent_at) = client
                    .send_document(&creds, &part_name, part_bytes, None)
                    .await?;
                let end_offset = if part_len == 0 {
                    start_offset
                } else {
                    start_offset + part_len - 1
                };
                Ok(TelegramPart {
                    index: idx,
                    message_id,
                    file_id,
                    file_unique_id,
                    size: part_len,
                    start_offset,
                    end_offset,
                    cipher_sha256,
                    sent_at,
                    pack_offset: None,
                    pack_length: None,
                })
            })
        };

        while let Some(chunk_res) = stream.next().await {
            let chunk = match chunk_res {
                Ok(c) => c,
                Err(err) => {
                    for h in handles {
                        if let Ok(Ok(p)) = h.await {
                            let _ = self.client.delete_message(creds, p.message_id).await;
                        }
                    }
                    return Err(err);
                }
            };
            let mut slice = chunk.as_ref();

            while !slice.is_empty() {
                let remaining = current_limit - buf.len();
                let take = remaining.min(slice.len());
                buf.extend_from_slice(&slice[..take]);
                slice = &slice[take..];

                if buf.len() == current_limit {
                    let permit = match sem.clone().acquire_owned().await {
                        Ok(p) => p,
                        Err(e) => return Err(AppError::Internal(format!("Semaphore error: {e}"))),
                    };
                    let part_bytes = buf.split().freeze();
                    let part_len = part_bytes.len() as u64;
                    let start_offset = total_offset;
                    total_offset += part_len;
                    let part_name = format!("{file_label}.part{part_index:04}.enc");
                    handles.push(spawn_part(
                        self.client.clone(),
                        creds.clone(),
                        permit,
                        part_index,
                        start_offset,
                        part_name,
                        part_bytes,
                    ));
                    part_index += 1;
                    current_limit = adaptive_part_limit(part_index, is_local);
                    buf.reserve(current_limit);
                }
            }
        }

        if !buf.is_empty() || handles.is_empty() {
            let permit = sem
                .clone()
                .acquire_owned()
                .await
                .map_err(|e| AppError::Internal(format!("Semaphore error: {e}")))?;
            let part_bytes = buf.freeze();
            let part_len = part_bytes.len() as u64;
            let start_offset = total_offset;
            total_offset += part_len;
            let part_name = format!("{file_label}.part{part_index:04}.enc");
            handles.push(spawn_part(
                self.client.clone(),
                creds.clone(),
                permit,
                part_index,
                start_offset,
                part_name,
                part_bytes,
            ));
        }

        let mut parts = Vec::with_capacity(handles.len());
        let mut first_err: Option<AppError> = None;
        for h in handles {
            match h.await {
                Ok(Ok(part)) => parts.push(part),
                Ok(Err(e)) => {
                    if first_err.is_none() {
                        first_err = Some(e);
                    }
                }
                Err(e) => {
                    if first_err.is_none() {
                        first_err = Some(AppError::Internal(format!("Upload worker join error: {e}")));
                    }
                }
            }
        }

        if let Some(err) = first_err {
            self.rollback_parts(creds, &parts).await;
            return Err(err);
        }

        parts.sort_by_key(|p| p.index);

        Ok(StoredObject {
            chat_id: creds.chat_id.clone(),
            total_ciphertext_bytes: total_offset,
            parts,
        })
    }

    async fn upload_ciphertext_bytes(
        &self,
        creds: &TelegramCredentials,
        file_label: &str,
        ciphertext: Bytes,
    ) -> Result<StoredObject, AppError> {
        let single = futures_util::stream::once(async move { Ok(ciphertext) });
        self.upload_ciphertext_stream(creds, file_label, Box::pin(single))
            .await
    }

    async fn download_part_verified(
        &self,
        creds: &TelegramCredentials,
        part: &TelegramPart,
    ) -> Result<Bytes, AppError> {
        let bytes = if let (Some(off), Some(len)) = (part.pack_offset, part.pack_length) {
            let pack = self.client.get_pack_bytes_cached(creds, &part.file_id).await?;
            let start = off as usize;
            let end = start.saturating_add(len as usize);
            if end > pack.len() || start > end {
                return Err(AppError::IntegrityMismatch(format!(
                    "Packed Telegram slice out of bounds (offset {}, len {}, pack {})",
                    start,
                    len,
                    pack.len()
                )));
            }
            pack.slice(start..end)
        } else {
            self.client.get_file_bytes(creds, &part.file_id).await?
        };
        let actual_hash = sha256_hex(&bytes);
        if actual_hash != part.cipher_sha256 {
            return Err(AppError::IntegrityMismatch(format!(
                "Encrypted part {} SHA-256 mismatch (expected {}, got {})",
                part.index, part.cipher_sha256, actual_hash
            )));
        }
        Ok(bytes)
    }

    async fn download_range_bytes(
        &self,
        creds: &TelegramCredentials,
        parts: &[TelegramPart],
        start: u64,
        end: u64,
    ) -> Result<Vec<u8>, AppError> {
        if start > end {
            return Err(AppError::RangeNotSatisfiable(
                "Invalid byte range".to_string(),
            ));
        }

        let mut sorted = parts.to_vec();
        sorted.sort_by_key(|p| p.index);

        let mut out = Vec::with_capacity((end - start + 1) as usize);
        for part in &sorted {
            if part.size == 0 || part.end_offset < start || part.start_offset > end {
                continue;
            }
            let part_bytes = self.download_part_verified(creds, part).await?;
            let local_start = start.saturating_sub(part.start_offset) as usize;
            let local_end = (end.min(part.end_offset) - part.start_offset) as usize;
            if local_end >= part_bytes.len() || local_start > local_end {
                return Err(AppError::IntegrityMismatch(
                    "Part length mismatch during range slice".to_string(),
                ));
            }
            out.extend_from_slice(&part_bytes[local_start..=local_end]);
        }

        Ok(out)
    }

    async fn get_prev_iv(
        &self,
        creds: &TelegramCredentials,
        parts: &[TelegramPart],
        start: u64,
    ) -> Result<[u8; 16], AppError> {
        let bytes = self.download_range_bytes(creds, parts, start, start + 15).await?;
        bytes
            .try_into()
            .map_err(|_| AppError::IntegrityMismatch("Could not read 16-byte CBC IV".to_string()))
    }

    async fn remove_chunks(
        &self,
        creds: &TelegramCredentials,
        parts: &[TelegramPart],
    ) -> DeleteChunksReport {
        let mut deleted_parts = 0usize;
        let mut undeletable_parts = Vec::new();

        for part in parts {
            let older_than_48h = is_older_than_48h(part.sent_at);
            match self.client.delete_message(creds, part.message_id).await {
                Ok(()) => {
                    deleted_parts += 1;
                }
                Err(reason) => {
                    undeletable_parts.push(UndeletablePart {
                        index: part.index,
                        message_id: part.message_id,
                        file_id: part.file_id.clone(),
                        sent_at: part.sent_at.to_chrono().to_rfc3339(),
                        reason,
                        older_than_48_hours: older_than_48h,
                    });
                }
            }
        }

        DeleteChunksReport {
            attempted_parts: parts.len(),
            deleted_parts,
            deleted_from_telegram: undeletable_parts.is_empty(),
            undeletable_parts,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::normalize_chat_id_candidates;

    #[test]
    fn normalizes_telegram_web_links_and_bare_ids() {
        assert_eq!(
            normalize_chat_id_candidates("https://web.telegram.org/k/#-1234567890"),
            vec!["-1234567890", "-1001234567890"]
        );
        assert_eq!(
            normalize_chat_id_candidates("https://t.me/c/6072888823/12"),
            vec!["-1006072888823"]
        );
        assert_eq!(
            normalize_chat_id_candidates("6072888823"),
            vec!["6072888823", "-1006072888823", "-6072888823"]
        );
        assert_eq!(
            normalize_chat_id_candidates(" -1006072888823 "),
            vec!["-1006072888823"]
        );
    }
}
