import React, { useEffect, useState } from "react";
import {
  Calendar,
  CheckCircle2,
  ChevronRight,
  Circle,
  Copy,
  Pin,
  Plus,
  Puzzle,
  StickyNote,
  Trash2,
  Users,
  X,
} from "lucide-react";
import {
  createCompanionItemAPI,
  deleteCompanionItemAPI,
  listCompanionItemsAPI,
  updateCompanionItemAPI,
} from "../../api/tdrive";
import { CompanionItem, CompanionKind } from "../../types/tdrive";
import { ConnectedAppState } from "./connectedApps";

interface CompanionPanelProps {
  activeTab: CompanionKind | null;
  onSelectTab: (tab: CompanionKind | null) => void;
  onToast?: (msg: string) => void;
  enabledApps?: Record<string, ConnectedAppState>;
}

const APP_ID_BY_KIND: Partial<Record<CompanionKind, string>> = {
  calendar: "tdrive-calendar",
  keep: "tdrive-keep",
  task: "tdrive-tasks",
  contact: "tdrive-contacts",
};

const KEEP_COLORS = ["#FFFFFF", "#FEF7E0", "#E6F4EA", "#EDF2FA", "#F3E8FD"];

const RAIL_BUTTONS: Array<{
  kind: CompanionKind;
  label: string;
  color: string;
  Icon: React.FC<{ className?: string }>;
}> = [
  { kind: "calendar", label: "Calendar", color: "#0B57D0", Icon: Calendar },
  { kind: "keep", label: "Keep", color: "#F9AB00", Icon: StickyNote },
  { kind: "task", label: "Tasks", color: "#1A73E8", Icon: CheckCircle2 },
  { kind: "contact", label: "Contacts", color: "#1967D2", Icon: Users },
  { kind: "addon", label: "Add-ons", color: "#5F6368", Icon: Puzzle },
];

