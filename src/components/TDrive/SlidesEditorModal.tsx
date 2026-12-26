import React, { useEffect, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Loader2,
  Play,
  Plus,
  Presentation,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { createDocAPI, getDownloadUrl, saveDocAPI, sendLiveDocPatchAPI } from "../../api/tdrive";
import { TDriveFile } from "../../types/tdrive";
import { exportSlidesToPptxBlob, importPptxFile } from "./officeInterop";

interface SlideItem {
  id: string;
  title: string;
  body: string;
  notes: string;
  accent: string;
}

interface SlidesEditorModalProps {
  file?: TDriveFile | null;
  parentId: string;
  userRole?: "owner" | "editor" | "commenter" | "viewer";
  onClose: () => void;
  onSaved: (file: TDriveFile, isNew: boolean) => void;
}

const ACCENTS = ["#0B57D0", "#188038", "#D93025", "#7627BB", "#1F1F1F"];

const makeSlide = (idx: number): SlideItem => ({
  id: `s-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
  title: idx === 1 ? "Presentation Title" : `Slide ${idx}`,
  body: idx === 1 ? "Subtitle or key takeaway" : "• Point one\n• Point two\n• Point three",
  notes: "",
  accent: ACCENTS[(idx - 1) % ACCENTS.length],
});

export const SlidesEditorModal: React.FC<SlidesEditorModalProps> = ({
  file,
  parentId,
  userRole = "owner",
  onClose,
  onSaved,
}) => {
  const isNew = !file;
  const canEdit = isNew || ((userRole === "owner" || userRole === "editor") && !file?.metadata.locked);

  const [title, setTitle] = useState(
    file ? file.filename.replace(/\.tslide$/i, "") : "Untitled presentation"
  );
  const [slides, setSlides] = useState<SlideItem[]>(() => [makeSlide(1)]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [presenting, setPresenting] = useState(false);
  const [loading, setLoading] = useState(Boolean(file));
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState("");
  const [liveCollaborator, setLiveCollaborator] = useState<string | null>(null);
  const pptxInputRef = React.useRef<HTMLInputElement | null>(null);
  const liveTimerRef = React.useRef<number | null>(null);

  useEffect(() => {
    if (!file) return;
    const es = new EventSource(`/file-service/doc/${file._id}/live`, { withCredentials: true });
    es.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data) as { type?: string; content?: string; sender?: string; savedBy?: string };
        if (msg.type === "patch" && msg.content) {
          const parsed = JSON.parse(msg.content) as { slides?: SlideItem[] };
          if (Array.isArray(parsed.slides) && parsed.slides.length) {
            setSlides(parsed.slides);
            setLiveCollaborator(msg.sender || "Collaborator");
          }
        } else if (msg.type === "saved" && msg.savedBy) {
          setLiveCollaborator(msg.savedBy);
        }
      } catch {
        // ignore malformed live event
      }
    };
    return () => {
      es.close();
      if (liveTimerRef.current) window.clearTimeout(liveTimerRef.current);
    };
  }, [file]);

  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const res = await fetch(getDownloadUrl(file._id), { credentials: "include" });
        if (!res.ok) throw new Error("Download failed");
        const parsed = JSON.parse(await res.text()) as { slides?: SlideItem[] };
        if (!cancelled && Array.isArray(parsed.slides) && parsed.slides.length > 0) {
          setSlides(parsed.slides);
        }
      } catch {
        if (!cancelled) setError("Could not decrypt slide deck from Telegram.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file]);

  useEffect(() => {
    if (!presenting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPresenting(false);
      if (e.key === "ArrowRight" || e.key === " ") {
        e.preventDefault();
        setActiveIdx((i) => Math.min(slides.length - 1, i + 1));
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [presenting, slides.length]);

  const activeSlide = slides[activeIdx] || slides[0];

  const updateActiveSlide = (patch: Partial<SlideItem>) => {
    if (!canEdit) return;
    setSlides((prev) => {
      const next = prev.map((s, idx) => (idx === activeIdx ? { ...s, ...patch } : s));
      if (file) {
        if (liveTimerRef.current) window.clearTimeout(liveTimerRef.current);
        liveTimerRef.current = window.setTimeout(() => {
          void sendLiveDocPatchAPI(file._id, JSON.stringify({ slides: next })).catch(() => {});
        }, 450);
      }
      return next;
    });
  };

  const handleSave = async () => {
    if (saving || loading || !canEdit) return;
    const cleanTitle = title.trim() || "Untitled presentation";
    try {
      setSaving(true);
      setError("");
      const payload = JSON.stringify({ slides }, null, 2);
      const saved = file
        ? await saveDocAPI(file._id, payload, `${cleanTitle}.tslide`)
        : await createDocAPI(cleanTitle, parentId || "/", payload, {
            extension: ".tslide",
            mimeType: "application/vnd.tdrive-slide",
          });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1800);
      onSaved(saved, isNew);
      if (isNew) onClose();
    } catch {
      setError("Failed to encrypt and save slides to Telegram.");
    } finally {
      setSaving(false);
    }
  };

  if (presenting && activeSlide) {
    return (
      <div className="fixed inset-0 z-[60] bg-[#111317] text-white flex flex-col justify-between p-6 sm:p-12">
        <div className="flex items-center justify-between text-xs text-white/70">
          <span>
            {title} • Slide {activeIdx + 1} / {slides.length}
          </span>
          <button
            type="button"
            onClick={() => setPresenting(false)}
            className="px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white"
          >
            Exit (Esc)
          </button>
        </div>

        <div
          className="max-w-4xl w-full mx-auto rounded-3xl p-10 sm:p-14 bg-white text-[#1F1F1F] shadow-2xl border-t-[10px]"
          style={{ borderTopColor: activeSlide.accent }}
        >
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight">
            {activeSlide.title}
          </h1>
          <div className="mt-6 text-lg sm:text-xl leading-relaxed whitespace-pre-wrap text-[#444746]">
            {activeSlide.body}
          </div>
        </div>

        <div className="flex items-center justify-center gap-4">
          <button
            type="button"
            disabled={activeIdx === 0}
            onClick={() => setActiveIdx((i) => Math.max(0, i - 1))}
            className="p-2.5 rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <span className="text-xs text-white/70">Use Arrow keys to navigate</span>
          <button
            type="button"
            disabled={activeIdx >= slides.length - 1}
            onClick={() => setActiveIdx((i) => Math.min(slides.length - 1, i + 1))}
            className="p-2.5 rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-3 sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl w-full max-w-6xl h-[88vh] flex flex-col overflow-hidden shadow-2xl border border-[#E1E5EA]">
        <div className="px-4 py-3 border-b border-[#E1E5EA] flex items-center justify-between gap-3 bg-[#F8FAFD]">
          <div className="flex items-center gap-2.5 flex-1 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#FEF7E0] text-[#F29900] flex items-center justify-center shrink-0">
              <Presentation className="w-4 h-4" />
            </div>
            <input
              type="text"
              value={title}
              disabled={!canEdit}
              onChange={(e) => setTitle(e.target.value)}
              className="flex-1 min-w-0 bg-transparent text-base font-medium text-[#1F1F1F] px-2 py-1 rounded-lg border border-transparent hover:border-[#C4C7C5] focus:border-[#F29900] focus:bg-white focus:outline-none"
            />
            <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FEF7E0] text-[#B06000] text-[11px] font-medium shrink-0">
              <ShieldCheck className="w-3.5 h-3.5" />
              T-Drive Slides
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {liveCollaborator && (
              <span className="hidden md:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#E6F4EA] text-[#137333] text-[10px] font-medium">
                Live: {liveCollaborator}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                const blob = exportSlidesToPptxBlob(slides);
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `${(title || "presentation").replace(/[^\w.-]+/g, "_")}.pptx`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
              className="px-2.5 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#EDF2FA] text-[#1F1F1F] text-xs font-medium inline-flex items-center gap-1"
              title="Export PowerPoint (.pptx)"
            >
              <Download className="w-3.5 h-3.5" /> .pptx
            </button>
            {canEdit && (
              <>
                <input
                  ref={pptxInputRef}
                  type="file"
                  accept=".pptx"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (!f) return;
                    try {
                      const imported = await importPptxFile(f);
                      const mapped: SlideItem[] = imported.map((s, idx) => ({
                        id: `pptx-${Date.now()}-${idx}`,
                        title: s.title,
                        body: s.body,
                        notes: s.notes || "",
                        accent: ACCENTS[idx % ACCENTS.length],
                      }));
                      setSlides(mapped);
                      setActiveIdx(0);
                      if (file) {
                        void sendLiveDocPatchAPI(file._id, JSON.stringify({ slides: mapped })).catch(() => {});
                      }
                    } catch {
                      setError("Could not import .pptx file.");
                    }
                  }}
                />
                <button
                  type="button"
                  onClick={() => pptxInputRef.current?.click()}
                  className="px-2.5 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#EDF2FA] text-[#1F1F1F] text-xs font-medium inline-flex items-center gap-1"
                  title="Import PowerPoint (.pptx)"
                >
                  <Upload className="w-3.5 h-3.5" /> Import .pptx
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setPresenting(true)}
              className="px-3 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#EDF2FA] text-[#1F1F1F] text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Play className="w-3.5 h-3.5" /> Present
            </button>
            {canEdit && (
              <button
                type="button"
                disabled={saving || loading}
                onClick={handleSave}
                className="px-4 py-1.5 rounded-full bg-[#F29900] hover:bg-[#D98200] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5"
              >
                {saving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : savedNotice ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                {saving ? "Saving..." : savedNotice ? "Saved" : "Save to Telegram"}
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

        {error && (
          <div className="px-4 py-2 bg-[#FCE8E6] text-[#B3261E] text-xs">{error}</div>
        )}

        <div className="flex-1 flex min-h-0 overflow-hidden bg-[#F0F4F9]">
          {/* Filmstrip */}
          <aside className="w-56 border-r border-[#E1E5EA] bg-[#F8FAFD] p-3 flex flex-col gap-2 overflow-y-auto shrink-0">
            {canEdit && (
              <button
                type="button"
                onClick={() => {
                  const next = makeSlide(slides.length + 1);
                  setSlides((p) => [...p, next]);
                  setActiveIdx(slides.length);
                }}
                className="w-full py-2 rounded-xl bg-[#D3E3FD] hover:bg-[#C2E7FF] text-[#001D35] text-xs font-medium inline-flex items-center justify-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" /> New slide
              </button>
            )}
            {slides.map((s, idx) => (
              <div
                key={s.id}
                onClick={() => setActiveIdx(idx)}
                className={`p-2.5 rounded-xl border cursor-pointer bg-white transition space-y-1 ${
                  idx === activeIdx
                    ? "border-[#0B57D0] ring-2 ring-[#D3E3FD]"
                    : "border-[#E1E5EA] hover:border-[#C4C7C5]"
                }`}
              >
                <div className="flex items-center justify-between text-[10px] text-[#444746]">
                  <span className="font-semibold">Slide {idx + 1}</span>
                  {canEdit && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        title="Duplicate slide"
                        onClick={(e) => {
                          e.stopPropagation();
                          const copy = { ...s, id: `s-${Date.now()}` };
                          setSlides((p) => [
                            ...p.slice(0, idx + 1),
                            copy,
                            ...p.slice(idx + 1),
                          ]);
                          setActiveIdx(idx + 1);
                        }}
                        className="p-0.5 hover:text-[#0B57D0]"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                      {slides.length > 1 && (
                        <button
                          type="button"
                          title="Delete slide"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSlides((p) => p.filter((_, i) => i !== idx));
                            setActiveIdx((cur) => Math.max(0, Math.min(cur, slides.length - 2)));
                          }}
                          className="p-0.5 hover:text-[#B3261E]"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <div
                  className="text-xs font-medium text-[#1F1F1F] truncate border-l-4 pl-1.5"
                  style={{ borderLeftColor: s.accent }}
                >
                  {s.title || "Untitled slide"}
                </div>
              </div>
            ))}
          </aside>

          {/* Main Slide Canvas + Speaker Notes */}
          <div className="flex-1 flex flex-col p-5 sm:p-8 overflow-y-auto gap-4">
            {loading ? (
              <div className="flex items-center justify-center py-20 text-xs text-[#444746] gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-[#F29900]" />
                Decrypting slide deck from Telegram...
              </div>
            ) : (
              <>
                <div
                  className="max-w-3xl w-full mx-auto bg-white rounded-2xl border border-[#E1E5EA] shadow-sm p-6 sm:p-10 border-t-[8px] space-y-4"
                  style={{ borderTopColor: activeSlide.accent }}
                >
                  {canEdit && (
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-[#444746] mr-1">Theme color:</span>
                      {ACCENTS.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => updateActiveSlide({ accent: hex })}
                          className={`w-5 h-5 rounded-full border-2 ${
                            activeSlide.accent === hex ? "border-[#1F1F1F]" : "border-transparent"
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  )}
                  <input
                    type="text"
                    readOnly={!canEdit}
                    value={activeSlide.title}
                    onChange={(e) => updateActiveSlide({ title: e.target.value })}
                    placeholder="Slide title"
                    className="w-full text-2xl sm:text-3xl font-semibold text-[#1F1F1F] focus:outline-none border-b border-transparent focus:border-[#E1E5EA] pb-2"
                  />
                  <textarea
                    rows={8}
                    readOnly={!canEdit}
                    value={activeSlide.body}
                    onChange={(e) => updateActiveSlide({ body: e.target.value })}
                    placeholder="Click to add slide content..."
                    className="w-full text-base text-[#444746] leading-relaxed resize-none focus:outline-none"
                  />
                </div>

                <div className="max-w-3xl w-full mx-auto bg-white rounded-xl border border-[#E1E5EA] p-4 space-y-1.5">
                  <label className="text-[11px] font-semibold text-[#444746] uppercase tracking-wider">
                    Speaker notes
                  </label>
                  <textarea
                    rows={3}
                    readOnly={!canEdit}
                    value={activeSlide.notes}
                    onChange={(e) => updateActiveSlide({ notes: e.target.value })}
                    placeholder="Private speaker notes for this slide..."
                    className="w-full text-xs text-[#1F1F1F] resize-none focus:outline-none"
                  />
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
