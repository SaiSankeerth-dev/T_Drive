use std::{collections::HashMap, sync::Arc, time::Instant};
use mongodb::{
    bson::doc,
    options::{Collation, IndexOptions},
    Client, Collection, Database, IndexModel,
};
use tokio::sync::{broadcast, Mutex, RwLock};

use crate::{
    config::AppConfig,
    error::AppError,
    models::{
        ActivityEventDoc, CompanionItemDoc, ComputerDeviceDoc, DeletedTombstoneDoc,
        FileCommentDoc, FileContentDoc, FileDoc, FileVersionDoc, FolderDoc, FormResponseDoc,
        PasswordResetTokenDoc, ProjectWorkspaceDoc, SharedDriveDoc, ThumbnailDoc, UploadSessionDoc,
        UserDoc,
    },
    storage::{telegram::TelegramStorage, TelegramCredentials},
};

#[derive(Debug, Clone)]
pub struct CollabRoom {
    pub tx: broadcast::Sender<String>,
    pub draft_content: Option<String>,
    pub rev: u64,
    pub last_editor_email: Option<String>,
}

#[derive(Clone)]
pub struct AppState {
    pub config: AppConfig,
    pub db: Database,
    pub storage: TelegramStorage,
    pub vault_sync_lock: Arc<Mutex<()>>,
    pub vault_sync_gen: Arc<Mutex<HashMap<String, u64>>>,
    pub collab_rooms: Arc<RwLock<HashMap<String, CollabRoom>>>,
    pub auth_rate_limits: Arc<Mutex<HashMap<String, (u32, Instant)>>>,
    pub token_versions: Arc<RwLock<HashMap<String, u64>>>,
    pub upload_locks: Arc<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>>,
    pub storage_summary_cache: Arc<RwLock<HashMap<String, (Instant, serde_json::Value)>>>,
}

impl AppState {
    pub async fn init(config: AppConfig) -> Result<Self, AppError> {
        let client = Client::with_uri_str(&config.mongodb_url).await?;
        let db_name = client
            .default_database()
            .map(|d| d.name().to_string())
            .unwrap_or_else(|| "tdrive".to_string());
        let db = client.database(&db_name);

        // Verify connectivity immediately
        db.run_command(doc! { "ping": 1 }).await?;

        let state = Self {
            config,
            db,
            storage: TelegramStorage::new(),
            vault_sync_lock: Arc::new(Mutex::new(())),
            vault_sync_gen: Arc::new(Mutex::new(HashMap::new())),
            collab_rooms: Arc::new(RwLock::new(HashMap::new())),
            auth_rate_limits: Arc::new(Mutex::new(HashMap::new())),
            token_versions: Arc::new(RwLock::new(HashMap::new())),
            upload_locks: Arc::new(Mutex::new(HashMap::new())),
            storage_summary_cache: Arc::new(RwLock::new(HashMap::new())),
        };
        state.ensure_indexes().await?;
        Ok(state)
    }

    pub async fn check_rate_limit(
        &self,
        key: &str,
        max_attempts: u32,
        window_secs: u64,
    ) -> Result<(), AppError> {
        let mut map = self.auth_rate_limits.lock().await;
        if let Some((count, first_ts)) = map.get(key) {
            if first_ts.elapsed().as_secs() < window_secs {
                if *count >= max_attempts {
                    return Err(AppError::TooManyRequests(
                        "Too many failed attempts. Please wait a minute and try again.".to_string(),
                    ));
                }
            } else {
                map.remove(key);
            }
        }
        Ok(())
    }

    pub async fn record_failed_attempt(&self, key: &str, window_secs: u64) {
        let mut map = self.auth_rate_limits.lock().await;
        if map.len() > 10_000 {
            map.retain(|_, (_, ts)| ts.elapsed().as_secs() < window_secs);
        }
        let now = Instant::now();
        match map.get_mut(key) {
            Some((count, first_ts)) if first_ts.elapsed().as_secs() < window_secs => {
                *count = count.saturating_add(1);
            }
            _ => {
                map.insert(key.to_string(), (1, now));
            }
        }
    }

    pub async fn clear_rate_limit(&self, key: &str) {
        self.auth_rate_limits.lock().await.remove(key);
    }

