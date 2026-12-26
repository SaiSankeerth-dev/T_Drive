import React, { useEffect, useState } from "react";
import {
  Check,
  ClipboardList,
  Loader2,
  Plus,
  Save,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import {
  createDocAPI,
  deleteFormResponseAPI,
  getDownloadUrl,
  listFormResponsesAPI,
  saveDocAPI,
  submitFormResponseAPI,
} from "../../api/tdrive";
import { FormResponseItem, TDriveFile } from "../../types/tdrive";
import { formatDateTime } from "./utils";

type QuestionKind = "short" | "paragraph" | "choice" | "checkbox" | "scale";

interface FormQuestion {
  id: string;
  label: string;
  kind: QuestionKind;
  required: boolean;
  options: string[];
}

interface FormSchema {
  description: string;
  questions: FormQuestion[];
}

interface FormEditorModalProps {
  file?: TDriveFile | null;
  parentId: string;
  userRole?: "owner" | "editor" | "commenter" | "viewer";
  onClose: () => void;
  onSaved: (file: TDriveFile, isNew: boolean) => void;
}

const makeQuestion = (idx: number): FormQuestion => ({
  id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
  label: `Question ${idx}`,
  kind: "short",
  required: false,
  options: ["Option 1", "Option 2"],
});

export const FormEditorModal: React.FC<FormEditorModalProps> = ({
  file,
  parentId,
  userRole = "owner",
  onClose,
  onSaved,
}) => {
  const isNew = !file;
  const canEdit = isNew || ((userRole === "owner" || userRole === "editor") && !file?.metadata.locked);

  const [title, setTitle] = useState(
    file ? file.filename.replace(/\.tform$/i, "") : "Untitled form"
  );
  const [schema, setSchema] = useState<FormSchema>({
    description: "",
    questions: [makeQuestion(1)],
  });
  const [tab, setTab] = useState<"build" | "fill" | "responses">(
    canEdit ? "build" : "fill"
  );
  const [answers, setAnswers] = useState<Record<string, string | string[] | number>>({});
  const [responses, setResponses] = useState<FormResponseItem[]>([]);
  const [loading, setLoading] = useState(Boolean(file));
  const [loadingResp, setLoadingResp] = useState(false);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitNotice, setSubmitNotice] = useState("");
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const res = await fetch(getDownloadUrl(file._id), { credentials: "include" });
        if (!res.ok) throw new Error("Download failed");
        const parsed = JSON.parse(await res.text()) as Partial<FormSchema>;
        if (!cancelled) {
          setSchema({
            description: parsed.description || "",
            questions:
              Array.isArray(parsed.questions) && parsed.questions.length > 0
                ? parsed.questions
                : [makeQuestion(1)],
          });
        }
      } catch {
        if (!cancelled) setError("Could not decrypt form schema from Telegram.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file]);

  const loadResponses = async () => {
    if (!file || !canEdit) return;
    try {
      setLoadingResp(true);
      setResponses(await listFormResponsesAPI(file._id));
    } catch {
      setError("Could not load collected form responses.");
    } finally {
      setLoadingResp(false);
    }
  };

  useEffect(() => {
    if (file && canEdit) {
      void loadResponses();
    }
  }, [file?._id, canEdit]);

  useEffect(() => {
    if (tab === "responses" && file && canEdit) {
      void loadResponses();
    }
  }, [tab, file?._id]);

  const handleSave = async () => {
    if (saving || loading || !canEdit) return;
    const cleanTitle = title.trim() || "Untitled form";
    try {
      setSaving(true);
      setError("");
      const payload = JSON.stringify(schema, null, 2);
      const saved = file
        ? await saveDocAPI(file._id, payload, `${cleanTitle}.tform`)
        : await createDocAPI(cleanTitle, parentId || "/", payload, {
            extension: ".tform",
            mimeType: "application/vnd.tdrive-form",
          });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1800);
      onSaved(saved, isNew);
      if (isNew) onClose();
    } catch {
      setError("Failed to encrypt and save form to Telegram.");
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) {
      setError("Save the form to Telegram first before collecting responses.");
      return;
    }
    for (const q of schema.questions) {
      const val = answers[q.id];
      const empty =
        val === undefined ||
        val === "" ||
        (Array.isArray(val) && val.length === 0);
      if (q.required && empty) {
        setError(`Please answer required question: "${q.label}"`);
        return;
      }
    }
    try {
      setSubmitting(true);
      setError("");
      const created = await submitFormResponseAPI(file._id, answers);
      setResponses((prev) => [created, ...prev]);
      setAnswers({});
      setSubmitNotice("Response recorded to MongoDB.");
      setTimeout(() => setSubmitNotice(""), 2500);
    } catch {
      setError("Could not submit form response.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-3 sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl w-full max-w-4xl h-[88vh] flex flex-col overflow-hidden shadow-2xl border border-[#E1E5EA]">
        <div className="px-4 py-3 border-b border-[#E1E5EA] flex items-center justify-between gap-3 bg-[#F8FAFD]">
          <div className="flex items-center gap-2.5 flex-1 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#F3E8FD] text-[#7627BB] flex items-center justify-center shrink-0">
              <ClipboardList className="w-4 h-4" />
            </div>
            <input
              type="text"
              value={title}
              disabled={!canEdit}
              onChange={(e) => setTitle(e.target.value)}
              className="flex-1 min-w-0 bg-transparent text-base font-medium text-[#1F1F1F] px-2 py-1 rounded-lg border border-transparent hover:border-[#C4C7C5] focus:border-[#7627BB] focus:bg-white focus:outline-none"
            />
            <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F3E8FD] text-[#7627BB] text-[11px] font-medium shrink-0">
              <ShieldCheck className="w-3.5 h-3.5" />
              T-Drive Forms
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {canEdit && (
              <button
                type="button"
                disabled={saving || loading}
                onClick={handleSave}
                className="px-4 py-1.5 rounded-full bg-[#7627BB] hover:bg-[#5F1D99] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5"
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

        {/* Tabs */}
        <div className="px-5 border-b border-[#E1E5EA] flex items-center gap-6 bg-white text-xs font-medium">
          {canEdit && (
            <button
              type="button"
              onClick={() => setTab("build")}
              className={`py-2.5 border-b-2 ${
                tab === "build"
                  ? "border-[#7627BB] text-[#7627BB]"
                  : "border-transparent text-[#444746]"
              }`}
            >
              Questions ({schema.questions.length})
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab("fill")}
            className={`py-2.5 border-b-2 ${
              tab === "fill"
                ? "border-[#7627BB] text-[#7627BB]"
                : "border-transparent text-[#444746]"
            }`}
          >
            Preview &amp; Submit
          </button>
          {canEdit && !isNew && (
            <button
              type="button"
              onClick={() => setTab("responses")}
              className={`py-2.5 border-b-2 ${
                tab === "responses"
                  ? "border-[#7627BB] text-[#7627BB]"
                  : "border-transparent text-[#444746]"
              }`}
            >
              Responses ({responses.length})
            </button>
          )}
        </div>

        {error && (
          <div className="px-4 py-2 bg-[#FCE8E6] text-[#B3261E] text-xs">{error}</div>
        )}
        {submitNotice && (
          <div className="px-4 py-2 bg-[#E6F4EA] text-[#137333] text-xs font-medium">
            {submitNotice}
          </div>
        )}

        <div className="flex-1 overflow-y-auto bg-[#F4F0FA] p-4 sm:p-8">
          <div className="max-w-2xl mx-auto space-y-4">
            {loading ? (
              <div className="flex items-center justify-center py-20 text-xs text-[#444746] gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-[#7627BB]" />
                Decrypting form from Telegram...
              </div>
            ) : tab === "build" ? (
              <>
                <div className="bg-white rounded-2xl border border-[#E1E5EA] border-t-8 border-t-[#7627BB] p-5 space-y-2">
                  <h2 className="text-xl font-semibold text-[#1F1F1F]">{title}</h2>
                  <textarea
                    rows={2}
                    value={schema.description}
                    onChange={(e) =>
                      setSchema((p) => ({ ...p, description: e.target.value }))
                    }
                    placeholder="Form description"
                    className="w-full text-xs text-[#444746] border-b border-[#E1E5EA] focus:border-[#7627BB] focus:outline-none py-1 resize-none"
                  />
                </div>

                {schema.questions.map((q, idx) => (
                  <div
                    key={q.id}
                    className="bg-white rounded-2xl border border-[#E1E5EA] p-5 space-y-3"
                  >
                    <div className="flex flex-wrap gap-2 items-center">
                      <input
                        type="text"
                        value={q.label}
                        onChange={(e) =>
                          setSchema((p) => ({
                            ...p,
                            questions: p.questions.map((item, i) =>
                              i === idx ? { ...item, label: e.target.value } : item
                            ),
                          }))
                        }
                        className="flex-1 min-w-[180px] px-3 py-1.5 rounded-lg bg-[#F8FAFD] border border-[#E1E5EA] text-sm font-medium text-[#1F1F1F]"
                      />
                      <select
                        value={q.kind}
                        onChange={(e) =>
                          setSchema((p) => ({
                            ...p,
                            questions: p.questions.map((item, i) =>
                              i === idx
                                ? { ...item, kind: e.target.value as QuestionKind }
                                : item
                            ),
                          }))
                        }
                        className="px-2.5 py-1.5 rounded-lg border border-[#C4C7C5] bg-white text-xs"
                      >
                        <option value="short">Short answer</option>
                        <option value="paragraph">Paragraph</option>
                        <option value="choice">Multiple choice</option>
                        <option value="checkbox">Checkboxes</option>
                        <option value="scale">Scale (1-5)</option>
                      </select>
                    </div>

                    {(q.kind === "choice" || q.kind === "checkbox") && (
                      <div className="space-y-1.5 pl-2">
                        {q.options.map((opt, optIdx) => (
                          <div key={optIdx} className="flex items-center gap-2 text-xs">
                            <span className="text-[#444746]">
                              {q.kind === "choice" ? "○" : "☐"}
                            </span>
                            <input
                              type="text"
                              value={opt}
                              onChange={(e) =>
                                setSchema((p) => ({
                                  ...p,
                                  questions: p.questions.map((item, i) =>
                                    i === idx
                                      ? {
                                          ...item,
                                          options: item.options.map((o, oi) =>
                                            oi === optIdx ? e.target.value : o
                                          ),
                                        }
                                      : item
                                  ),
                                }))
                              }
                              className="flex-1 px-2 py-1 border-b border-[#E1E5EA] focus:border-[#7627BB] focus:outline-none"
                            />
                            {q.options.length > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setSchema((p) => ({
                                    ...p,
                                    questions: p.questions.map((item, i) =>
                                      i === idx
                                        ? {
                                            ...item,
                                            options: item.options.filter(
                                              (_, oi) => oi !== optIdx
                                            ),
                                          }
                                        : item
                                    ),
                                  }))
                                }
                                className="text-[#B3261E] px-1"
                              >
                                ×
                              </button>
                            )}
                          </div>
                        ))}
                        <button
                          type="button"
                          onClick={() =>
                            setSchema((p) => ({
                              ...p,
                              questions: p.questions.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      options: [
                                        ...item.options,
                                        `Option ${item.options.length + 1}`,
                                      ],
                                    }
                                  : item
                              ),
                            }))
                          }
                          className="text-xs text-[#7627BB] font-medium hover:underline"
                        >
                          + Add option
                        </button>
                      </div>
                    )}

                    <div className="flex items-center justify-between pt-2 border-t border-[#F0F4F9] text-xs">
                      <label className="inline-flex items-center gap-1.5 text-[#444746] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={q.required}
                          onChange={(e) =>
                            setSchema((p) => ({
                              ...p,
                              questions: p.questions.map((item, i) =>
                                i === idx ? { ...item, required: e.target.checked } : item
                              ),
                            }))
                          }
                          className="accent-[#7627BB]"
                        />
                        Required
                      </label>
                      {schema.questions.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setSchema((p) => ({
                              ...p,
                              questions: p.questions.filter((_, i) => i !== idx),
                            }))
                          }
                          className="text-[#B3261E] inline-flex items-center gap-1 hover:underline"
                        >
                          <Trash2 className="w-3.5 h-3.5" /> Delete
                        </button>
                      )}
                    </div>
                  </div>
                ))}

                <button
                  type="button"
                  onClick={() =>
                    setSchema((p) => ({
                      ...p,
                      questions: [...p.questions, makeQuestion(p.questions.length + 1)],
                    }))
                  }
                  className="w-full py-2.5 rounded-xl bg-white border border-dashed border-[#7627BB] text-[#7627BB] text-xs font-medium inline-flex items-center justify-center gap-1.5 hover:bg-[#FAF5FF]"
                >
                  <Plus className="w-4 h-4" /> Add question
                </button>
              </>
            ) : tab === "fill" ? (
              <form onSubmit={handleSubmitForm} className="space-y-4">
                <div className="bg-white rounded-2xl border border-[#E1E5EA] border-t-8 border-t-[#7627BB] p-5">
                  <h2 className="text-xl font-semibold text-[#1F1F1F]">{title}</h2>
                  {schema.description && (
                    <p className="mt-1 text-xs text-[#444746]">{schema.description}</p>
                  )}
                </div>

                {schema.questions.map((q) => (
                  <div
                    key={q.id}
                    className="bg-white rounded-2xl border border-[#E1E5EA] p-5 space-y-2.5 text-sm"
                  >
                    <div className="font-medium text-[#1F1F1F]">
                      {q.label}{" "}
                      {q.required && <span className="text-[#B3261E]">*</span>}
                    </div>
                    {q.kind === "short" && (
                      <input
                        type="text"
                        value={(answers[q.id] as string) || ""}
                        onChange={(e) =>
                          setAnswers((p) => ({ ...p, [q.id]: e.target.value }))
                        }
                        placeholder="Your answer"
                        className="w-full px-3 py-1.5 rounded-lg border border-[#C4C7C5] text-xs"
                      />
                    )}
                    {q.kind === "paragraph" && (
                      <textarea
                        rows={3}
                        value={(answers[q.id] as string) || ""}
                        onChange={(e) =>
                          setAnswers((p) => ({ ...p, [q.id]: e.target.value }))
                        }
                        placeholder="Your answer"
                        className="w-full px-3 py-1.5 rounded-lg border border-[#C4C7C5] text-xs"
                      />
                    )}
                    {q.kind === "choice" && (
                      <div className="space-y-1.5 text-xs">
                        {q.options.map((opt) => (
                          <label key={opt} className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="radio"
                              name={q.id}
                              checked={answers[q.id] === opt}
                              onChange={() => setAnswers((p) => ({ ...p, [q.id]: opt }))}
                              className="accent-[#7627BB]"
                            />
                            <span>{opt}</span>
                          </label>
                        ))}
                      </div>
                    )}
                    {q.kind === "checkbox" && (
                      <div className="space-y-1.5 text-xs">
                        {q.options.map((opt) => {
                          const cur = Array.isArray(answers[q.id])
                            ? (answers[q.id] as string[])
                            : [];
                          const checked = cur.includes(opt);
                          return (
                            <label key={opt} className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  const next = e.target.checked
                                    ? [...cur, opt]
                                    : cur.filter((x) => x !== opt);
                                  setAnswers((p) => ({ ...p, [q.id]: next }));
                                }}
                                className="accent-[#7627BB]"
                              />
                              <span>{opt}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                    {q.kind === "scale" && (
                      <div className="flex items-center gap-3 text-xs pt-1">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <label key={n} className="flex items-center gap-1 cursor-pointer">
                            <input
                              type="radio"
                              name={q.id}
                              checked={answers[q.id] === n}
                              onChange={() => setAnswers((p) => ({ ...p, [q.id]: n }))}
                              className="accent-[#7627BB]"
                            />
                            <span>{n}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                ))}

                <button
                  type="submit"
                  disabled={submitting || !file}
                  className="px-6 py-2.5 rounded-full bg-[#7627BB] hover:bg-[#5F1D99] disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  {submitting
                    ? "Submitting..."
                    : file
                    ? "Submit response"
                    : "Save form to enable submissions"}
                </button>
              </form>
            ) : (
              <div className="space-y-3">
                {loadingResp ? (
                  <p className="text-xs text-[#444746]">Loading responses...</p>
                ) : responses.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-[#E1E5EA] p-8 text-center text-xs text-[#444746]">
                    No responses collected yet. Switch to Preview &amp; Submit or share the form with collaborators.
                  </div>
                ) : (
                  responses.map((r) => (
                    <div
                      key={r._id}
                      className="bg-white rounded-2xl border border-[#E1E5EA] p-4 space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between border-b border-[#F0F4F9] pb-2">
                        <div>
                          <span className="font-semibold text-[#1F1F1F]">
                            {r.respondentEmail}
                          </span>{" "}
                          <span className="text-[#444746]">
                            • {formatDateTime(r.createdAt)}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            if (!file) return;
                            if (!window.confirm("Delete this form response permanently?")) return;
                            try {
                              setError("");
                              await deleteFormResponseAPI(file._id, r._id);
                              setResponses((p) => p.filter((x) => x._id !== r._id));
                            } catch {
                              setError("Could not delete form response.");
                            }
                          }}
                          className="text-[#B3261E] hover:underline"
                        >
                          Delete
                        </button>
                      </div>
                      <div className="space-y-1">
                        {schema.questions.map((q) => {
                          const val = r.answers[q.id];
                          return (
                            <div key={q.id} className="flex gap-2">
                              <span className="text-[#444746] min-w-[140px]">{q.label}:</span>
                              <span className="font-medium text-[#1F1F1F]">
                                {Array.isArray(val) ? val.join(", ") : String(val ?? "—")}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
