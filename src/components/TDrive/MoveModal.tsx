import React, { useEffect, useState } from "react";
import { ChevronRight, Folder, FolderPlus, Home, X } from "lucide-react";
import {
  createFolderAPI,
  getMoveFolderListAPI,
  moveFileAPI,
  moveFolderAPI,
  moveMultiFilesAPI,
} from "../../api/tdrive";
import { SelectedItem, TDriveFolder } from "../../types/tdrive";

interface MoveModalProps {
  target?: SelectedItem;
  targets?: SelectedItem[];
  onClose: () => void;
  onMoved: () => void;
}

export const MoveModal: React.FC<MoveModalProps> = ({
  target,
  targets,
  onClose,
  onMoved,
}) => {
  const items: SelectedItem[] = targets && targets.length > 0 ? targets : target ? [target] : [];
  const excludedFolderIds = new Set(
    items.filter((i) => i.kind === "folder").map((i) => i.item._id)
  );
  const [trail, setTrail] = useState<Array<{ id: string; name: string }>>([
    { id: "/", name: "My Drive" },
  ]);
  const [folders, setFolders] = useState<TDriveFolder[]>([]);
  const [loading, setLoading] = useState(true);
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState("");
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");

  const currentFolder = trail[trail.length - 1];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    setLoading(true);
    getMoveFolderListAPI(currentFolder.id)
      .then((list) => {
        const filtered =
          excludedFolderIds.size > 0
            ? list.filter(
                (f) =>
                  !excludedFolderIds.has(f._id) &&
                  !(f.parentList || []).some((pid) => excludedFolderIds.has(pid))
              )
            : list;
        setFolders(filtered);
      })
      .catch(() => setError("Could not load folders."))
      .finally(() => setLoading(false));
  }, [currentFolder.id, targets, target]);

  const handleCreateHere = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFolderName.trim();
    if (!clean) return;
    try {
      setError("");
      const created = await createFolderAPI(clean, currentFolder.id);
      setNewFolderName("");
      setCreatingFolder(false);
      setFolders((prev) => [...prev, created]);
      setTrail((prev) => [...prev, { id: created._id, name: created.name }]);
    } catch {
      setError("Could not create folder here.");
    }
  };

  const handleMoveHere = async () => {
    if (items.length === 0) return;
    try {
      setMoving(true);
      setError("");
      if (items.length === 1) {
        const one = items[0];
        if (one.kind === "file") {
          await moveFileAPI(one.item._id, currentFolder.id);
        } else {
          await moveFolderAPI(one.item._id, currentFolder.id);
        }
      } else {
        const fileItems = items
          .filter((i) => i.kind === "file")
          .map((i) => ({ id: i.item._id, type: "file" as const }));
        const folderItems = items.filter((i) => i.kind === "folder");
        if (fileItems.length > 0) {
          await moveMultiFilesAPI(fileItems, currentFolder.id);
        }
        for (const fld of folderItems) {
          await moveFolderAPI(fld.item._id, currentFolder.id);
        }
      }
      onMoved();
      onClose();
    } catch {
      setError("Failed to move item(s) into that folder.");
    } finally {
      setMoving(false);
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
          <h3 className="text-base font-medium text-[#1F1F1F] truncate pr-4">
            {items.length > 1
              ? `Move ${items.length} items`
              : items.length === 1
              ? `Move “${items[0].kind === "file" ? items[0].item.filename : items[0].item.name}”`
              : "Move"}
          </h3>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-[#F0F4F9] text-[#444746]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Breadcrumb */}
        <div className="mt-3 flex items-center flex-wrap gap-1 text-xs text-[#444746]">
          {trail.map((crumb, idx) => (
            <React.Fragment key={crumb.id}>
              {idx > 0 && <ChevronRight className="w-3.5 h-3.5" />}
              <button
                onClick={() => setTrail(trail.slice(0, idx + 1))}
                className="px-2 py-1 rounded-md hover:bg-[#EDF2FA] font-medium text-[#1F1F1F] inline-flex items-center gap-1"
              >
                {idx === 0 && <Home className="w-3.5 h-3.5" />}
                {crumb.name}
              </button>
            </React.Fragment>
          ))}
        </div>

        {/* Folder list */}
        <div className="mt-3 border border-[#E1E5EA] rounded-xl h-56 overflow-y-auto divide-y divide-[#F0F4F9]">
          {loading ? (
            <div className="p-4 text-xs text-[#444746]">Loading folders...</div>
          ) : folders.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#444746]">
              No subfolders here.
            </div>
          ) : (
            folders.map((f) => (
              <button
                key={f._id}
                onClick={() => setTrail([...trail, { id: f._id, name: f.name }])}
                className="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-[#F0F4F9] text-left text-sm"
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Folder className="w-4 h-4 text-[#444746] shrink-0" />
                  <span className="truncate">{f.name}</span>
                </span>
                <ChevronRight className="w-4 h-4 text-[#444746]" />
              </button>
            ))
          )}
        </div>

        {error && <p className="mt-2 text-xs text-[#B3261E]">{error}</p>}

        {creatingFolder && (
          <form onSubmit={handleCreateHere} className="mt-3 flex gap-2">
            <input
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="New folder name"
              className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-[#C4C7C5] text-xs"
            />
            <button
              type="submit"
              disabled={!newFolderName.trim()}
              className="px-3 py-1.5 rounded-lg bg-[#0B57D0] text-white text-xs font-medium disabled:opacity-50"
            >
              Create
            </button>
          </form>
        )}

        <div className="mt-5 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setCreatingFolder((v) => !v)}
            className="px-3 py-2 rounded-full text-xs font-medium text-[#0B57D0] hover:bg-[#EDF2FA] inline-flex items-center gap-1.5"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            New folder
          </button>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-full text-xs font-medium text-[#444746] hover:bg-[#F0F4F9]"
            >
              Cancel
            </button>
            <button
              disabled={moving}
              onClick={handleMoveHere}
              className="px-5 py-2 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-60 text-white text-xs font-medium"
            >
              {moving ? "Moving..." : `Move to ${currentFolder.name}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
