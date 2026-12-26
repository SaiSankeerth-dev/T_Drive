import React, { useEffect } from "react";
import { Keyboard, X } from "lucide-react";

interface KeyboardShortcutsModalProps {
  onClose: () => void;
}

const GROUPS: Array<{ title: string; rows: Array<[string, string]> }> = [
  {
    title: "Navigation & Search",
    rows: [
      ["/", "Focus search bar"],
      ["?", "Open keyboard shortcuts (or Ctrl + /)"],
      ["n / Alt + N", "Open + New menu"],
      ["Alt + C", "Create new folder"],
      ["a – z / 0 – 9", "Jump to item starting with character"],
      ["Esc", "Close dialog or clear selection"],
    ],
  },
  {
    title: "View & Panels",
    rows: [
      ["v (or Alt+V then L)", "Toggle List / Grid layout"],
      ["i / Alt+V then D / Ctrl+Alt+V", "Toggle Details (i) panel"],
    ],
  },
  {
    title: "Selection & Actions",
    rows: [
      ["Enter", "Open folder or preview file"],
      ["Ctrl + Alt + R", "Add zero-copy shortcut for selected file"],
      ["Ctrl + Alt + S", "Share selected file"],
      ["Ctrl + Alt + O", "Make selected file available offline"],
      ["s", "Star or remove star on selected item"],
      ["l", "Lock or unlock selected file"],
      ["Ctrl + C / V", "Make a copy of selected file"],
      ["Delete / Backspace", "Move selected item(s) to Trash"],
    ],
  },
];

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = ({
  onClose,
}) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-label="Keyboard shortcuts"
      className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-xl border border-[#E1E5EA]">
        <div className="flex items-center justify-between border-b border-[#E1E5EA] pb-3">
          <div className="flex items-center gap-2">
            <Keyboard className="w-5 h-5 text-[#0B57D0]" />
            <h3 className="text-base font-medium text-[#1F1F1F]">Keyboard shortcuts</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            className="p-1.5 rounded-full hover:bg-[#F0F4F9] text-[#444746]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="mt-4 space-y-4 max-h-[65vh] overflow-y-auto pr-1">
          {GROUPS.map((g) => (
            <div key={g.title}>
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[#444746] mb-2">
                {g.title}
              </h4>
              <div className="divide-y divide-[#F0F4F9] border border-[#E1E5EA] rounded-xl overflow-hidden">
                {g.rows.map(([keys, desc]) => (
                  <div
                    key={keys}
                    className="px-3.5 py-2 flex items-center justify-between text-xs bg-white"
                  >
                    <span className="text-[#1F1F1F]">{desc}</span>
                    <kbd className="px-2 py-0.5 rounded-md bg-[#F0F4F9] border border-[#C4C7C5] font-mono text-[11px] text-[#001D35]">
                      {keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-full bg-[#EDF2FA] hover:bg-[#D3E3FD] text-[#0B57D0] text-xs font-medium"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
