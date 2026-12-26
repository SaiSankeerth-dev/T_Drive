import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  Circle,
  Download,
  Loader2,
  Minus,
  PenTool,
  RotateCcw,
  Save,
  ShieldCheck,
  Square,
  Trash2,
  Type,
  X,
} from "lucide-react";
import { createDocAPI, getDownloadUrl, saveDocAPI } from "../../api/tdrive";
import { TDriveFile } from "../../types/tdrive";

type DrawTool = "pen" | "line" | "rect" | "circle" | "text";

type DrawShape =
  | { id: string; kind: "pen"; points: Array<[number, number]>; stroke: string; width: number }
  | { id: string; kind: "line"; x1: number; y1: number; x2: number; y2: number; stroke: string; width: number }
  | { id: string; kind: "rect"; x: number; y: number; w: number; h: number; stroke: string; fill: string; width: number }
  | { id: string; kind: "circle"; cx: number; cy: number; r: number; stroke: string; fill: string; width: number }
  | { id: string; kind: "text"; x: number; y: number; text: string; stroke: string; size: number };

interface DrawingEditorModalProps {
  file?: TDriveFile | null;
  parentId: string;
  userRole?: "owner" | "editor" | "commenter" | "viewer";
  onClose: () => void;
  onSaved: (file: TDriveFile, isNew: boolean) => void;
}

