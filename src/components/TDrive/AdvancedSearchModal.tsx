import React, { useEffect, useState } from "react";
import { X } from "lucide-react";

export type DateFilterOption = "any" | "today" | "7d" | "30d" | "year";
export type SizeFilterOption = "any" | "lt1mb" | "1to19mb" | "gt19mb";
export type LocationFilterOption = "anywhere" | "my-drive" | "shared" | "starred" | "trash";
export type SourceFilterOption =
  | "any"
  | "docs"
  | "sheets"
  | "slides"
  | "forms"
  | "drawings"
  | "vids"
  | "uploads";
export type TodoFilterOption = "any" | "comments" | "locked" | "shared";

export interface SearchFilterValues {
  query: string;
  location: LocationFilterOption;
  typeFilter: "any" | "image" | "video" | "pdf" | "text";
  dateFilter: DateFilterOption;
  sizeFilter: SizeFilterOption;
  person: string;
  source: SourceFilterOption;
  titleOnly: boolean;
  todo: TodoFilterOption;
}

interface AdvancedSearchModalProps {
  initial: SearchFilterValues;
  onClose: () => void;
  onApply: (values: SearchFilterValues) => void;
}

export const AdvancedSearchModal: React.FC<AdvancedSearchModalProps> = ({
  initial,
  onClose,
  onApply,
}) => {
  const [query, setQuery] = useState(initial.query);
  const [location, setLocation] = useState<SearchFilterValues["location"]>(
    initial.location
  );
  const [typeFilter, setTypeFilter] = useState<SearchFilterValues["typeFilter"]>(
    initial.typeFilter
  );
  const [dateFilter, setDateFilter] = useState<DateFilterOption>(
    initial.dateFilter || "any"
  );
  const [sizeFilter, setSizeFilter] = useState<SizeFilterOption>(
    initial.sizeFilter || "any"
  );
  const [person, setPerson] = useState(initial.person || "");
  const [source, setSource] = useState<SourceFilterOption>(initial.source || "any");
  const [titleOnly, setTitleOnly] = useState(Boolean(initial.titleOnly));
  const [todo, setTodo] = useState<TodoFilterOption>(initial.todo || "any");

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
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onApply({
            query: query.trim(),
            location,
            typeFilter,
            dateFilter,
            sizeFilter,
            person: person.trim(),
            source,
            titleOnly,
            todo,
          });
          onClose();
        }}
        className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-xl border border-[#E1E5EA] space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-medium text-[#1F1F1F]">Advanced search</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close advanced search"
            className="p-1.5 rounded-full hover:bg-[#F0F4F9] text-[#444746]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-3 items-center gap-3 text-sm">
          <label className="text-xs font-medium text-[#444746]">Item name</label>
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search filename or folder..."
            className="col-span-2 px-3 py-2 rounded-lg border border-[#C4C7C5] text-sm focus:outline-none focus:border-[#0B57D0]"
          />

          <label className="text-xs font-medium text-[#444746]">Type</label>
          <select
            value={typeFilter}
            onChange={(e) =>
              setTypeFilter(e.target.value as SearchFilterValues["typeFilter"])
            }
            className="col-span-2 px-3 py-2 rounded-lg border border-[#C4C7C5] text-sm bg-white focus:outline-none focus:border-[#0B57D0]"
          >
            <option value="any">Any</option>
            <option value="image">Images</option>
            <option value="video">Videos</option>
            <option value="pdf">PDFs</option>
            <option value="text">Text &amp; Code</option>
          </select>

          <label className="text-xs font-medium text-[#444746]">Location</label>
          <select
            value={location}
            onChange={(e) =>
              setLocation(e.target.value as LocationFilterOption)
            }
            className="col-span-2 px-3 py-2 rounded-lg border border-[#C4C7C5] text-sm bg-white focus:outline-none focus:border-[#0B57D0]"
          >
            <option value="anywhere">Anywhere</option>
            <option value="my-drive">My Drive</option>
            <option value="shared">Shared with me</option>
            <option value="starred">Starred</option>
            <option value="trash">In Trash</option>
          </select>

          <label className="text-xs font-medium text-[#444746]">People</label>
          <input
            type="text"
            value={person}
            onChange={(e) => setPerson(e.target.value)}
            placeholder="Owner or collaborator email..."
            className="col-span-2 px-3 py-2 rounded-lg border border-[#C4C7C5] text-sm focus:outline-none focus:border-[#0B57D0]"
          />

          <label className="text-xs font-medium text-[#444746]">Source / App</label>
          <select
            value={source}
            onChange={(e) => setSource(e.target.value as SourceFilterOption)}
            className="col-span-2 px-3 py-2 rounded-lg border border-[#C4C7C5] text-sm bg-white focus:outline-none focus:border-[#0B57D0]"
          >
            <option value="any">All sources</option>
            <option value="docs">T-Drive Docs</option>
            <option value="sheets">T-Drive Sheets</option>
            <option value="slides">T-Drive Slides</option>
            <option value="forms">T-Drive Forms</option>
            <option value="drawings">T-Drive Drawings</option>
            <option value="vids">T-Drive Vids</option>
            <option value="uploads">Regular file uploads</option>
          </select>

          <label className="text-xs font-medium text-[#444746]">To do / Follow-up</label>
          <select
            value={todo}
            onChange={(e) => setTodo(e.target.value as TodoFilterOption)}
            className="col-span-2 px-3 py-2 rounded-lg border border-[#C4C7C5] text-sm bg-white focus:outline-none focus:border-[#0B57D0]"
          >
            <option value="any">Any status</option>
            <option value="comments">Open comments / suggestions</option>
            <option value="locked">Locked files</option>
            <option value="shared">Shared with collaborators</option>
          </select>

          <label className="text-xs font-medium text-[#444746]">Match scope</label>
          <label className="col-span-2 inline-flex items-center gap-2 text-xs text-[#1F1F1F] cursor-pointer">
            <input
              type="checkbox"
              checked={titleOnly}
              onChange={(e) => setTitleOnly(e.target.checked)}
              className="accent-[#0B57D0]"
            />
            <span>Title only (exclude descriptions)</span>
          </label>

          <label className="text-xs font-medium text-[#444746]">Date modified</label>
          <select
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value as DateFilterOption)}
            className="col-span-2 px-3 py-2 rounded-lg border border-[#C4C7C5] text-sm bg-white focus:outline-none focus:border-[#0B57D0]"
          >
            <option value="any">Any time</option>
            <option value="today">Today (24 hours)</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
            <option value="year">Last 12 months</option>
          </select>

          <label className="text-xs font-medium text-[#444746]">File size</label>
          <select
            value={sizeFilter}
            onChange={(e) => setSizeFilter(e.target.value as SizeFilterOption)}
            className="col-span-2 px-3 py-2 rounded-lg border border-[#C4C7C5] text-sm bg-white focus:outline-none focus:border-[#0B57D0]"
          >
            <option value="any">Any size</option>
            <option value="lt1mb">Under 1 MB</option>
            <option value="1to19mb">1 MB – 19 MB</option>
            <option value="gt19mb">Over 19 MB (Multi-part)</option>
          </select>
        </div>

        <div className="pt-2 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setLocation("anywhere");
              setTypeFilter("any");
              setDateFilter("any");
              setSizeFilter("any");
              setPerson("");
              setSource("any");
              setTitleOnly(false);
              setTodo("any");
            }}
            className="px-4 py-2 rounded-full text-xs font-medium text-[#444746] hover:bg-[#F0F4F9]"
          >
            Reset
          </button>
          <button
            type="submit"
            className="px-5 py-2 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white text-xs font-medium"
          >
            Search
          </button>
        </div>
      </form>
    </div>
  );
};