    pub async fn session_upload_lock(&self, session_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut guard = self.upload_locks.lock().await;
        if guard.len() > 2048 {
            guard.retain(|_, lock| Arc::strong_count(lock) > 1);
        }
        guard
            .entry(session_id.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    pub async fn set_token_version_cache(&self, user_id: &str, version: u64) {
        let mut guard = self.token_versions.write().await;
        if guard.len() > 10_000 {
            guard.clear();
        }
        guard.insert(user_id.to_string(), version);
    }

    pub async fn get_user_token_version(&self, user_id: &str) -> Result<Option<u64>, AppError> {
        if let Some(v) = self.token_versions.read().await.get(user_id).copied() {
            return Ok(Some(v));
        }
        let Ok(oid) = bson::oid::ObjectId::parse_str(user_id) else {
            return Ok(None);
        };
        let Some(user) = self.users().find_one(doc! { "_id": oid }).await? else {
            return Ok(None);
        };
        self.set_token_version_cache(user_id, user.token_version)
            .await;
        Ok(Some(user.token_version))
    }

    pub async fn invalidate_storage_cache(&self, user_id: &str) {
        self.storage_summary_cache.write().await.remove(user_id);
    }

    pub fn file_contents(&self) -> Collection<FileContentDoc> {
        self.db.collection("file_contents")
    }

    pub fn shared_drives(&self) -> Collection<SharedDriveDoc> {
        self.db.collection("shared_drives")
    }

    pub fn password_resets(&self) -> Collection<PasswordResetTokenDoc> {
        self.db.collection("password_reset_tokens")
    }

    pub fn comments(&self) -> Collection<FileCommentDoc> {
        self.db.collection("file_comments")
    }

    pub fn form_responses(&self) -> Collection<FormResponseDoc> {
        self.db.collection("form_responses")
    }

    pub fn companion_items(&self) -> Collection<CompanionItemDoc> {
        self.db.collection("companion_items")
    }

    pub fn versions(&self) -> Collection<FileVersionDoc> {
        self.db.collection("file_versions")
    }

    pub fn projects(&self) -> Collection<ProjectWorkspaceDoc> {
        self.db.collection("projects")
    }

    pub fn computers(&self) -> Collection<ComputerDeviceDoc> {
        self.db.collection("computer_devices")
    }

    pub fn users(&self) -> Collection<UserDoc> {
        self.db.collection("users")
    }

    pub fn files(&self) -> Collection<FileDoc> {
        self.db.collection("fs.files")
    }

    pub fn folders(&self) -> Collection<FolderDoc> {
        self.db.collection("folders")
    }

    pub fn thumbnails(&self) -> Collection<ThumbnailDoc> {
        self.db.collection("thumbnails")
    }

    pub fn tombstones(&self) -> Collection<DeletedTombstoneDoc> {
        self.db.collection("deleted_tombstones")
    }

    pub fn upload_sessions(&self) -> Collection<UploadSessionDoc> {
        self.db.collection("upload_sessions")
    }

    pub fn activities(&self) -> Collection<ActivityEventDoc> {
        self.db.collection("activity_logs")
    }

    pub fn require_telegram_creds(&self) -> Result<TelegramCredentials, AppError> {
        let (token, chat_id) = self.config.telegram_credentials().ok_or_else(|| {
            AppError::TelegramNotConfigured(
                "Telegram storage is not configured. Connect your Telegram bot in T-Drive setup or set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env."
                    .to_string(),
            )
        })?;

        Ok(TelegramCredentials {
            bot_token: token.to_string(),
            chat_id: chat_id.to_string(),
            api_base: self.config.telegram_api_base.clone(),
        })
    }

    pub async fn resolve_telegram_creds(
        &self,
        user_id: Option<&str>,
        user_key: Option<&[u8; 32]>,
    ) -> Result<TelegramCredentials, AppError> {
        if let (Some(uid), Some(ukey)) = (user_id, user_key) {
            if let Ok(oid) = bson::oid::ObjectId::parse_str(uid) {
                if let Some(user) = self.users().find_one(doc! { "_id": oid }).await? {
                    if let Some(tcfg) = user.telegram_config {
                        let token_bytes = crate::crypto::unwrap_bytes(
                            ukey,
                            &tcfg.encrypted_bot_token.bytes,
                            &tcfg.encrypted_bot_token_nonce.bytes,
                        )?;
                        let bot_token = String::from_utf8(token_bytes).map_err(|_| {
                            AppError::Internal("Decrypted bot token is not valid UTF-8".to_string())
                        })?;
                        if tcfg.chat_id.trim().is_empty() {
                            return Err(AppError::BadRequest(
                                "Telegram Bot is connected, but no Chat ID is set yet. Add your bot to a private group and send /start, or enter Chat ID in Settings -> Storage Vault."
                                    .to_string(),
                            ));
                        }
                        return Ok(TelegramCredentials {
                            bot_token,
                            chat_id: tcfg.chat_id,
                            api_base: tcfg
                                .api_base
                                .filter(|s| !s.trim().is_empty())
                                .unwrap_or_else(|| self.config.telegram_api_base.clone()),
                        });
                    }
                }
            }
        }
        self.require_telegram_creds()
    }

    pub async fn ensure_indexes(&self) -> Result<(), AppError> {
        self.users()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "email": 1 })
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
            )
            .await?;

