import React, { useEffect, useMemo, useState } from "react";
import {
  Check,
  Download,
  Loader2,
  Plus,
  Radio,
  Save,
  ShieldCheck,
  Table2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  createDocAPI,
  getDownloadUrl,
  getLiveDocUrl,
  saveDocAPI,
  sendLiveDocPatchAPI,
} from "../../api/tdrive";
import { TDriveFile } from "../../types/tdrive";
import { exportXlsxBlob, importXlsxFile } from "./officeInterop";

interface SheetEditorModalProps {
  file?: TDriveFile | null;
  parentId: string;
  userRole?: "owner" | "editor" | "commenter" | "viewer";
  onClose: () => void;
  onSaved: (file: TDriveFile, isNew: boolean) => void;
}

interface SheetPayload {
  cols: number;
  rows: number;
  cells: Record<string, string>;
}

const colLabel = (idx: number): string => {
  let n = idx;
  let out = "";
  while (n >= 0) {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
};

const parseCellRef = (refStr: string): [number, number] | null => {
  const m = /^([A-Z]+)(\d+)$/i.exec(refStr.trim());
  if (!m) return null;
  const letters = m[1].toUpperCase();
  const row = parseInt(m[2], 10) - 1;
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  col -= 1;
  if (col < 0 || row < 0) return null;
  return [col, row];
};

const expandRange = (a: string, b: string): string[] => {
  const p1 = parseCellRef(a);
  const p2 = parseCellRef(b);
  if (!p1 || !p2) return [];
  const c1 = Math.min(p1[0], p2[0]);
  const c2 = Math.max(p1[0], p2[0]);
  const r1 = Math.min(p1[1], p2[1]);
  const r2 = Math.max(p1[1], p2[1]);
  const refs: string[] = [];
  for (let r = r1; r <= r2 && refs.length < 500; r++) {
    for (let c = c1; c <= c2 && refs.length < 500; c++) {
      refs.push(`${colLabel(c)}${r + 1}`);
    }
  }
  return refs;
};

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseCsvToSheet(csv: string): SheetPayload {
  const lines = csv.replace(/\r\n/g, "\n").split("\n");
  const cells: Record<string, string> = {};
  let maxCols = 8;
  const rows = Math.max(20, lines.length + 5);
  lines.forEach((line, r) => {
    const parts = parseCsvLine(line);
    if (parts.length > maxCols) maxCols = Math.min(26, parts.length);
    parts.forEach((val, c) => {
      if (val) cells[`${colLabel(c)}${r + 1}`] = val;
    });
  });
  return { cols: maxCols, rows, cells };
}

function sheetToCsv(sheet: SheetPayload): string {
  const outRows: string[] = [];
  for (let r = 0; r < sheet.rows; r++) {
    const rowVals: string[] = [];
    let nonEmpty = false;
    for (let c = 0; c < sheet.cols; c++) {
      const val = sheet.cells[`${colLabel(c)}${r + 1}`] || "";
      if (val) nonEmpty = true;
      rowVals.push(val.includes(",") ? `"${val.replace(/"/g, '""')}"` : val);
    }
    if (nonEmpty) outRows.push(rowVals.join(","));
  }
  return outRows.join("\n");
}

export const SheetEditorModal: React.FC<SheetEditorModalProps> = ({
  file,
  parentId,
  userRole = "owner",
  onClose,
  onSaved,
}) => {
  const isNew = !file;
  const isCsv = Boolean(file?.filename.toLowerCase().endsWith(".csv"));
  const canEdit = isNew || ((userRole === "owner" || userRole === "editor") && !file?.metadata.locked);

  const [title, setTitle] = useState(
    file ? file.filename.replace(/\.(tsheet|csv)$/i, "") : "Untitled spreadsheet"
  );
  const [sheet, setSheet] = useState<SheetPayload>({ cols: 10, rows: 25, cells: {} });
  const [activeCell, setActiveCell] = useState("A1");
  const [loading, setLoading] = useState(Boolean(file));
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState("");
  const [livePeer, setLivePeer] = useState("");
  const clientIdRef = React.useRef(
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  const liveTimerRef = React.useRef<number | null>(null);

  useEffect(() => {
    if (!file) return;
    const es = new EventSource(getLiveDocUrl(file._id), { withCredentials: true });
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as {
          type?: string;
          clientId?: string;
          byEmail?: string;
          content?: string;
        };
        if (msg.clientId && msg.clientId === clientIdRef.current) return;
        if (msg.type === "patch" && typeof msg.content === "string") {
          try {
            const parsed = JSON.parse(msg.content) as Partial<SheetPayload>;
            if (parsed.cells) {
              setSheet((prev) => ({
                cols: parsed.cols || prev.cols,
                rows: parsed.rows || prev.rows,
                cells: parsed.cells!,
              }));
              setLivePeer(msg.byEmail || "Collaborator");
            }
          } catch {
            // ignore non-JSON patch
          }
        }
      } catch {
        // ignore parse errors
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
        const raw = await res.text();
        if (cancelled) return;
        if (isCsv) {
          setSheet(parseCsvToSheet(raw));
        } else {
          const parsed = JSON.parse(raw) as Partial<SheetPayload>;
          setSheet({
            cols: Math.max(8, parsed.cols || 10),
            rows: Math.max(20, parsed.rows || 25),
            cells: parsed.cells || {},
          });
        }
      } catch {
        if (!cancelled) setError("Could not decrypt spreadsheet from Telegram.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file, isCsv]);

  const evaluatedMap = useMemo(() => {
    const cache = new Map<string, string>();
    const evalCell = (ref: string, seen: Set<string>): string => {
      if (cache.has(ref)) return cache.get(ref)!;
      const raw = sheet.cells[ref] ?? "";
      if (!raw.startsWith("=")) {
        cache.set(ref, raw);
        return raw;
      }
      if (seen.has(ref)) return "#CYCLE!";
      seen.add(ref);
      const expr = raw.slice(1).trim();
      try {
        const fnMatch = /^(SUM|AVG|AVERAGE|MIN|MAX|COUNT)\(([^)]+)\)$/i.exec(expr);
        if (fnMatch) {
          const fn = fnMatch[1].toUpperCase();
          const arg = fnMatch[2];
          const refs = arg.includes(":")
            ? expandRange(arg.split(":")[0], arg.split(":")[1])
            : arg.split(",").map((s) => s.trim().toUpperCase());
          const nums = refs
            .map((r) => Number(evalCell(r, new Set(seen))))
            .filter((n) => !Number.isNaN(n) && Number.isFinite(n));
          let val = 0;
          if (fn === "SUM") val = nums.reduce((a, b) => a + b, 0);
          else if (fn === "AVG" || fn === "AVERAGE")
            val = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
          else if (fn === "MIN") val = nums.length ? Math.min(...nums) : 0;
          else if (fn === "MAX") val = nums.length ? Math.max(...nums) : 0;
          else if (fn === "COUNT") val = nums.length;
          const out = Number.isInteger(val) ? String(val) : val.toFixed(2);
          cache.set(ref, out);
          return out;
        }
        // Safe recursive-descent arithmetic parser (avoids Function()/eval so CSP stays strict without 'unsafe-eval')
        const replaced = expr.replace(/\b([A-Z]+\d+)\b/gi, (m) => {
          const v = Number(evalCell(m.toUpperCase(), new Set(seen)));
          return Number.isNaN(v) ? "0" : String(v);
        });
        if (!/^[0-9+\-*/().\s]+$/.test(replaced)) return "#ERR";
        let pos = 0;
        const skipWs = () => {
          while (pos < replaced.length && /\s/.test(replaced[pos])) pos += 1;
        };
        const parseExpr = (depth: number): number => {
          if (depth > 48) throw new Error("Expression too deep");
          let left = parseTerm(depth + 1);
          for (;;) {
            skipWs();
            const ch = replaced[pos];
            if (ch === "+" || ch === "-") {
              pos += 1;
              const right = parseTerm(depth + 1);
              left = ch === "+" ? left + right : left - right;
            } else {
              break;
            }
          }
          return left;
        };
        const parseTerm = (depth: number): number => {
          let left = parseUnary(depth + 1);
          for (;;) {
            skipWs();
            const ch = replaced[pos];
            if (ch === "*" || ch === "/") {
              pos += 1;
              const right = parseUnary(depth + 1);
              if (ch === "/" && right === 0) return Number.NaN;
              left = ch === "*" ? left * right : left / right;
            } else {
              break;
            }
          }
          return left;
        };
        const parseUnary = (depth: number): number => {
          if (depth > 48) throw new Error("Expression too deep");
          skipWs();
          if (replaced[pos] === "+") {
            pos += 1;
            return parseUnary(depth + 1);
          }
          if (replaced[pos] === "-") {
            pos += 1;
            return -parseUnary(depth + 1);
          }
          if (replaced[pos] === "(") {
            pos += 1;
            const inner = parseExpr(depth + 1);
            skipWs();
            if (replaced[pos] !== ")") throw new Error("Unclosed paren");
            pos += 1;
            return inner;
          }
          const start = pos;
          while (pos < replaced.length && /[0-9.]/.test(replaced[pos])) pos += 1;
          if (pos === start) throw new Error("Expected number");
          const n = Number(replaced.slice(start, pos));
          if (!Number.isFinite(n)) throw new Error("Invalid number");
          return n;
        };
        const result = parseExpr(0);
        skipWs();
        if (pos !== replaced.length) return "#ERR";
        const out =
          typeof result === "number" && Number.isFinite(result)
            ? Number.isInteger(result)
              ? String(result)
              : result.toFixed(2)
            : "#ERR";
        cache.set(ref, out);
        return out;
      } catch {
        return "#ERR";
      }
    };
    for (const key of Object.keys(sheet.cells)) {
      evalCell(key, new Set());
    }
    return cache;
  }, [sheet.cells]);

  const handleCellChange = (ref: string, val: string) => {
    if (!canEdit) return;
    setSheet((prev) => {
      const nextCells = { ...prev.cells };
      if (val === "") delete nextCells[ref];
      else nextCells[ref] = val;
      const nextSheet = { ...prev, cells: nextCells };
      if (file) {
        if (liveTimerRef.current) window.clearTimeout(liveTimerRef.current);
        liveTimerRef.current = window.setTimeout(() => {
          void sendLiveDocPatchAPI(file._id, {
            content: JSON.stringify(nextSheet),
            clientId: clientIdRef.current,
          }).catch(() => {});
        }, 250);
      }
      return nextSheet;
    });
  };

  const handleSave = async () => {
    if (saving || loading || !canEdit) return;
    const cleanTitle = title.trim() || "Untitled spreadsheet";
    try {
      setSaving(true);
      setError("");
      const serialized = isCsv ? sheetToCsv(sheet) : JSON.stringify(sheet, null, 2);
      const saved = file
        ? await saveDocAPI(
            file._id,
            serialized,
            isCsv ? `${cleanTitle}.csv` : `${cleanTitle}.tsheet`
          )
        : await createDocAPI(cleanTitle, parentId || "/", serialized, {
            extension: ".tsheet",
            mimeType: "application/vnd.tdrive-sheet",
          });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1800);
      onSaved(saved, isNew);
      if (isNew) onClose();
    } catch {
      setError("Failed to encrypt and save spreadsheet to Telegram.");
    } finally {
      setSaving(false);
    }
  };

  const exportCsv = () => {
    const csv = sheetToCsv(sheet);
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.trim() || "sheet"}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-3 sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl w-full max-w-6xl h-[88vh] flex flex-col overflow-hidden shadow-2xl border border-[#E1E5EA]">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[#E1E5EA] flex items-center justify-between gap-3 bg-[#F8FAFD]">
          <div className="flex items-center gap-2.5 flex-1 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#E6F4EA] text-[#188038] flex items-center justify-center shrink-0">
              <Table2 className="w-4 h-4" />
            </div>
            <input
              type="text"
              value={title}
              disabled={!canEdit}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Spreadsheet title"
              className="flex-1 min-w-0 bg-transparent text-base font-medium text-[#1F1F1F] px-2 py-1 rounded-lg border border-transparent hover:border-[#C4C7C5] focus:border-[#188038] focus:bg-white focus:outline-none"
            />
            <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#E6F4EA] text-[#137333] text-[11px] font-medium shrink-0">
              <ShieldCheck className="w-3.5 h-3.5" />
              T-Drive Sheets
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {livePeer && (
              <span className="hidden md:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#E6F4EA] text-[#137333] text-[11px] font-medium">
                <Radio className="w-3 h-3 animate-pulse" />
                Live: {livePeer}
              </span>
            )}
            <button
              type="button"
              onClick={exportCsv}
              className="px-3 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#EDF2FA] text-[#1F1F1F] text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> CSV
            </button>
            <button
              type="button"
              onClick={() => {
                const blob = exportXlsxBlob(sheet.cells, sheet.cols, sheet.rows);
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `${(title.trim() || "spreadsheet").replace(/\.xlsx$/i, "")}.xlsx`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 60_000);
              }}
              className="px-3 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#EDF2FA] text-[#1F1F1F] text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> .xlsx
            </button>
            {canEdit && (
              <label className="px-3 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#EDF2FA] text-[#1F1F1F] text-xs font-medium inline-flex items-center gap-1 cursor-pointer">
                <Upload className="w-3.5 h-3.5" /> Import .xlsx
                <input
                  type="file"
                  accept=".xlsx"
                  className="hidden"
                  onChange={async (e) => {
                    const picked = e.target.files?.[0];
                    e.target.value = "";
                    if (!picked) return;
                    try {
                      const imported = await importXlsxFile(picked);
                      setSheet(imported);
                      if (!title.trim() || title === "Untitled spreadsheet") {
                        setTitle(picked.name.replace(/\.xlsx$/i, ""));
                      }
                    } catch {
                      setError("Could not parse .xlsx spreadsheet.");
                    }
                  }}
                />
              </label>
            )}
            {canEdit && (
              <button
                type="button"
                disabled={saving || loading}
                onClick={handleSave}
                className="px-4 py-1.5 rounded-full bg-[#188038] hover:bg-[#137333] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5"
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

        {/* Formula bar */}
        <div className="px-4 py-2 border-b border-[#E1E5EA] flex items-center gap-2 bg-white text-xs">
          <span className="px-2 py-1 rounded bg-[#F0F4F9] font-mono font-semibold text-[#1F1F1F] w-14 text-center">
            {activeCell}
          </span>
          <span className="font-mono font-semibold text-[#444746]">fx</span>
          <input
            type="text"
            readOnly={!canEdit}
            value={sheet.cells[activeCell] ?? ""}
            onChange={(e) => handleCellChange(activeCell, e.target.value)}
            placeholder="Value or formula (e.g. =SUM(A1:A5), =AVG(B1:B4), =A1+B1)"
            className="flex-1 px-2.5 py-1 rounded border border-[#E1E5EA] focus:border-[#188038] focus:outline-none font-mono"
          />
          {canEdit && (
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() =>
                  setSheet((p) => ({ ...p, rows: Math.min(200, p.rows + 5) }))
                }
                className="px-2 py-1 rounded hover:bg-[#F0F4F9] text-[#444746] inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> 5 rows
              </button>
              <button
                type="button"
                onClick={() =>
                  setSheet((p) => ({ ...p, cols: Math.min(26, p.cols + 2) }))
                }
                className="px-2 py-1 rounded hover:bg-[#F0F4F9] text-[#444746] inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> 2 cols
              </button>
              <button
                type="button"
                onClick={() => handleCellChange(activeCell, "")}
                title="Clear active cell"
                className="p-1.5 rounded hover:bg-[#FCE8E6] text-[#B3261E]"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {error && (
          <div className="px-4 py-2 bg-[#FCE8E6] text-[#B3261E] text-xs">{error}</div>
        )}

        {/* Grid */}
        <div className="flex-1 overflow-auto bg-[#F8FAFD]">
          {loading ? (
            <div className="flex items-center justify-center py-20 text-xs text-[#444746] gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-[#188038]" />
              Decrypting spreadsheet from Telegram...
            </div>
          ) : (
            <table className="border-collapse text-xs bg-white">
              <thead className="sticky top-0 z-10 bg-[#F0F4F9]">
                <tr>
                  <th className="w-10 min-w-[40px] border border-[#E1E5EA] py-1.5 text-[#444746]" />
                  {Array.from({ length: sheet.cols }, (_, c) => (
                    <th
                      key={c}
                      className="min-w-[110px] border border-[#E1E5EA] py-1.5 font-medium text-[#444746]"
                    >
                      {colLabel(c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: sheet.rows }, (_, r) => (
                  <tr key={r}>
                    <td className="border border-[#E1E5EA] bg-[#F8FAFD] text-center text-[#444746] font-mono">
                      {r + 1}
                    </td>
                    {Array.from({ length: sheet.cols }, (_, c) => {
                      const ref = `${colLabel(c)}${r + 1}`;
                      const isSel = activeCell === ref;
                      const raw = sheet.cells[ref] ?? "";
                      const shown = isSel ? raw : evaluatedMap.get(ref) ?? raw;
                      return (
                        <td
                          key={ref}
                          className={`border border-[#E1E5EA] p-0 ${
                            isSel ? "ring-2 ring-[#188038] ring-inset z-10" : ""
                          }`}
                        >
                          <input
                            type="text"
                            readOnly={!canEdit}
                            value={shown}
                            onFocus={() => setActiveCell(ref)}
                            onChange={(e) => handleCellChange(ref, e.target.value)}
                            className="w-full px-2 py-1.5 bg-transparent focus:outline-none text-[#1F1F1F]"
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
