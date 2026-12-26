import React, { useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  MessageSquare,
  Pencil,
  Send,
  Share2,
  Star,
  Trash2,
  WifiOff,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  addCommentAPI,
  deleteCommentAPI,
  fetchTextPreviewAPI,
  getDownloadUrl,
  getPreviewUrl,
  getVideoStreamUrl,
  listCommentsAPI,
  updateCommentStatusAPI,
} from "../../api/tdrive";
import { FileComment, TDriveFile } from "../../types/tdrive";
import { getOfflineFileEntry } from "./offlineCache";
import { formatBytes, getFileKind } from "./utils";

interface PreviewModalProps {
  file: TDriveFile;
  files: TDriveFile[];
  userRole?: "owner" | "editor" | "commenter" | "viewer";
  onClose: () => void;
  onSelectFile: (file: TDriveFile) => void;
  onRename: (file: TDriveFile) => void;
  onShare: (file: TDriveFile) => void;
  onToggleStar: (file: TDriveFile) => void;
  onEditDoc?: (file: TDriveFile) => void;
}

export const PreviewModal: React.FC<PreviewModalProps> = ({
  file,
  files,
  userRole = "owner",
  onClose,
  onSelectFile,
  onRename,
  onShare,
  onToggleStar,
  onEditDoc,
}) => {
  const canEdit = userRole === "owner" || userRole === "editor";
  const canDownload =
    canEdit || file.metadata.viewersCanDownload !== false;
  const kind = getFileKind(file);
  const [textBody, setTextBody] = useState<string | null>(null);
  const [textLoading, setTextLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [zoom, setZoom] = useState(1);
  const [offlineUrl, setOfflineUrl] = useState<string | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [comments, setComments] = useState<FileComment[]>([]);
  const [commentText, setCommentText] = useState("");
  const [commentError, setCommentError] = useState("");
  const [postingComment, setPostingComment] = useState(false);
  const canComment =
    userRole === "owner" || userRole === "editor" || userRole === "commenter";

  const currentIdx = files.findIndex((f) => f._id === file._id);
  const prevFile = currentIdx > 0 ? files[currentIdx - 1] : null;
  const nextFile =
    currentIdx >= 0 && currentIdx < files.length - 1 ? files[currentIdx + 1] : null;

  useEffect(() => {
    setPreviewError("");
    setTextBody(null);
    setZoom(1);
    let activeUrl: string | null = null;
    let cancelled = false;

    const loadText = () => {
      if (kind !== "text") return;
      setTextLoading(true);
      fetchTextPreviewAPI(file._id)
        .then((txt) => {
          if (!cancelled) setTextBody(txt);
        })
        .catch(() => {
          if (!cancelled) setPreviewError("Could not load text preview.");
        })
        .finally(() => {
          if (!cancelled) setTextLoading(false);
        });
    };

    if (!canDownload) {
      setOfflineUrl(null);
      loadText();
    } else {
      getOfflineFileEntry(file._id)
        .then(async (entry) => {
          if (cancelled) return;
          if (entry) {
            activeUrl = URL.createObjectURL(entry.blob);
            setOfflineUrl(activeUrl);
            if (kind === "text") {
              setTextBody(await entry.blob.text());
              return;
            }
          } else {
            setOfflineUrl(null);
          }
          loadText();
        })
        .catch(() => {
          if (!cancelled) loadText();
        });
    }

    listCommentsAPI(file._id)
      .then((rows) => {
        if (!cancelled) setComments(rows);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [file._id, kind]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowLeft" && prevFile) onSelectFile(prevFile);
      if (e.key === "ArrowRight" && nextFile) onSelectFile(nextFile);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onSelectFile, prevFile, nextFile]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/85 flex flex-col"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Top Bar */}
      <div className="h-14 px-4 flex items-center justify-between text-white border-b border-white/10 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onClose}
            className="p-2 rounded-full hover:bg-white/10 transition"
            title="Close preview (Esc)"
          >
            <X className="w-5 h-5" />
          </button>
          <FileText className="w-5 h-5 text-[#7FCFFF] shrink-0" />
          <span className="text-sm font-medium truncate max-w-[320px] sm:max-w-[520px]">
            {file.filename}
          </span>
          {canEdit && (
            <button
              onClick={() => onRename(file)}
              className="p-1.5 rounded-full hover:bg-white/10 text-white/75 hover:text-white"
              title="Rename"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {(kind === "image" || kind === "text") && (
            <div className="hidden sm:inline-flex items-center gap-0.5 mr-1 bg-white/10 rounded-full px-1.5 py-0.5">
              <button
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                className="p-1.5 rounded-full hover:bg-white/15"
                title="Zoom out"
                aria-label="Zoom out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setZoom(1)}
                className="px-1.5 text-[11px] font-medium hover:underline"
                title="Reset zoom"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
                className="p-1.5 rounded-full hover:bg-white/15"
                title="Zoom in"
                aria-label="Zoom in"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {canDownload && (
            <a
              href={getPreviewUrl(file._id)}
              target="_blank"
              rel="noreferrer"
              className="p-2 rounded-full hover:bg-white/10"
              title="Open in new tab"
              aria-label="Open in new tab"
            >
              <ExternalLink className="w-4 h-4" />
            </a>
          )}
          <button
            onClick={() => onToggleStar(file)}
            className="p-2 rounded-full hover:bg-white/10"
            title={file.metadata.starred ? "Remove star" : "Add star"}
          >
            <Star
              className={`w-4 h-4 ${
                file.metadata.starred ? "fill-amber-400 text-amber-400" : "text-white"
              }`}
            />
          </button>
          <button
            onClick={() => onShare(file)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#C2E7FF] text-[#001D35] hover:bg-[#A8D8FA] text-xs font-medium"
          >
            <Share2 className="w-3.5 h-3.5" />
            Share
          </button>
          {kind === "text" && onEditDoc && (
            <button
              onClick={() => onEditDoc(file)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/15 hover:bg-white/25 text-white text-xs font-medium"
            >
              <Pencil className="w-3.5 h-3.5" />
              {canEdit
                ? "Edit / Co-edit"
                : userRole === "commenter"
                ? "Comments & Suggest"
                : "Comments"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setCommentsOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium ${
              commentsOpen
                ? "bg-[#D3E3FD] text-[#001D35]"
                : "bg-white/15 hover:bg-white/25 text-white"
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            Comments ({comments.filter((c) => c.status === "open").length})
          </button>
          {offlineUrl && (
            <span className="hidden md:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#E6F4EA] text-[#137333] text-[11px] font-medium">
              <WifiOff className="w-3 h-3" />
              Cached offline
            </span>
          )}
          {canDownload ? (
            <a
              href={offlineUrl || getDownloadUrl(file._id)}
              download={file.filename}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/15 hover:bg-white/25 text-white text-xs font-medium"
            >
              <Download className="w-3.5 h-3.5" />
              Download
            </a>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 text-white/70 text-xs">
              View only (download disabled)
            </span>
          )}
        </div>
      </div>

      {/* Main Preview Body */}
      <div className="relative flex-1 flex items-center justify-center p-4 overflow-hidden">
        {prevFile && (
          <button
            onClick={() => onSelectFile(prevFile)}
            className="absolute left-3 z-10 p-2.5 rounded-full bg-black/50 hover:bg-black/80 text-white"
            title={`Previous: ${prevFile.filename}`}
          >
            <ChevronLeft className="w-6 h-6" />
          </button>
        )}

        {nextFile && (
          <button
            onClick={() => onSelectFile(nextFile)}
            className="absolute right-3 z-10 p-2.5 rounded-full bg-black/50 hover:bg-black/80 text-white"
            title={`Next: ${nextFile.filename}`}
          >
            <ChevronRight className="w-6 h-6" />
          </button>
        )}

        {kind === "image" && (
          <img
            src={offlineUrl || getPreviewUrl(file._id)}
            alt={file.filename}
            style={{ transform: `scale(${zoom})` }}
            className="max-w-[90vw] max-h-[82vh] object-contain rounded-lg shadow-2xl bg-black/30 transition-transform"
            onError={() => setPreviewError("Could not render image.")}
          />
        )}

        {kind === "video" && (
          <video
            src={offlineUrl || getVideoStreamUrl(file._id)}
            controls
            autoPlay
            className="max-w-[90vw] max-h-[82vh] rounded-lg shadow-2xl bg-black"
          />
        )}

        {kind === "pdf" && (
          <iframe
            title={file.filename}
            src={offlineUrl || getPreviewUrl(file._id)}
            className="w-[90vw] max-w-[1000px] h-[82vh] rounded-xl bg-white shadow-2xl border-0"
          />
        )}

        {kind === "text" && (
          <div className="w-[90vw] max-w-[900px] h-[82vh] bg-white text-[#1F1F1F] rounded-xl shadow-2xl overflow-auto p-6">
            {textLoading ? (
              <p className="text-sm text-[#444746]">Decrypting text preview from Telegram...</p>
            ) : previewError ? (
              <p className="text-sm text-[#B3261E]">{previewError}</p>
            ) : (
              <pre
                style={{ fontSize: `${Math.round(13 * zoom)}px` }}
                className="font-mono whitespace-pre-wrap break-words leading-relaxed"
              >
                {textBody ?? ""}
              </pre>
            )}
          </div>
        )}

        {(kind === "archive" || kind === "other" || (kind === "image" && previewError)) && (
          <div className="bg-white rounded-2xl p-8 max-w-md w-full text-center shadow-xl">
            <FileText className="w-12 h-12 text-[#0B57D0] mx-auto" />
            <h3 className="mt-3 text-base font-medium text-[#1F1F1F] break-all">
              {file.filename}
            </h3>
            <p className="mt-1 text-xs text-[#444746]">
              {previewError || `No inline preview available (${formatBytes(file.metadata.size)}).`}
            </p>
            {canDownload ? (
              <a
                href={offlineUrl || getDownloadUrl(file._id)}
                download={file.filename}
                className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white text-sm font-medium"
              >
                <Download className="w-4 h-4" />
                Download decrypted file
              </a>
            ) : (
              <p className="mt-4 text-xs text-[#B3261E] font-medium">
                The owner disabled downloading and copying for viewers/commenters.
              </p>
            )}
          </div>
        )}

        {/* Comments drawer for all file types */}
        {commentsOpen && (
          <aside className="absolute right-3 top-3 bottom-3 w-80 bg-white text-[#1F1F1F] rounded-2xl shadow-2xl border border-[#E1E5EA] flex flex-col overflow-hidden z-20">
            <div className="px-4 py-3 border-b border-[#E1E5EA] flex items-center justify-between bg-[#F8FAFD]">
              <span className="text-xs font-semibold flex items-center gap-1.5">
                <MessageSquare className="w-4 h-4 text-[#0B57D0]" />
                Comments ({comments.length})
              </span>
              <button
                type="button"
                onClick={() => setCommentsOpen(false)}
                className="p-1 rounded-full hover:bg-[#EDF2FA] text-[#444746]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2 text-xs">
              {comments.length === 0 ? (
                <p className="text-center text-[#444746] py-8">No comments yet on this file.</p>
              ) : (
                comments.map((c) => (
                  <div
                    key={c._id}
                    className={`p-2.5 rounded-xl border space-y-1.5 ${
                      c.status === "open"
                        ? "bg-white border-[#D3E3FD]"
                        : "bg-[#F0F4F9] border-[#E1E5EA] opacity-75"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium truncate">{c.authorEmail}</span>
                      <span className="text-[10px] uppercase text-[#0B57D0]">
                        {c.status}
                      </span>
                    </div>
                    <p className="whitespace-pre-wrap">{c.text}</p>
                    <div className="flex items-center gap-2 pt-0.5">
                      {canComment && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              setCommentError("");
                              const res = await updateCommentStatusAPI(
                                file._id,
                                c._id,
                                c.status === "resolved" ? "open" : "resolved"
                              );
                              setComments((p) =>
                                p.map((x) => (x._id === res.comment._id ? res.comment : x))
                              );
                            } catch {
                              setCommentError("Could not update comment status.");
                            }
                          }}
                          className="text-[11px] text-[#0B57D0] hover:underline"
                        >
                          {c.status === "resolved" ? "Reopen" : "Resolve"}
                        </button>
                      )}
                      {canEdit && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              setCommentError("");
                              await deleteCommentAPI(file._id, c._id);
                              setComments((p) => p.filter((x) => x._id !== c._id));
                            } catch {
                              setCommentError("Could not delete comment.");
                            }
                          }}
                          className="ml-auto text-[#B3261E] hover:bg-[#FCE8E6] p-1 rounded"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
            {commentError && (
              <div className="px-3 py-1.5 bg-[#FCE8E6] text-[#B3261E] text-[11px]">
                {commentError}
              </div>
            )}
            {canComment && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const clean = commentText.trim();
                  if (!clean || postingComment) return;
                  try {
                    setPostingComment(true);
                    setCommentError("");
                    const created = await addCommentAPI(file._id, { text: clean });
                    setComments((p) => [...p, created]);
                    setCommentText("");
                  } catch {
                    setCommentError("Could not post comment.");
                  } finally {
                    setPostingComment(false);
                  }
                }}
                className="p-3 border-t border-[#E1E5EA] flex gap-1.5 bg-white"
              >
                <input
                  type="text"
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  placeholder="Add comment..."
                  className="flex-1 px-2.5 py-1.5 rounded-lg border border-[#C4C7C5] text-xs focus:outline-none focus:border-[#0B57D0]"
                />
                <button
                  type="submit"
                  disabled={postingComment || !commentText.trim()}
                  className="px-3 py-1.5 rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-50 text-white text-xs"
                >
                  <Send className="w-3.5 h-3.5" />
                </button>
              </form>
            )}
          </aside>
        )}
      </div>
    </div>
  );
};