        let ci_collation = Collation::builder().locale("en").strength(mongodb::options::CollationStrength::Secondary).build();

        self.files()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "metadata.owner": 1, "metadata.parent": 1, "filename": 1 })
                    .options(IndexOptions::builder().collation(ci_collation).build())
                    .build(),
            )
            .await?;

        self.files()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "metadata.owner": 1, "metadata.trashed": 1, "metadata.starred": 1, "uploadDate": -1 })
                    .build(),
            )
            .await?;

        self.files()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "metadata.telegramParts.fileId": 1 })
                    .build(),
            )
            .await?;

        self.files()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "metadata.owner": 1, "metadata.telegramChatId": 1, "metadata.sha256": 1, "metadata.size": 1 })
                    .build(),
            )
            .await?;

        self.files()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "metadata.owner": 1, "metadata.trashed": 1, "metadata.size": -1 })
                    .build(),
            )
            .await?;

        self.folders()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "owner": 1, "parent": 1, "trashed": 1, "starred": 1 })
                    .build(),
            )
            .await?;

        self.thumbnails()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "owner": 1 })
                    .build(),
            )
            .await?;

        self.tombstones()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "owner": 1, "chatId": 1, "messageId": 1 })
                    .build(),
            )
            .await?;

        self.upload_sessions()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "owner": 1, "updatedAt": -1 })
                    .build(),
            )
            .await?;

        self.activities()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "itemId": 1, "createdAt": -1 })
                    .build(),
            )
            .await?;

        self.comments()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "fileId": 1, "createdAt": 1 })
                    .build(),
            )
            .await?;

        self.form_responses()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "fileId": 1, "createdAt": -1 })
                    .build(),
            )
            .await?;

        self.companion_items()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "owner": 1, "kind": 1, "updatedAt": -1 })
                    .build(),
            )
            .await?;

        self.versions()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "fileId": 1, "version": -1 })
                    .build(),
            )
            .await?;

        self.projects()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "owner": 1, "createdAt": -1 })
                    .build(),
            )
            .await?;

        self.files()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "metadata.owner": 1, "metadata.trashed": 1, "metadata.size": -1, "uploadDate": -1 })
                    .build(),
            )
            .await?;

        self.files()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "metadata.sharedDriveId": 1, "metadata.parent": 1, "metadata.trashed": 1 })
                    .build(),
            )
            .await?;

        self.folders()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "sharedDriveId": 1, "parent": 1, "trashed": 1 })
                    .build(),
            )
            .await?;

        self.file_contents()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "fileId": 1 })
                    .options(IndexOptions::builder().unique(true).build())
                    .build(),
            )
            .await?;

        self.file_contents()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "owner": 1 })
                    .build(),
            )
            .await?;

        self.file_contents()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "filename": "text", "text": "text" })
                    .build(),
            )
            .await?;

        self.shared_drives()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "owner": 1 })
                    .build(),
            )
            .await?;

        self.shared_drives()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "members.userId": 1 })
                    .build(),
            )
            .await?;

        self.password_resets()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "tokenHash": 1 })
                    .build(),
            )
            .await?;

        self.computers()
            .create_index(
                IndexModel::builder()
                    .keys(doc! { "owner": 1, "lastSyncedAt": -1 })
                    .build(),
            )
            .await?;

        Ok(())
    }
}
