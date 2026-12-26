import React, { useEffect, useState } from "react";
import { Folder, Shield, UserPlus, Users, X } from "lucide-react";
import {
  shareFolderWithUserAPI,
  unshareFolderWithUserAPI,
} from "../../api/tdrive";
import { TDriveFolder } from "../../types/tdrive";

interface ShareFolderModalProps {
  folder: TDriveFolder;
  onClose: () => void;
  onUpdated: (folder: TDriveFolder) => void;
}

export const ShareFolderModal: React.FC<ShareFolderModalProps> = ({
  folder,
  onClose,
  onUpdated,
}) => {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"viewer" | "commenter" | "editor">("viewer");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleShare = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = email.trim();
    if (!clean) return;
    try {
      setLoading(true);
      setError("");
      const updated = await shareFolderWithUserAPI(folder._id, clean, role);
      setEmail("");
      onUpdated(updated);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data
          ?.error || "Could not share folder with that user.";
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
      <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-[#E1E5EA]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0 pr-4">
            <Folder className="w-5 h-5 text-[#0B57D0] shrink-0" />
            <h3 className="text-base font-medium text-[#1F1F1F] truncate">
              Share folder &ldquo;{folder.name}&rdquo;
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-[#F0F4F9] text-[#444746]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="mt-2 text-xs text-[#444746] flex items-center gap-1.5">
          <Shield className="w-4 h-4 text-[#0B57D0] shrink-0" />
          Grants access recursively to this folder and wrapped file keys inside it.
        </p>

        <form onSubmit={handleShare} className="mt-4 space-y-2">
          <label className="text-xs font-medium text-[#1F1F1F] flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-[#0B57D0]" />
            Collaborator email
          </label>
          <div className="flex gap-2">
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="teammate@example.com"
              className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-[#C4C7C5] text-xs"
            />
            <select
              value={role}
              onChange={(e) =>
                setRole(e.target.value as "viewer" | "commenter" | "editor")
              }
              className="px-2 py-1.5 rounded-lg border border-[#C4C7C5] bg-white text-xs"
            >
              <option value="viewer">Viewer</option>
              <option value="commenter">Commenter</option>
              <option value="editor">Editor</option>
            </select>
            <button
              type="submit"
              disabled={loading || !email.trim()}
              className="px-3 py-1.5 rounded-lg bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1"
            >
              <UserPlus className="w-3.5 h-3.5" />
              Share
            </button>
          </div>
        </form>

        {folder.sharedWith && folder.sharedWith.length > 0 && (
          <div className="mt-3 rounded-xl border border-[#E1E5EA] divide-y divide-[#E1E5EA] max-h-40 overflow-y-auto">
            {folder.sharedWith.map((g) => (
              <div
                key={g.userId}
                className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-medium truncate">{g.email}</div>
                </div>
                <select
                  value={g.role}
                  disabled={loading}
                  onChange={async (e) => {
                    const nextRole = e.target.value as "viewer" | "commenter" | "editor";
                    try {
                      setLoading(true);
                      setError("");
                      onUpdated(await shareFolderWithUserAPI(folder._id, g.email, nextRole));
                    } catch {
                      setError("Could not update collaborator role.");
                    } finally {
                      setLoading(false);
                    }
                  }}
                  className="px-2 py-1 rounded-lg border border-[#C4C7C5] bg-white text-[11px]"
                >
                  <option value="viewer">Viewer</option>
                  <option value="commenter">Commenter</option>
                  <option value="editor">Editor</option>
                </select>
                <button
                  type="button"
                  disabled={loading}
                  onClick={async () => {
                    try {
                      setLoading(true);
                      setError("");
                      onUpdated(await unshareFolderWithUserAPI(folder._id, g.userId));
                    } catch {
                      setError("Could not remove collaborator.");
                    } finally {
                      setLoading(false);
                    }
                  }}
                  className="px-2 py-1 rounded-full text-[11px] text-[#B3261E] hover:bg-[#FCE8E6]"
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}

        {error && <p className="mt-3 text-xs text-[#B3261E]">{error}</p>}

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-full bg-[#EDF2FA] text-[#0B57D0] text-xs font-medium"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
