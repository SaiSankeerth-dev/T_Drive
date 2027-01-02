export interface TDriveUser {
  _id: string;
  email: string;
  emailVerified: boolean;
  totpEnabled?: boolean;
  telegramConfigured: boolean;
  emailNotifications?: boolean;
  preferredLanguage?: string;
  createdAt: string;
}

export interface SharedUserGrant {
  userId: string;
  email: string;
  role: "viewer" | "commenter" | "editor";
  grantedAt: string;
}

export interface FileComment {
  _id: string;
  fileId: string;
  authorId: string;
  authorEmail: string;
  kind: "comment" | "suggestion";
  text: string;
  suggestedContent?: string;
  status: "open" | "resolved" | "accepted" | "rejected";
  createdAt: string;
  updatedAt: string;
}

export interface ActivityEvent {
  _id: string;
  itemId: string;
  actorEmail: string;
  action: string;
  detail?: string;
  createdAt: string;
}

export interface TDriveFileMetadata {
  owner: string;
  parent: string;
  parentList: string;
  hasThumbnail: boolean;
  isVideo: boolean;
  thumbnailID?: string;
  size: number;
  linkType?: "one" | "public";
  hasLink: boolean;
  linkExpiresAt?: string;
  linkPasswordProtected: boolean;
  trashed?: boolean | null;
  starred: boolean;
  locked: boolean;
  description?: string;
  shortcutTargetId?: string;
  sharedWith: SharedUserGrant[];
  editorsCanShare?: boolean;
  viewersCanDownload?: boolean;
  trashedAt?: string;
  spam?: boolean;
  dismissedSuggestion?: boolean;
  projectIds?: string[];
  computerId?: string;
  sharedDriveId?: string;
  lastOpenedAt?: string;
  mimeType?: string;
  sha256: string;
  partCount: number;
}

export interface TDriveFile {
  _id: string;
  length: number;
  uploadDate: string;
  filename: string;
  metadata: TDriveFileMetadata;
}

export interface TDriveFolder {
  _id: string;
  name: string;
  parent: string;
  owner: string;
  parentList: string[];
  trashed?: boolean | null;
  trashedAt?: string;
  starred: boolean;
  color?: string;
  projectIds?: string[];
  computerId?: string;
  sharedDriveId?: string;
  sharedWith?: SharedUserGrant[];
  createdAt: string;
  updatedAt: string;
}

export interface ProjectWorkspace {
  _id: string;
  name: string;
  description: string;
  color?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ComputerDevice {
  _id: string;
  name: string;
  folderName: string;
  rootFolderId: string;
  syncedFileCount: number;
  lastSyncedAt: string;
  createdAt: string;
}

export interface StorageSummary {
  storageLabel: string;
  totalBytes: number;
  encryptedBytes: number;
  activeFileCount: number;
  trashedFileCount: number;
  trashedFolderCount?: number;
  telegramConfigured: boolean;
  isLocalBotApi?: boolean;
  maxPartBytes?: number;
  byCategory?: {
    imagesBytes: number;
    videosBytes: number;
    pdfsBytes: number;
    docsBytes: number;
    otherBytes: number;
  };
}

export interface TelegramStatus {
  configured: boolean;
  userConfigured?: boolean;
  chatConfigured?: boolean;
  botUsername?: string;
  frontendOnly?: boolean;
  isLocalBotApi?: boolean;
}

export interface DetectedChat {
  chatId: string;
  type: string;
  title: string;
}

export interface TelegramSetupResponse {
  configured?: boolean;
  chatConfigured?: boolean;
  botUsername?: string;
  needsChatSelection?: boolean;
  chats?: DetectedChat[];
}

export interface DeleteFileReport {
  fileId: string;
  filename: string;
  cryptoShredded: boolean;
  tombstonesCreated: number;
  telegram: {
    attemptedParts: number;
    deletedParts: number;
    deletedFromTelegram: boolean;
    undeletableParts: Array<{
      index: number;
      messageId: number;
      fileId: string;
      sentAt: string;
      reason: string;
      olderThan48Hours: boolean;
    }>;
  };
}

export interface UploadTaskItem {
  id: string;
  name: string;
  size: number;
  progress: number;
  status: "uploading" | "paused" | "interrupted" | "completed" | "error" | "cancelled";
  error?: string;
  file?: File;
  parent?: string;
  partCount?: number;
  currentPart?: number;
  sessionId?: string;
  partSize?: number;
  sha256?: string;
  uploadedPartIndices?: number[];
}

export interface TombstoneItem {
  _id: string;
  fileIdRef: string;
  messageId: number;
  sentAt: string;
  reason: string;
  attempts: number;
  lastAttemptAt: string;
  olderThan48Hours: boolean;
}

export interface FormResponseItem {
  _id: string;
  fileId: string;
  respondentEmail: string;
  answers: Record<string, string | string[] | number>;
  createdAt: string;
}

export type CompanionKind = "calendar" | "keep" | "task" | "contact" | "addon";

export interface CompanionItem {
  _id: string;
  kind: CompanionKind;
  title: string;
  body: string;
  dueAt?: string;
  completed: boolean;
  color?: string;
  pinned: boolean;
  meta?: string;
  createdAt: string;
  updatedAt: string;
}

export interface FileVersionItem {
  _id: string;
  fileId: string;
  version: number;
  filename: string;
  size: number;
  sha256: string;
  partCount: number;
  editedBy: string;
  pinned?: boolean;
  createdAt: string;
}

export interface SharedDriveMember {
  userId: string;
  email: string;
  role: "manager" | "contentManager" | "contributor" | "commenter" | "viewer";
  addedAt: string;
}

export interface SharedDriveItem {
  _id: string;
  name: string;
  description: string;
  color?: string;
  owner: string;
  members: SharedDriveMember[];
  createdAt: string;
  updatedAt: string;
}

export interface AiCitationItem {
  _id: string;
  filename: string;
  reason: string;
  excerpt: string;
}

export interface AskAiResponse {
  answer: string;
  mode: "gemini" | "local-grounded";
  totalAccessibleFiles: number;
  openCommentCount: number;
  citedFiles: AiCitationItem[];
}

export type SelectedItem =
  | { kind: "file"; item: TDriveFile }
  | { kind: "folder"; item: TDriveFolder };
