use bson::{oid::ObjectId, Binary, DateTime};
use serde::{Deserialize, Serialize};

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RefreshTokenEntry {
    pub uuid: String,
    pub token_hash: String,
    pub time: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserTelegramConfig {
    #[serde(rename = "encryptedBotToken")]
    pub encrypted_bot_token: Binary,
    #[serde(rename = "encryptedBotTokenNonce")]
    pub encrypted_bot_token_nonce: Binary,
    #[serde(rename = "chatId")]
    pub chat_id: String,
    #[serde(rename = "botUsername", skip_serializing_if = "Option::is_none")]
    pub bot_username: Option<String>,
    #[serde(rename = "apiBase", default, skip_serializing_if = "Option::is_none")]
    pub api_base: Option<String>,
    #[serde(rename = "updatedAt")]
    pub updated_at: DateTime,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    pub email: String,
    #[serde(rename = "passwordHash")]
    pub password_hash: String,
    #[serde(rename = "kdfSalt")]
    pub kdf_salt: Binary,
    #[serde(rename = "wrappedUserKey")]
    pub wrapped_user_key: Binary,
    #[serde(rename = "wrappedUserKeyNonce")]
    pub wrapped_user_key_nonce: Binary,
    #[serde(rename = "telegramConfig", default, skip_serializing_if = "Option::is_none")]
    pub telegram_config: Option<UserTelegramConfig>,
    #[serde(default)]
    pub tokens: Vec<RefreshTokenEntry>,
    #[serde(rename = "tempTokens", default)]
    pub temp_tokens: Vec<RefreshTokenEntry>,
    #[serde(rename = "tokenVersion", default)]
    pub token_version: u64,
    #[serde(rename = "emailNotifications", default)]
    pub email_notifications: bool,
    #[serde(rename = "preferredLanguage", default, skip_serializing_if = "Option::is_none")]
    pub preferred_language: Option<String>,
    #[serde(rename = "emailVerified", default)]
    pub email_verified: bool,
    #[serde(rename = "totpEnabled", default)]
    pub totp_enabled: bool,
    #[serde(rename = "totpSecret", default, skip_serializing_if = "Option::is_none")]
    pub totp_secret: Option<String>,
    #[serde(rename = "totpRecoveryHashes", default)]
    pub totp_recovery_hashes: Vec<String>,
    #[serde(rename = "telegramBotUpdateOffset", default)]
    pub telegram_bot_update_offset: i64,
    #[serde(rename = "createdAt")]
    pub created_at: DateTime,
    #[serde(rename = "updatedAt")]
    pub updated_at: DateTime,
}

#[derive(Debug, Clone, Serialize)]
pub struct UserPublicDto {
    #[serde(rename = "_id")]
    pub id: String,
    pub email: String,
    #[serde(rename = "emailVerified")]
    pub email_verified: bool,
    #[serde(rename = "totpEnabled")]
    pub totp_enabled: bool,
    #[serde(rename = "telegramConfigured")]
    pub telegram_configured: bool,
    #[serde(rename = "emailNotifications")]
    pub email_notifications: bool,
    #[serde(rename = "preferredLanguage", skip_serializing_if = "Option::is_none")]
    pub preferred_language: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
}

impl From<&UserDoc> for UserPublicDto {
    fn from(u: &UserDoc) -> Self {
        Self {
            id: u.id.to_hex(),
            email: u.email.clone(),
            email_verified: u.email_verified,
            totp_enabled: u.totp_enabled,
            telegram_configured: u.telegram_config.is_some(),
            email_notifications: u.email_notifications,
            preferred_language: u.preferred_language.clone(),
            created_at: u.created_at.to_chrono().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelegramPart {
    pub index: u32,
    #[serde(rename = "messageId")]
    pub message_id: i64,
    #[serde(rename = "fileId")]
    pub file_id: String,
    #[serde(rename = "fileUniqueId")]
    pub file_unique_id: String,
    pub size: u64,
    #[serde(rename = "startOffset")]
    pub start_offset: u64,
    #[serde(rename = "endOffset")]
    pub end_offset: u64,
    #[serde(rename = "cipherSha256")]
    pub cipher_sha256: String,
    #[serde(rename = "sentAt")]
    pub sent_at: DateTime,
    #[serde(default, rename = "packOffset", skip_serializing_if = "Option::is_none")]
    pub pack_offset: Option<u64>,
    #[serde(default, rename = "packLength", skip_serializing_if = "Option::is_none")]
    pub pack_length: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharedUserGrant {
    #[serde(rename = "userId")]
    pub user_id: String,
    pub email: String,
    pub role: String, // "viewer" | "editor"
    #[serde(rename = "grantedAt")]
    pub granted_at: DateTime,
    #[serde(rename = "wrappedBundle")]
    pub wrapped_bundle: Binary,
    #[serde(rename = "wrappedNonce")]
    pub wrapped_nonce: Binary,
}

#[derive(Debug, Clone, Serialize)]
pub struct SharedUserGrantDto {
    #[serde(rename = "userId")]
    pub user_id: String,
    pub email: String,
    pub role: String,
    #[serde(rename = "grantedAt")]
    pub granted_at: String,
}

impl From<&SharedUserGrant> for SharedUserGrantDto {
    fn from(g: &SharedUserGrant) -> Self {
        Self {
            user_id: g.user_id.clone(),
            email: g.email.clone(),
            role: g.role.clone(),
            granted_at: g.granted_at.to_chrono().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileMetadata {
    pub owner: String,
    pub parent: String,
    #[serde(rename = "parentList")]
    pub parent_list: String,
    #[serde(rename = "hasThumbnail")]
    pub has_thumbnail: bool,
    #[serde(rename = "isVideo")]
    pub is_video: bool,
    #[serde(rename = "thumbnailID", skip_serializing_if = "Option::is_none")]
    pub thumbnail_id: Option<String>,
    pub size: u64,
    #[serde(rename = "IV")]
    pub iv: Binary,
    #[serde(rename = "wrappedDek")]
    pub wrapped_dek: Binary,
    #[serde(rename = "wrappedDekNonce")]
    pub wrapped_dek_nonce: Binary,
    #[serde(rename = "linkType", skip_serializing_if = "Option::is_none")]
    pub link_type: Option<String>,
    #[serde(rename = "linkHash", skip_serializing_if = "Option::is_none")]
    pub link_hash: Option<String>,
    #[serde(rename = "shareWrappedDek", skip_serializing_if = "Option::is_none")]
    pub share_wrapped_dek: Option<Binary>,
    #[serde(rename = "shareWrappedDekNonce", skip_serializing_if = "Option::is_none")]
    pub share_wrapped_dek_nonce: Option<Binary>,
    #[serde(rename = "linkExpiresAt", default, skip_serializing_if = "Option::is_none")]
    pub link_expires_at: Option<DateTime>,
    #[serde(rename = "linkPasswordHash", default, skip_serializing_if = "Option::is_none")]
    pub link_password_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trashed: Option<bool>,
    #[serde(default)]
    pub starred: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(rename = "shortcutTargetId", default, skip_serializing_if = "Option::is_none")]
    pub shortcut_target_id: Option<String>,
    #[serde(rename = "sharedWith", default)]
    pub shared_with: Vec<SharedUserGrant>,
    #[serde(rename = "lastOpenedAt", skip_serializing_if = "Option::is_none")]
    pub last_opened_at: Option<DateTime>,
    #[serde(rename = "mimeType", skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    pub sha256: String,
    #[serde(rename = "telegramChatId")]
    pub telegram_chat_id: String,
    #[serde(rename = "telegramParts")]
    pub telegram_parts: Vec<TelegramPart>,
    #[serde(rename = "processingFile", skip_serializing_if = "Option::is_none")]
    pub processing_file: Option<bool>,
    #[serde(rename = "vaultWrappedDek", default, skip_serializing_if = "Option::is_none")]
    pub vault_wrapped_dek: Option<Binary>,
    #[serde(rename = "vaultWrappedDekNonce", default, skip_serializing_if = "Option::is_none")]
    pub vault_wrapped_dek_nonce: Option<Binary>,
    #[serde(rename = "syncId", default, skip_serializing_if = "Option::is_none")]
    pub sync_id: Option<String>,
    #[serde(rename = "partEncryption", default, skip_serializing_if = "Option::is_none")]
    pub part_encryption: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compression: Option<String>,
    #[serde(rename = "editorsCanShare", default = "default_true")]
    pub editors_can_share: bool,
    #[serde(rename = "viewersCanDownload", default = "default_true")]
    pub viewers_can_download: bool,
    #[serde(rename = "trashedAt", default, skip_serializing_if = "Option::is_none")]
    pub trashed_at: Option<DateTime>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spam: Option<bool>,
    #[serde(rename = "dismissedSuggestion", default)]
    pub dismissed_suggestion: bool,
    #[serde(rename = "projectIds", default)]
    pub project_ids: Vec<String>,
    #[serde(rename = "computerId", default, skip_serializing_if = "Option::is_none")]
    pub computer_id: Option<String>,
    #[serde(rename = "sharedDriveId", default, skip_serializing_if = "Option::is_none")]
    pub shared_drive_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    pub length: u64,
    #[serde(rename = "uploadDate")]
    pub upload_date: DateTime,
    pub filename: String,
    pub metadata: FileMetadata,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileMetadataDto {
    pub owner: String,
    pub parent: String,
    #[serde(rename = "parentList")]
    pub parent_list: String,
    #[serde(rename = "hasThumbnail")]
    pub has_thumbnail: bool,
    #[serde(rename = "isVideo")]
    pub is_video: bool,
    #[serde(rename = "thumbnailID", skip_serializing_if = "Option::is_none")]
    pub thumbnail_id: Option<String>,
    pub size: u64,
    #[serde(rename = "linkType", skip_serializing_if = "Option::is_none")]
    pub link_type: Option<String>,
    #[serde(rename = "hasLink")]
    pub has_link: bool,
    #[serde(rename = "linkExpiresAt", skip_serializing_if = "Option::is_none")]
    pub link_expires_at: Option<String>,
    #[serde(rename = "linkPasswordProtected")]
    pub link_password_protected: bool,
    pub trashed: Option<bool>,
    pub starred: bool,
    pub locked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(rename = "shortcutTargetId", skip_serializing_if = "Option::is_none")]
    pub shortcut_target_id: Option<String>,
    #[serde(rename = "sharedWith")]
    pub shared_with: Vec<SharedUserGrantDto>,
    #[serde(rename = "editorsCanShare")]
    pub editors_can_share: bool,
    #[serde(rename = "viewersCanDownload")]
    pub viewers_can_download: bool,
    #[serde(rename = "trashedAt", skip_serializing_if = "Option::is_none")]
    pub trashed_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spam: Option<bool>,
    #[serde(rename = "dismissedSuggestion")]
    pub dismissed_suggestion: bool,
    #[serde(rename = "projectIds")]
    pub project_ids: Vec<String>,
    #[serde(rename = "computerId", skip_serializing_if = "Option::is_none")]
    pub computer_id: Option<String>,
    #[serde(rename = "sharedDriveId", skip_serializing_if = "Option::is_none")]
    pub shared_drive_id: Option<String>,
    #[serde(rename = "lastOpenedAt", skip_serializing_if = "Option::is_none")]
    pub last_opened_at: Option<String>,
    #[serde(rename = "mimeType", skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    pub sha256: String,
    #[serde(rename = "partCount")]
    pub part_count: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileDto {
    #[serde(rename = "_id")]
    pub id: String,
    pub length: u64,
    #[serde(rename = "uploadDate")]
    pub upload_date: String,
    pub filename: String,
    pub metadata: FileMetadataDto,
}

impl From<&FileDoc> for FileDto {
    fn from(f: &FileDoc) -> Self {
        Self {
            id: f.id.to_hex(),
            length: f.length,
            upload_date: f.upload_date.to_chrono().to_rfc3339(),
            filename: f.filename.clone(),
            metadata: FileMetadataDto {
                owner: f.metadata.owner.clone(),
                parent: f.metadata.parent.clone(),
                parent_list: f.metadata.parent_list.clone(),
                has_thumbnail: f.metadata.has_thumbnail,
                is_video: f.metadata.is_video,
                thumbnail_id: f.metadata.thumbnail_id.clone(),
                size: f.metadata.size,
                link_type: f.metadata.link_type.clone(),
                has_link: f.metadata.link_hash.is_some(),
                link_expires_at: f
                    .metadata
                    .link_expires_at
                    .map(|d| d.to_chrono().to_rfc3339()),
                link_password_protected: f.metadata.link_password_hash.is_some(),
                trashed: f.metadata.trashed,
                starred: f.metadata.starred,
                locked: f.metadata.locked,
                description: f.metadata.description.clone(),
                shortcut_target_id: f.metadata.shortcut_target_id.clone(),
                shared_with: f
                    .metadata
                    .shared_with
                    .iter()
                    .map(SharedUserGrantDto::from)
                    .collect(),
                editors_can_share: f.metadata.editors_can_share,
                viewers_can_download: f.metadata.viewers_can_download,
                trashed_at: f.metadata.trashed_at.map(|d| d.to_chrono().to_rfc3339()),
                spam: f.metadata.spam,
                dismissed_suggestion: f.metadata.dismissed_suggestion,
                project_ids: f.metadata.project_ids.clone(),
                computer_id: f.metadata.computer_id.clone(),
                shared_drive_id: f.metadata.shared_drive_id.clone(),
                last_opened_at: f
                    .metadata
                    .last_opened_at
                    .map(|d| d.to_chrono().to_rfc3339()),
                mime_type: f.metadata.mime_type.clone(),
                sha256: f.metadata.sha256.clone(),
                part_count: f.metadata.telegram_parts.len(),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PublicFileMetadataDto {
    pub size: u64,
    #[serde(rename = "linkType", skip_serializing_if = "Option::is_none")]
    pub link_type: Option<String>,
    #[serde(rename = "hasLink")]
    pub has_link: bool,
    #[serde(rename = "linkExpiresAt", skip_serializing_if = "Option::is_none")]
    pub link_expires_at: Option<String>,
    #[serde(rename = "linkPasswordProtected")]
    pub link_password_protected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime_type_unlocked: Option<String>,
}

/// Minimal DTO serialized on unauthenticated public share endpoints so owner IDs,
/// collaborator emails, internal folder paths, and file hashes are never leaked.
#[derive(Debug, Clone, Serialize)]
pub struct PublicFileDto {
    #[serde(rename = "_id")]
    pub id: String,
    #[serde(rename = "uploadDate")]
    pub upload_date: String,
    pub filename: String,
    pub metadata: PublicFileMetadataDto,
}

impl PublicFileDto {
    pub fn from_file(f: &FileDoc, unlocked: bool) -> Self {
        Self {
            id: f.id.to_hex(),
            upload_date: f.upload_date.to_chrono().to_rfc3339(),
            filename: if unlocked {
                f.filename.clone()
            } else {
                "Password-protected file".to_string()
            },
            metadata: PublicFileMetadataDto {
                size: if unlocked { f.metadata.size } else { 0 },
                link_type: f.metadata.link_type.clone(),
                has_link: f.metadata.link_hash.is_some(),
                link_expires_at: f
                    .metadata
                    .link_expires_at
                    .map(|d| d.to_chrono().to_rfc3339()),
                link_password_protected: f.metadata.link_password_hash.is_some(),
                mime_type_unlocked: if unlocked {
                    f.metadata.mime_type.clone()
                } else {
                    None
                },
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    pub name: String,
    pub parent: String,
    pub owner: String,
    #[serde(rename = "parentList")]
    pub parent_list: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trashed: Option<bool>,
    #[serde(default)]
    pub starred: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(rename = "syncId", default, skip_serializing_if = "Option::is_none")]
    pub sync_id: Option<String>,
    #[serde(rename = "trashedAt", default, skip_serializing_if = "Option::is_none")]
    pub trashed_at: Option<DateTime>,
    #[serde(rename = "projectIds", default)]
    pub project_ids: Vec<String>,
    #[serde(rename = "computerId", default, skip_serializing_if = "Option::is_none")]
    pub computer_id: Option<String>,
    #[serde(rename = "sharedDriveId", default, skip_serializing_if = "Option::is_none")]
    pub shared_drive_id: Option<String>,
    #[serde(rename = "sharedWith", default)]
    pub shared_with: Vec<SharedUserGrant>,
    #[serde(rename = "createdAt")]
    pub created_at: DateTime,
    #[serde(rename = "updatedAt")]
    pub updated_at: DateTime,
}

#[derive(Debug, Clone, Serialize)]
pub struct FolderDto {
    #[serde(rename = "_id")]
    pub id: String,
    pub name: String,
    pub parent: String,
    pub owner: String,
    #[serde(rename = "parentList")]
    pub parent_list: Vec<String>,
    pub trashed: Option<bool>,
    #[serde(rename = "trashedAt", skip_serializing_if = "Option::is_none")]
    pub trashed_at: Option<String>,
    pub starred: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(rename = "projectIds")]
    pub project_ids: Vec<String>,
    #[serde(rename = "computerId", skip_serializing_if = "Option::is_none")]
    pub computer_id: Option<String>,
    #[serde(rename = "sharedDriveId", skip_serializing_if = "Option::is_none")]
    pub shared_drive_id: Option<String>,
    #[serde(rename = "sharedWith")]
    pub shared_with: Vec<SharedUserGrantDto>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

impl From<&FolderDoc> for FolderDto {
    fn from(f: &FolderDoc) -> Self {
        Self {
            id: f.id.to_hex(),
            name: f.name.clone(),
            parent: f.parent.clone(),
            owner: f.owner.clone(),
            parent_list: f.parent_list.clone(),
            trashed: f.trashed,
            trashed_at: f.trashed_at.map(|d| d.to_chrono().to_rfc3339()),
            starred: f.starred,
            color: f.color.clone(),
            project_ids: f.project_ids.clone(),
            computer_id: f.computer_id.clone(),
            shared_drive_id: f.shared_drive_id.clone(),
            shared_with: f
                .shared_with
                .iter()
                .map(SharedUserGrantDto::from)
                .collect(),
            created_at: f.created_at.to_chrono().to_rfc3339(),
            updated_at: f.updated_at.to_chrono().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectWorkspaceDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    pub owner: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: DateTime,
    #[serde(rename = "updatedAt")]
    pub updated_at: DateTime,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProjectWorkspaceDto {
    #[serde(rename = "_id")]
    pub id: String,
    pub name: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

impl From<&ProjectWorkspaceDoc> for ProjectWorkspaceDto {
    fn from(p: &ProjectWorkspaceDoc) -> Self {
        Self {
            id: p.id.to_hex(),
            name: p.name.clone(),
            description: p.description.clone(),
            color: p.color.clone(),
            created_at: p.created_at.to_chrono().to_rfc3339(),
            updated_at: p.updated_at.to_chrono().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComputerDeviceDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    pub owner: String,
    pub name: String,
    #[serde(rename = "folderName")]
    pub folder_name: String,
    #[serde(rename = "rootFolderId")]
    pub root_folder_id: String,
    #[serde(rename = "syncedFileCount")]
    pub synced_file_count: u64,
    #[serde(rename = "lastSyncedAt")]
    pub last_synced_at: DateTime,
    #[serde(rename = "createdAt")]
    pub created_at: DateTime,
}

#[derive(Debug, Clone, Serialize)]
pub struct ComputerDeviceDto {
    #[serde(rename = "_id")]
    pub id: String,
    pub name: String,
    #[serde(rename = "folderName")]
    pub folder_name: String,
    #[serde(rename = "rootFolderId")]
    pub root_folder_id: String,
    #[serde(rename = "syncedFileCount")]
    pub synced_file_count: u64,
    #[serde(rename = "lastSyncedAt")]
    pub last_synced_at: String,
    #[serde(rename = "createdAt")]
    pub created_at: String,
}

impl From<&ComputerDeviceDoc> for ComputerDeviceDto {
    fn from(c: &ComputerDeviceDoc) -> Self {
        Self {
            id: c.id.to_hex(),
            name: c.name.clone(),
            folder_name: c.folder_name.clone(),
            root_folder_id: c.root_folder_id.clone(),
            synced_file_count: c.synced_file_count,
            last_synced_at: c.last_synced_at.to_chrono().to_rfc3339(),
            created_at: c.created_at.to_chrono().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActivityEventDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    #[serde(rename = "itemId")]
    pub item_id: String,
    #[serde(rename = "actorEmail")]
    pub actor_email: String,
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: DateTime,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActivityEventDto {
    #[serde(rename = "_id")]
    pub id: String,
    #[serde(rename = "itemId")]
    pub item_id: String,
    #[serde(rename = "actorEmail")]
    pub actor_email: String,
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
}

impl From<&ActivityEventDoc> for ActivityEventDto {
    fn from(a: &ActivityEventDoc) -> Self {
        Self {
            id: a.id.to_hex(),
            item_id: a.item_id.clone(),
            actor_email: a.actor_email.clone(),
            action: a.action.clone(),
            detail: a.detail.clone(),
            created_at: a.created_at.to_chrono().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThumbnailDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    pub name: String,
    pub owner: String,
    #[serde(rename = "IV")]
    pub iv: Binary,
    #[serde(rename = "wrappedDek")]
    pub wrapped_dek: Binary,
    #[serde(rename = "wrappedDekNonce")]
    pub wrapped_dek_nonce: Binary,
    #[serde(rename = "telegramChatId")]
    pub telegram_chat_id: String,
    #[serde(rename = "telegramMessageId")]
    pub telegram_message_id: i64,
    #[serde(rename = "telegramFileId")]
    pub telegram_file_id: String,
    #[serde(rename = "telegramFileUniqueId")]
    pub telegram_file_unique_id: String,
    #[serde(rename = "cipherSha256")]
    pub cipher_sha256: String,
    #[serde(rename = "sentAt")]
    pub sent_at: DateTime,
    #[serde(rename = "createdAt")]
    pub created_at: DateTime,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeletedTombstoneDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    pub owner: String,
    #[serde(rename = "fileIdRef")]
    pub file_id_ref: String,
    #[serde(rename = "chatId")]
    pub chat_id: String,
    #[serde(rename = "messageId")]
    pub message_id: i64,
    #[serde(rename = "fileId")]
    pub file_id: String,
    #[serde(rename = "sentAt")]
    pub sent_at: DateTime,
    pub reason: String,
    pub attempts: u32,
    #[serde(rename = "lastAttemptAt")]
    pub last_attempt_at: DateTime,
    #[serde(rename = "createdAt")]
    pub created_at: DateTime,
}

#[derive(Debug, Clone, Serialize)]
pub struct TombstoneDto {
    #[serde(rename = "_id")]
    pub id: String,
    #[serde(rename = "fileIdRef")]
    pub file_id_ref: String,
    #[serde(rename = "messageId")]
    pub message_id: i64,
    #[serde(rename = "sentAt")]
    pub sent_at: String,
    pub reason: String,
    pub attempts: u32,
    #[serde(rename = "lastAttemptAt")]
    pub last_attempt_at: String,
    #[serde(rename = "olderThan48Hours")]
    pub older_than_48_hours: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileCommentDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    #[serde(rename = "fileId")]
    pub file_id: String,
    #[serde(rename = "authorId")]
    pub author_id: String,
    #[serde(rename = "authorEmail")]
    pub author_email: String,
    pub kind: String, // "comment" | "suggestion"
    pub text: String,
    #[serde(rename = "suggestedContent", default, skip_serializing_if = "Option::is_none")]
    pub suggested_content: Option<String>,
    pub status: String, // "open" | "resolved" | "accepted" | "rejected"
    #[serde(rename = "createdAt")]
    pub created_at: DateTime,
    #[serde(rename = "updatedAt")]
    pub updated_at: DateTime,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileCommentDto {
    #[serde(rename = "_id")]
    pub id: String,
    #[serde(rename = "fileId")]
    pub file_id: String,
    #[serde(rename = "authorId")]
    pub author_id: String,
    #[serde(rename = "authorEmail")]
    pub author_email: String,
    pub kind: String,
    pub text: String,
    #[serde(rename = "suggestedContent", skip_serializing_if = "Option::is_none")]
    pub suggested_content: Option<String>,
    pub status: String,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

impl From<&FileCommentDoc> for FileCommentDto {
    fn from(c: &FileCommentDoc) -> Self {
        Self {
            id: c.id.to_hex(),
            file_id: c.file_id.clone(),
            author_id: c.author_id.clone(),
            author_email: c.author_email.clone(),
            kind: c.kind.clone(),
            text: c.text.clone(),
            suggested_content: c.suggested_content.clone(),
            status: c.status.clone(),
            created_at: c.created_at.to_chrono().to_rfc3339(),
            updated_at: c.updated_at.to_chrono().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadSessionDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    pub owner: String,
    pub filename: String,
    pub parent: String,
    #[serde(rename = "parentList")]
    pub parent_list: String,
    #[serde(rename = "mimeType", skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    #[serde(rename = "totalPlainSize")]
    pub total_plain_size: u64,
    #[serde(rename = "partSize")]
    pub part_size: u64,
    #[serde(rename = "totalParts")]
    pub total_parts: u32,
    #[serde(rename = "expectedSha256", default)]
    pub expected_sha256: String,
    #[serde(rename = "partEncryption", default, skip_serializing_if = "Option::is_none")]
    pub part_encryption: Option<String>,
    #[serde(default)]
    pub finalizing: bool,
    #[serde(rename = "IV")]
    pub iv: Binary,
    #[serde(rename = "nextIv")]
    pub next_iv: Binary,
    #[serde(rename = "wrappedDek")]
    pub wrapped_dek: Binary,
    #[serde(rename = "wrappedDekNonce")]
    pub wrapped_dek_nonce: Binary,
    #[serde(rename = "telegramChatId")]
    pub telegram_chat_id: String,
    #[serde(rename = "uploadedBytes")]
    pub uploaded_bytes: u64,
    #[serde(rename = "ciphertextBytes")]
    pub ciphertext_bytes: u64,
    pub parts: Vec<TelegramPart>,
    #[serde(rename = "createdAt")]
    pub created_at: DateTime,
    #[serde(rename = "updatedAt")]
    pub updated_at: DateTime,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FormResponseDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    #[serde(rename = "fileId")]
    pub file_id: String,
    #[serde(rename = "respondentId")]
    pub respondent_id: String,
    #[serde(rename = "respondentEmail")]
    pub respondent_email: String,
    #[serde(rename = "answersJson")]
    pub answers_json: String,
    #[serde(rename = "createdAt")]
    pub created_at: DateTime,
}

#[derive(Debug, Clone, Serialize)]
pub struct FormResponseDto {
    #[serde(rename = "_id")]
    pub id: String,
    #[serde(rename = "fileId")]
    pub file_id: String,
    #[serde(rename = "respondentEmail")]
    pub respondent_email: String,
    pub answers: serde_json::Value,
    #[serde(rename = "createdAt")]
    pub created_at: String,
}

impl From<&FormResponseDoc> for FormResponseDto {
    fn from(r: &FormResponseDoc) -> Self {
        let answers = serde_json::from_str(&r.answers_json).unwrap_or_else(|_| serde_json::json!({}));
        Self {
            id: r.id.to_hex(),
            file_id: r.file_id.clone(),
            respondent_email: r.respondent_email.clone(),
            answers,
            created_at: r.created_at.to_chrono().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompanionItemDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    pub owner: String,
    pub kind: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(rename = "dueAt", default, skip_serializing_if = "Option::is_none")]
    pub due_at: Option<String>,
    #[serde(default)]
    pub completed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: DateTime,
    #[serde(rename = "updatedAt")]
    pub updated_at: DateTime,
}

#[derive(Debug, Clone, Serialize)]
pub struct CompanionItemDto {
    #[serde(rename = "_id")]
    pub id: String,
    pub kind: String,
    pub title: String,
    pub body: String,
    #[serde(rename = "dueAt", skip_serializing_if = "Option::is_none")]
    pub due_at: Option<String>,
    pub completed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub pinned: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meta: Option<String>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

impl From<&CompanionItemDoc> for CompanionItemDto {
    fn from(c: &CompanionItemDoc) -> Self {
        Self {
            id: c.id.to_hex(),
            kind: c.kind.clone(),
            title: c.title.clone(),
            body: c.body.clone(),
            due_at: c.due_at.clone(),
            completed: c.completed,
            color: c.color.clone(),
            pinned: c.pinned,
            meta: c.meta.clone(),
            created_at: c.created_at.to_chrono().to_rfc3339(),
            updated_at: c.updated_at.to_chrono().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileVersionDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    #[serde(rename = "fileId")]
    pub file_id: String,
    pub owner: String,
    pub version: u32,
    pub filename: String,
    pub length: u64,
    pub size: u64,
    pub sha256: String,
    #[serde(rename = "IV")]
    pub iv: Binary,
    #[serde(rename = "telegramParts")]
    pub telegram_parts: Vec<TelegramPart>,
    #[serde(rename = "telegramChatId")]
    pub telegram_chat_id: String,
    #[serde(rename = "partEncryption", default, skip_serializing_if = "Option::is_none")]
    pub part_encryption: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compression: Option<String>,
    #[serde(rename = "editedBy")]
    pub edited_by: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(rename = "createdAt")]
    pub created_at: DateTime,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileVersionDto {
    #[serde(rename = "_id")]
    pub id: String,
    #[serde(rename = "fileId")]
    pub file_id: String,
    pub version: u32,
    pub filename: String,
    pub size: u64,
    pub sha256: String,
    #[serde(rename = "partCount")]
    pub part_count: usize,
    #[serde(rename = "editedBy")]
    pub edited_by: String,
    pub pinned: bool,
    #[serde(rename = "createdAt")]
    pub created_at: String,
}

impl From<&FileVersionDoc> for FileVersionDto {
    fn from(v: &FileVersionDoc) -> Self {
        Self {
            id: v.id.to_hex(),
            file_id: v.file_id.clone(),
            version: v.version,
            filename: v.filename.clone(),
            size: v.size,
            sha256: v.sha256.clone(),
            part_count: v.telegram_parts.len(),
            edited_by: v.edited_by.clone(),
            pinned: v.pinned,
            created_at: v.created_at.to_chrono().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileContentDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    #[serde(rename = "fileId")]
    pub file_id: String,
    pub owner: String,
    pub filename: String,
    pub text: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: DateTime,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharedDriveMember {
    #[serde(rename = "userId")]
    pub user_id: String,
    pub email: String,
    pub role: String, // "manager" | "contentManager" | "contributor" | "commenter" | "viewer"
    #[serde(rename = "addedAt")]
    pub added_at: DateTime,
}

#[derive(Debug, Clone, Serialize)]
pub struct SharedDriveMemberDto {
    #[serde(rename = "userId")]
    pub user_id: String,
    pub email: String,
    pub role: String,
    #[serde(rename = "addedAt")]
    pub added_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SharedDriveDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub owner: String,
    #[serde(default)]
    pub members: Vec<SharedDriveMember>,
    #[serde(rename = "createdAt")]
    pub created_at: DateTime,
    #[serde(rename = "updatedAt")]
    pub updated_at: DateTime,
}

#[derive(Debug, Clone, Serialize)]
pub struct SharedDriveDto {
    #[serde(rename = "_id")]
    pub id: String,
    pub name: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub owner: String,
    pub members: Vec<SharedDriveMemberDto>,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

impl From<&SharedDriveDoc> for SharedDriveDto {
    fn from(d: &SharedDriveDoc) -> Self {
        Self {
            id: d.id.to_hex(),
            name: d.name.clone(),
            description: d.description.clone(),
            color: d.color.clone(),
            owner: d.owner.clone(),
            members: d
                .members
                .iter()
                .map(|m| SharedDriveMemberDto {
                    user_id: m.user_id.clone(),
                    email: m.email.clone(),
                    role: m.role.clone(),
                    added_at: m.added_at.to_chrono().to_rfc3339(),
                })
                .collect(),
            created_at: d.created_at.to_chrono().to_rfc3339(),
            updated_at: d.updated_at.to_chrono().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PasswordResetTokenDoc {
    #[serde(rename = "_id")]
    pub id: ObjectId,
    #[serde(rename = "userId")]
    pub user_id: String,
    pub email: String,
    #[serde(rename = "tokenHash")]
    pub token_hash: String,
    #[serde(rename = "expiresAt")]
    pub expires_at: DateTime,
    pub used: bool,
    #[serde(rename = "createdAt")]
    pub created_at: DateTime,
}
