import { TDriveFile } from "../../types/tdrive";

export type FileKind =
  | "sheet"
  | "slide"
  | "form"
  | "drawing"
  | "vid"
  | "image"
  | "video"
  | "pdf"
  | "text"
  | "archive"
  | "other";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "mkv", "m4v"]);
const TEXT_EXTS = new Set([
  "txt",
  "md",
  "markdown",
  "json",
  "log",
  "yml",
  "yaml",
  "toml",
  "xml",
  "html",
  "css",
  "js",
  "jsx",
  "ts",
  "tsx",
  "rs",
  "py",
  "go",
  "java",
  "c",
  "cpp",
  "h",
  "sh",
  "env",
  "sql",
]);
const ARCHIVE_EXTS = new Set(["zip", "tar", "gz", "7z", "rar"]);

export function getExtension(filename: string): string {
  const idx = filename.lastIndexOf(".");
  if (idx === -1 || idx === filename.length - 1) return "";
  return filename.slice(idx + 1).toLowerCase();
}

export function getFileKind(file: TDriveFile): FileKind {
  const ext = getExtension(file.filename);
  const mime = (file.metadata.mimeType || "").toLowerCase();
  if (ext === "tsheet" || ext === "csv" || mime === "application/vnd.tdrive-sheet" || mime === "text/csv")
    return "sheet";
  if (ext === "tslide" || mime === "application/vnd.tdrive-slide") return "slide";
  if (ext === "tform" || mime === "application/vnd.tdrive-form") return "form";
  if (ext === "tdraw" || mime === "application/vnd.tdrive-drawing") return "drawing";
  if (ext === "tvid" || mime === "application/vnd.tdrive-vid") return "vid";
  if (IMAGE_EXTS.has(ext) || mime.startsWith("image/")) return "image";
  if (file.metadata.isVideo || VIDEO_EXTS.has(ext) || mime.startsWith("video/"))
    return "video";
  if (ext === "pdf" || mime === "application/pdf") return "pdf";
  if (TEXT_EXTS.has(ext) || mime.startsWith("text/") || mime === "application/json")
    return "text";
  if (ARCHIVE_EXTS.has(ext)) return "archive";
  return "other";
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 10 || idx === 0 ? val.toFixed(idx === 0 ? 0 : 1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined,
  });
}

export function formatDateTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function getRecentBucket(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Earlier";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const startOfYear = new Date(now.getFullYear(), 0, 1).getTime();
  const t = d.getTime();
  if (t >= startOfToday) return "Today";
  if (t >= startOfYesterday) return "Yesterday";
  if (t >= startOfMonth) return "Earlier this month";
  if (t >= startOfYear) return "Earlier this year";
  return "Older";
}

export function reasonSuggested(file: TDriveFile): string {
  const ref = file.metadata.lastOpenedAt || file.uploadDate;
  return `You modified • ${formatShortDate(ref)}`;
}
