import React, { useEffect, useState } from "react";
import { FileText, Loader2, Send, Sparkles, X } from "lucide-react";
import { askTDriveAiAPI } from "../../api/tdrive";
import { AskAiResponse } from "../../types/tdrive";

interface AskAiModalProps {
  initialQuestion?: string;
  targetFileIds?: string[];
  targetLabel?: string;
  onClose: () => void;
  onOpenFileId: (fileId: string) => void;
}

const SUGGESTED_PROMPTS = [
  "Summarize my workspace and recent files",
  "What open comments or edit suggestions need my review?",
  "List any large >19 MB multi-part Telegram files",
  "Which files are locked or shared?",
];

export const AskAiModal: React.FC<AskAiModalProps> = ({
  initialQuestion = "",
  targetFileIds,
  targetLabel,
  onClose,
  onOpenFileId,
}) => {
  const [question, setQuestion] = useState(
    initialQuestion || (targetLabel ? `Summarize "${targetLabel}"` : "")
  );
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<AskAiResponse | null>(null);
  const [error, setError] = useState("");

  const runAsk = async (q: string) => {
    const clean = q.trim();
    if (!clean) return;
    try {
      setLoading(true);
      setError("");
      const res = await askTDriveAiAPI(clean, targetFileIds);
      setResult(res);
    } catch {
      setError("Failed to analyze your T-Drive workspace.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialQuestion || targetFileIds?.length) {
      void runAsk(initialQuestion || `Summarize "${targetLabel || "this file"}"`);
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden shadow-2xl border border-[#E1E5EA]">
        <div className="px-5 py-4 border-b border-[#E1E5EA] flex items-center justify-between bg-gradient-to-r from-[#EDF2FA] to-[#F3E8FD]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-white text-[#0B57D0] flex items-center justify-center shadow-sm">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-[#1F1F1F]">
                Ask T-Drive AI
              </h3>
              <p className="text-[11px] text-[#444746]">
                {targetLabel
                  ? `Scoped to ${targetLabel}`
                  : "Get answers & summaries from your decrypted Telegram files"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Ask T-Drive"
            className="p-1.5 rounded-full hover:bg-black/5 text-[#444746]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runAsk(question);
          }}
          className="p-4 border-b border-[#E1E5EA] flex gap-2 bg-white"
        >
          <input
            autoFocus
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask anything about your files, comments, or content..."
            className="flex-1 px-3.5 py-2 rounded-full border border-[#C4C7C5] text-sm focus:outline-none focus:border-[#0B57D0]"
          />
          <button
            type="submit"
            disabled={loading || !question.trim()}
            className="px-4 py-2 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            Ask
          </button>
        </form>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {!result && !loading && (
            <div className="space-y-2">
              <div className="text-xs font-medium text-[#444746]">
                Suggested prompts
              </div>
              <div className="flex flex-wrap gap-2">
                {SUGGESTED_PROMPTS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => {
                      setQuestion(p);
                      void runAsk(p);
                    }}
                    className="px-3 py-1.5 rounded-full bg-[#F0F4F9] hover:bg-[#D3E3FD] text-xs text-[#1F1F1F] transition text-left"
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          )}

          {loading && (
            <div className="flex items-center gap-2 text-xs text-[#444746] py-6">
              <Loader2 className="w-4 h-4 animate-spin text-[#0B57D0]" />
              Decrypting matching files &amp; generating answer...
            </div>
          )}

          {error && <p className="text-xs text-[#B3261E]">{error}</p>}

          {result && !loading && (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-[#F8FAFD] border border-[#D3E3FD] space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-[#0B57D0] inline-flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5" />
                    {result.mode === "gemini"
                      ? "Gemini AI Overview"
                      : "Grounded Workspace Overview"}
                  </span>
                  <span className="text-[#444746]">
                    {result.totalAccessibleFiles} file(s) • {result.openCommentCount} open comment(s)
                  </span>
                </div>
                <div className="text-sm text-[#1F1F1F] whitespace-pre-wrap leading-relaxed">
                  {result.answer}
                </div>
              </div>

              {result.citedFiles.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-[#444746]">
                    Sources ({result.citedFiles.length})
                  </div>
                  <div className="space-y-2">
                    {result.citedFiles.map((c) => (
                      <button
                        key={c._id}
                        type="button"
                        onClick={() => onOpenFileId(c._id)}
                        className="w-full text-left p-3 rounded-xl border border-[#E1E5EA] hover:border-[#0B57D0] hover:bg-[#EDF2FA]/40 transition space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-[#0B57D0] inline-flex items-center gap-1.5 truncate">
                            <FileText className="w-3.5 h-3.5 shrink-0" />
                            {c.filename}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-[#F0F4F9] text-[10px] text-[#444746] shrink-0">
                            {c.reason}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#444746] line-clamp-2">
                          {c.excerpt}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
