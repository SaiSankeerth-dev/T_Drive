import React, { useEffect, useState } from "react";
import { Check, Clock, Copy, Link2, Lock, Shield, Trash2, UserPlus, Users, X } from "lucide-react";
import {
  makePublicAPI,
  removeLinkAPI,
  setShareSettingsAPI,
  shareWithUserAPI,
  unshareWithUserAPI,
} from "../../api/tdrive";
import { TDriveFile } from "../../types/tdrive";
import { formatDateTime } from "./utils";

interface ShareModalProps {
  file: TDriveFile;
  isOwner?: boolean;
  onClose: () => void;
  onUpdated: (file: TDriveFile) => void;
}

export const ShareModal: React.FC<ShareModalProps> = ({
  file,
  isOwner = true,
  onClose,
  onUpdated,
}) => {
  const [generatedUrl, setGeneratedUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [expiresInHours, setExpiresInHours] = useState<number>(0);
  const [password, setPassword] = useState("");
  const [shareEmail, setShareEmail] = useState("");
  const [shareRole, setShareRole] = useState<"viewer" | "commenter" | "editor">("viewer");

  const editorsCanShare = file.metadata.editorsCanShare !== false;
  const viewersCanDownload = file.metadata.viewersCanDownload !== false;
  const canManagePeople = isOwner || editorsCanShare;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const createLink = async (oneTime: boolean) => {
    try {
      setLoading(true);
      setError("");
      const res = await makePublicAPI(file._id, oneTime, {
        expiresInHours: expiresInHours > 0 ? expiresInHours : undefined,
        password: password.trim() || undefined,
      });
      const url = `${window.location.origin}/public-download/${res.file._id}/${res.linkToken}`;
      setGeneratedUrl(url);
      onUpdated(res.file);
    } catch {
      setError("Failed to create share link.");
    } finally {
      setLoading(false);
    }
  };

  const revokeLink = async () => {
    try {
      setLoading(true);
      setError("");
      const updated = await removeLinkAPI(file._id);
      setGeneratedUrl("");
      onUpdated(updated);
    } catch {
      setError("Failed to revoke link.");
    } finally {
      setLoading(false);
    }
  };

  const copyUrl = async () => {
    if (!generatedUrl) return;
    await navigator.clipboard.writeText(generatedUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleAddPerson = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = shareEmail.trim();
    if (!trimmed) return;
    try {
      setLoading(true);
      setError("");
      const updated = await shareWithUserAPI(file._id, trimmed, shareRole);
      setShareEmail("");
      onUpdated(updated);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data
          ?.error || "Could not share with that T-Drive user email.";
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleRemovePerson = async (userId: string) => {
    try {
      setLoading(true);
      setError("");
      const updated = await unshareWithUserAPI(file._id, userId);
      onUpdated(updated);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data
          ?.error || "Failed to remove collaborator access.";
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleChangePersonRole = async (
    email: string,
    nextRole: "viewer" | "commenter" | "editor"
  ) => {
    try {
      setLoading(true);
      setError("");
      const updated = await shareWithUserAPI(file._id, email, nextRole);
      onUpdated(updated);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data
          ?.error || "Failed to update collaborator role.";
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleToggleShareSetting = async (
    patch: { editorsCanShare?: boolean; viewersCanDownload?: boolean }
  ) => {
    try {
      setLoading(true);
      setError("");
      const updated = await setShareSettingsAPI(file._id, patch);
      onUpdated(updated);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data
          ?.error || "Failed to update sharing restriction.";
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-xl border border-[#E1E5EA]">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-medium text-[#1F1F1F] truncate pr-4">
            Share &ldquo;{file.filename}&rdquo;
          </h3>
          <button
            onClick={onClose}
            aria-label="Close share dialog"
            className="p-1.5 rounded-full hover:bg-[#F0F4F9] text-[#444746]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="mt-2 text-xs text-[#444746] flex items-center gap-1.5">
          <Shield className="w-4 h-4 text-[#0B57D0] shrink-0" />
          Share links and collaborator grants wrap only this file&apos;s decryption key—your
          master user key is never exposed.
        </p>

        {/* People with access */}
        <form onSubmit={handleAddPerson} className="mt-4 space-y-2">
          <label className="text-xs font-medium text-[#1F1F1F] flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-[#0B57D0]" />
            Share with people (comma-separated T-Drive emails)
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={shareEmail}
              onChange={(e) => setShareEmail(e.target.value)}
              disabled={!canManagePeople}
              placeholder="alice@example.com, bob@example.com"
              className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-[#C4C7C5] bg-white disabled:bg-[#F8FAFD] text-xs text-[#1F1F1F] focus:outline-none focus:border-[#0B57D0]"
            />
            <select
              value={shareRole}
              disabled={!canManagePeople}
              onChange={(e) =>
                setShareRole(e.target.value as "viewer" | "commenter" | "editor")
              }
              className="px-2.5 py-1.5 rounded-lg border border-[#C4C7C5] bg-white disabled:bg-[#F8FAFD] text-xs text-[#1F1F1F]"
            >
              <option value="viewer">Viewer</option>
              <option value="commenter">Commenter</option>
              <option value="editor">Editor</option>
            </select>
            <button
              type="submit"
              disabled={loading || !canManagePeople || !shareEmail.trim()}
              className="px-3 py-1.5 rounded-lg bg-[#EDF2FA] hover:bg-[#D3E3FD] disabled:opacity-50 text-[#0B57D0] text-xs font-medium inline-flex items-center gap-1 shrink-0"
            >
              <UserPlus className="w-3.5 h-3.5" />
              Add
            </button>
          </div>
          {!canManagePeople && (
            <p className="text-[11px] text-[#B06000]">
              The owner disabled sharing and permission changes for editors.
            </p>
          )}
        </form>

        {file.metadata.sharedWith && file.metadata.sharedWith.length > 0 && (
          <div className="mt-3 rounded-xl border border-[#E1E5EA] divide-y divide-[#E1E5EA] max-h-36 overflow-y-auto">
            {file.metadata.sharedWith.map((grant) => (
              <div
                key={grant.userId}
                className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-[#1F1F1F] truncate">{grant.email}</div>
                </div>
                <select
                  value={grant.role}
                  disabled={loading || !canManagePeople}
                  onChange={(e) =>
                    handleChangePersonRole(
                      grant.email,
                      e.target.value as "viewer" | "commenter" | "editor"
                    )
                  }
                  aria-label={`Role for ${grant.email}`}
                  className="px-2 py-1 rounded-md border border-[#C4C7C5] bg-white disabled:bg-[#F8FAFD] text-[11px] text-[#1F1F1F]"
                >
                  <option value="viewer">Viewer</option>
                  <option value="commenter">Commenter</option>
                  <option value="editor">Editor</option>
                </select>
                {canManagePeople && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => handleRemovePerson(grant.userId)}
                    className="px-2 py-1 rounded-full text-[11px] text-[#B3261E] hover:bg-[#FCE8E6]"
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Drive-style ACL settings */}
        <div className="mt-3 p-3 rounded-xl bg-[#F8FAFD] border border-[#E1E5EA] space-y-2">
          <div className="text-[11px] font-semibold text-[#444746] uppercase tracking-wider">
            Access restrictions {!isOwner ? "(owner only)" : ""}
          </div>
          <label className="flex items-start gap-2 text-xs text-[#1F1F1F] cursor-pointer">
            <input
              type="checkbox"
              checked={editorsCanShare}
              disabled={loading || !isOwner}
              onChange={(e) =>
                handleToggleShareSetting({ editorsCanShare: e.target.checked })
              }
              className="mt-0.5 accent-[#0B57D0]"
            />
            <span>Editors can change permissions and share</span>
          </label>
          <label className="flex items-start gap-2 text-xs text-[#1F1F1F] cursor-pointer">
            <input
              type="checkbox"
              checked={viewersCanDownload}
              disabled={loading || !isOwner}
              onChange={(e) =>
                handleToggleShareSetting({ viewersCanDownload: e.target.checked })
              }
              className="mt-0.5 accent-[#0B57D0]"
            />
            <span>
              Viewers and commenters can see the option to download, print, and copy
            </span>
          </label>
        </div>

        {/* Link Options: Expiry & Optional Password */}
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-[#F8FAFD] border border-[#E1E5EA]">
          <label className="text-xs text-[#444746] space-y-1 block">
            <span className="font-medium inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5 text-[#0B57D0]" /> Link expiry
            </span>
            <select
              value={expiresInHours}
              onChange={(e) => setExpiresInHours(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 rounded-lg border border-[#C4C7C5] bg-white text-xs text-[#1F1F1F] focus:outline-none focus:border-[#0B57D0]"
            >
              <option value={0}>No expiration</option>
              <option value={1}>1 hour</option>
              <option value={24}>24 hours</option>
              <option value={168}>7 days</option>
              <option value={720}>30 days</option>
            </select>
          </label>
          <label className="text-xs text-[#444746] space-y-1 block">
            <span className="font-medium inline-flex items-center gap-1">
              <Lock className="w-3.5 h-3.5 text-[#0B57D0]" /> Optional password
            </span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Leave blank for open link"
              className="w-full px-2.5 py-1.5 rounded-lg border border-[#C4C7C5] bg-white text-xs text-[#1F1F1F] focus:outline-none focus:border-[#0B57D0]"
            />
          </label>
        </div>

        <div className="mt-4 flex flex-wrap gap-2.5">
          <button
            disabled={loading}
            onClick={() => createLink(false)}
            className="px-4 py-2 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Link2 className="w-3.5 h-3.5" />
            Create public link
          </button>
          <button
            disabled={loading}
            onClick={() => createLink(true)}
            className="px-4 py-2 rounded-full border border-[#C4C7C5] hover:bg-[#F0F4F9] text-[#1F1F1F] text-xs font-medium"
          >
            Create one-time link
          </button>
          {file.metadata.hasLink && (
            <button
              disabled={loading}
              onClick={revokeLink}
              className="px-4 py-2 rounded-full border border-[#F2B8B5] text-[#B3261E] hover:bg-[#FCE8E6] text-xs font-medium inline-flex items-center gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Revoke access
            </button>
          )}
        </div>

        {generatedUrl && (
          <div className="mt-4 p-3 rounded-xl bg-[#F8FAFD] border border-[#E1E5EA] flex items-center gap-2">
            <input
              readOnly
              value={generatedUrl}
              className="flex-1 bg-transparent text-xs font-mono text-[#1F1F1F] focus:outline-none"
            />
            <button
              onClick={copyUrl}
              className="px-3 py-1.5 rounded-full bg-[#C2E7FF] text-[#001D35] text-xs font-medium inline-flex items-center gap-1 shrink-0"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? "Copied" : "Copy link"}
            </button>
          </div>
        )}

        {file.metadata.hasLink && (
          <p className="mt-3 text-xs text-[#444746]">
            Active {file.metadata.linkType === "one" ? "one-time" : "public"} link
            {file.metadata.linkPasswordProtected ? " • Password protected" : ""}
            {file.metadata.linkExpiresAt
              ? ` • Expires ${formatDateTime(file.metadata.linkExpiresAt)}`
              : ""}
            .
          </p>
        )}

        {error && <p className="mt-3 text-xs text-[#B3261E]">{error}</p>}

        <div className="mt-6 flex justify-end">
          <button
            onClick={onClose}
            className="px-5 py-2 rounded-full bg-[#EDF2FA] hover:bg-[#D3E3FD] text-[#0B57D0] text-xs font-medium"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
