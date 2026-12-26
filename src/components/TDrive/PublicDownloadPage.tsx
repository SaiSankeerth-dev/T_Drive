import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Download, FileText, Lock, ShieldCheck } from "lucide-react";
import {
  downloadPublicFileAPI,
  getPublicInfoAPI,
  unlockPublicInfoAPI,
} from "../../api/tdrive";
import { TDriveFile } from "../../types/tdrive";
import { TDriveLogo } from "./TDriveLogo";
import { formatBytes, formatDateTime } from "./utils";

export const PublicDownloadPage: React.FC = () => {
  const { id, tempToken } = useParams<{ id: string; tempToken: string }>();
  const [file, setFile] = useState<TDriveFile | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [password, setPassword] = useState("");
  const [unlockedPassword, setUnlockedPassword] = useState<string | undefined>(undefined);
  const [unlockError, setUnlockError] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");

  useEffect(() => {
    if (!id || !tempToken) {
      setError("Invalid or incomplete share link.");
      setLoading(false);
      return;
    }
    getPublicInfoAPI(id, tempToken)
      .then((info) => setFile(info))
      .catch(() =>
        setError("This share link is invalid, expired, or has been revoked.")
      )
      .finally(() => setLoading(false));
  }, [id, tempToken]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id || !tempToken || !password) return;
    try {
      setUnlocking(true);
      setUnlockError("");
      const unlocked = await unlockPublicInfoAPI(id, tempToken, password);
      setFile(unlocked);
      setUnlockedPassword(password);
    } catch {
      setUnlockError("Incorrect password for this shared file.");
    } finally {
      setUnlocking(false);
    }
  };

  const needsUnlock = Boolean(file?.metadata.linkPasswordProtected && !unlockedPassword);

  return (
    <div className="min-h-screen bg-[#F0F4F9] flex flex-col items-center justify-center p-4">
      <div className="mb-6">
        <TDriveLogo size={38} />
      </div>

      <div className="bg-white rounded-[24px] border border-[#E1E5EA] shadow-sm p-8 max-w-md w-full text-center">
        {loading ? (
          <p className="text-sm text-[#444746]">Verifying shared file...</p>
        ) : error || !file || !id || !tempToken ? (
          <div>
            <p className="text-base font-medium text-[#B3261E]">Link unavailable</p>
            <p className="mt-2 text-xs text-[#444746]">{error}</p>
          </div>
        ) : needsUnlock ? (
          <form onSubmit={handleUnlock} className="space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-[#EDF2FA] text-[#0B57D0] flex items-center justify-center mx-auto">
              <Lock className="w-7 h-7" />
            </div>
            <div>
              <h1 className="text-lg font-medium text-[#1F1F1F]">Password protected</h1>
              <p className="mt-1 text-xs text-[#444746]">
                {formatBytes(file.metadata.size)} • Stored free on Telegram
              </p>
            </div>
            <input
              type="password"
              required
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter share password"
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#C4C7C5] text-sm focus:outline-none focus:border-[#0B57D0]"
            />
            {unlockError && <p className="text-xs text-[#B3261E]">{unlockError}</p>}
            <button
              type="submit"
              disabled={unlocking || !password}
              className="w-full py-2.5 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-50 text-white text-sm font-medium"
            >
              {unlocking ? "Unlocking..." : "Unlock file"}
            </button>
          </form>
        ) : (
          <div>
            <div className="w-14 h-14 rounded-2xl bg-[#EDF2FA] text-[#0B57D0] flex items-center justify-center mx-auto">
              <FileText className="w-7 h-7" />
            </div>
            <h1 className="mt-4 text-lg font-medium text-[#1F1F1F] break-all">
              {file.filename}
            </h1>
            <p className="mt-1 text-xs text-[#444746]">
              {formatBytes(file.metadata.size)} • Stored free on Telegram
            </p>
            {file.metadata.linkExpiresAt && (
              <p className="mt-1 text-[11px] text-[#444746]">
                Expires {formatDateTime(file.metadata.linkExpiresAt)}
              </p>
            )}
            <div className="mt-3 inline-flex items-center gap-1.5 text-[11px] text-[#0B57D0] bg-[#EDF2FA] px-3 py-1 rounded-full">
              <ShieldCheck className="w-3.5 h-3.5" />
              SHA-256 verified on download
            </div>

            {downloadError && (
              <p className="mt-3 text-xs text-[#B3261E]">{downloadError}</p>
            )}
            <button
              type="button"
              disabled={downloading}
              onClick={async () => {
                try {
                  setDownloading(true);
                  setDownloadError("");
                  await downloadPublicFileAPI(id, tempToken, file.filename, unlockedPassword);
                } catch {
                  setDownloadError("Could not download file (link may have expired or already been used).");
                } finally {
                  setDownloading(false);
                }
              }}
              className="mt-6 w-full py-3 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-50 text-white text-sm font-medium inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              {downloading ? "Downloading..." : "Download file"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
