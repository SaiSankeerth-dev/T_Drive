import React, { useEffect, useRef, useState } from "react";
import {
  Camera,
  Check,
  Film,
  Loader2,
  Monitor,
  Plus,
  Save,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  createDocAPI,
  getDownloadUrl,
  saveDocAPI,
  uploadFileAPI,
} from "../../api/tdrive";
import { TDriveFile } from "../../types/tdrive";

interface VidScene {
  id: string;
  title: string;
  script: string;
  durationSec: number;
}

interface VidsModalProps {
  file?: TDriveFile | null;
  parentId: string;
  userRole?: "owner" | "editor" | "commenter" | "viewer";
  onClose: () => void;
  onSaved: (file: TDriveFile, isNew: boolean) => void;
}

export const VidsModal: React.FC<VidsModalProps> = ({
  file,
  parentId,
  userRole = "owner",
  onClose,
  onSaved,
}) => {
  const isNew = !file;
  const canEdit = isNew || ((userRole === "owner" || userRole === "editor") && !file?.metadata.locked);

  const [title, setTitle] = useState(
    file ? file.filename.replace(/\.tvid$/i, "") : "Untitled video project"
  );
  const [tab, setTab] = useState<"storyboard" | "record">("storyboard");
  const [scenes, setScenes] = useState<VidScene[]>([
    { id: "sc-1", title: "Intro hook", script: "Welcome to our walkthrough.", durationSec: 5 },
  ]);
  const [loading, setLoading] = useState(Boolean(file));
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState("");

  // Live MediaRecorder state
  const [recording, setRecording] = useState(false);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [recordedUrl, setRecordedUrl] = useState("");
  const [uploadingClip, setUploadingClip] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const res = await fetch(getDownloadUrl(file._id), { credentials: "include" });
        if (!res.ok) throw new Error("Download failed");
        const parsed = JSON.parse(await res.text()) as { scenes?: VidScene[] };
        if (!cancelled && Array.isArray(parsed.scenes) && parsed.scenes.length > 0) {
          setScenes(parsed.scenes);
        }
      } catch {
        if (!cancelled) setError("Could not decrypt T-Drive Vids project.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file]);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      if (recordedUrl) URL.revokeObjectURL(recordedUrl);
    };
  }, [recordedUrl]);

  const handleSaveProject = async () => {
    if (saving || loading || !canEdit) return;
    const cleanTitle = title.trim() || "Untitled video project";
    try {
      setSaving(true);
      setError("");
      const payload = JSON.stringify({ scenes }, null, 2);
      const saved = file
        ? await saveDocAPI(file._id, payload, `${cleanTitle}.tvid`)
        : await createDocAPI(cleanTitle, parentId || "/", payload, {
            extension: ".tvid",
            mimeType: "application/vnd.tdrive-vid",
          });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1800);
      onSaved(saved, isNew);
      if (isNew) onClose();
    } catch {
      setError("Failed to encrypt and save video storyboard to Telegram.");
    } finally {
      setSaving(false);
    }
  };

  const startCapture = async (mode: "screen" | "camera") => {
    try {
      setError("");
      const media =
        mode === "screen"
          ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
          : await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      streamRef.current = media;
      chunksRef.current = [];
      const mr = new MediaRecorder(media);
      recorderRef.current = mr;
      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      mr.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: "video/webm" });
        setRecordedBlob(blob);
        setRecordedUrl(URL.createObjectURL(blob));
        media.getTracks().forEach((t) => t.stop());
        setRecording(false);
      };
      mr.start(500);
      setRecording(true);
    } catch {
      setError("Browser denied screen/camera capture permission or device unavailable.");
    }
  };

  const stopCapture = () => {
    recorderRef.current?.stop();
  };

  const uploadRecordedVideo = async () => {
    if (!recordedBlob || uploadingClip) return;
    try {
      setUploadingClip(true);
      setError("");
      const clipFile = new File(
        [recordedBlob],
        `${title.trim() || "recording"}.webm`,
        { type: "video/webm" }
      );
      const uploaded = await uploadFileAPI(clipFile, parentId || "/");
      onSaved(uploaded, true);
      onClose();
    } catch {
      setError("Failed to upload encrypted WebM video to Telegram.");
    } finally {
      setUploadingClip(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-3 sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl w-full max-w-4xl h-[86vh] flex flex-col overflow-hidden shadow-2xl border border-[#E1E5EA]">
        <div className="px-4 py-3 border-b border-[#E1E5EA] flex items-center justify-between gap-3 bg-[#F8FAFD]">
          <div className="flex items-center gap-2.5 flex-1 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#E0F2F1] text-[#007B83] flex items-center justify-center shrink-0">
              <Film className="w-4 h-4" />
            </div>
            <input
              type="text"
              value={title}
              disabled={!canEdit}
              onChange={(e) => setTitle(e.target.value)}
              className="flex-1 min-w-0 bg-transparent text-base font-medium text-[#1F1F1F] px-2 py-1 rounded-lg border border-transparent hover:border-[#C4C7C5] focus:border-[#007B83] focus:bg-white focus:outline-none"
            />
            <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#E0F2F1] text-[#007B83] text-[11px] font-medium shrink-0">
              <ShieldCheck className="w-3.5 h-3.5" />
              T-Drive Vids
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {canEdit && tab === "storyboard" && (
              <button
                type="button"
                disabled={saving || loading}
                onClick={handleSaveProject}
                className="px-4 py-1.5 rounded-full bg-[#007B83] hover:bg-[#006168] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5"
              >
                {saving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : savedNotice ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                {saving ? "Saving..." : savedNotice ? "Saved" : "Save storyboard"}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-full hover:bg-[#EDF2FA] text-[#444746]"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="px-5 border-b border-[#E1E5EA] flex gap-6 text-xs font-medium bg-white">
          <button
            type="button"
            onClick={() => setTab("storyboard")}
            className={`py-2.5 border-b-2 ${
              tab === "storyboard"
                ? "border-[#007B83] text-[#007B83]"
                : "border-transparent text-[#444746]"
            }`}
          >
            Storyboard &amp; Script ({scenes.length} scenes)
          </button>
          <button
            type="button"
            onClick={() => setTab("record")}
            className={`py-2.5 border-b-2 ${
              tab === "record"
                ? "border-[#007B83] text-[#007B83]"
                : "border-transparent text-[#444746]"
            }`}
          >
            Record Screen / Camera
          </button>
        </div>

        {error && (
          <div className="px-4 py-2 bg-[#FCE8E6] text-[#B3261E] text-xs">{error}</div>
        )}

        <div className="flex-1 overflow-y-auto bg-[#F0F4F9] p-5 sm:p-8">
          {loading ? (
            <div className="flex items-center justify-center py-20 text-xs text-[#444746] gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-[#007B83]" />
              Decrypting video project from Telegram...
            </div>
          ) : tab === "storyboard" ? (
            <div className="max-w-2xl mx-auto space-y-3">
              {scenes.map((sc, idx) => (
                <div
                  key={sc.id}
                  className="bg-white rounded-2xl border border-[#E1E5EA] p-4 space-y-2.5 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full bg-[#E0F2F1] text-[#007B83] font-semibold">
                      Scene {idx + 1}
                    </span>
                    <input
                      type="text"
                      readOnly={!canEdit}
                      value={sc.title}
                      onChange={(e) =>
                        setScenes((p) =>
                          p.map((x, i) => (i === idx ? { ...x, title: e.target.value } : x))
                        )
                      }
                      className="flex-1 px-2.5 py-1 rounded border border-[#E1E5EA] font-medium text-[#1F1F1F]"
                    />
                    <input
                      type="number"
                      min={1}
                      max={600}
                      readOnly={!canEdit}
                      value={sc.durationSec}
                      onChange={(e) =>
                        setScenes((p) =>
                          p.map((x, i) =>
                            i === idx ? { ...x, durationSec: Number(e.target.value) || 5 } : x
                          )
                        )
                      }
                      className="w-16 px-2 py-1 rounded border border-[#E1E5EA] text-center"
                    />
                    <span className="text-[#444746]">sec</span>
                    {canEdit && scenes.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setScenes((p) => p.filter((_, i) => i !== idx))}
                        className="p-1 text-[#B3261E] hover:bg-[#FCE8E6] rounded"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <textarea
                    rows={3}
                    readOnly={!canEdit}
                    value={sc.script}
                    onChange={(e) =>
                      setScenes((p) =>
                        p.map((x, i) => (i === idx ? { ...x, script: e.target.value } : x))
                      )
                    }
                    placeholder="Narration / voiceover script & shot cues..."
                    className="w-full px-3 py-2 rounded-lg bg-[#F8FAFD] border border-[#E1E5EA] resize-none focus:outline-none"
                  />
                </div>
              ))}
              {canEdit && (
                <button
                  type="button"
                  onClick={() =>
                    setScenes((p) => [
                      ...p,
                      {
                        id: `sc-${Date.now()}`,
                        title: `Scene ${p.length + 1}`,
                        script: "",
                        durationSec: 5,
                      },
                    ])
                  }
                  className="w-full py-2.5 rounded-xl bg-white border border-dashed border-[#007B83] text-[#007B83] text-xs font-medium inline-flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-4 h-4" /> Add scene
                </button>
              )}
            </div>
          ) : (
            <div className="max-w-2xl mx-auto bg-white rounded-2xl border border-[#E1E5EA] p-6 space-y-4 text-center">
              <p className="text-xs text-[#444746]">
                Record your screen or webcam directly in your browser and encrypt/upload the WebM clip to Telegram.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3">
                {!recording ? (
                  <>
                    <button
                      type="button"
                      onClick={() => startCapture("screen")}
                      className="px-4 py-2 rounded-full bg-[#007B83] hover:bg-[#006168] text-white text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <Monitor className="w-4 h-4" /> Record screen
                    </button>
                    <button
                      type="button"
                      onClick={() => startCapture("camera")}
                      className="px-4 py-2 rounded-full border border-[#C4C7C5] hover:bg-[#F0F4F9] text-[#1F1F1F] text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <Camera className="w-4 h-4" /> Record camera
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={stopCapture}
                    className="px-5 py-2 rounded-full bg-[#D93025] hover:bg-[#B3261E] text-white text-xs font-medium inline-flex items-center gap-1.5 animate-pulse"
                  >
                    <Square className="w-3.5 h-3.5 fill-white" /> Stop recording
                  </button>
                )}
              </div>

              {recordedUrl && (
                <div className="space-y-3 pt-2">
                  <video
                    src={recordedUrl}
                    controls
                    className="w-full max-h-72 rounded-xl bg-black"
                  />
                  <button
                    type="button"
                    disabled={uploadingClip}
                    onClick={uploadRecordedVideo}
                    className="px-5 py-2 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    {uploadingClip ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    {uploadingClip
                      ? "Encrypting & uploading to Telegram..."
                      : "Save WebM video to Telegram"}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
