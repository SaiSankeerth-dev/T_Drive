import React, { useEffect } from "react";
import { Download, FolderSync, Laptop, Terminal, X } from "lucide-react";
import { getDesktopClientDownloadUrl } from "../../api/tdrive";

interface DesktopSyncModalProps {
  onClose: () => void;
  onSyncLocalFolderNow?: () => void;
}

export const DesktopSyncModal: React.FC<DesktopSyncModalProps> = ({
  onClose,
  onSyncLocalFolderNow,
}) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:3000";

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl max-w-xl w-full p-6 shadow-xl border border-[#E1E5EA] space-y-4">
        <div className="flex items-center justify-between border-b border-[#E1E5EA] pb-3">
          <div className="flex items-center gap-2.5">
            <Laptop className="w-5 h-5 text-[#0B57D0]" />
            <h3 className="text-base font-medium text-[#1F1F1F]">
              Get T-Drive for desktop
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-full hover:bg-[#F0F4F9] text-[#444746]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="text-xs text-[#444746]">
          Sync any local folder on Windows, macOS, or Linux directly to your T-Drive
          <strong className="text-[#1F1F1F]"> Computers</strong> section—every file is
          AES-256 encrypted and stored free on Telegram.
        </p>

        {/* Option 1: Instant Browser Folder Sync */}
        <div className="p-4 rounded-xl bg-[#EDF2FA] border border-[#D3E3FD] space-y-2">
          <div className="text-xs font-semibold text-[#001D35] flex items-center gap-1.5">
            <FolderSync className="w-4 h-4 text-[#0B57D0]" />
            Option 1: Instant Browser Folder Sync (Zero install)
          </div>
          <p className="text-[11px] text-[#444746]">
            Pick any folder from your computer right in your browser using the File System
            Access API and sync it into <strong>Computers</strong>.
          </p>
          {onSyncLocalFolderNow && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onSyncLocalFolderNow();
              }}
              className="px-4 py-1.5 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white text-xs font-medium"
            >
              Choose local folder to sync
            </button>
          )}
        </div>

        {/* Option 2: Downloadable Cross-Platform Desktop CLI Sync Client */}
        <div className="p-4 rounded-xl bg-[#F8FAFD] border border-[#E1E5EA] space-y-2.5">
          <div className="text-xs font-semibold text-[#1F1F1F] flex items-center gap-1.5">
            <Terminal className="w-4 h-4 text-[#0B57D0]" />
            Option 2: Continuous OS Folder Watcher (Python 3 CLI, zero dependencies)
          </div>
          <p className="text-[11px] text-[#444746]">
            Download the standalone sync watcher (<code className="px-1 bg-white rounded">tdrive_desktop_sync.py</code>) and run it in any terminal:
          </p>
          <pre className="p-2.5 rounded-lg bg-[#1F1F1F] text-[#E3E3E3] text-[11px] font-mono whitespace-pre-wrap break-all">
{`python tdrive_desktop_sync.py --url ${origin} --email you@example.com --folder ~/TDriveSync`}
          </pre>
          <div className="flex items-center justify-between gap-2 pt-1">
            <a
              href={getDesktopClientDownloadUrl()}
              download="tdrive_desktop_sync.py"
              className="px-4 py-2 rounded-full border border-[#0B57D0] text-[#0B57D0] hover:bg-[#EDF2FA] text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              Download tdrive_desktop_sync.py
            </a>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-full bg-[#F0F4F9] hover:bg-[#E1E5EA] text-xs font-medium text-[#1F1F1F]"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
