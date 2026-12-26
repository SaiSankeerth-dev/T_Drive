import React, { useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Download,
  FileText,
  Folder,
  History,
  Info,
  Link2,
  Lock,
  LockOpen,
  Pin,
  RotateCcw,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
  X,
} from "lucide-react";
import {
  deleteFileVersionAPI,
  getDownloadUrl,
  getFileActivityAPI,
  listFileVersionsAPI,
  pinFileVersionAPI,
  restoreFileVersionAPI,
  setFileDescriptionAPI,
  setFileLockAPI,
  verifyFileIntegrityAPI,
} from "../../api/tdrive";
import {
  ActivityEvent,
  FileVersionItem,
  SelectedItem,
  TDriveFile,
} from "../../types/tdrive";
import { formatBytes, formatDateTime } from "./utils";

interface DetailsDrawerProps {
  selected: SelectedItem | null;
  currentUserId?: string;
  onClose: () => void;
  onShareFile?: () => void;
  onToggleStar?: () => void;
  onFileUpdated?: (file: TDriveFile) => void;
}

export const DetailsDrawer: React.FC<DetailsDrawerProps> = ({
  selected,
  currentUserId,
  onClose,
  onShareFile,
  onToggleStar,
  onFileUpdated,
}) => {
  const fileRole =
    selected?.kind === "file"
      ? !currentUserId || selected.item.metadata.owner === currentUserId
        ? "owner"
        : selected.item.metadata.sharedWith?.find((g) => g.userId === currentUserId)
            ?.role || "viewer"
      : "owner";
  const canEditFile = fileRole === "owner" || fileRole === "editor";
  const canDownloadFile =
    selected?.kind !== "file" ||
    canEditFile ||
    selected.item.metadata.viewersCanDownload !== false;
  const [activeTab, setActiveTab] = useState<"details" | "activity" | "versions">("details");
  const [verifying, setVerifying] = useState(false);
  const [verifyState, setVerifyState] = useState<
    | { ok: true; partCount: number; verifiedBytes: number }
    | { ok: false; message: string }
    | null
  >(null);
  const [descriptionDraft, setDescriptionDraft] = useState("");
  const [savingDescription, setSavingDescription] = useState(false);
  const [togglingLock, setTogglingLock] = useState(false);
  const [activities, setActivities] = useState<ActivityEvent[]>([]);
  const [loadingActivity, setLoadingActivity] = useState(false);
  const [versions, setVersions] = useState<FileVersionItem[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [restoringVersionId, setRestoringVersionId] = useState<string | null>(null);

  const selectedFileId = selected?.kind === "file" ? selected.item._id : null;
  const selectedDescription =
    selected?.kind === "file" ? selected.item.metadata.description || "" : "";

  useEffect(() => {
    setVerifyState(null);
    setVerifying(false);
    setDescriptionDraft(selectedDescription);
    if (!selectedFileId) {
      setActiveTab("details");
      setActivities([]);
      setVersions([]);
    }
  }, [selectedFileId, selectedDescription]);

  useEffect(() => {
    if (activeTab !== "activity" || !selectedFileId) return;
    let cancelled = false;
    (async () => {
      try {
        setLoadingActivity(true);
        const list = await getFileActivityAPI(selectedFileId);
        if (!cancelled) setActivities(list);
      } catch {
        if (!cancelled) setActivities([]);
      } finally {
        if (!cancelled) setLoadingActivity(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab, selectedFileId]);

  useEffect(() => {
    if (activeTab !== "versions" || !selectedFileId) return;
    let cancelled = false;
    (async () => {
      try {
        setLoadingVersions(true);
        const list = await listFileVersionsAPI(selectedFileId);
        if (!cancelled) setVersions(list);
      } catch {
        if (!cancelled) setVersions([]);
      } finally {
        if (!cancelled) setLoadingVersions(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab, selectedFileId]);

  const [drawerError, setDrawerError] = useState("");

  const handleRestoreVersion = async (ver: FileVersionItem) => {
    if (selected?.kind !== "file" || restoringVersionId) return;
    try {
      setDrawerError("");
      setRestoringVersionId(ver._id);
      const updated = await restoreFileVersionAPI(selected.item._id, ver._id);
      onFileUpdated?.(updated);
      setVersions(await listFileVersionsAPI(selected.item._id));
    } catch {
      setDrawerError("Could not restore selected version.");
    } finally {
      setRestoringVersionId(null);
    }
  };

  const handleDeleteVersion = async (ver: FileVersionItem) => {
    if (selected?.kind !== "file" || restoringVersionId) return;
    if (!window.confirm(`Delete version v${ver.version} permanently?`)) return;
    try {
      setDrawerError("");
      setRestoringVersionId(ver._id);
      await deleteFileVersionAPI(selected.item._id, ver._id);
      setVersions((p) => p.filter((x) => x._id !== ver._id));
    } catch {
      setDrawerError("Could not delete selected version (check if file is locked).");
    } finally {
      setRestoringVersionId(null);
    }
  };

  const handleTogglePinVersion = async (ver: FileVersionItem) => {
    if (selected?.kind !== "file" || restoringVersionId) return;
    try {
      setDrawerError("");
      setRestoringVersionId(ver._id);
      const updated = await pinFileVersionAPI(selected.item._id, ver._id, !ver.pinned);
      setVersions((p) => p.map((x) => (x._id === updated._id ? updated : x)));
    } catch {
      setDrawerError("Could not update version pin status.");
    } finally {
      setRestoringVersionId(null);
    }
  };

  const handleSaveDescription = async () => {
    if (selected?.kind !== "file" || savingDescription) return;
    try {
      setDrawerError("");
      setSavingDescription(true);
      const updated = await setFileDescriptionAPI(selected.item._id, descriptionDraft);
      onFileUpdated?.(updated);
    } catch {
      setDrawerError("Could not save description.");
    } finally {
      setSavingDescription(false);
    }
  };

  const handleToggleLock = async () => {
    if (selected?.kind !== "file" || togglingLock) return;
    try {
      setDrawerError("");
      setTogglingLock(true);
      const updated = await setFileLockAPI(
        selected.item._id,
        !selected.item.metadata.locked
      );
      onFileUpdated?.(updated);
    } catch {
      setDrawerError("Could not toggle file lock.");
    } finally {
      setTogglingLock(false);
    }
  };

  const handleVerifyIntegrity = async (fileId: string) => {
    try {
      setVerifying(true);
      setVerifyState(null);
      const res = await verifyFileIntegrityAPI(fileId);
      setVerifyState({
        ok: true,
        partCount: res.partCount,
        verifiedBytes: res.verifiedBytes,
      });
    } catch {
      setVerifyState({
        ok: false,
        message: "Integrity verification failed or Telegram part unreachable.",
      });
    } finally {
      setVerifying(false);
    }
  };

  return (
    <aside className="w-[300px] shrink-0 bg-white rounded-2xl border border-[#E1E5EA] flex flex-col overflow-hidden">
      <div className="px-4 py-3.5 border-b border-[#E1E5EA] flex items-center justify-between">
        <div className="flex items-center gap-2 min-w-0">
          {selected?.kind === "folder" ? (
            <Folder className="w-5 h-5 text-[#444746] shrink-0" />
          ) : (
            <FileText className="w-5 h-5 text-[#0B57D0] shrink-0" />
          )}
          <span className="text-sm font-medium text-[#1F1F1F] truncate">
            {selected
              ? selected.kind === "file"
                ? selected.item.filename
                : selected.item.name
              : "Details"}
          </span>
        </div>
        <button
          onClick={onClose}
          className="p-1.5 rounded-full hover:bg-[#F0F4F9] text-[#444746]"
          title="Hide details"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {selected?.kind === "file" && (
        <div className="px-4 border-b border-[#E1E5EA] flex gap-3 text-xs font-medium bg-[#F8FAFD]">
          <button
            type="button"
            onClick={() => setActiveTab("details")}
            className={`py-2.5 border-b-2 transition-colors ${
              activeTab === "details"
                ? "border-[#0B57D0] text-[#0B57D0]"
                : "border-transparent text-[#444746] hover:text-[#1F1F1F]"
            }`}
          >
            Details
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("activity")}
            className={`py-2.5 border-b-2 transition-colors inline-flex items-center gap-1 ${
              activeTab === "activity"
                ? "border-[#0B57D0] text-[#0B57D0]"
                : "border-transparent text-[#444746] hover:text-[#1F1F1F]"
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            Activity
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("versions")}
            className={`py-2.5 border-b-2 transition-colors inline-flex items-center gap-1 ${
              activeTab === "versions"
                ? "border-[#0B57D0] text-[#0B57D0]"
                : "border-transparent text-[#444746] hover:text-[#1F1F1F]"
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Versions
          </button>
        </div>
      )}

      {!selected ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-[#444746]">
          <Info className="w-10 h-10 text-[#C4C7C5] mb-3" />
          <p className="text-sm font-medium text-[#1F1F1F]">Select an item</p>
          <p className="text-xs mt-1">
            Click any file or folder to inspect its encrypted chunk count, SHA-256 hash,
            description, activity, and sharing details.
          </p>
        </div>
      ) : selected.kind === "file" && activeTab === "versions" ? (
        <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#444746]">
            Version history
          </h4>
          <div className="p-2.5 rounded-xl bg-[#EDF2FA] border border-[#D3E3FD]">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#001D35]">Current live revision</span>
              <span className="text-[10px] font-mono text-[#0B57D0]">
                {selected.item.metadata.sha256.slice(0, 10)}...
              </span>
            </div>
            <div className="text-[11px] text-[#444746] mt-0.5">
              {formatBytes(selected.item.metadata.size)} • {selected.item.metadata.partCount} Telegram part(s)
            </div>
          </div>

          {loadingVersions ? (
            <p className="text-[#444746]">Loading previous versions...</p>
          ) : versions.length === 0 ? (
            <p className="text-[#444746]">
              No prior revisions yet. Saving edits in Docs, Sheets, Slides, Forms, or Drawings creates restore points automatically.
            </p>
          ) : (
            <div className="space-y-2.5">
              {versions.map((ver) => (
                <div
                  key={ver._id}
                  className="p-2.5 rounded-xl bg-[#F8FAFD] border border-[#E1E5EA] space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#1F1F1F]">Version v{ver.version}</span>
                    <span className="text-[10px] text-[#444746]">
                      {formatDateTime(ver.createdAt)}
                    </span>
                  </div>
                  <div className="text-[11px] text-[#444746] truncate">
                    By {ver.editedBy} • {formatBytes(ver.size)} •{" "}
                    <span className="font-mono">{ver.sha256.slice(0, 8)}</span>
                  </div>
                  {canEditFile && (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={restoringVersionId === ver._id}
                        onClick={() => handleRestoreVersion(ver)}
                        className="px-2.5 py-1 rounded-full bg-[#EDF2FA] hover:bg-[#D3E3FD] disabled:opacity-50 text-[#0B57D0] font-medium inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" />
                        {restoringVersionId === ver._id ? "Restoring..." : "Restore"}
                      </button>
                      <button
                        type="button"
                        disabled={restoringVersionId === ver._id}
                        onClick={() => handleTogglePinVersion(ver)}
                        title={ver.pinned ? "Pinned forever (click to unpin)" : "Keep forever (prevent auto-prune)"}
                        className={`px-2.5 py-1 rounded-full font-medium inline-flex items-center gap-1 ${
                          ver.pinned
                            ? "bg-[#E6F4EA] text-[#137333]"
                            : "bg-[#F0F4F9] hover:bg-[#E1E5EA] text-[#444746]"
                        }`}
                      >
                        <Pin className="w-3 h-3" />
                        {ver.pinned ? "Kept forever" : "Keep forever"}
                      </button>
                      <button
                        type="button"
                        disabled={restoringVersionId === ver._id}
                        onClick={() => handleDeleteVersion(ver)}
                        className="ml-auto p-1 rounded-full hover:bg-[#FCE8E6] text-[#B3261E]"
                        title="Delete saved version"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : selected.kind === "file" && activeTab === "activity" ? (
        <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#444746]">
            File activity timeline
          </h4>
          {loadingActivity ? (
            <p className="text-[#444746]">Loading activity...</p>
          ) : activities.length === 0 ? (
            <p className="text-[#444746]">No recorded activity yet for this file.</p>
          ) : (
            <div className="space-y-2.5">
              {activities.map((ev) => (
                <div
                  key={ev._id}
                  className="p-2.5 rounded-xl bg-[#F8FAFD] border border-[#E1E5EA]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[#1F1F1F]">{ev.action}</span>
                    <span className="text-[10px] text-[#444746]">
                      {formatDateTime(ev.createdAt)}
                    </span>
                  </div>
                  <div className="text-[11px] text-[#444746] mt-0.5 truncate">
                    {ev.actorEmail}
                    {ev.detail ? ` • ${ev.detail}` : ""}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : selected.kind === "file" ? (
        <div className="flex-1 overflow-y-auto p-4 space-y-5 text-xs">
          <div className="flex flex-wrap gap-2">
            {canDownloadFile && (
              <a
                href={getDownloadUrl(selected.item._id)}
                download={selected.item.filename}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#EDF2FA] hover:bg-[#D3E3FD] text-[#0B57D0] font-medium"
              >
                <Download className="w-3.5 h-3.5" />
                Download
              </a>
            )}
            {onShareFile && (
              <button
                onClick={onShareFile}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#F0F4F9] text-[#1F1F1F] font-medium"
              >
                <Share2 className="w-3.5 h-3.5" />
                Share
              </button>
            )}
            {onToggleStar && (
              <button
                onClick={onToggleStar}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#F0F4F9] text-[#1F1F1F] font-medium"
              >
                <Star
                  className={`w-3.5 h-3.5 ${
                    selected.item.metadata.starred
                      ? "fill-amber-400 text-amber-400"
                      : ""
                  }`}
                />
                {selected.item.metadata.starred ? "Remove star" : "Star"}
              </button>
            )}
            {canEditFile && (
              <button
                type="button"
                disabled={togglingLock}
                onClick={handleToggleLock}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border font-medium ${
                  selected.item.metadata.locked
                    ? "border-[#F9AB00] bg-[#FEF7E0] text-[#B06000]"
                    : "border-[#C4C7C5] hover:bg-[#F0F4F9] text-[#1F1F1F]"
                }`}
              >
                {selected.item.metadata.locked ? (
                  <>
                    <LockOpen className="w-3.5 h-3.5" />
                    Unlock
                  </>
                ) : (
                  <>
                    <Lock className="w-3.5 h-3.5" />
                    Lock
                  </>
                )}
              </button>
            )}
          </div>

          {selected.item.metadata.locked && (
            <div className="px-3 py-2 rounded-xl bg-[#FEF7E0] border border-[#FDD663] text-[#B06000] flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span>File is locked against rename, move, edit, or delete.</span>
            </div>
          )}

          {selected.item.metadata.shortcutTargetId && (
            <div className="px-3 py-2 rounded-xl bg-[#EDF2FA] border border-[#D3E3FD] text-[#0B57D0] flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5 shrink-0" />
              <span>Zero-copy shortcut pointing to another T-Drive file.</span>
            </div>
          )}

          <div className="space-y-3 border-t border-[#E1E5EA] pt-4">
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#444746]">
              File properties
            </h4>
            <div>
              <div className="text-[#444746]">Type</div>
              <div className="font-medium text-[#1F1F1F] mt-0.5">
                {selected.item.metadata.mimeType || "Binary file"}
              </div>
            </div>
            <div>
              <div className="text-[#444746]">Size</div>
              <div className="font-medium text-[#1F1F1F] mt-0.5">
                {formatBytes(selected.item.metadata.size)}
              </div>
            </div>
            <div>
              <div className="text-[#444746]">Storage</div>
              <div className="font-medium text-[#0B57D0] mt-0.5">
                Stored free on Telegram • {selected.item.metadata.partCount} encrypted{" "}
                {selected.item.metadata.partCount === 1 ? "part" : "parts"} (AES-256-CBC)
              </div>
            </div>
            <div>
              <div className="text-[#444746]">Uploaded</div>
              <div className="font-medium text-[#1F1F1F] mt-0.5">
                {formatDateTime(selected.item.uploadDate)}
              </div>
            </div>
            <div>
              <div className="text-[#444746]">Sharing</div>
              <div className="font-medium text-[#1F1F1F] mt-0.5">
                {selected.item.metadata.hasLink
                  ? `${
                      selected.item.metadata.linkType === "one"
                        ? "One-time public link"
                        : "Public link"
                    } active${
                      selected.item.metadata.linkPasswordProtected ? " (password)" : ""
                    }${
                      selected.item.metadata.linkExpiresAt
                        ? ` • Expires ${formatDateTime(selected.item.metadata.linkExpiresAt)}`
                        : ""
                    }`
                  : selected.item.metadata.sharedWith &&
                    selected.item.metadata.sharedWith.length > 0
                  ? `Shared with ${selected.item.metadata.sharedWith.length} ${
                      selected.item.metadata.sharedWith.length === 1
                        ? "person"
                        : "people"
                    }`
                  : "Private (only you)"}
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#444746]">Description</span>
                <button
                  type="button"
                  disabled={savingDescription}
                  onClick={handleSaveDescription}
                  className="px-2.5 py-0.5 rounded-full bg-[#EDF2FA] hover:bg-[#D3E3FD] disabled:opacity-50 text-[#0B57D0] text-[11px] font-medium"
                >
                  {savingDescription ? "Saving..." : "Save"}
                </button>
              </div>
              <textarea
                rows={2}
                maxLength={1000}
                value={descriptionDraft}
                onChange={(e) => setDescriptionDraft(e.target.value)}
                placeholder="Add description..."
                className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-[#C4C7C5] bg-[#F8FAFD] focus:bg-white text-xs text-[#1F1F1F] focus:outline-none focus:border-[#0B57D0]"
              />
            </div>
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#444746] flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#0B57D0]" />
                  Integrity (SHA-256)
                </span>
                <button
                  disabled={verifying}
                  onClick={() => handleVerifyIntegrity(selected.item._id)}
                  className="px-2.5 py-1 rounded-full bg-[#EDF2FA] hover:bg-[#D3E3FD] disabled:opacity-50 text-[#0B57D0] font-medium text-[11px]"
                >
                  {verifying ? "Verifying..." : "Verify integrity"}
                </button>
              </div>
              <div className="font-mono text-[11px] text-[#1F1F1F] break-all bg-[#F8FAFD] p-2 rounded-lg border border-[#E1E5EA] mt-1">
                {selected.item.metadata.sha256}
              </div>
              {verifyState && (
                <div
                  className={`mt-2 px-2.5 py-1.5 rounded-lg flex items-center gap-1.5 text-[11px] font-medium ${
                    verifyState.ok
                      ? "bg-[#E6F4EA] text-[#137333]"
                      : "bg-[#FCE8E6] text-[#B3261E]"
                  }`}
                >
                  {verifyState.ok ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        Verified {verifyState.partCount} part(s) (
                        {formatBytes(verifyState.verifiedBytes)}) — SHA-256 match
                      </span>
                    </>
                  ) : (
                    <>
                      <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                      <span>{verifyState.message}</span>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Security limitations summary (matching Drive's Security limitations block) */}
            <div className="pt-3 border-t border-[#E1E5EA] space-y-1.5">
              <div className="text-[#444746] flex items-center gap-1">
                <Lock className="w-3.5 h-3.5 text-[#0B57D0]" />
                Security limitations
              </div>
              <div className="rounded-xl bg-[#F8FAFD] border border-[#E1E5EA] p-2.5 space-y-1 text-[11px] text-[#444746]">
                <div>
                  • Encryption: <strong className="text-[#1F1F1F]">AES-256-CBC</strong> (key isolated per user/file)
                </div>
                <div>
                  • Write lock:{" "}
                  <strong className="text-[#1F1F1F]">
                    {selected.item.metadata.locked ? "Locked (read-only)" : "Unlocked"}
                  </strong>
                </div>
                <div>
                  • Viewer download/copy:{" "}
                  <strong className="text-[#1F1F1F]">
                    {selected.item.metadata.viewersCanDownload === false
                      ? "Blocked for viewers & commenters"
                      : "Allowed"}
                  </strong>
                </div>
                <div>
                  • Editor permission sharing:{" "}
                  <strong className="text-[#1F1F1F]">
                    {selected.item.metadata.editorsCanShare === false
                      ? "Owner only"
                      : "Editors & owner"}
                  </strong>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#444746]">
            Folder properties
          </h4>
          <div>
            <div className="text-[#444746]">Type</div>
            <div className="font-medium text-[#1F1F1F] mt-0.5">T-Drive Folder</div>
          </div>
          <div>
            <div className="text-[#444746]">Location</div>
            <div className="font-medium text-[#1F1F1F] mt-0.5">
              {selected.item.parent === "/" ? "My Drive" : "Nested folder"}
            </div>
          </div>
          <div>
            <div className="text-[#444746]">Starred</div>
            <div className="font-medium text-[#1F1F1F] mt-0.5">
              {selected.item.starred ? "Yes" : "No"}
            </div>
          </div>
          {selected.item.sharedWith && selected.item.sharedWith.length > 0 && (
            <div>
              <div className="text-[#444746]">Shared with</div>
              <div className="mt-1 space-y-1">
                {selected.item.sharedWith.map((g) => (
                  <div key={g.userId} className="text-[11px] text-[#1F1F1F] flex justify-between gap-2">
                    <span className="truncate">{g.email}</span>
                    <span className="text-[#444746] capitalize shrink-0">{g.role}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div>
            <div className="text-[#444746]">Created</div>
            <div className="font-medium text-[#1F1F1F] mt-0.5">
              {formatDateTime(selected.item.createdAt)}
            </div>
          </div>
          <div>
            <div className="text-[#444746]">Modified</div>
            <div className="font-medium text-[#1F1F1F] mt-0.5">
              {formatDateTime(selected.item.updatedAt)}
            </div>
          </div>
          {drawerError && (
            <div className="rounded-lg bg-[#FCE8E6] text-[#B3261E] px-2.5 py-2 text-[11px]">
              {drawerError}
            </div>
          )}
        </div>
      )}
    </aside>
  );
};
