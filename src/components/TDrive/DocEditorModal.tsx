import React, { useEffect, useRef, useState } from "react";
import {
  Bold,
  Check,
  Code,
  Download,
  Eye,
  FileText,
  GitPullRequest,
  Heading2,
  Italic,
  List,
  ListChecks,
  Loader2,
  MessageSquare,
  Pencil,
  Radio,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { exportDocxBlob, importDocxFile } from "./officeInterop";
import {
  addCommentAPI,
  createDocAPI,
  deleteCommentAPI,
  getDownloadUrl,
  getLiveDocUrl,
  listCommentsAPI,
  saveDocAPI,
  sendLiveDocPatchAPI,
  updateCommentStatusAPI,
} from "../../api/tdrive";
import { FileComment, TDriveFile } from "../../types/tdrive";

interface DocEditorModalProps {
  /** Existing file to edit, or null/undefined to create a new T-Drive Doc */
  file?: TDriveFile | null;
  parentId: string;
  userRole?: "owner" | "editor" | "commenter" | "viewer";
  currentUserEmail?: string;
  onClose: () => void;
  onSaved: (file: TDriveFile, isNew: boolean) => void;
}

export const DocEditorModal: React.FC<DocEditorModalProps> = ({
  file,
  parentId,
  userRole = "owner",
  currentUserEmail,
  onClose,
  onSaved,
}) => {
  const isNew = !file;
  const canEdit = isNew || ((userRole === "owner" || userRole === "editor") && !file?.metadata.locked);
  const canComment = !isNew && (userRole === "owner" || userRole === "editor" || userRole === "commenter");
  const isWriter = isNew || userRole === "owner" || userRole === "editor";

  const originalExt = file
    ? (() => {
        const dot = file.filename.lastIndexOf(".");
        return dot > 0 ? file.filename.slice(dot) : "";
      })()
    : ".md";

  const [title, setTitle] = useState(
    file
      ? originalExt
        ? file.filename.slice(0, -originalExt.length)
        : file.filename
      : "Untitled document"
  );
  const [content, setContent] = useState("");
  const [loadingInitial, setLoadingInitial] = useState(Boolean(file));
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [previewMode, setPreviewMode] = useState(!isNew && userRole === "viewer");
  const [error, setError] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Real-time collaboration & comments state
  const clientIdRef = useRef(Math.random().toString(36).slice(2, 10));
  const patchTimerRef = useRef<number | null>(null);
  const [liveConnected, setLiveConnected] = useState(false);
  const [livePeers, setLivePeers] = useState<Array<{ email: string; role: string }>>([]);
  const [liveStatus, setLiveStatus] = useState("");
  const [commentsOpen, setCommentsOpen] = useState(userRole === "commenter");
  const [comments, setComments] = useState<FileComment[]>([]);
  const [commentText, setCommentText] = useState("");
  const [commentMode, setCommentMode] = useState<"comment" | "suggestion">(
    userRole === "commenter" ? "suggestion" : "comment"
  );
  const [suggestionDraft, setSuggestionDraft] = useState("");
  const [submittingComment, setSubmittingComment] = useState(false);
  const [updatingCommentId, setUpdatingCommentId] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    (async () => {
      try {
        setLoadingInitial(true);
        const res = await fetch(getDownloadUrl(file._id), {
          credentials: "include",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (!cancelled) setContent(text);
      } catch {
        if (!cancelled) setError("Could not decrypt existing document content.");
      } finally {
        if (!cancelled) setLoadingInitial(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file]);

  // Load persisted comments & connect live SSE collaboration stream
  useEffect(() => {
    if (!file) return;
    let cancelled = false;

    listCommentsAPI(file._id)
      .then((items) => {
        if (!cancelled) setComments(items);
      })
      .catch(() => {});

    const es = new EventSource(getLiveDocUrl(file._id), { withCredentials: true });
    es.onopen = () => {
      if (!cancelled) setLiveConnected(true);
    };
    es.onerror = () => {
      if (!cancelled) setLiveConnected(false);
    };
    es.onmessage = (ev) => {
      if (cancelled || !ev.data || ev.data === "ping") return;
      try {
        const msg = JSON.parse(ev.data) as {
          type?: string;
          draftContent?: string | null;
          updatedBy?: string | null;
          email?: string;
          role?: string;
          content?: string;
          clientId?: string;
          byEmail?: string;
          savedBy?: string;
          comment?: FileComment;
          commentId?: string;
        };
        if (msg.type === "init") {
          setLiveConnected(true);
          if (typeof msg.draftContent === "string") {
            setContent(msg.draftContent);
            if (msg.updatedBy) setLiveStatus(`Live draft synced (${msg.updatedBy})`);
          }
        } else if (msg.type === "presence" && msg.email) {
          const email = msg.email;
          const role = msg.role || "viewer";
          setLivePeers((prev) => {
            const filtered = prev.filter((p) => p.email !== email);
            return [...filtered, { email, role }];
          });
        } else if (msg.type === "patch" && typeof msg.content === "string") {
          if (msg.clientId !== clientIdRef.current) {
            setContent(msg.content);
            setLiveStatus(msg.byEmail ? `Edited live by ${msg.byEmail}` : "Updated live");
          }
        } else if (msg.type === "saved") {
          setLiveStatus(
            msg.savedBy
              ? `Saved to Telegram by ${msg.savedBy}`
              : "Saved to Telegram"
          );
          if (msg.savedBy && msg.savedBy !== currentUserEmail) {
            fetch(getDownloadUrl(file._id), { credentials: "include" })
              .then((r) => (r.ok ? r.text() : null))
              .then((txt) => {
                if (!cancelled && txt !== null) setContent(txt);
              })
              .catch(() => {});
          }
        } else if (msg.type === "comment" && msg.comment) {
          const incoming = msg.comment;
          setComments((prev) => {
            const exists = prev.some((c) => c._id === incoming._id);
            return exists
              ? prev.map((c) => (c._id === incoming._id ? incoming : c))
              : [...prev, incoming];
          });
        } else if (msg.type === "comment_deleted" && msg.commentId) {
          setComments((prev) => prev.filter((c) => c._id !== msg.commentId));
        }
      } catch {
        // Ignore malformed SSE keepalive frames
      }
    };

    return () => {
      cancelled = true;
      if (patchTimerRef.current) window.clearTimeout(patchTimerRef.current);
      es.close();
    };
  }, [file?._id, currentUserEmail]);

  const emitLivePatch = (nextContent: string, cursorOffset?: number) => {
    if (!file || !canEdit) return;
    if (patchTimerRef.current) window.clearTimeout(patchTimerRef.current);
    patchTimerRef.current = window.setTimeout(() => {
      sendLiveDocPatchAPI(file._id, {
        content: nextContent,
        cursorOffset,
        clientId: clientIdRef.current,
      }).catch(() => {});
    }, 180);
  };

  const handleContentChange = (nextVal: string, cursorOffset?: number) => {
    setContent(nextVal);
    emitLivePatch(nextVal, cursorOffset);
  };

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || !canComment) return;
    const cleanText = commentText.trim();
    if (!cleanText) return;
    try {
      setSubmittingComment(true);
      setError("");
      const created = await addCommentAPI(file._id, {
        text: cleanText,
        kind: commentMode,
        suggestedContent:
          commentMode === "suggestion" ? suggestionDraft || content : undefined,
      });
      setComments((prev) =>
        prev.some((c) => c._id === created._id) ? prev : [...prev, created]
      );
      setCommentText("");
      if (commentMode === "suggestion") setSuggestionDraft("");
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data
          ?.error || "Failed to post comment.";
      setError(msg);
    } finally {
      setSubmittingComment(false);
    }
  };

  const handleCommentStatus = async (
    comment: FileComment,
    status: "open" | "resolved" | "accepted" | "rejected"
  ) => {
    if (!file) return;
    try {
      setUpdatingCommentId(comment._id);
      setError("");
      const res = await updateCommentStatusAPI(file._id, comment._id, status);
      setComments((prev) =>
        prev.map((c) => (c._id === res.comment._id ? res.comment : c))
      );
      if (status === "accepted" && typeof comment.suggestedContent === "string") {
        setContent(comment.suggestedContent);
        if (res.file) onSaved(res.file, false);
      }
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data
          ?.error || "Could not update comment status.";
      setError(msg);
    } finally {
      setUpdatingCommentId(null);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (!file) return;
    try {
      setUpdatingCommentId(commentId);
      await deleteCommentAPI(file._id, commentId);
      setComments((prev) => prev.filter((c) => c._id !== commentId));
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data
          ?.error || "Could not delete comment.";
      setError(msg);
    } finally {
      setUpdatingCommentId(null);
    }
  };

  const handleSave = async () => {
    if (saving || loadingInitial || !canEdit) return;
    const baseTitle = title.trim() || "Untitled document";
    const cleanTitle =
      file && originalExt && !baseTitle.toLowerCase().endsWith(originalExt.toLowerCase())
        ? `${baseTitle}${originalExt}`
        : baseTitle;
    try {
      setSaving(true);
      setError("");
      const saved = file
        ? await saveDocAPI(file._id, content, cleanTitle)
        : await createDocAPI(cleanTitle, parentId || "/", content);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
      onSaved(saved, isNew);
      if (isNew) {
        onClose();
      }
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data
          ?.error || "Failed to encrypt and save document to Telegram.";
      setError(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" && commentsOpen) return;
        onCloseRef.current();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSaveRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [commentsOpen]);

  const wrapSelection = (before: string, after = "") => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = content.slice(start, end) || "text";
    const next =
      content.slice(0, start) + before + selected + after + content.slice(end);
    handleContentChange(next, start + before.length + selected.length);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(
        start + before.length,
        start + before.length + selected.length
      );
    });
  };

  const insertLinePrefix = (prefix: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const lineStart = content.lastIndexOf("\n", start - 1) + 1;
    const next =
      content.slice(0, lineStart) + prefix + content.slice(lineStart);
    handleContentChange(next, start + prefix.length);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length);
    });
  };

  const words = content.trim() ? content.trim().split(/\s+/).length : 0;
  const openCommentCount = comments.filter((c) => c.status === "open").length;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-3 sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl w-full max-w-6xl h-[88vh] flex flex-col overflow-hidden shadow-2xl border border-[#E1E5EA]">
        {/* Top bar */}
        <div className="px-4 py-3 border-b border-[#E1E5EA] flex items-center justify-between gap-3 bg-[#F8FAFD]">
          <div className="flex items-center gap-2.5 flex-1 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#D3E3FD] text-[#0B57D0] flex items-center justify-center shrink-0">
              <FileText className="w-4 h-4" />
            </div>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={!canEdit}
              placeholder="Document title"
              className="flex-1 min-w-0 bg-transparent text-base font-medium text-[#1F1F1F] px-2 py-1 rounded-lg border border-transparent hover:border-[#C4C7C5] focus:border-[#0B57D0] focus:bg-white focus:outline-none"
            />
            {!isNew && (
              <span
                className={`hidden md:inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium shrink-0 ${
                  liveConnected
                    ? "bg-[#E6F4EA] text-[#137333]"
                    : "bg-[#F0F4F9] text-[#444746]"
                }`}
                title={
                  livePeers.length
                    ? `Active: ${livePeers.map((p) => `${p.email} (${p.role})`).join(", ")}`
                    : "Live SSE co-editing channel"
                }
              >
                <Radio className="w-3 h-3" />
                {liveStatus ||
                  (livePeers.length > 0
                    ? `Live (${livePeers.length} online)`
                    : liveConnected
                    ? "Live ready"
                    : "Offline")}
              </span>
            )}
            <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#E6F4EA] text-[#137333] text-[11px] font-medium shrink-0">
              <ShieldCheck className="w-3.5 h-3.5" />
              AES-256 + Telegram
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!isNew && (
              <button
                type="button"
                onClick={() => setCommentsOpen((v) => !v)}
                className={`px-3 py-1.5 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 ${
                  commentsOpen
                    ? "border-[#0B57D0] bg-[#D3E3FD] text-[#001D35]"
                    : "border-[#C4C7C5] hover:bg-[#EDF2FA] text-[#1F1F1F]"
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Comments ({openCommentCount})
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                const blob = exportDocxBlob(content);
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `${(title.trim() || "document").replace(/\.docx$/i, "")}.docx`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 60_000);
              }}
              title="Export Word (.docx)"
              className="px-3 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#EDF2FA] text-[#1F1F1F] text-xs font-medium inline-flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" /> .docx
            </button>
            {canEdit && (
              <label
                title="Import Word (.docx)"
                className="px-3 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#EDF2FA] text-[#1F1F1F] text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" /> Import .docx
                <input
                  type="file"
                  accept=".docx"
                  className="hidden"
                  onChange={async (e) => {
                    const picked = e.target.files?.[0];
                    e.target.value = "";
                    if (!picked) return;
                    try {
                      const imported = await importDocxFile(picked);
                      setContent(imported);
                      if (!title.trim() || title === "Untitled document") {
                        setTitle(picked.name.replace(/\.docx$/i, ""));
                      }
                    } catch {
                      setError("Could not parse .docx file.");
                    }
                  }}
                />
              </label>
            )}
            <button
              type="button"
              onClick={() => setPreviewMode((v) => !v)}
              className="px-3 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#EDF2FA] text-[#1F1F1F] text-xs font-medium inline-flex items-center gap-1.5"
            >
              {previewMode ? (
                <>
                  <Pencil className="w-3.5 h-3.5" /> {canEdit ? "Edit" : "Source"}
                </>
              ) : (
                <>
                  <Eye className="w-3.5 h-3.5" /> Preview
                </>
              )}
            </button>
            {canEdit && (
              <button
                type="button"
                disabled={saving || loadingInitial}
                onClick={handleSave}
                className="px-4 py-1.5 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5"
              >
                {saving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : savedNotice ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                {saving
                  ? "Encrypting..."
                  : savedNotice
                  ? "Saved"
                  : "Save to Telegram"}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close document editor"
              className="p-1.5 rounded-full hover:bg-[#EDF2FA] text-[#444746]"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Role banner for read-only / commenter */}
        {!isNew && !isWriter && (
          <div className="px-4 py-1.5 bg-[#EDF2FA] border-b border-[#D3E3FD] text-xs text-[#001D35] flex items-center justify-between">
            <span>
              {userRole === "commenter"
                ? "Commenter access: you can add comments and propose edit suggestions for the owner/editors."
                : "View-only access: editing and saving are disabled."}
            </span>
            <span className="uppercase text-[10px] font-semibold tracking-wider px-2 py-0.5 rounded-full bg-white text-[#0B57D0]">
              {userRole}
            </span>
          </div>
        )}

        {/* Formatting toolbar */}
        {!previewMode && canEdit && (
          <div className="px-4 py-2 border-b border-[#E1E5EA] flex items-center gap-1 flex-wrap bg-white">
            <button
              type="button"
              onClick={() => insertLinePrefix("## ")}
              title="Heading"
              className="p-1.5 rounded-lg hover:bg-[#F0F4F9] text-[#444746]"
            >
              <Heading2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => wrapSelection("**", "**")}
              title="Bold"
              className="p-1.5 rounded-lg hover:bg-[#F0F4F9] text-[#444746]"
            >
              <Bold className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => wrapSelection("*", "*")}
              title="Italic"
              className="p-1.5 rounded-lg hover:bg-[#F0F4F9] text-[#444746]"
            >
              <Italic className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => insertLinePrefix("- ")}
              title="Bullet list"
              className="p-1.5 rounded-lg hover:bg-[#F0F4F9] text-[#444746]"
            >
              <List className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => insertLinePrefix("- [ ] ")}
              title="Checklist"
              className="p-1.5 rounded-lg hover:bg-[#F0F4F9] text-[#444746]"
            >
              <ListChecks className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => wrapSelection("`", "`")}
              title="Inline code"
              className="p-1.5 rounded-lg hover:bg-[#F0F4F9] text-[#444746]"
            >
              <Code className="w-4 h-4" />
            </button>
            <span className="ml-auto text-[11px] text-[#444746]">
              {originalExt ? `${originalExt.toLowerCase() === ".md" ? "Markdown" : "Text"} (${originalExt})` : "Plain text"} • {words} {words === 1 ? "word" : "words"} • Ctrl+S to save
            </span>
          </div>
        )}

        {error && (
          <div className="px-4 py-2 bg-[#FCE8E6] text-[#B3261E] text-xs border-b border-[#F2B8B5]">
            {error}
          </div>
        )}

        {/* Main workspace + Comments & Suggestions sidebar */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Document page canvas */}
          <div className="flex-1 overflow-auto bg-[#F0F4F9] p-4 sm:p-8">
            <div className="max-w-3xl mx-auto min-h-full bg-white rounded-xl border border-[#E1E5EA] shadow-sm p-6 sm:p-10">
              {loadingInitial ? (
                <div className="flex items-center justify-center py-20 text-xs text-[#444746] gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-[#0B57D0]" />
                  Decrypting document from Telegram...
                </div>
              ) : previewMode ? (
                <div className="space-y-3 text-sm text-[#1F1F1F] leading-relaxed">
                  {content ? (
                    (() => {
                      const renderInline = (text: string, prefix: string): React.ReactNode[] => {
                        const nodes: React.ReactNode[] = [];
                        const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
                        let last = 0;
                        let match: RegExpExecArray | null;
                        let k = 0;
                        while ((match = re.exec(text)) !== null) {
                          if (match.index > last) nodes.push(text.slice(last, match.index));
                          const tok = match[0];
                          if (tok.startsWith("**") && tok.endsWith("**")) {
                            nodes.push(<strong key={`${prefix}-b-${k++}`}>{tok.slice(2, -2)}</strong>);
                          } else if (tok.startsWith("*") && tok.endsWith("*")) {
                            nodes.push(<em key={`${prefix}-i-${k++}`}>{tok.slice(1, -1)}</em>);
                          } else if (tok.startsWith("`") && tok.endsWith("`")) {
                            nodes.push(
                              <code
                                key={`${prefix}-c-${k++}`}
                                className="px-1 py-0.5 rounded bg-[#F0F4F9] font-mono text-[12px]"
                              >
                                {tok.slice(1, -1)}
                              </code>
                            );
                          } else {
                            const lm = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(tok);
                            if (lm) {
                              nodes.push(
                                <a
                                  key={`${prefix}-a-${k++}`}
                                  href={lm[2]}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-[#0B57D0] underline"
                                >
                                  {lm[1]}
                                </a>
                              );
                            } else {
                              nodes.push(tok);
                            }
                          }
                          last = match.index + tok.length;
                        }
                        if (last < text.length) nodes.push(text.slice(last));
                        return nodes;
                      };

                      const out: React.ReactNode[] = [];
                      const lines = content.split("\n");
                      let inFence = false;
                      let fenceBuf: string[] = [];
                      lines.forEach((line, idx) => {
                        if (line.trim().startsWith("```")) {
                          if (inFence) {
                            out.push(
                              <pre
                                key={`code-${idx}`}
                                className="p-3 rounded-lg bg-[#F0F4F9] font-mono text-xs overflow-x-auto"
                              >
                                <code>{fenceBuf.join("\n")}</code>
                              </pre>
                            );
                            fenceBuf = [];
                            inFence = false;
                          } else {
                            inFence = true;
                          }
                          return;
                        }
                        if (inFence) {
                          fenceBuf.push(line);
                          return;
                        }
                        if (line.startsWith("### ")) {
                          out.push(
                            <h3 key={idx} className="text-base font-semibold pt-2">
                              {renderInline(line.slice(4), `h3-${idx}`)}
                            </h3>
                          );
                        } else if (line.startsWith("## ")) {
                          out.push(
                            <h2 key={idx} className="text-lg font-semibold pt-3">
                              {renderInline(line.slice(3), `h2-${idx}`)}
                            </h2>
                          );
                        } else if (line.startsWith("# ")) {
                          out.push(
                            <h1 key={idx} className="text-2xl font-semibold pt-2">
                              {renderInline(line.slice(2), `h1-${idx}`)}
                            </h1>
                          );
                        } else if (line.startsWith("- [ ] ") || line.startsWith("- [x] ")) {
                          const checked = line.startsWith("- [x] ");
                          out.push(
                            <div key={idx} className="flex items-center gap-2 pl-2">
                              <input type="checkbox" readOnly checked={checked} />
                              <span className={checked ? "line-through text-[#444746]" : ""}>
                                {renderInline(line.slice(6), `cb-${idx}`)}
                              </span>
                            </div>
                          );
                        } else if (line.startsWith("- ")) {
                          out.push(
                            <div key={idx} className="pl-4 flex gap-2">
                              <span>•</span>
                              <span>{renderInline(line.slice(2), `li-${idx}`)}</span>
                            </div>
                          );
                        } else if (line.startsWith("> ")) {
                          out.push(
                            <blockquote
                              key={idx}
                              className="border-l-2 border-[#0B57D0] pl-3 text-[#444746] italic"
                            >
                              {renderInline(line.slice(2), `bq-${idx}`)}
                            </blockquote>
                          );
                        } else {
                          out.push(
                            <p key={idx} className="min-h-[1.2em] whitespace-pre-wrap">
                              {renderInline(line, `p-${idx}`)}
                            </p>
                          );
                        }
                      });
                      if (inFence && fenceBuf.length > 0) {
                        out.push(
                          <pre
                            key="code-tail"
                            className="p-3 rounded-lg bg-[#F0F4F9] font-mono text-xs overflow-x-auto"
                          >
                            <code>{fenceBuf.join("\n")}</code>
                          </pre>
                        );
                      }
                      return out;
                    })()
                  ) : (
                    <p className="text-[#444746] italic">Empty document.</p>
                  )}
                </div>
              ) : (
                <textarea
                  ref={textareaRef}
                  value={content}
                  readOnly={!canEdit}
                  onChange={(e) => handleContentChange(e.target.value, e.target.selectionStart)}
                  placeholder="Start writing your encrypted T-Drive document..."
                  className="w-full h-full min-h-[420px] resize-none text-sm text-[#1F1F1F] leading-relaxed focus:outline-none font-sans read-only:text-[#444746]"
                />
              )}
            </div>
          </div>

          {/* Comments & Edit Suggestions Panel */}
          {!isNew && commentsOpen && (
            <aside className="w-80 sm:w-96 border-l border-[#E1E5EA] bg-[#F8FAFD] flex flex-col shrink-0">
              <div className="px-4 py-3 border-b border-[#E1E5EA] flex items-center justify-between">
                <span className="text-xs font-semibold text-[#1F1F1F] flex items-center gap-1.5">
                  <MessageSquare className="w-4 h-4 text-[#0B57D0]" />
                  Comments &amp; Suggestions
                </span>
                <span className="text-[11px] text-[#444746]">
                  {words} {words === 1 ? "word" : "words"}
                </span>
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                {comments.length === 0 ? (
                  <p className="text-xs text-[#444746] py-6 text-center">
                    No comments yet. Start a review thread or propose an edit.
                  </p>
                ) : (
                  comments.map((c) => (
                    <div
                      key={c._id}
                      className={`p-3 rounded-xl border text-xs space-y-2 ${
                        c.status === "open"
                          ? "bg-white border-[#D3E3FD]"
                          : "bg-[#F0F4F9] border-[#E1E5EA] opacity-80"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[#1F1F1F] truncate">
                          {c.authorEmail}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
                            c.status === "accepted"
                              ? "bg-[#E6F4EA] text-[#137333]"
                              : c.status === "rejected"
                              ? "bg-[#FCE8E6] text-[#B3261E]"
                              : c.status === "resolved"
                              ? "bg-[#E1E5EA] text-[#444746]"
                              : c.kind === "suggestion"
                              ? "bg-[#D3E3FD] text-[#001D35]"
                              : "bg-[#EDF2FA] text-[#0B57D0]"
                          }`}
                        >
                          {c.status === "open" ? c.kind : c.status}
                        </span>
                      </div>

                      <p className="text-[#1F1F1F] whitespace-pre-wrap">{c.text}</p>

                      {c.kind === "suggestion" && typeof c.suggestedContent === "string" && (
                        <div className="p-2 rounded-lg bg-[#F8FAFD] border border-[#E1E5EA] max-h-28 overflow-y-auto font-mono text-[11px] text-[#444746] whitespace-pre-wrap">
                          {c.suggestedContent}
                        </div>
                      )}

                      <div className="flex items-center flex-wrap gap-1.5 pt-1">
                        {c.kind === "suggestion" && c.status === "open" && isWriter && (
                          <>
                            <button
                              type="button"
                              disabled={updatingCommentId === c._id}
                              onClick={() => handleCommentStatus(c, "accepted")}
                              className="px-2.5 py-1 rounded-full bg-[#E6F4EA] hover:bg-[#CEEAD6] text-[#137333] text-[11px] font-medium inline-flex items-center gap-1"
                            >
                              <Check className="w-3 h-3" />
                              Accept &amp; Save
                            </button>
                            <button
                              type="button"
                              disabled={updatingCommentId === c._id}
                              onClick={() => handleCommentStatus(c, "rejected")}
                              className="px-2.5 py-1 rounded-full bg-[#FCE8E6] hover:bg-[#F9DEDC] text-[#B3261E] text-[11px] font-medium"
                            >
                              Reject
                            </button>
                          </>
                        )}
                        {c.kind === "comment" && canComment && (
                          <button
                            type="button"
                            disabled={updatingCommentId === c._id}
                            onClick={() =>
                              handleCommentStatus(
                                c,
                                c.status === "resolved" ? "open" : "resolved"
                              )
                            }
                            className="px-2.5 py-1 rounded-full border border-[#C4C7C5] hover:bg-[#EDF2FA] text-[#1F1F1F] text-[11px]"
                          >
                            {c.status === "resolved" ? "Reopen" : "Resolve"}
                          </button>
                        )}
                        {(isWriter || c.authorEmail === currentUserEmail) && (
                          <button
                            type="button"
                            disabled={updatingCommentId === c._id}
                            onClick={() => handleDeleteComment(c._id)}
                            title="Delete comment"
                            className="ml-auto p-1 rounded-full hover:bg-[#FCE8E6] text-[#B3261E]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

              {canComment && (
                <form
                  onSubmit={handleSubmitComment}
                  className="p-3 border-t border-[#E1E5EA] bg-white space-y-2"
                >
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setCommentMode("comment")}
                      className={`px-2.5 py-1 rounded-full font-medium ${
                        commentMode === "comment"
                          ? "bg-[#D3E3FD] text-[#001D35]"
                          : "bg-[#F0F4F9] text-[#444746]"
                      }`}
                    >
                      Comment
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCommentMode("suggestion");
                        if (!suggestionDraft) setSuggestionDraft(content);
                      }}
                      className={`px-2.5 py-1 rounded-full font-medium inline-flex items-center gap-1 ${
                        commentMode === "suggestion"
                          ? "bg-[#D3E3FD] text-[#001D35]"
                          : "bg-[#F0F4F9] text-[#444746]"
                      }`}
                    >
                      <GitPullRequest className="w-3 h-3" />
                      Suggest edit
                    </button>
                  </div>

                  {commentMode === "suggestion" && (
                    <textarea
                      rows={4}
                      value={suggestionDraft}
                      onChange={(e) => setSuggestionDraft(e.target.value)}
                      placeholder="Proposed full document revision..."
                      className="w-full px-2.5 py-1.5 rounded-lg border border-[#C4C7C5] bg-[#F8FAFD] text-[11px] font-mono text-[#1F1F1F] focus:outline-none focus:border-[#0B57D0]"
                    />
                  )}

                  <textarea
                    rows={2}
                    value={commentText}
                    onChange={(e) => setCommentText(e.target.value)}
                    placeholder={
                      commentMode === "suggestion"
                        ? "Describe your suggested change..."
                        : "Add a comment..."
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[#C4C7C5] text-xs text-[#1F1F1F] focus:outline-none focus:border-[#0B57D0]"
                  />

                  <button
                    type="submit"
                    disabled={submittingComment || !commentText.trim()}
                    className="w-full py-1.5 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-50 text-white text-xs font-medium"
                  >
                    {submittingComment
                      ? "Posting..."
                      : commentMode === "suggestion"
                      ? "Submit edit suggestion"
                      : "Post comment"}
                  </button>
                </form>
              )}
            </aside>
          )}
        </div>
      </div>
    </div>
  );
};
