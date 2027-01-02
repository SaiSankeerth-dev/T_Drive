import axios from "../axiosInterceptor";
import getBackendURL from "../utils/getBackendURL";
import {
  ActivityEvent,
  AskAiResponse,
  CompanionItem,
  CompanionKind,
  ComputerDevice,
  DeleteFileReport,
  FileComment,
  FileVersionItem,
  FormResponseItem,
  ProjectWorkspace,
  SharedDriveItem,
  StorageSummary,
  TDriveFile,
  TDriveFolder,
  TDriveUser,
  TelegramSetupResponse,
  TelegramStatus,
  TombstoneItem,
} from "../types/tdrive";

export const apiBase = () => getBackendURL();

// Auth
export const guestSessionAPI = async (): Promise<{
  user: TDriveUser;
  accessToken: string;
}> => {
  const { data } = await axios.post("/user-service/guest-session");
  return data;
};

export interface LocalVaultConfig {
  botToken: string;
  chatId: string;
  botUsername?: string;
  configured: boolean;
}

const LOCAL_VAULT_STORAGE_KEY = "tdrive.localVaultConfig";

export const readLocalVaultConfig = (): LocalVaultConfig | null => {
  try {
    const raw = window.localStorage.getItem(LOCAL_VAULT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalVaultConfig>;
    if (!parsed || typeof parsed.botToken !== "string" || !parsed.botToken.trim()) {
      return null;
    }
    return {
      botToken: parsed.botToken.trim(),
      chatId: typeof parsed.chatId === "string" ? parsed.chatId.trim() : "",
      botUsername: typeof parsed.botUsername === "string" ? parsed.botUsername : undefined,
      configured: true,
    };
  } catch {
    return null;
  }
};

export const saveLocalVaultConfig = (cfg: LocalVaultConfig): void => {
  try {
    window.localStorage.setItem(LOCAL_VAULT_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage quota errors
  }
};

export const clearLocalVaultConfig = (): void => {
  try {
    window.localStorage.removeItem(LOCAL_VAULT_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
};

export const isHtmlLikePayload = (val: unknown): boolean =>
  typeof val === "string" && /<!doctype html|<html/i.test(val);

export const getUserAPI = async (): Promise<TDriveUser> => {
  const { data } = await axios.get("/user-service/user");
  return data;
};

export const loginAPI = async (
  email: string,
  password: string,
  opts?: { totpCode?: string; recoveryCode?: string }
): Promise<{
  requires2fa?: boolean;
  email?: string;
  user?: TDriveUser;
  accessToken?: string;
}> => {
  const { data } = await axios.post("/user-service/login", {
    email,
    password,
    totpCode: opts?.totpCode,
    recoveryCode: opts?.recoveryCode,
  });
  return data;
};

export const setup2faAPI = async (): Promise<{
  secret: string;
  otpauthUrl: string;
  recoveryCodes: string[];
}> => {
  const { data } = await axios.post("/user-service/2fa/setup");
  return data;
};

export const verify2faAPI = async (code: string): Promise<TDriveUser> => {
  const { data } = await axios.post("/user-service/2fa/verify", { code });
  return data;
};

export const disable2faAPI = async (
  password: string,
  code: string
): Promise<TDriveUser> => {
  const { data } = await axios.post("/user-service/2fa/disable", {
    password,
    code,
  });
  return data;
};

export const forgotPasswordAPI = async (
  email: string
): Promise<{ ok: boolean; message: string; resetToken?: string }> => {
  const { data } = await axios.post("/user-service/forgot-password", { email });
  return data;
};

export const resetPasswordAPI = async (
  email: string,
  token: string,
  newPassword: string
): Promise<{ ok: boolean; message: string }> => {
  const { data } = await axios.post("/user-service/reset-password", {
    email,
    token,
    newPassword,
  });
  return data;
};

export const registerAPI = async (
  email: string,
  password: string
): Promise<{ user: TDriveUser; accessToken: string }> => {
  const { data } = await axios.post("/user-service/create", { email, password });
  return data;
};

export const logoutAPI = async (): Promise<void> => {
  await axios.post("/user-service/logout");
};

export const logoutAllAPI = async (): Promise<void> => {
  await axios.post("/user-service/logout-all");
};

export const updateUserPreferencesAPI = async (patch: {
  emailNotifications?: boolean;
  preferredLanguage?: string;
}): Promise<TDriveUser> => {
  const { data } = await axios.patch("/user-service/preferences", patch);
  return data;
};

export const changePasswordAPI = async (
  oldPassword: string,
  newPassword: string
): Promise<void> => {
  await axios.patch("/user-service/change-password", {
    oldPassword,
    newPassword,
  });
};

// Telegram Status & Setup
export const getTelegramStatusAPI = async (): Promise<TelegramStatus> => {
  const { data } = await axios.get("/file-service/telegram/status");
  return data;
};

export const setupTelegramAPI = async (
  botToken: string,
  chatId?: string,
  currentPassword?: string,
  apiBaseUrl?: string
): Promise<TelegramSetupResponse> => {
  const { data } = await axios.post("/file-service/telegram/setup", {
    botToken,
    chatId: chatId?.trim() || undefined,
    currentPassword: currentPassword || undefined,
    apiBase: apiBaseUrl?.trim() || undefined,
  });
  return data;
};

export const listTombstonesAPI = async (): Promise<TombstoneItem[]> => {
  const { data } = await axios.get("/file-service/tombstones");
  return data;
};

export const retryTombstoneAPI = async (
  id: string
): Promise<{ deleted: boolean; reason?: string; olderThan48Hours?: boolean }> => {
  const { data } = await axios.post(`/file-service/tombstones/${id}/retry`);
  return data;
};

export const dismissTombstoneAPI = async (id: string): Promise<void> => {
  await axios.delete(`/file-service/tombstones/${id}`);
};

export const clearTombstonesAPI = async (): Promise<{ clearedCount: number }> => {
  const { data } = await axios.delete("/file-service/tombstones");
  return data;
};

export const cleanupUploadSessionsAPI = async (): Promise<{
  cleanedSessions: number;
  deletedParts: number;
  tombstonesCreated: number;
}> => {
  const { data } = await axios.delete("/file-service/upload/sessions/cleanup");
  return data;
};

// Storage summary
export const getStorageSummaryAPI = async (): Promise<StorageSummary> => {
  const { data } = await axios.get("/file-service/storage-summary");
  return data;
};

// Files
export const listFilesAPI = async (params: {
  parent?: string;
  search?: string;
  sortBy?: string;
  limit?: number;
  trashMode?: boolean;
  mediaMode?: boolean;
  starredMode?: boolean;
  spamMode?: boolean;
  projectId?: string;
  computerId?: string;
  sharedDriveId?: string;
  dateFilter?: "any" | "today" | "7d" | "30d" | "year";
  minSize?: number;
  maxSize?: number;
  typeFilter?: "any" | "image" | "video" | "pdf" | "text" | "other";
  person?: string;
  source?: string;
  location?: string;
  titleOnly?: boolean;
  todo?: string;
}): Promise<TDriveFile[]> => {
  const cleanParams = {
    ...params,
    dateFilter: params.dateFilter && params.dateFilter !== "any" ? params.dateFilter : undefined,
    typeFilter: params.typeFilter && params.typeFilter !== "any" ? params.typeFilter : undefined,
    person: params.person?.trim() || undefined,
    source: params.source && params.source !== "any" ? params.source : undefined,
    location: params.location,
    titleOnly: params.titleOnly ? true : undefined,
    todo: params.todo && params.todo !== "any" ? params.todo : undefined,
  };
  const { data } = await axios.get("/file-service/list", { params: cleanParams });
  return data;
};

export const listFileVersionsAPI = async (fileId: string): Promise<FileVersionItem[]> => {
  const { data } = await axios.get(`/file-service/versions/${fileId}`);
  return data;
};

export const restoreFileVersionAPI = async (
  fileId: string,
  versionId: string
): Promise<TDriveFile> => {
  const { data } = await axios.post(`/file-service/versions/${fileId}/${versionId}/restore`);
  return data;
};

export const deleteFileVersionAPI = async (
  fileId: string,
  versionId: string
): Promise<void> => {
  await axios.delete(`/file-service/versions/${fileId}/${versionId}`);
};

export const pinFileVersionAPI = async (
  fileId: string,
  versionId: string,
  pinned: boolean
): Promise<FileVersionItem> => {
  const { data } = await axios.patch(
    `/file-service/versions/${fileId}/${versionId}/pin`,
    { pinned }
  );
  return data;
};

export const reindexFileContentsAPI = async (): Promise<{
  ok: boolean;
  scanned: number;
  indexed: number;
  totalIndexed: number;
}> => {
  const { data } = await axios.post("/file-service/search/reindex");
  return data;
};

export const syncTelegramBotInboxAPI = async (): Promise<{
  ok: boolean;
  ingestedFiles: number;
  commandsHandled: number;
  nextOffset: number;
}> => {
  const { data } = await axios.post("/file-service/telegram/bot-sync");
  return data;
};

export const listSharedDrivesAPI = async (): Promise<SharedDriveItem[]> => {
  const { data } = await axios.get("/shared-drive-service/list");
  return data;
};

export const createSharedDriveAPI = async (body: {
  name: string;
  description?: string;
  color?: string;
}): Promise<SharedDriveItem> => {
  const { data } = await axios.post("/shared-drive-service/create", body);
  return data;
};

export const addSharedDriveMemberAPI = async (
  driveId: string,
  email: string,
  role: "manager" | "contentManager" | "contributor" | "commenter" | "viewer"
): Promise<SharedDriveItem> => {
  const { data } = await axios.post(`/shared-drive-service/${driveId}/members`, {
    email,
    role,
  });
  return data;
};

export const deleteSharedDriveAPI = async (driveId: string): Promise<void> => {
  await axios.delete(`/shared-drive-service/${driveId}`);
};

export const askTDriveAiAPI = async (
  question: string,
  fileIds?: string[]
): Promise<AskAiResponse> => {
  const { data } = await axios.post("/file-service/ai/ask", {
    question,
    fileIds,
  });
  return data;
};

export const getFileInfoAPI = async (id: string): Promise<TDriveFile> => {
  const { data } = await axios.get(`/file-service/info/${id}`);
  return data;
};

export const getQuickFilesAPI = async (limit = 20): Promise<TDriveFile[]> => {
  const { data } = await axios.get("/file-service/quick-list", {
    params: { limit },
  });
  return data;
};

export const getRecentFilesAPI = async (limit = 100): Promise<TDriveFile[]> => {
  const { data } = await axios.get("/file-service/recent", {
    params: { limit },
  });
  return data;
};

export const getStarredFilesAPI = async (): Promise<TDriveFile[]> => {
  const { data } = await axios.get("/file-service/starred");
  return data;
};

export const getSharedWithMeAPI = async (): Promise<TDriveFile[]> => {
  const { data } = await axios.get("/file-service/shared-with-me");
  return data;
};

export const getFileActivityAPI = async (id: string): Promise<ActivityEvent[]> => {
  const { data } = await axios.get(`/file-service/activity/${id}`);
  return data;
};

export const setFileLockAPI = async (id: string, locked: boolean): Promise<TDriveFile> => {
  const { data } = await axios.patch("/file-service/lock", { id, locked });
  return data;
};

export const setFileDescriptionAPI = async (
  id: string,
  description: string
): Promise<TDriveFile> => {
  const { data } = await axios.patch("/file-service/description", { id, description });
  return data;
};

export const createShortcutAPI = async (
  fileId: string,
  parentID: string
): Promise<TDriveFile> => {
  const { data } = await axios.post("/file-service/shortcut", { fileId, parentID });
  return data;
};

export const createDocAPI = async (
  title: string,
  parent: string,
  content: string,
  opts?: { extension?: string; mimeType?: string }
): Promise<TDriveFile> => {
  const { data } = await axios.post("/file-service/doc/create", {
    title,
    parent,
    content,
    extension: opts?.extension,
    mimeType: opts?.mimeType,
  });
  return data;
};

export const listFormResponsesAPI = async (
  fileId: string
): Promise<FormResponseItem[]> => {
  const { data } = await axios.get(`/file-service/forms/${fileId}/responses`);
  return data;
};

export const submitFormResponseAPI = async (
  fileId: string,
  answers: Record<string, string | string[] | number>
): Promise<FormResponseItem> => {
  const { data } = await axios.post(`/file-service/forms/${fileId}/responses`, {
    answers,
  });
  return data;
};

export const deleteFormResponseAPI = async (
  fileId: string,
  respId: string
): Promise<void> => {
  await axios.delete(`/file-service/forms/${fileId}/responses/${respId}`);
};

export const listCompanionItemsAPI = async (
  kind?: CompanionKind
): Promise<CompanionItem[]> => {
  const { data } = await axios.get("/companion-service/items", {
    params: kind ? { kind } : undefined,
  });
  return data;
};

export const createCompanionItemAPI = async (payload: {
  kind: CompanionKind;
  title: string;
  body?: string;
  dueAt?: string;
  completed?: boolean;
  color?: string;
  pinned?: boolean;
  meta?: string;
}): Promise<CompanionItem> => {
  const { data } = await axios.post("/companion-service/items", payload);
  return data;
};

export const updateCompanionItemAPI = async (
  id: string,
  patch: Partial<{
    title: string;
    body: string;
    dueAt: string;
    completed: boolean;
    color: string;
    pinned: boolean;
    meta: string;
  }>
): Promise<CompanionItem> => {
  const { data } = await axios.patch(`/companion-service/items/${id}`, patch);
  return data;
};

export const deleteCompanionItemAPI = async (id: string): Promise<void> => {
  await axios.delete(`/companion-service/items/${id}`);
};

export const saveDocAPI = async (
  id: string,
  content: string,
  title?: string
): Promise<TDriveFile> => {
  const { data } = await axios.put(`/file-service/doc/${id}`, { title, content });
  return data;
};

export const shareWithUserAPI = async (
  id: string,
  email: string,
  role: "viewer" | "commenter" | "editor"
): Promise<TDriveFile> => {
  const { data } = await axios.post(`/file-service/share-user/${id}`, { email, role });
  return data;
};

export const unshareWithUserAPI = async (
  id: string,
  userId: string
): Promise<TDriveFile> => {
  const { data } = await axios.delete(`/file-service/share-user/${id}/${userId}`);
  return data;
};

export const setShareSettingsAPI = async (
  id: string,
  settings: { editorsCanShare?: boolean; viewersCanDownload?: boolean }
): Promise<TDriveFile> => {
  const { data } = await axios.patch(`/file-service/share-settings/${id}`, settings);
  return data;
};

export const listCommentsAPI = async (fileId: string): Promise<FileComment[]> => {
  const { data } = await axios.get(`/file-service/comments/${fileId}`);
  return data;
};

export const addCommentAPI = async (
  fileId: string,
  body: { text: string; kind?: "comment" | "suggestion"; suggestedContent?: string }
): Promise<FileComment> => {
  const { data } = await axios.post(`/file-service/comments/${fileId}`, body);
  return data;
};

export const updateCommentStatusAPI = async (
  fileId: string,
  commentId: string,
  status: "open" | "resolved" | "accepted" | "rejected"
): Promise<{ comment: FileComment; file?: TDriveFile }> => {
  const { data } = await axios.patch(`/file-service/comments/${fileId}/${commentId}`, {
    status,
  });
  return data;
};

export const deleteCommentAPI = async (
  fileId: string,
  commentId: string
): Promise<void> => {
  await axios.delete(`/file-service/comments/${fileId}/${commentId}`);
};

export const getLiveDocUrl = (fileId: string) =>
  `${apiBase()}/file-service/doc/${fileId}/live`;

export const sendLiveDocPatchAPI = async (
  fileId: string,
  body: { content: string; cursorOffset?: number; clientId: string }
): Promise<{ ok: boolean; rev: number }> => {
  const { data } = await axios.post(`/file-service/doc/${fileId}/live`, body);
  return data;
};

export const setFolderColorAPI = async (
  id: string,
  color?: string
): Promise<TDriveFolder> => {
  const { data } = await axios.patch("/folder-service/color", { id, color: color || null });
  return data;
};

export const getSuggestedFilesAPI = async (
  search: string,
  trashMode = false
): Promise<TDriveFile[]> => {
  const { data } = await axios.get("/file-service/suggested-list", {
    params: { search, trashMode },
  });
  return data;
};

export const uploadFileAPI = async (
  file: File,
  parent: string,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<TDriveFile> => {
  const form = new FormData();
  form.append("parent", parent || "/");
  form.append("file", file, file.name);
  const { data } = await axios.post("/file-service/upload", form, {
    headers: { "Content-Type": "multipart/form-data" },
    signal,
    onUploadProgress: (evt) => {
      if (evt.total && onProgress) {
        onProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
      }
    },
  });
  return data;
};

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Incremental SHA-256 hasher that bounds RAM to a single read slice even for 2 GB+ files. */
export class StreamingSha256 {
  private readonly h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private readonly block = new Uint8Array(64);
  private readonly w = new Uint32Array(64);
  private blockLen = 0;
  private totalBytes = 0;

  private compressBlock(buf: Uint8Array, offset: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] =
        ((buf[j] << 24) | (buf[j + 1] << 16) | (buf[j + 2] << 8) | buf[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const v15 = w[i - 15];
      const v2 = w[i - 2];
      const s0 = ((v15 >>> 7) | (v15 << 25)) ^ ((v15 >>> 18) | (v15 << 14)) ^ (v15 >>> 3);
      const s1 = ((v2 >>> 17) | (v2 << 15)) ^ ((v2 >>> 19) | (v2 << 13)) ^ (v2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = this.h[0];
    let b = this.h[1];
    let c = this.h[2];
    let d = this.h[3];
    let e = this.h[4];
    let f = this.h[5];
    let g = this.h[6];
    let h = this.h[7];

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.h[0] = (this.h[0] + a) >>> 0;
    this.h[1] = (this.h[1] + b) >>> 0;
    this.h[2] = (this.h[2] + c) >>> 0;
    this.h[3] = (this.h[3] + d) >>> 0;
    this.h[4] = (this.h[4] + e) >>> 0;
    this.h[5] = (this.h[5] + f) >>> 0;
    this.h[6] = (this.h[6] + g) >>> 0;
    this.h[7] = (this.h[7] + h) >>> 0;
  }

  update(data: Uint8Array): void {
    this.totalBytes += data.length;
    let pos = 0;
    if (this.blockLen > 0) {
      const take = Math.min(64 - this.blockLen, data.length);
      this.block.set(data.subarray(0, take), this.blockLen);
      this.blockLen += take;
      pos += take;
      if (this.blockLen === 64) {
        this.compressBlock(this.block, 0);
        this.blockLen = 0;
      }
    }
    while (pos + 64 <= data.length) {
      this.compressBlock(data, pos);
      pos += 64;
    }
    if (pos < data.length) {
      const rem = data.subarray(pos);
      this.block.set(rem, 0);
      this.blockLen = rem.length;
    }
  }

  digestHex(): string {
    const pad = new Uint8Array(64);
    pad.fill(0);
    const totalBitsHi = Math.floor((this.totalBytes * 8) / 0x100000000) >>> 0;
    const totalBitsLo = (this.totalBytes * 8) >>> 0;

    pad.set(this.block.subarray(0, this.blockLen), 0);
    pad[this.blockLen] = 0x80;
    if (this.blockLen >= 56) {
      this.compressBlock(pad, 0);
      pad.fill(0);
    }
    const view = new DataView(pad.buffer);
    view.setUint32(56, totalBitsHi, false);
    view.setUint32(60, totalBitsLo, false);
    this.compressBlock(pad, 0);

    let hex = "";
    for (let i = 0; i < 8; i++) {
      hex += this.h[i].toString(16).padStart(8, "0");
    }
    return hex;
  }
}

const SHA_SLICE_BYTES = 4 * 1024 * 1024;

export const computeFileSha256Hex = async (file: File): Promise<string> => {
  if (file.size <= SHA_SLICE_BYTES && typeof crypto !== "undefined" && crypto.subtle) {
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  const hasher = new StreamingSha256();
  let offset = 0;
  while (offset < file.size) {
    const end = Math.min(file.size, offset + SHA_SLICE_BYTES);
    const sliceBuf = await file.slice(offset, end).arrayBuffer();
    hasher.update(new Uint8Array(sliceBuf));
    offset = end;
  }
  return hasher.digestHex();
};

export interface ResumableSessionSummary {
  sessionId: string;
  filename: string;
  parent: string;
  totalSize: number;
  partSize: number;
  totalParts: number;
  uploadedPartsCount: number;
  uploadedPartIndices: number[];
  uploadedBytes: number;
  partEncryption?: string;
  updatedAt: string;
}

export const initResumableUploadAPI = async (params: {
  filename: string;
  parent: string;
  mimeType?: string;
  totalSize: number;
  sha256?: string;
  parallel?: boolean;
}): Promise<{
  deduplicated?: boolean;
  done?: boolean;
  file?: TDriveFile;
  sessionId?: string;
  partSize?: number;
  totalParts?: number;
  partEncryption?: string;
  uploadedPartsCount?: number;
  uploadedPartIndices?: number[];
  uploadedBytes?: number;
}> => {
  const { data } = await axios.post("/file-service/upload/init", params);
  return data;
};

export const getResumableSessionsAPI = async (): Promise<ResumableSessionSummary[]> => {
  const { data } = await axios.get("/file-service/upload/sessions");
  return data;
};

export const getResumableStatusAPI = async (
  sessionId: string
): Promise<{
  sessionId: string;
  filename: string;
  totalSize: number;
  partSize: number;
  totalParts: number;
  uploadedPartsCount: number;
  uploadedPartIndices?: number[];
  uploadedBytes: number;
  partEncryption?: string;
}> => {
  const { data } = await axios.get(`/file-service/upload/status/${sessionId}`);
  return data;
};

export const finalizeResumableUploadAPI = async (
  sessionId: string,
  sha256: string
): Promise<{ done: boolean; file: TDriveFile }> => {
  const { data } = await axios.post(`/file-service/upload/finalize/${sessionId}`, {
    sha256,
  });
  return data;
};

const isRetriableUploadError = (err: unknown): boolean => {
  const e = err as { code?: string; name?: string; response?: { status?: number } };
  if (e?.code === "ERR_CANCELED" || e?.name === "CanceledError") return false;
  const st = e?.response?.status;
  if (st && st >= 400 && st < 500 && st !== 408 && st !== 429) return false;
  return true;
};

export const uploadResumableChunkAPI = async (
  sessionId: string,
  partIndex: number,
  chunk: Blob,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<{
  done: boolean;
  file?: TDriveFile;
  uploadedPartsCount?: number;
  totalParts?: number;
  uploadedBytes?: number;
}> => {
  const buf = await chunk.arrayBuffer();
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { data } = await axios.put(
        `/file-service/upload/chunk/${sessionId}/${partIndex}`,
        buf,
        {
          headers: { "Content-Type": "application/octet-stream" },
          timeout: 0,
          signal,
          onUploadProgress: (evt) => {
            if (evt.total && onProgress) {
              onProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
            }
          },
        }
      );
      return data;
    } catch (err) {
      if (attempt === 2 || !isRetriableUploadError(err) || signal?.aborted) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  throw new Error("Chunk upload failed after retries");
};

export const cancelResumableUploadAPI = async (sessionId: string): Promise<void> => {
  await axios.delete(`/file-service/upload/cancel/${sessionId}`);
};

export const dismissResumableSessionsAPI = async (sessionIds: string[]): Promise<void> => {
  await axios.post("/file-service/upload/sessions/dismiss", { sessionIds });
};

const SMALL_PACK_FILE_MAX_BYTES = 2 * 1024 * 1024;
const SMALL_PACK_BATCH_MAX_BYTES = 14 * 1024 * 1024;
const SMALL_PACK_BATCH_MAX_FILES = 1500;

export interface FolderUploadEntry {
  file: File;
  relativePath?: string;
}

export const moveMultiFilesAPI = async (
  items: Array<{ id: string; type: "file" | "folder" }>,
  parentID: string
): Promise<void> => {
  await axios.patch("/file-service/move-multi", { items, parentID });
};

export const detectTelegramChatsAPI = async (): Promise<{
  chats: Array<{ chatId: string; type: string; title: string }>;
}> => {
  const { data } = await axios.get("/file-service/telegram/detect-chat");
  return data;
};

export const uploadFolderAPI = async (
  files: FileList | File[] | FolderUploadEntry[],
  parent: string,
  onProgress?: (percent: number, uploadedFiles?: number, totalFiles?: number) => void
): Promise<{
  ok: boolean;
  uploadedFiles: number;
  createdFolders: number;
  deduplicatedFiles: number;
}> => {
  const rawList: Array<File | FolderUploadEntry> =
    files instanceof FileList ? Array.from(files) : files;
  const normalizedEntries = rawList.map((entry) => {
    const file = entry instanceof File ? entry : entry.file;
    const rawRel =
      entry instanceof File
        ? file.webkitRelativePath || file.name
        : entry.relativePath || file.webkitRelativePath || file.name;
    const rel = rawRel.replace(/\\/g, "/").replace(/^\/+/, "");
    const slash = rel.lastIndexOf("/");
    const dirPath = slash > 0 ? rel.slice(0, slash) : "";
    return { file, dirPath };
  });
  const totalFiles = normalizedEntries.length;
  const totalBytes = Math.max(
    1,
    normalizedEntries.reduce((sum, e) => sum + e.file.size, 0)
  );

  // 1. Pre-create folder tree in one bulk call
  const dirSet = new Set<string>();
  for (const e of normalizedEntries) {
    if (e.dirPath) dirSet.add(e.dirPath);
  }

  let folderIdByPath: Record<string, string> = { "": parent || "/" };
  let createdFolders = 0;
  if (dirSet.size > 0) {
    const { data: treeRes } = await axios.post<{
      ok: boolean;
      createdCount: number;
      folderIdByPath: Record<string, string>;
    }>("/folder-service/create-tree", {
      parent: parent || "/",
      paths: Array.from(dirSet),
    });
    folderIdByPath = treeRes.folderIdByPath || folderIdByPath;
    createdFolders = treeRes.createdCount || 0;
  }

  let uploadedFilesDone = 0;
  let uploadedBytesDone = 0;
  let deduplicatedFiles = 0;
  const report = (extraBytes = 0) => {
    if (!onProgress) return;
    const pct = Math.min(99, Math.round(((uploadedBytesDone + extraBytes) / totalBytes) * 100));
    onProgress(pct, uploadedFilesDone, totalFiles);
  };
  report(0);

  // 1b. Hash <= 150 MB files in parallel (~100 MiB/s) and run instant SHA-256 deduplication check
  const DEDUP_HASH_MAX = 150 * 1024 * 1024;
  const shaByIdx = new Map<number, string>();
  const hashTargets = normalizedEntries
    .map((e, idx) => ({ idx, file: e.file }))
    .filter((x) => x.file.size <= DEDUP_HASH_MAX);
  let hashCursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, Math.max(1, hashTargets.length)) }, async () => {
      while (true) {
        const pos = hashCursor++;
        if (pos >= hashTargets.length) return;
        const t = hashTargets[pos];
        shaByIdx.set(t.idx, await computeFileSha256Hex(t.file));
      }
    })
  );

  const clonedSet = new Set<number>();
  for (let start = 0; start < hashTargets.length; start += 500) {
    const chunk = hashTargets.slice(start, start + 500);
    const { data: dedupRes } = await axios.post<{
      ok: boolean;
      clonedIndices: number[];
      uploadedFiles: number;
    }>("/folder-service/dedup-check", {
      entries: chunk.map((t) => ({
        index: t.idx,
        name: t.file.name,
        parentId: folderIdByPath[normalizedEntries[t.idx].dirPath] || parent || "/",
        mimeType: t.file.type || undefined,
        sha256: shaByIdx.get(t.idx) || "",
        size: t.file.size,
      })),
    });
    for (const cIdx of dedupRes.clonedIndices || []) {
      clonedSet.add(cIdx);
      uploadedFilesDone += 1;
      uploadedBytesDone += normalizedEntries[cIdx].file.size;
      deduplicatedFiles += 1;
    }
    if ((dedupRes.clonedIndices || []).length > 0) report(0);
  }

  const pendingEntries = normalizedEntries
    .map((e, idx) => ({ ...e, origIdx: idx }))
    .filter((e) => !clonedSet.has(e.origIdx));

  // 2. Partition remaining <= 2 MB files into <= 14 MB / <= 1,500-file auto-compressed encrypted packs
  //    (4 parallel workers), and upload > 2 MB files via parallel chunks.
  const smallEntries = pendingEntries.filter((e) => e.file.size <= SMALL_PACK_FILE_MAX_BYTES);
  const largeEntries = pendingEntries.filter((e) => e.file.size > SMALL_PACK_FILE_MAX_BYTES);

  const batches: Array<typeof smallEntries> = [];
  let curBatch: typeof smallEntries = [];
  let curBatchBytes = 0;
  for (const item of smallEntries) {
    if (
      curBatch.length > 0 &&
      (curBatch.length >= SMALL_PACK_BATCH_MAX_FILES ||
        curBatchBytes + item.file.size > SMALL_PACK_BATCH_MAX_BYTES)
    ) {
      batches.push(curBatch);
      curBatch = [];
      curBatchBytes = 0;
    }
    curBatch.push(item);
    curBatchBytes += item.file.size;
  }
  if (curBatch.length > 0) batches.push(curBatch);

  let batchCursor = 0;
  const batchWorkers = Array.from({ length: Math.min(4, Math.max(1, batches.length)) }, async () => {
    while (true) {
      const idx = batchCursor++;
      if (idx >= batches.length) return;
      const batch = batches[idx];
      const batchSize = batch.reduce((s, x) => s + x.file.size, 0);
      const manifest = batch.map((x, i) => ({
        index: i,
        name: x.file.name,
        parentId: folderIdByPath[x.dirPath] || parent || "/",
        mimeType: x.file.type || undefined,
      }));
      const form = new FormData();
      form.append("manifest", JSON.stringify(manifest));
      for (let i = 0; i < batch.length; i++) {
        form.append("file", batch[i].file, String(i));
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await axios.post("/folder-service/upload-pack-batch", form, {
            headers: { "Content-Type": "multipart/form-data" },
            timeout: 0,
          });
          break;
        } catch (err) {
          if (attempt === 2 || !isRetriableUploadError(err)) throw err;
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        }
      }
      uploadedFilesDone += batch.length;
      uploadedBytesDone += batchSize;
      report(0);
    }
  });
  await Promise.all(batchWorkers);

  // 3. Upload large files (> 2 MB) concurrently (2 files in flight x 4 chunks each)
  let largeCursor = 0;
  const largeWorkers = Array.from({ length: Math.min(2, Math.max(1, largeEntries.length)) }, async () => {
    while (true) {
      const lIdx = largeCursor++;
      if (lIdx >= largeEntries.length) return;
      const item = largeEntries[lIdx];
      const f = item.file;
      const targetParentId = folderIdByPath[item.dirPath] || parent || "/";
      const preSha = shaByIdx.get(item.origIdx);
      const shaPromise = preSha ? Promise.resolve(preSha) : computeFileSha256Hex(f);
      const initRes = await initResumableUploadAPI({
        filename: f.name,
        parent: targetParentId,
        mimeType: f.type || undefined,
        totalSize: f.size,
        sha256: preSha,
        parallel: true,
      });
      if (initRes.deduplicated) {
        deduplicatedFiles += 1;
        uploadedFilesDone += 1;
        uploadedBytesDone += f.size;
        report(0);
        continue;
      }
      const sessionId = initRes.sessionId!;
      const partSize = initRes.partSize!;
      const totalParts = initRes.totalParts!;
      let cursor = 0;
      const partDoneBytes: Record<number, number> = {};
      const workers = Array.from({ length: Math.min(4, Math.max(1, totalParts)) }, async () => {
        while (true) {
          const partIdx = cursor++;
          if (partIdx >= totalParts) return;
          const start = partIdx * partSize;
          const end = Math.min(f.size, start + partSize);
          const len = end - start;
          await uploadResumableChunkAPI(sessionId, partIdx, f.slice(start, end));
          partDoneBytes[partIdx] = len;
          const sumParts = Object.values(partDoneBytes).reduce((a, b) => a + b, 0);
          report(sumParts);
        }
      });
      await Promise.all(workers);
      const sha256 = await shaPromise;
      await finalizeResumableUploadAPI(sessionId, sha256);
      uploadedFilesDone += 1;
      uploadedBytesDone += f.size;
      report(0);
    }
  });
  await Promise.all(largeWorkers);

  onProgress?.(100, uploadedFilesDone, totalFiles);
  return { ok: true, uploadedFiles: uploadedFilesDone, createdFolders, deduplicatedFiles };
};

export const renameFileAPI = async (id: string, title: string): Promise<TDriveFile> => {
  const { data } = await axios.patch("/file-service/rename", { id, title });
  return data;
};

export const moveFileAPI = async (id: string, parentID: string): Promise<TDriveFile> => {
  const { data } = await axios.patch("/file-service/move", { id, parentID });
  return data;
};

export const trashFileAPI = async (id: string): Promise<TDriveFile> => {
  const { data } = await axios.patch("/file-service/trash", { id });
  return data;
};

export const restoreFileAPI = async (id: string): Promise<TDriveFile> => {
  const { data } = await axios.patch("/file-service/restore", { id });
  return data;
};

export const starFileAPI = async (id: string, starred: boolean): Promise<TDriveFile> => {
  const { data } = await axios.patch(
    starred ? "/file-service/star" : "/file-service/unstar",
    { id }
  );
  return data;
};

export const deleteFileAPI = async (id: string): Promise<DeleteFileReport> => {
  const { data } = await axios.delete("/file-service/remove", { data: { id } });
  return data;
};

export const trashMultiAPI = async (
  items: Array<{ type: "file" | "folder"; id: string }>
): Promise<void> => {
  await axios.patch("/file-service/trash-multi", { items });
};

export const restoreMultiAPI = async (
  items: Array<{ type: "file" | "folder"; id: string }>
): Promise<void> => {
  await axios.patch("/file-service/restore-multi", { items });
};

export const deleteMultiAPI = async (
  items: Array<{ type: "file" | "folder"; id: string }>
): Promise<DeleteFileReport[]> => {
  const { data } = await axios.delete("/file-service/remove-multi", {
    data: { items },
  });
  return data;
};

export const copyFileAPI = async (id: string): Promise<TDriveFile> => {
  const { data } = await axios.post("/file-service/copy", { id });
  return data;
};

export const verifyFileIntegrityAPI = async (
  id: string
): Promise<{
  ok: boolean;
  fileId: string;
  filename: string;
  partCount: number;
  verifiedBytes: number;
  sha256: string;
}> => {
  const { data } = await axios.post(`/file-service/verify/${id}`);
  return data;
};

export const makePublicAPI = async (
  id: string,
  oneTime = false,
  options?: { expiresInHours?: number; password?: string }
): Promise<{ file: TDriveFile; linkToken: string }> => {
  const payload =
    options && (options.expiresInHours || options.password?.trim())
      ? {
          expiresInHours: options.expiresInHours || undefined,
          password: options.password?.trim() || undefined,
        }
      : undefined;
  const { data } = await axios.patch(
    oneTime ? `/file-service/make-one/${id}` : `/file-service/make-public/${id}`,
    payload
  );
  return data;
};

export const removeLinkAPI = async (id: string): Promise<TDriveFile> => {
  const { data } = await axios.patch(`/file-service/remove-link/${id}`);
  return data;
};

export const getPublicInfoAPI = async (
  id: string,
  tempToken: string
): Promise<TDriveFile> => {
  const { data } = await axios.get(`/file-service/public/info/${id}/${tempToken}`);
  return data;
};

export const unlockPublicInfoAPI = async (
  id: string,
  tempToken: string,
  password: string
): Promise<TDriveFile> => {
  const { data } = await axios.post(`/file-service/public/unlock/${id}/${tempToken}`, {
    password,
  });
  return data;
};

export const getDownloadUrl = (id: string) => `${apiBase()}/file-service/download/${id}`;
export const getPreviewUrl = (id: string) => `${apiBase()}/file-service/preview/${id}`;
export const getThumbnailUrl = (thumbId: string) =>
  `${apiBase()}/file-service/thumbnail/${thumbId}`;
export const getVideoStreamUrl = (id: string) =>
  `${apiBase()}/file-service/stream-video/${id}`;
export const getPublicDownloadUrl = (
  id: string,
  tempToken: string
) => `${apiBase()}/file-service/public/download/${id}/${tempToken}`;

export const downloadPublicFileAPI = async (
  id: string,
  tempToken: string,
  filename: string,
  password?: string
): Promise<void> => {
  const res = await axios.get(
    `/file-service/public/download/${id}/${tempToken}`,
    {
      responseType: "blob",
      headers: password ? { "X-Share-Password": password } : undefined,
    }
  );
  const blobUrl = URL.createObjectURL(res.data);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
};

export const fetchTextPreviewAPI = async (id: string): Promise<string> => {
  const { data } = await axios.get(`/file-service/preview/${id}`, {
    responseType: "text",
    transformResponse: [(v) => v],
  });
  return typeof data === "string" ? data : String(data);
};

// Folders
export const listFoldersAPI = async (params: {
  parent?: string;
  search?: string;
  sortBy?: string;
  trashMode?: boolean;
  starredMode?: boolean;
  computerId?: string;
  projectId?: string;
}): Promise<TDriveFolder[]> => {
  const { data } = await axios.get("/folder-service/list", { params });
  return data;
};

export const getSharedFoldersAPI = async (): Promise<TDriveFolder[]> => {
  const { data } = await axios.get("/folder-service/shared-with-me");
  return data;
};

export const shareFolderWithUserAPI = async (
  id: string,
  email: string,
  role: "viewer" | "commenter" | "editor"
): Promise<TDriveFolder> => {
  const { data } = await axios.post(`/folder-service/share-user/${id}`, { email, role });
  return data;
};

export const unshareFolderWithUserAPI = async (
  id: string,
  userId: string
): Promise<TDriveFolder> => {
  const { data } = await axios.delete(`/folder-service/share-user/${id}/${userId}`);
  return data;
};

export const getFolderInfoAPI = async (id: string): Promise<TDriveFolder> => {
  const { data } = await axios.get(`/folder-service/info/${id}`);
  return data;
};

export const getMoveFolderListAPI = async (parent = "/"): Promise<TDriveFolder[]> => {
  const { data } = await axios.get("/folder-service/move-folder-list", {
    params: { parent },
  });
  return data;
};

export const createFolderAPI = async (
  name: string,
  parent = "/",
  computerId?: string
): Promise<TDriveFolder> => {
  const { data } = await axios.post("/folder-service/create", {
    name,
    parent,
    computerId,
  });
  return data;
};

export const renameFolderAPI = async (
  id: string,
  title: string
): Promise<TDriveFolder> => {
  const { data } = await axios.patch("/folder-service/rename", { id, title });
  return data;
};

export const moveFolderAPI = async (
  id: string,
  parentID: string
): Promise<TDriveFolder> => {
  const { data } = await axios.patch("/folder-service/move", { id, parentID });
  return data;
};

export const trashFolderAPI = async (id: string): Promise<TDriveFolder> => {
  const { data } = await axios.patch("/folder-service/trash", { id });
  return data;
};

export const restoreFolderAPI = async (id: string): Promise<TDriveFolder> => {
  const { data } = await axios.patch("/folder-service/restore", { id });
  return data;
};

export const starFolderAPI = async (
  id: string,
  starred: boolean
): Promise<TDriveFolder> => {
  const { data } = await axios.patch(
    starred ? "/folder-service/star" : "/folder-service/unstar",
    { id }
  );
  return data;
};

export const deleteFolderAPI = async (id: string): Promise<DeleteFileReport[]> => {
  const { data } = await axios.delete("/folder-service/remove", { data: { id } });
  return data;
};

export const deleteAllTrashAPI = async (): Promise<DeleteFileReport[]> => {
  const { data } = await axios.delete("/folder-service/remove-all");
  return data;
};

export const getDownloadZipUrl = (folderIDs: string[], fileIDs: string[]) => {
  const q = new URLSearchParams();
  if (folderIDs.length) q.set("folderIDs", folderIDs.join(","));
  if (fileIDs.length) q.set("fileIDs", fileIDs.join(","));
  return `${apiBase()}/folder-service/download-zip?${q.toString()}`;
};

export interface VaultSyncResponse {
  syncedFiles: number;
  syncedFolders: number;
  totalManifestFiles: number;
  hasPinnedManifest: boolean;
}

export const syncTelegramVaultAPI = async (): Promise<VaultSyncResponse> => {
  const { data } = await axios.post("/file-service/telegram/sync");
  return data;
};

// Spam, Dismiss Suggestion, 30-day Trash purge
export const setFileSpamAPI = async (id: string, spam = true): Promise<TDriveFile> => {
  const { data } = await axios.patch("/file-service/spam", { id, spam });
  return data;
};

export const setMultiSpamAPI = async (ids: string[], spam = true): Promise<void> => {
  await axios.patch("/file-service/spam-multi", { ids, spam });
};

export const emptySpamAPI = async (): Promise<DeleteFileReport[]> => {
  const { data } = await axios.delete("/file-service/spam-empty");
  return data;
};

export const dismissSuggestionAPI = async (
  id: string,
  dismissed = true
): Promise<TDriveFile> => {
  const { data } = await axios.patch("/file-service/dismiss-suggestion", {
    id,
    dismissed,
  });
  return data;
};

export const purgeExpiredTrashAPI = async (
  maxAgeDays = 30
): Promise<{
  purgedFiles: number;
  purgedFolders: number;
  tombstonesCreated: number;
}> => {
  const { data } = await axios.post("/file-service/trash/purge-expired", {
    maxAgeDays,
  });
  return data;
};

// Projects
export const listProjectsAPI = async (): Promise<ProjectWorkspace[]> => {
  const { data } = await axios.get("/project-service/list");
  return data;
};

export const createProjectAPI = async (body: {
  name: string;
  description?: string;
  color?: string;
}): Promise<ProjectWorkspace> => {
  const { data } = await axios.post("/project-service/create", body);
  return data;
};

export const assignProjectAPI = async (
  projectId: string,
  itemId: string,
  itemType: "file" | "folder" = "file",
  assigned = true
): Promise<void> => {
  await axios.patch("/project-service/assign", {
    projectId,
    itemId,
    itemType,
    assigned,
  });
};

export const deleteProjectAPI = async (id: string): Promise<void> => {
  await axios.delete(`/project-service/${id}`);
};

// Computers & Desktop Sync
export const listComputersAPI = async (): Promise<ComputerDevice[]> => {
  const { data } = await axios.get("/computer-service/devices");
  return data;
};

export const registerComputerAPI = async (
  name: string,
  folderName: string
): Promise<ComputerDevice> => {
  const { data } = await axios.post("/computer-service/devices", {
    name,
    folderName,
  });
  return data;
};

export const pingComputerSyncAPI = async (
  id: string,
  syncedFileCount?: number
): Promise<ComputerDevice> => {
  const { data } = await axios.post(`/computer-service/devices/${id}/sync-ping`, {
    syncedFileCount,
  });
  return data;
};

export const deleteComputerAPI = async (id: string): Promise<void> => {
  await axios.delete(`/computer-service/${id}`);
};

export const getDesktopClientDownloadUrl = () =>
  `${apiBase()}/computer-service/desktop-client`;

// Audit Log & Vault Backup / Integrity
export interface AuditLogEvent {
  _id: string;
  itemId: string;
  actorEmail: string;
  action: string;
  detail?: string;
  createdAt: string;
}

export const getAuditLogAPI = async (
  limit = 100,
  action?: string
): Promise<AuditLogEvent[]> => {
  const params = new URLSearchParams();
  params.set("limit", String(limit));
  if (action && action.trim()) params.set("action", action.trim());
  const { data } = await axios.get(`/file-service/audit-log?${params.toString()}`);
  return data;
};

export const getVaultBackupUrl = () => `${apiBase()}/file-service/vault/backup`;

export const verifyVaultBackupAPI = async (envelope: unknown): Promise<{
  valid: boolean;
  expectedSha256: string;
  computedSha256: string;
  counts?: { folders?: number; files?: number; sharedDrives?: number; tombstones?: number };
  exportedAt?: string;
}> => {
  const { data } = await axios.post("/file-service/vault/backup/verify", envelope);
  return data;
};