export const CompanionPanel: React.FC<CompanionPanelProps> = ({
  activeTab,
  onSelectTab,
  onToast,
  enabledApps,
}) => {
  const visibleRailButtons = RAIL_BUTTONS.filter(({ kind }) => {
    const appId = APP_ID_BY_KIND[kind];
    if (!appId || !enabledApps) return true;
    return enabledApps[appId]?.enabled !== false;
  });
  const [items, setItems] = useState<CompanionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [keepColor, setKeepColor] = useState("#FEF7E0");
  const [busy, setBusy] = useState(false);
  const [panelError, setPanelError] = useState("");

  useEffect(() => {
    if (!activeTab) return;
    let cancelled = false;
    setLoading(true);
    setPanelError("");
    listCompanionItemsAPI(activeTab)
      .then((rows) => {
        if (!cancelled) setItems(rows);
      })
      .catch(() => {
        if (!cancelled) setPanelError("Could not load companion items.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTab || !title.trim() || busy) return;
    try {
      setBusy(true);
      setPanelError("");
      const created = await createCompanionItemAPI({
        kind: activeTab,
        title: title.trim(),
        body: body.trim(),
        dueAt: dueAt.trim() || undefined,
        color: activeTab === "keep" ? keepColor : undefined,
        meta: activeTab === "contact" ? body.trim() : undefined,
      });
      setItems((p) => [created, ...p]);
      setTitle("");
      setBody("");
      setDueAt("");
    } catch {
      setPanelError("Could not save item.");
    } finally {
      setBusy(false);
    }
  };

  const toggleComplete = async (item: CompanionItem) => {
    try {
      setPanelError("");
      const updated = await updateCompanionItemAPI(item._id, {
        completed: !item.completed,
      });
      setItems((p) => p.map((x) => (x._id === updated._id ? updated : x)));
    } catch {
      setPanelError("Could not update item.");
    }
  };

  const togglePin = async (item: CompanionItem) => {
    try {
      setPanelError("");
      const updated = await updateCompanionItemAPI(item._id, {
        pinned: !item.pinned,
      });
      setItems((p) => p.map((x) => (x._id === updated._id ? updated : x)));
    } catch {
      setPanelError("Could not pin item.");
    }
  };

  const removeItem = async (id: string) => {
    try {
      setPanelError("");
      await deleteCompanionItemAPI(id);
      setItems((p) => p.filter((x) => x._id !== id));
    } catch {
      setPanelError("Could not delete item.");
    }
  };

  const activeMeta = RAIL_BUTTONS.find((b) => b.kind === activeTab);

  return (
    <div className="hidden md:flex shrink-0 h-full">
      {/* Expandable Companion Drawer */}
      {activeTab && activeMeta && (
        <aside className="w-72 bg-white rounded-2xl border border-[#E1E5EA] mr-2 flex flex-col overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E1E5EA] flex items-center justify-between bg-[#F8FAFD]">
            <div className="flex items-center gap-2">
              <span style={{ color: activeMeta.color }}>
                <activeMeta.Icon className="w-4 h-4" />
              </span>
              <span className="text-sm font-medium text-[#1F1F1F]">
                {activeMeta.label}
              </span>
            </div>
            {panelError && (
              <span className="text-[10px] text-[#B3261E]">{panelError}</span>
            )}
            <button
              type="button"
              onClick={() => onSelectTab(null)}
              title="Close side panel"
              className="p-1.5 rounded-full hover:bg-[#EDF2FA] text-[#444746]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form
            onSubmit={handleAdd}
            className="p-3 border-b border-[#E1E5EA] space-y-2 text-xs bg-white"
          >
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={
                activeTab === "calendar"
                  ? "Event title..."
                  : activeTab === "keep"
                  ? "Take a note title..."
                  : activeTab === "task"
                  ? "Add a task..."
                  : activeTab === "contact"
                  ? "Contact name..."
                  : "Custom add-on name..."
              }
              className="w-full px-2.5 py-1.5 rounded-lg border border-[#C4C7C5] focus:border-[#0B57D0] focus:outline-none"
            />
            {(activeTab === "keep" || activeTab === "contact" || activeTab === "addon") && (
              <input
                type="text"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder={
                  activeTab === "contact"
                    ? "Email address (e.g. alex@example.com)"
                    : activeTab === "addon"
                    ? "Extension URL or note..."
                    : "Note text..."
                }
                className="w-full px-2.5 py-1.5 rounded-lg border border-[#C4C7C5] focus:border-[#0B57D0] focus:outline-none"
              />
            )}
            {(activeTab === "calendar" || activeTab === "task") && (
              <input
                type={activeTab === "calendar" ? "datetime-local" : "date"}
                value={dueAt}
                onChange={(e) => setDueAt(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg border border-[#C4C7C5] text-[#444746]"
              />
            )}
            {activeTab === "keep" && (
              <div className="flex items-center gap-1.5">
                {KEEP_COLORS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setKeepColor(hex)}
                    className={`w-5 h-5 rounded-full border ${
                      keepColor === hex ? "border-[#1F1F1F] ring-1 ring-[#0B57D0]" : "border-[#C4C7C5]"
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
            )}
            <button
              type="submit"
              disabled={busy || !title.trim()}
              className="w-full py-1.5 rounded-full bg-[#EDF2FA] hover:bg-[#D3E3FD] disabled:opacity-50 text-[#0B57D0] font-medium inline-flex items-center justify-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              Save to {activeMeta.label}
            </button>
          </form>

          <div className="flex-1 overflow-y-auto p-3 space-y-2 text-xs">
            {loading ? (
              <p className="text-[#444746] text-center py-6">Loading...</p>
            ) : items.length === 0 ? (
              <p className="text-[#444746] text-center py-8">
                No {activeMeta.label.toLowerCase()} items yet.
              </p>
            ) : (
              items.map((item) => (
                <div
                  key={item._id}
                  style={{
                    backgroundColor:
                      activeTab === "keep" && item.color ? item.color : "#F8FAFD",
                  }}
                  className="p-2.5 rounded-xl border border-[#E1E5EA] space-y-1"
                >
                  <div className="flex items-start gap-2">
                    {(activeTab === "task" || activeTab === "addon") && (
                      <button
                        type="button"
                        onClick={() => toggleComplete(item)}
                        className="mt-0.5 text-[#0B57D0] shrink-0"
                        title={item.completed ? "Mark open" : "Mark done"}
                      >
                        {item.completed ? (
                          <CheckCircle2 className="w-4 h-4" />
                        ) : (
                          <Circle className="w-4 h-4 text-[#444746]" />
                        )}
                      </button>
                    )}
                    <div className="flex-1 min-w-0">
                      <div
                        className={`font-medium text-[#1F1F1F] break-words ${
                          item.completed ? "line-through text-[#444746]" : ""
                        }`}
                      >
                        {item.title}
                      </div>
                      {item.body && (
                        <div className="text-[11px] text-[#444746] mt-0.5 break-words">
                          {item.body}
                        </div>
                      )}
                      {item.dueAt && (
                        <div className="text-[10px] text-[#0B57D0] mt-0.5">
                          {item.dueAt.replace("T", " ")}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0">
                      {activeTab === "contact" && item.body && (
                        <button
                          type="button"
                          onClick={async () => {
                            await navigator.clipboard.writeText(item.body);
                            onToast?.(`Copied ${item.body}`);
                          }}
                          title="Copy email"
                          className="p-1 rounded hover:bg-black/5 text-[#0B57D0]"
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                      )}
                      {activeTab === "keep" && (
                        <button
                          type="button"
                          onClick={() => togglePin(item)}
                          title={item.pinned ? "Unpin" : "Pin note"}
                          className={`p-1 rounded hover:bg-black/5 ${
                            item.pinned ? "text-[#0B57D0]" : "text-[#444746]"
                          }`}
                        >
                          <Pin className="w-3 h-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => removeItem(item._id)}
                        title="Delete"
                        className="p-1 rounded hover:bg-[#FCE8E6] text-[#B3261E]"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </aside>
      )}

      {/* Vertical Google Drive-style Companion Rail */}
      <div className="w-11 flex flex-col items-center py-2 gap-3 bg-[#F8FAFD] rounded-2xl border border-[#E1E5EA]">
        {visibleRailButtons.map(({ kind, label, color, Icon }) => {
          const isOpen = activeTab === kind;
          return (
            <button
              key={kind}
              type="button"
              onClick={() => onSelectTab(isOpen ? null : kind)}
              title={label}
              aria-label={label}
              className={`w-8 h-8 rounded-full flex items-center justify-center transition ${
                isOpen ? "bg-[#D3E3FD]" : "hover:bg-[#E8EDF5]"
              }`}
              style={{ color: isOpen ? "#001D35" : color }}
            >
              <Icon className="w-4 h-4" />
            </button>
          );
        })}
        {activeTab && (
          <button
            type="button"
            onClick={() => onSelectTab(null)}
            title="Hide side panel"
            className="mt-auto w-8 h-8 rounded-full hover:bg-[#E8EDF5] flex items-center justify-center text-[#444746]"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
};