export const DrawingEditorModal: React.FC<DrawingEditorModalProps> = ({
  file,
  parentId,
  userRole = "owner",
  onClose,
  onSaved,
}) => {
  const isNew = !file;
  const canEdit = isNew || ((userRole === "owner" || userRole === "editor") && !file?.metadata.locked);

  const [title, setTitle] = useState(
    file ? file.filename.replace(/\.tdraw$/i, "") : "Untitled drawing"
  );
  const [shapes, setShapes] = useState<DrawShape[]>([]);
  const [draft, setDraft] = useState<DrawShape | null>(null);
  const [tool, setTool] = useState<DrawTool>("pen");
  const [stroke, setStroke] = useState("#0B57D0");
  const [fill, setFill] = useState("#D3E3FD");
  const [strokeWidth, setStrokeWidth] = useState(3);
  const [loading, setLoading] = useState(Boolean(file));
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState("");
  const [pendingTextId, setPendingTextId] = useState<string | null>(null);
  const [pendingTextVal, setPendingTextVal] = useState("");
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const res = await fetch(getDownloadUrl(file._id), { credentials: "include" });
        if (!res.ok) throw new Error("Download failed");
        const parsed = JSON.parse(await res.text()) as { shapes?: DrawShape[] };
        if (!cancelled && Array.isArray(parsed.shapes)) setShapes(parsed.shapes);
      } catch {
        if (!cancelled) setError("Could not decrypt drawing from Telegram.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file]);

  const getCoords = (e: React.PointerEvent<SVGSVGElement>): [number, number] => {
    const svg = svgRef.current;
    if (!svg) return [0, 0];
    const rect = svg.getBoundingClientRect();
    return [
      Math.round(((e.clientX - rect.left) / rect.width) * 800),
      Math.round(((e.clientY - rect.top) / rect.height) * 500),
    ];
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!canEdit) return;
    const [x, y] = getCoords(e);
    const id = `sh-${Date.now()}`;
    if (tool === "text") {
      setShapes((p) => [
        ...p,
        { id, kind: "text", x, y, text: "Label", stroke, size: 18 },
      ]);
      setPendingTextId(id);
      setPendingTextVal("Label");
      return;
    }
    if (tool === "pen") setDraft({ id, kind: "pen", points: [[x, y]], stroke, width: strokeWidth });
    else if (tool === "line")
      setDraft({ id, kind: "line", x1: x, y1: y, x2: x, y2: y, stroke, width: strokeWidth });
    else if (tool === "rect")
      setDraft({ id, kind: "rect", x, y, w: 0, h: 0, stroke, fill, width: strokeWidth });
    else if (tool === "circle")
      setDraft({ id, kind: "circle", cx: x, cy: y, r: 0, stroke, fill, width: strokeWidth });
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draft) return;
    const [x, y] = getCoords(e);
    if (draft.kind === "pen") {
      setDraft({ ...draft, points: [...draft.points, [x, y]] });
    } else if (draft.kind === "line") {
      setDraft({ ...draft, x2: x, y2: y });
    } else if (draft.kind === "rect") {
      setDraft({ ...draft, w: x - draft.x, h: y - draft.y });
    } else if (draft.kind === "circle") {
      const r = Math.round(Math.hypot(x - draft.cx, y - draft.cy));
      setDraft({ ...draft, r });
    }
  };

  const handlePointerUp = () => {
    if (!draft) return;
    setShapes((p) => [...p, draft]);
    setDraft(null);
  };

  const handleSave = async () => {
    if (saving || loading || !canEdit) return;
    const cleanTitle = title.trim() || "Untitled drawing";
    try {
      setSaving(true);
      setError("");
      const payload = JSON.stringify({ shapes }, null, 2);
      const saved = file
        ? await saveDocAPI(file._id, payload, `${cleanTitle}.tdraw`)
        : await createDocAPI(cleanTitle, parentId || "/", payload, {
            extension: ".tdraw",
            mimeType: "application/vnd.tdrive-drawing",
          });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1800);
      onSaved(saved, isNew);
      if (isNew) onClose();
    } catch {
      setError("Failed to encrypt and save drawing to Telegram.");
    } finally {
      setSaving(false);
    }
  };

  const exportSvg = () => {
    if (!svgRef.current) return;
    const ser = new XMLSerializer().serializeToString(svgRef.current);
    const blob = new Blob([ser], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.trim() || "drawing"}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const renderShape = (s: DrawShape) => {
    if (s.kind === "pen") {
      const d = s.points.map((p, i) => `${i === 0 ? "M" : "L"}${p[0]} ${p[1]}`).join(" ");
      return (
        <path
          key={s.id}
          d={d}
          fill="none"
          stroke={s.stroke}
          strokeWidth={s.width}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    }
    if (s.kind === "line") {
      return (
        <line
          key={s.id}
          x1={s.x1}
          y1={s.y1}
          x2={s.x2}
          y2={s.y2}
          stroke={s.stroke}
          strokeWidth={s.width}
          strokeLinecap="round"
        />
      );
    }
    if (s.kind === "rect") {
      const rx = s.w < 0 ? s.x + s.w : s.x;
      const ry = s.h < 0 ? s.y + s.h : s.y;
      return (
        <rect
          key={s.id}
          x={rx}
          y={ry}
          width={Math.abs(s.w)}
          height={Math.abs(s.h)}
          rx={6}
          stroke={s.stroke}
          fill={s.fill}
          fillOpacity={0.35}
          strokeWidth={s.width}
        />
      );
    }
    if (s.kind === "circle") {
      return (
        <circle
          key={s.id}
          cx={s.cx}
          cy={s.cy}
          r={s.r}
          stroke={s.stroke}
          fill={s.fill}
          fillOpacity={0.35}
          strokeWidth={s.width}
        />
      );
    }
    return (
      <text key={s.id} x={s.x} y={s.y} fill={s.stroke} fontSize={s.size} fontWeight={600}>
        {s.text}
      </text>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-3 sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl w-full max-w-5xl h-[88vh] flex flex-col overflow-hidden shadow-2xl border border-[#E1E5EA]">
        <div className="px-4 py-3 border-b border-[#E1E5EA] flex items-center justify-between gap-3 bg-[#F8FAFD]">
          <div className="flex items-center gap-2.5 flex-1 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#FCE8E6] text-[#D93025] flex items-center justify-center shrink-0">
              <PenTool className="w-4 h-4" />
            </div>
            <input
              type="text"
              value={title}
              disabled={!canEdit}
              onChange={(e) => setTitle(e.target.value)}
              className="flex-1 min-w-0 bg-transparent text-base font-medium text-[#1F1F1F] px-2 py-1 rounded-lg border border-transparent hover:border-[#C4C7C5] focus:border-[#D93025] focus:bg-white focus:outline-none"
            />
            <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FCE8E6] text-[#B3261E] text-[11px] font-medium shrink-0">
              <ShieldCheck className="w-3.5 h-3.5" />
              T-Drive Drawings
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={exportSvg}
              className="px-3 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#EDF2FA] text-[#1F1F1F] text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> Export SVG
            </button>
            {canEdit && (
              <button
                type="button"
                disabled={saving || loading}
                onClick={handleSave}
                className="px-4 py-1.5 rounded-full bg-[#D93025] hover:bg-[#B3261E] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5"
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

        {/* Drawing Toolbar */}
        {canEdit && (
          <div className="px-4 py-2 border-b border-[#E1E5EA] flex items-center flex-wrap gap-2 bg-white text-xs">
            {(
              [
                ["pen", PenTool, "Pen"],
                ["line", Minus, "Line"],
                ["rect", Square, "Rectangle"],
                ["circle", Circle, "Circle"],
                ["text", Type, "Text"],
              ] as Array<[DrawTool, React.FC<{ className?: string }>, string]>
            ).map(([k, Icon, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTool(k)}
                className={`px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 font-medium ${
                  tool === k
                    ? "bg-[#D3E3FD] text-[#001D35]"
                    : "hover:bg-[#F0F4F9] text-[#444746]"
                }`}
              >
                <Icon className="w-3.5 h-3.5" /> {label}
              </button>
            ))}

            <div className="h-5 w-px bg-[#E1E5EA] mx-1" />
            <label className="inline-flex items-center gap-1 text-[#444746]">
              Stroke
              <input
                type="color"
                value={stroke}
                onChange={(e) => setStroke(e.target.value)}
                className="w-6 h-6 rounded border-0 bg-transparent cursor-pointer"
              />
            </label>
            <label className="inline-flex items-center gap-1 text-[#444746]">
              Fill
              <input
                type="color"
                value={fill}
                onChange={(e) => setFill(e.target.value)}
                className="w-6 h-6 rounded border-0 bg-transparent cursor-pointer"
              />
            </label>
            <select
              value={strokeWidth}
              onChange={(e) => setStrokeWidth(Number(e.target.value))}
              className="px-2 py-1 rounded border border-[#C4C7C5] bg-white"
            >
              <option value={2}>Thin (2px)</option>
              <option value={3}>Medium (3px)</option>
              <option value={6}>Bold (6px)</option>
            </select>

            <div className="ml-auto flex items-center gap-1.5">
              <button
                type="button"
                disabled={shapes.length === 0}
                onClick={() => setShapes((p) => p.slice(0, -1))}
                className="px-2.5 py-1.5 rounded-lg hover:bg-[#F0F4F9] disabled:opacity-40 text-[#444746] inline-flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Undo
              </button>
              <button
                type="button"
                disabled={shapes.length === 0}
                onClick={() => setShapes([])}
                className="px-2.5 py-1.5 rounded-lg hover:bg-[#FCE8E6] disabled:opacity-40 text-[#B3261E] inline-flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" /> Clear
              </button>
            </div>
          </div>
        )}

        {pendingTextId && (
          <div className="px-4 py-2 border-b border-[#E1E5EA] bg-[#EDF2FA] flex items-center gap-2 text-xs">
            <span className="font-medium text-[#001D35]">Label text:</span>
            <input
              autoFocus
              value={pendingTextVal}
              onChange={(e) => {
                const val = e.target.value;
                setPendingTextVal(val);
                setShapes((prev) =>
                  prev.map((s) =>
                    s.id === pendingTextId && s.kind === "text"
                      ? { ...s, text: val || " " }
                      : s
                  )
                );
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === "Escape") setPendingTextId(null);
              }}
              className="flex-1 max-w-xs px-2.5 py-1 rounded-lg border border-[#C4C7C5] bg-white text-xs"
            />
            <button
              type="button"
              onClick={() => setPendingTextId(null)}
              className="px-3 py-1 rounded-full bg-[#0B57D0] text-white font-medium"
            >
              Done
            </button>
          </div>
        )}

        {error && (
          <div className="px-4 py-2 bg-[#FCE8E6] text-[#B3261E] text-xs">{error}</div>
        )}

        <div className="flex-1 overflow-auto bg-[#F0F4F9] p-4 flex items-center justify-center">
          {loading ? (
            <div className="flex items-center gap-2 text-xs text-[#444746]">
              <Loader2 className="w-4 h-4 animate-spin text-[#D93025]" />
              Decrypting drawing from Telegram...
            </div>
          ) : (
            <svg
              ref={svgRef}
              viewBox="0 0 800 500"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              className="w-full max-w-[880px] aspect-[8/5] bg-white rounded-xl border border-[#C4C7C5] shadow-md touch-none cursor-crosshair"
            >
              <defs>
                <pattern id="tdrive-grid" width="20" height="20" patternUnits="userSpaceOnUse">
                  <path d="M 20 0 L 0 0 0 20" fill="none" stroke="#F0F4F9" strokeWidth="1" />
                </pattern>
              </defs>
              <rect width="800" height="500" fill="url(#tdrive-grid)" />
              {shapes.map(renderShape)}
              {draft && renderShape(draft)}
            </svg>
          )}
        </div>
      </div>
    </div>
  );
};
