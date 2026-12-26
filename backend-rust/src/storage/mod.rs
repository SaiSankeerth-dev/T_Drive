pub mod telegram;

use async_trait::async_trait;
use bson::DateTime;
use bytes::Bytes;
use futures_util::Stream;
use std::pin::Pin;

use crate::{error::AppError, models::TelegramPart};

pub const TELEGRAM_PART_MAX_BYTES: usize = 19 * 1024 * 1024; // 19 MB (< 20 MB Bot API getFile limit)
pub const LOCAL_BOT_API_PART_MAX_BYTES: usize = 256 * 1024 * 1024; // 256 MB max chunk size when using Local Bot API server
pub const TELEGRAM_FAST_CHUNK_BYTES: usize = 4 * 1024 * 1024; // 4 MB parallel pipeline chunk target (16-byte aligned)

pub type BoxByteStream = Pin<Box<dyn Stream<Item = Result<Bytes, AppError>> + Send>>;

#[derive(Debug, Clone)]
pub struct TelegramCredentials {
    pub bot_token: String,
    pub chat_id: String,
    pub api_base: String,
}

impl TelegramCredentials {
    pub fn is_local_bot_api(&self) -> bool {
        !self.api_base.contains("api.telegram.org")
    }
}

#[derive(Debug, Clone)]
pub struct StoredObject {
    pub chat_id: String,
    pub total_ciphertext_bytes: u64,
    pub parts: Vec<TelegramPart>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct UndeletablePart {
    pub index: u32,
    #[serde(rename = "messageId")]
    pub message_id: i64,
    #[serde(rename = "fileId")]
    pub file_id: String,
    #[serde(rename = "sentAt")]
    pub sent_at: String,
    pub reason: String,
    #[serde(rename = "olderThan48Hours")]
    pub older_than_48_hours: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct DeleteChunksReport {
    #[serde(rename = "attemptedParts")]
    pub attempted_parts: usize,
    #[serde(rename = "deletedParts")]
    pub deleted_parts: usize,
    #[serde(rename = "deletedFromTelegram")]
    pub deleted_from_telegram: bool,
    #[serde(rename = "undeletableParts")]
    pub undeletable_parts: Vec<UndeletablePart>,
}

#[async_trait]
pub trait StorageActions: Send + Sync {
    async fn upload_ciphertext_stream(
        &self,
        creds: &TelegramCredentials,
        file_label: &str,
        stream: BoxByteStream,
    ) -> Result<StoredObject, AppError>;

    async fn upload_ciphertext_bytes(
        &self,
        creds: &TelegramCredentials,
        file_label: &str,
        ciphertext: Bytes,
    ) -> Result<StoredObject, AppError>;

    async fn download_part_verified(
        &self,
        creds: &TelegramCredentials,
        part: &TelegramPart,
    ) -> Result<Bytes, AppError>;

    async fn download_range_bytes(
        &self,
        creds: &TelegramCredentials,
        parts: &[TelegramPart],
        start: u64,
        end: u64,
    ) -> Result<Vec<u8>, AppError>;

    async fn get_prev_iv(
        &self,
        creds: &TelegramCredentials,
        parts: &[TelegramPart],
        start: u64,
    ) -> Result<[u8; 16], AppError>;

    async fn remove_chunks(
        &self,
        creds: &TelegramCredentials,
        parts: &[TelegramPart],
    ) -> DeleteChunksReport;
}

pub fn is_older_than_48h(sent_at: DateTime) -> bool {
    let age = chrono::Utc::now() - sent_at.to_chrono();
    age >= chrono::Duration::hours(48)
}
