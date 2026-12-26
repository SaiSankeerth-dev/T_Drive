export interface ConnectedAppEntry {
  id: string;
  name: string;
  description: string;
  category: "Productivity" | "Media" | "Developer" | "Storage" | "Workspace";
  formats: string;
  color: string;
  builtIn: boolean;
}

export interface ConnectedAppState {
  enabled: boolean;
  useByDefault: boolean;
}

export const TDRIVE_APPS_CATALOG: ConnectedAppEntry[] = [
  {
    id: "tdrive-docs",
    name: "T-Drive Docs",
    description: "Collaborative Markdown & rich text editor with live co-editing and suggestions.",
    category: "Productivity",
    formats: ".md, .txt",
    color: "#0B57D0",
    builtIn: true,
  },
  {
    id: "tdrive-sheets",
    name: "T-Drive Sheets",
    description: "Interactive spreadsheet grid with formulas (=SUM, =AVG, =MIN, =MAX) and CSV support.",
    category: "Productivity",
    formats: ".tsheet, .csv",
    color: "#188038",
    builtIn: true,
  },
  {
    id: "tdrive-slides",
    name: "T-Drive Slides",
    description: "Multi-slide presentation builder with speaker notes and full-screen presenter view.",
    category: "Productivity",
    formats: ".tslide",
    color: "#F29900",
    builtIn: true,
  },
  {
    id: "tdrive-forms",
    name: "T-Drive Forms",
    description: "Survey & questionnaire builder backed by persisted MongoDB response collection.",
    category: "Productivity",
    formats: ".tform",
    color: "#7627BB",
    builtIn: true,
  },
  {
    id: "tdrive-drawings",
    name: "T-Drive Drawings",
    description: "Vector canvas editor for shapes, freehand sketches, diagrams, and PNG/SVG export.",
    category: "Productivity",
    formats: ".tdraw, .svg",
    color: "#D93025",
    builtIn: true,
  },
  {
    id: "tdrive-vids",
    name: "T-Drive Vids",
    description: "Screen/webcam WebM recorder and video storyboard composer saved encrypted to Telegram.",
    category: "Media",
    formats: ".tvid, .webm",
    color: "#007B83",
    builtIn: true,
  },
  {
    id: "tdrive-pdf-viewer",
    name: "T-Drive PDF Viewer",
    description: "In-browser decrypted PDF reader with new-tab mode and share controls.",
    category: "Productivity",
    formats: ".pdf",
    color: "#EA4335",
    builtIn: true,
  },
  {
    id: "tdrive-media-player",
    name: "Telegram Stream Player",
    description: "Range-request streaming audio & video player for large encrypted chunks.",
    category: "Media",
    formats: ".mp4, .webm, .mov, .mkv",
    color: "#D93025",
    builtIn: true,
  },
  {
    id: "tdrive-image-lightbox",
    name: "T-Drive Photo Lightbox",
    description: "Zoomable image viewer for photos and diagrams stored in Telegram.",
    category: "Media",
    formats: ".png, .jpg, .webp, .gif",
    color: "#1A73E8",
    builtIn: true,
  },
  {
    id: "tdrive-code-studio",
    name: "Code & Config Viewer",
    description: "Formatted syntax previewer for source code, logs, JSON, YAML, and TOML files.",
    category: "Developer",
    formats: ".ts, .tsx, .rs, .py, .json, .yml",
    color: "#137333",
    builtIn: true,
  },
  {
    id: "tdrive-archive-zip",
    name: "Folder & Multi-File Zipper",
    description: "Streams decrypted multi-file selections and entire folders as on-the-fly ZIP archives.",
    category: "Storage",
    formats: ".zip",
    color: "#B06000",
    builtIn: true,
  },
  {
    id: "tdrive-vault-sync",
    name: "Telegram Vault Sync",
    description: "Cross-device encrypted manifest backup & recovery pinned in your Telegram group.",
    category: "Storage",
    formats: "Vault manifest",
    color: "#0B57D0",
    builtIn: true,
  },
  {
    id: "tdrive-crypto-verifier",
    name: "SHA-256 Integrity Auditor",
    description: "Verifies every encrypted Telegram chunk against recorded SHA-256 hashes on demand.",
    category: "Storage",
    formats: "All encrypted files",
    color: "#188038",
    builtIn: true,
  },
  {
    id: "tdrive-keep",
    name: "T-Drive Keep Notes",
    description: "Color-coded quick notes synced in the collapsible right companion rail.",
    category: "Workspace",
    formats: "Companion rail",
    color: "#F9AB00",
    builtIn: true,
  },
  {
    id: "tdrive-tasks",
    name: "T-Drive Tasks",
    description: "Action checklists and due-date reminders stored alongside your account.",
    category: "Workspace",
    formats: "Companion rail",
    color: "#1A73E8",
    builtIn: true,
  },
  {
    id: "tdrive-calendar",
    name: "T-Drive Calendar",
    description: "Quick schedule & upcoming event tracker in the companion side panel.",
    category: "Workspace",
    formats: "Companion rail",
    color: "#0B57D0",
    builtIn: true,
  },
  {
    id: "tdrive-contacts",
    name: "T-Drive Contacts",
    description: "Personal & collaborator address book for one-click file sharing.",
    category: "Workspace",
    formats: "Companion rail",
    color: "#1967D2",
    builtIn: true,
  },
  {
    id: "tdrive-local-bot-api",
    name: "Local Bot API Bridge",
    description: "Supports self-hosted Telegram Bot API containers for >19 MB / up to 256 MB parts.",
    category: "Developer",
    formats: "docker-compose.local-bot-api.yml",
    color: "#444746",
    builtIn: false,
  },
];

const STORAGE_KEY = "tdrive-connected-apps";

export function loadConnectedAppsState(): Record<string, ConnectedAppState> {
  const defaults: Record<string, ConnectedAppState> = {};
  for (const app of TDRIVE_APPS_CATALOG) {
    defaults[app.id] = { enabled: true, useByDefault: app.builtIn };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Record<string, Partial<ConnectedAppState>>;
    for (const [k, v] of Object.entries(parsed)) {
      if (Object.prototype.hasOwnProperty.call(defaults, k) && v) {
        defaults[k] = {
          enabled: v.enabled ?? defaults[k].enabled,
          useByDefault: v.useByDefault ?? defaults[k].useByDefault,
        };
      }
    }
  } catch {
    // ignore malformed localStorage
  }
  return defaults;
}

export function saveConnectedAppsState(
  state: Record<string, ConnectedAppState>
): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}
