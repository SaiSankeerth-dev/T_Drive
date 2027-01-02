import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { toast, ToastContainer } from "react-toastify";
import {
  AlertTriangle,
  Archive,
  Briefcase,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardList,
  Clock,
  Cloud,
  Copy,
  CornerUpRight,
  Download,
  Eye,
  FileCode,
  FileImage,
  FileText,
  FileVideo,
  Film,
  Folder,
  FolderInput,
  FolderPlus,
  FolderSync,
  FolderUp,
  HardDrive,
  HelpCircle,
  Home,
  Info,
  Laptop,
  LayoutGrid,
  Link2,
  List,
  Lock,
  LockOpen,
  Menu,
  MoreVertical,
  Palette,
  Pause,
  PenTool,
  Pencil,
  Play,
  Plus,
  Presentation,
  RotateCcw,
  RotateCw,
  Search,
  Send,
  Settings,
  Share2,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Star,
  Table2,
  ThumbsDown,
  Trash2,
  Upload,
  UserPlus,
  Users,
  WifiOff,
  X,
} from "lucide-react";
import {
  addSharedDriveMemberAPI,
  assignProjectAPI,
  cancelResumableUploadAPI,
  clearLocalVaultConfig,
  computeFileSha256Hex,
  copyFileAPI,
  createDocAPI,
  createFolderAPI,
  createProjectAPI,
  createSharedDriveAPI,
  createShortcutAPI,
  deleteAllTrashAPI,
  deleteComputerAPI,
  deleteFileAPI,
  deleteFolderAPI,
  deleteMultiAPI,
  deleteProjectAPI,
  deleteSharedDriveAPI,
  dismissSuggestionAPI,
  emptySpamAPI,
  finalizeResumableUploadAPI,
  getDownloadUrl,
  getDownloadZipUrl,
  getFileInfoAPI,
  getFolderInfoAPI,
  getPreviewUrl,
  getQuickFilesAPI,
  getRecentFilesAPI,
  getResumableSessionsAPI,
  dismissResumableSessionsAPI,
  getResumableStatusAPI,
  getSharedFoldersAPI,
  getSharedWithMeAPI,
  getStarredFilesAPI,
  getStorageSummaryAPI,
  getSuggestedFilesAPI,
  getTelegramStatusAPI,
  getThumbnailUrl,
  getUserAPI,
  guestSessionAPI,
  initResumableUploadAPI,
  isHtmlLikePayload,
  listComputersAPI,
  listFilesAPI,
  listFoldersAPI,
  listProjectsAPI,
  listSharedDrivesAPI,
  logoutAPI,
  makePublicAPI,
  pingComputerSyncAPI,
  purgeExpiredTrashAPI,
  readLocalVaultConfig,
  registerComputerAPI,
  renameFileAPI,
  renameFolderAPI,
  restoreFileAPI,
  restoreFolderAPI,
  restoreMultiAPI,
  setFileLockAPI,
  setFileSpamAPI,
  setFolderColorAPI,
  setMultiSpamAPI,
  starFileAPI,
  starFolderAPI,
  syncTelegramBotInboxAPI,
  syncTelegramVaultAPI,
  trashFileAPI,
  trashFolderAPI,
  trashMultiAPI,
  uploadFileAPI,
  uploadFolderAPI,
  uploadResumableChunkAPI,
} from "../../api/tdrive";
import {
  CompanionKind,
  ComputerDevice,
  ProjectWorkspace,
  SelectedItem,
  SharedDriveItem,
  StorageSummary,
  TDriveFile,
  TDriveFolder,
  TDriveUser,
  TelegramStatus,
  UploadTaskItem,
} from "../../types/tdrive";
import {
  AdvancedSearchModal,
  DateFilterOption,
  LocationFilterOption,
  SearchFilterValues,
  SizeFilterOption,
  SourceFilterOption,
  TodoFilterOption,
} from "./AdvancedSearchModal";
import { AskAiModal } from "./AskAiModal";
import { CompanionPanel } from "./CompanionPanel";
import { DesktopSyncModal } from "./DesktopSyncModal";
import { DetailsDrawer } from "./DetailsDrawer";
import { DocEditorModal } from "./DocEditorModal";
import { DrawingEditorModal } from "./DrawingEditorModal";
import { FormEditorModal } from "./FormEditorModal";
import { KeyboardShortcutsModal } from "./KeyboardShortcutsModal";
import { MoveModal } from "./MoveModal";
import { PreviewModal } from "./PreviewModal";
import { SettingsView, TDrivePreferences } from "./SettingsView";
import { ShareFolderModal } from "./ShareFolderModal";
import { ShareModal } from "./ShareModal";
import { SheetEditorModal } from "./SheetEditorModal";
import { SlidesEditorModal } from "./SlidesEditorModal";
import { TDriveLogo } from "./TDriveLogo";
import { TelegramSetupGate } from "./TelegramSetupGate";
import { VidsModal } from "./VidsModal";
import { ConnectedAppState, loadConnectedAppsState } from "./connectedApps";
import { playNavChime, TDriveLanguage, tr } from "./i18n";
import {
  clearOfflineCache,
  listOfflineEntries,
  removeOfflineFile,
  saveOfflineFile,
} from "./offlineCache";

const safeDecodeURIComponent = (raw: string): string => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

const parseCsvLine = (line: string): string[] => {
  const cols: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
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
      cols.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  cols.push(cur);
  return cols;
};
import {
  formatBytes,
  formatShortDate,
  getFileKind,
  getRecentBucket,
  reasonSuggested,
} from "./utils";

type ActiveView =
  | "home"
  | "my-drive"
  | "shared-drives"
  | "projects"
  | "computers"
  | "shared-with-me"
  | "folder"
  | "recent"
  | "starred"
  | "spam"
  | "trash"
  | "storage"
  | "search"
  | "settings";

const FOLDER_COLORS: Array<{ label: string; hex: string }> = [
  { label: "Red", hex: "#D93025" },
  { label: "Amber", hex: "#F29900" },
  { label: "Green", hex: "#188038" },
  { label: "Blue", hex: "#0B57D0" },
  { label: "Purple", hex: "#8430CE" },
];

function FolderIcon({
  folder,
  className = "w-5 h-5 shrink-0",
}: {
  folder: TDriveFolder;
  className?: string;
}) {
  const color = folder.color || "#444746";
  return (
    <Folder
      className={className}
      style={{ color, fill: folder.color ? `${color}33` : "rgba(68,71,70,0.15)" }}
    />
  );
}

function FileTypeIcon({ file, className = "w-5 h-5" }: { file: TDriveFile; className?: string }) {
  const kind = getFileKind(file);
  if (kind === "sheet") return <Table2 className={`${className} text-[#188038]`} />;
  if (kind === "slide") return <Presentation className={`${className} text-[#F29900]`} />;
  if (kind === "form") return <ClipboardList className={`${className} text-[#7627BB]`} />;
  if (kind === "drawing") return <PenTool className={`${className} text-[#D93025]`} />;
  if (kind === "vid") return <Film className={`${className} text-[#007B83]`} />;
  if (kind === "image") return <FileImage className={`${className} text-[#D93025]`} />;
  if (kind === "video") return <FileVideo className={`${className} text-[#D93025]`} />;
  if (kind === "pdf") return <FileText className={`${className} text-[#EA4335]`} />;
  if (kind === "text") return <FileCode className={`${className} text-[#0B57D0]`} />;
  if (kind === "archive") return <Archive className={`${className} text-[#F29900]`} />;
  return <FileText className={`${className} text-[#444746]`} />;
}

export const TDriveShell: React.FC = () => {
  const location = useLocation();
  const params = useParams<{ id?: string; query?: string }>();
  const navigate = useNavigate();

  // Auth & Telegram gate state
  const [user, setUser] = useState<TDriveUser | null>(null);
  const [tgStatus, setTgStatus] = useState<TelegramStatus | null>(null);
  const [booting, setBooting] = useState(true);

  // Navigation & Layout
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"list" | "grid">(
    () => (localStorage.getItem("tdrive-view") as "list" | "grid") || "list"
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [suggestedExpanded, setSuggestedExpanded] = useState(true);
  const [suggestedFoldersExpanded, setSuggestedFoldersExpanded] = useState(true);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [sidebarTreeOpen, setSidebarTreeOpen] = useState(false);
  const [sidebarFolders, setSidebarFolders] = useState<TDriveFolder[]>([]);
  const [showAllHome, setShowAllHome] = useState(false);

  // Filters & Sort
  const [sortBy, setSortBy] = useState("date_desc");
  const [foldersOnTop, setFoldersOnTop] = useState<boolean>(() => {
    return localStorage.getItem("tdrive-folders-on-top") !== "false";
  });
  const [typeFilter, setTypeFilter] = useState<"any" | "image" | "video" | "pdf" | "text">("any");
  const [searchInput, setSearchInput] = useState("");
  const [searchLocation, setSearchLocation] = useState<LocationFilterOption>(
    "anywhere"
  );
  const [searchDateFilter, setSearchDateFilter] = useState<DateFilterOption>("any");
  const [searchSizeFilter, setSearchSizeFilter] = useState<SizeFilterOption>("any");
  const [searchPerson, setSearchPerson] = useState("");
  const [searchSource, setSearchSource] = useState<SourceFilterOption>("any");
  const [searchTitleOnly, setSearchTitleOnly] = useState(false);
  const [searchTodo, setSearchTodo] = useState<TodoFilterOption>("any");
  const [askAiState, setAskAiState] = useState<{
    open: boolean;
    initialQuestion?: string;
    targetFileIds?: string[];
    targetLabel?: string;
  } | null>(null);
  const [projects, setProjects] = useState<ProjectWorkspace[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [newProjectName, setNewProjectName] = useState("");
  const [creatingProject, setCreatingProject] = useState(false);
  const [sharedDrives, setSharedDrives] = useState<SharedDriveItem[]>([]);
  const [selectedSharedDriveId, setSelectedSharedDriveId] = useState<string | null>(null);
  const [newSharedDriveName, setNewSharedDriveName] = useState("");
  const [creatingSharedDrive, setCreatingSharedDrive] = useState(false);
  const [sdMemberEmail, setSdMemberEmail] = useState("");
  const [sdMemberRole, setSdMemberRole] = useState<"manager" | "contentManager" | "contributor" | "commenter" | "viewer">("contributor");
  const [syncingBotInbox, setSyncingBotInbox] = useState(false);
  const [pwaInstallPrompt, setPwaInstallPrompt] = useState<{
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: string }>;
  } | null>(null);

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setPwaInstallPrompt(
        e as unknown as {
          prompt: () => Promise<void>;
          userChoice: Promise<{ outcome: string }>;
        }
      );
    };
    const onAppInstalled = () => setPwaInstallPrompt(null);
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onAppInstalled);
    };
  }, []);
  const [computers, setComputers] = useState<ComputerDevice[]>([]);
  const [desktopModalOpen, setDesktopModalOpen] = useState(false);
  const [syncingComputerId, setSyncingComputerId] = useState<string | null>(null);
  const [shareFolderTarget, setShareFolderTarget] = useState<TDriveFolder | null>(null);
  const [offlineIds, setOfflineIds] = useState<Set<string>>(new Set());
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const localSyncInputRef = useRef<HTMLInputElement>(null);
  const pendingComputerSyncRef = useRef<{ devId: string; folderId: string } | null>(null);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem("tdrive-recent-searches");
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });
  const [instantResults, setInstantResults] = useState<TDriveFile[]>([]);
  const [searchDropdownOpen, setSearchDropdownOpen] = useState(false);
  const [advSearchOpen, setAdvSearchOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  // Data
  const [files, setFiles] = useState<TDriveFile[]>([]);
  const [folders, setFolders] = useState<TDriveFolder[]>([]);
  const [breadcrumbs, setBreadcrumbs] = useState<Array<{ id: string; name: string }>>([]);
  const [storageSummary, setStorageSummary] = useState<StorageSummary | null>(null);
  const storageSummaryRef = useRef<StorageSummary | null>(null);
  const [connectedApps, setConnectedApps] = useState<Record<string, ConnectedAppState>>(() =>
    loadConnectedAppsState()
  );
  const [loadingData, setLoadingData] = useState(false);

  // Selection & Modals
  const [selectedItems, setSelectedItems] = useState<SelectedItem[]>([]);
  const selected = selectedItems.length === 1 ? selectedItems[0] : null;
  const setSelected = useCallback((item: SelectedItem | null) => {
    setSelectedItems(item ? [item] : []);
  }, []);
  const isItemSelected = useCallback(
    (kind: "file" | "folder", id: string) =>
      selectedItems.some((s) => s.kind === kind && s.item._id === id),
    [selectedItems]
  );
  const handleSelectItem = useCallback((e: React.MouseEvent, item: SelectedItem) => {
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) {
      setSelectedItems((prev) => {
        const exists = prev.some((s) => s.kind === item.kind && s.item._id === item.item._id);
        return exists
          ? prev.filter((s) => !(s.kind === item.kind && s.item._id === item.item._id))
          : [...prev, item];
      });
    } else {
      setSelectedItems([item]);
    }
  }, []);
  const [previewFile, setPreviewFile] = useState<TDriveFile | null>(null);
  const [shareFile, setShareFile] = useState<TDriveFile | null>(null);
  const [moveTargets, setMoveTargets] = useState<SelectedItem[] | null>(null);
  const [editorModal, setEditorModal] = useState<
    | { kind: "doc" | "sheet" | "slide" | "form" | "drawing" | "vid"; mode: "create" }
    | { kind: "doc" | "sheet" | "slide" | "form" | "drawing" | "vid"; mode: "edit"; file: TDriveFile }
    | null
  >(null);
  const [companionTab, setCompanionTab] = useState<CompanionKind | null>(null);
  const [shortcutFile, setShortcutFile] = useState<TDriveFile | null>(null);
  const [shortcutDestId, setShortcutDestId] = useState<string>("/");
  const [syncingVault, setSyncingVault] = useState(false);
  const initialVaultSyncDoneRef = useRef(false);
  const [storageCategoryFilter, setStorageCategoryFilter] = useState<
    "all" | "image" | "video" | "pdf" | "text" | "other"
  >("all");
  const [hoveredFile, setHoveredFile] = useState<{
    file: TDriveFile;
    x: number;
    y: number;
  } | null>(null);
  const altVChordRef = useRef<number>(0);
  const [menuAnchor, setMenuAnchor] = useState<{
    item: SelectedItem;
    x: number;
    y: number;
  } | null>(null);
  const [promptModal, setPromptModal] = useState<
    | { kind: "create-folder"; value: string }
    | { kind: "rename"; target: SelectedItem; value: string }
    | null
  >(null);
  const [promptError, setPromptError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<
    | { kind: "single"; target: SelectedItem }
    | { kind: "bulk"; items: SelectedItem[] }
    | { kind: "empty-trash" }
    | null
  >(null);
  const copiedFileRef = useRef<TDriveFile | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const suppressNextSlashRef = useRef(false);

  // Upload state & Drag-drop
  const [uploads, setUploads] = useState<UploadTaskItem[]>([]);
  const [uploadsCollapsed, setUploadsCollapsed] = useState(false);
  const uploadControllersRef = useRef<Record<string, AbortController>>({});
  const pauseFlagsRef = useRef<Record<string, boolean>>({});
  const uploadMetaRef = useRef<
    Record<string, { sessionId?: string; partSize?: number; totalParts?: number }>
  >({});
  const [isDragging, setIsDragging] = useState(false);
  const dragCounter = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const resumeFileInputRef = useRef<HTMLInputElement>(null);
  const pendingResumeTaskRef = useRef<UploadTaskItem | null>(null);

  // User Preferences (Light/Dark, Density, Start page, Open PDFs, Toasts)
  const [prefs, setPrefs] = useState<TDrivePreferences>(() => {
    try {
      const raw = localStorage.getItem("tdrive-prefs");
      if (raw) {
        return {
          appearance: "light",
          density: "comfortable",
          startPage: "home",
          openPdfs: "preview",
          toastNotifications: true,
          previewCards: true,
          ...JSON.parse(raw),
        };
      }
    } catch {
      // ignore storage errors
    }
    return {
      appearance: "light",
      density: "comfortable",
      startPage: "home",
      openPdfs: "preview",
      toastNotifications: true,
      previewCards: true,
    };
  });

  const updatePrefs = useCallback((patch: Partial<TDrivePreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem("tdrive-prefs", JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const notifySuccess = useCallback(
    (msg: string) => {
      if (prefs.toastNotifications !== false) toast.success(msg);
    },
    [prefs.toastNotifications]
  );

  const notifyInfo = useCallback(
    (msg: string) => {
      if (prefs.toastNotifications !== false) toast.info(msg);
    },
    [prefs.toastNotifications]
  );

  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const sync = () => {
      const isDark =
        prefs.appearance === "dark" ||
        (prefs.appearance === "system" && Boolean(mq?.matches));
      root.classList.toggle("tdrive-dark", isDark);
    };
    sync();
    if (prefs.appearance === "system" && mq) {
      mq.addEventListener("change", sync);
      return () => mq.removeEventListener("change", sync);
    }
  }, [prefs.appearance]);

  const rowPadClass =
    prefs.density === "compact"
      ? "py-1"
      : prefs.density === "cosy"
      ? "py-2"
      : "py-2.5";

  const openFileItem = useCallback(
    (file: TDriveFile) => {
      const kind = getFileKind(file);
      if (kind === "sheet" || kind === "slide" || kind === "form" || kind === "drawing" || kind === "vid") {
        setEditorModal({ kind, mode: "edit", file });
        return;
      }
      if (prefs.openPdfs === "new-tab" && kind === "pdf") {
        window.open(getPreviewUrl(file._id), "_blank", "noopener,noreferrer");
      } else {
        setPreviewFile(file);
      }
    },
    [prefs.openPdfs]
  );

  const getUserRoleForFile = useCallback(
    (file: TDriveFile): "owner" | "editor" | "commenter" | "viewer" => {
      if (!user || file.metadata.owner === user._id) return "owner";
      const grant = file.metadata.sharedWith?.find((g) => g.userId === user._id);
      return grant?.role || "viewer";
    },
    [user]
  );

  const canDownloadFile = useCallback(
    (file: TDriveFile) => {
      const role = getUserRoleForFile(file);
      return (
        role === "owner" ||
        role === "editor" ||
        file.metadata.viewersCanDownload !== false
      );
    },
    [getUserRoleForFile]
  );

  // Determine active route view
  const activeView: ActiveView = useMemo(() => {
    const p = location.pathname;
    if (p.startsWith("/folder/")) return "folder";
    if (p.startsWith("/my-drive")) return "my-drive";
    if (p.startsWith("/shared-drives")) return "shared-drives";
    if (p.startsWith("/projects")) return "projects";
    if (p.startsWith("/computers")) return "computers";
    if (p.startsWith("/shared-with-me")) return "shared-with-me";
    if (p.startsWith("/recent")) return "recent";
    if (p.startsWith("/starred")) return "starred";
    if (p.startsWith("/spam")) return "spam";
    if (p.startsWith("/trash")) return "trash";
    if (p.startsWith("/storage")) return "storage";
    if (p.startsWith("/search")) return "search";
    if (p.startsWith("/settings")) return "settings";
    return "home";
  }, [location.pathname]);

  const lang: TDriveLanguage =
    prefs.language || (user?.preferredLanguage as TDriveLanguage) || "en";

  useEffect(() => {
    listOfflineEntries()
      .then((rows) => setOfflineIds(new Set(rows.map((r) => r.fileId))))
      .catch(() => {});
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  const currentFolderId = activeView === "folder" ? params.id || "/" : "/";

  // Boot session + Telegram gate check (passwordless: Bot Token + optional Chat ID only)
  const makeLocalUser = (chatConfigured: boolean): TDriveUser => ({
    _id: "local-vault",
    email: "vault@tdrive.local",
    emailVerified: true,
    totpEnabled: false,
    telegramConfigured: true,
    createdAt: new Date().toISOString(),
    ...(chatConfigured ? {} : {}),
  });

  const loadBoot = useCallback(async () => {
    const fallbackLocalMode = () => {
      const saved = readLocalVaultConfig();
      if (saved) {
        setUser(makeLocalUser(Boolean(saved.chatId)));
        setTgStatus({
          configured: true,
          userConfigured: true,
          chatConfigured: Boolean(saved.chatId),
          botUsername: saved.botUsername,
          frontendOnly: true,
        });
      } else {
        setUser(null);
        setTgStatus({ configured: false, userConfigured: false, frontendOnly: true });
      }
    };

    try {
      let u: TDriveUser;
      try {
        u = await getUserAPI();
      } catch (err) {
        const status = (err as { response?: { status?: number; data?: unknown } })?.response?.status;
        const data = (err as { response?: { data?: unknown } })?.response?.data;
        if (status === 401) {
          const guest = await guestSessionAPI();
          u = guest.user;
        } else if (!status || status === 404 || status === 405 || isHtmlLikePayload(data)) {
          fallbackLocalMode();
          return;
        } else {
          throw err;
        }
      }

      if (isHtmlLikePayload(u) || !u || typeof u !== "object") {
        fallbackLocalMode();
        return;
      }

      const status = await getTelegramStatusAPI();
      if (isHtmlLikePayload(status) || !status || typeof status !== "object") {
        fallbackLocalMode();
        return;
      }

      setUser(u);
      setTgStatus(status);
      if (status.configured) {
        listProjectsAPI().then(setProjects).catch(() => {});
      }
    } catch {
      fallbackLocalMode();
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    loadBoot();
  }, [loadBoot]);

  const refreshStorageInFlightRef = useRef<Promise<void> | null>(null);
  const refreshStorage = useCallback(async () => {
    if (tgStatus?.frontendOnly) return;
    if (refreshStorageInFlightRef.current) {
      return refreshStorageInFlightRef.current;
    }
    const p = (async () => {
      try {
        const [summary, rootFlds] = await Promise.all([
          getStorageSummaryAPI(),
          listFoldersAPI({ parent: "/", sortBy: "alp_asc" }),
        ]);
        storageSummaryRef.current = summary;
        setStorageSummary(summary);
        setSidebarFolders(rootFlds);
      } catch {
        // ignore non-critical meter error
      } finally {
        refreshStorageInFlightRef.current = null;
      }
    })();
    refreshStorageInFlightRef.current = p;
    return p;
  }, [tgStatus?.frontendOnly]);

  useEffect(() => {
    if (activeView !== "search") {
      setSearchInput("");
      setInstantResults([]);
    }
  }, [activeView]);

  const refreshView = useCallback(async () => {
    if (!tgStatus?.configured || tgStatus.frontendOnly) return;
    setLoadingData(true);
    setSelected(null);
    try {
      if (activeView === "home") {
        const [list, flds] = await Promise.all([
          getQuickFilesAPI(showAllHome ? 50 : 12),
          listFoldersAPI({ parent: "/", sortBy: "date_desc" }),
        ]);
        setFiles(list);
        setFolders(flds.slice(0, 4));
        setBreadcrumbs([]);
      } else if (activeView === "my-drive" || activeView === "folder") {
        const [fls, flds] = await Promise.all([
          listFilesAPI({ parent: currentFolderId, sortBy, limit: 200 }),
          listFoldersAPI({ parent: currentFolderId, sortBy }),
        ]);
        setFiles(fls);
        setFolders(flds);
        if (activeView === "folder" && params.id) {
          const info = await getFolderInfoAPI(params.id);
          const trail: Array<{ id: string; name: string }> = [];
          for (const pid of info.parentList) {
            if (pid === "/") continue;
            try {
              const pInfo = await getFolderInfoAPI(pid);
              trail.push({ id: pInfo._id, name: pInfo.name });
            } catch {
              // ignore missing ancestor
            }
          }
          trail.push({ id: info._id, name: info.name });
          setBreadcrumbs(trail);
        } else {
          setBreadcrumbs([]);
        }
      } else if (activeView === "shared-with-me") {
        const [fls, flds] = await Promise.all([
          getSharedWithMeAPI(),
          getSharedFoldersAPI(),
        ]);
        setFiles(fls);
        setFolders(flds);
        setBreadcrumbs([]);
      } else if (activeView === "shared-drives") {
        const sds = await listSharedDrivesAPI();
        setSharedDrives(sds);
        const targetSd = selectedSharedDriveId || sds[0]?._id || null;
        if (targetSd && targetSd !== selectedSharedDriveId) {
          setSelectedSharedDriveId(targetSd);
        }
        if (targetSd) {
          const fls = await listFilesAPI({ sharedDriveId: targetSd, sortBy, limit: 200 });
          setFiles(fls);
        } else {
          setFiles([]);
        }
        setFolders([]);
        setBreadcrumbs([]);
      } else if (activeView === "projects") {
        const projs = await listProjectsAPI();
        setProjects(projs);
        const targetProj = selectedProjectId || projs[0]?._id || null;
        if (targetProj && targetProj !== selectedProjectId) {
          setSelectedProjectId(targetProj);
        }
        if (targetProj) {
          const [fls, flds] = await Promise.all([
            listFilesAPI({ projectId: targetProj, sortBy, limit: 200 }),
            listFoldersAPI({ projectId: targetProj, sortBy }),
          ]);
          setFiles(fls);
          setFolders(flds);
        } else {
          setFiles([]);
          setFolders([]);
        }
        setBreadcrumbs([]);
      } else if (activeView === "computers") {
        const devs = await listComputersAPI();
        setComputers(devs);
        setFiles([]);
        setFolders([]);
        setBreadcrumbs([]);
      } else if (activeView === "spam") {
        const fls = await listFilesAPI({ spamMode: true, sortBy, limit: 200 });
        setFiles(fls);
        setFolders([]);
        setBreadcrumbs([]);
      } else if (activeView === "recent") {
        const list = await getRecentFilesAPI(100);
        setFiles(list);
        setFolders([]);
        setBreadcrumbs([]);
      } else if (activeView === "starred") {
        const [fls, flds] = await Promise.all([
          getStarredFilesAPI(),
          listFoldersAPI({ starredMode: true, sortBy }),
        ]);
        setFiles(fls);
        setFolders(flds);
        setBreadcrumbs([]);
      } else if (activeView === "trash") {
        const [fls, flds] = await Promise.all([
          listFilesAPI({ trashMode: true, sortBy, limit: 200 }),
          listFoldersAPI({ trashMode: true, sortBy }),
        ]);
        setFiles(fls);
        setFolders(flds);
        setBreadcrumbs([]);
      } else if (activeView === "storage") {
        const list = await listFilesAPI({
          location: "my-drive",
          typeFilter:
            storageCategoryFilter === "all" ? undefined : storageCategoryFilter,
          sortBy: "size_desc",
          limit: 200,
        });
        setFiles(list);
        setFolders([]);
        setBreadcrumbs([]);
      } else if (activeView === "search") {
        const q = safeDecodeURIComponent(params.query || "");
        setSearchInput(q);
        const minSize =
          searchSizeFilter === "1to19mb"
            ? 1024 * 1024
            : searchSizeFilter === "gt19mb"
            ? 19 * 1024 * 1024
            : undefined;
        const maxSize =
          searchSizeFilter === "lt1mb"
            ? 1024 * 1024 - 1
            : searchSizeFilter === "1to19mb"
            ? 19 * 1024 * 1024
            : undefined;
        const [fls, flds] = await Promise.all([
          listFilesAPI({
            search: q || undefined,
            trashMode: searchLocation === "trash",
            starredMode: searchLocation === "starred",
            location: searchLocation,
            person: searchPerson || undefined,
            source: searchSource,
            titleOnly: searchTitleOnly,
            todo: searchTodo,
            dateFilter: searchDateFilter,
            minSize,
            maxSize,
            typeFilter,
            sortBy,
            limit: 200,
          }),
          searchLocation === "shared"
            ? Promise.resolve([])
            : listFoldersAPI({
                search: q || undefined,
                trashMode: searchLocation === "trash",
                starredMode: searchLocation === "starred",
                sortBy,
              }),
        ]);
        setFiles(fls);
        setFolders(flds);
        setBreadcrumbs([]);
      }
      if (activeView === "storage" || !storageSummaryRef.current) {
        void refreshStorage();
      }
    } catch {
      toast.error("Failed to load files from T-Drive.");
    } finally {
      setLoadingData(false);
    }
  }, [
    tgStatus?.configured,
    activeView,
    currentFolderId,
    params.id,
    params.query,
    sortBy,
    showAllHome,
    searchLocation,
    searchDateFilter,
    searchSizeFilter,
    searchPerson,
    searchSource,
    searchTitleOnly,
    searchTodo,
    typeFilter,
    storageCategoryFilter,
    selectedProjectId,
    selectedSharedDriveId,
    refreshStorage,
  ]);

  useEffect(() => {
    refreshView();
  }, [refreshView]);

  const handleToggleOffline = useCallback(
    async (file: TDriveFile) => {
      if (offlineIds.has(file._id)) {
        await removeOfflineFile(file._id);
        setOfflineIds((prev) => {
          const next = new Set(prev);
          next.delete(file._id);
          return next;
        });
        notifyInfo(`Removed "${file.filename}" from offline storage`);
      } else {
        try {
          notifyInfo(`Caching "${file.filename}" offline...`);
          const res = await fetch(getDownloadUrl(file._id), { credentials: "include" });
          if (!res.ok) throw new Error("Download failed");
          const blob = await res.blob();
          await saveOfflineFile(
            file._id,
            file.filename,
            file.metadata.mimeType || "application/octet-stream",
            blob
          );
          setOfflineIds((prev) => {
            const next = new Set(prev);
            next.add(file._id);
            return next;
          });
          if (prefs.navigationSounds) playNavChime("done");
          notifySuccess(`"${file.filename}" is now available offline`);
        } catch {
          toast.error("Could not cache file for offline access.");
        }
      }
    },
    [offlineIds, prefs.navigationSounds, notifyInfo, notifySuccess]
  );

  const handleDismissSuggestion = async (file: TDriveFile) => {
    try {
      await dismissSuggestionAPI(file._id, true);
      setFiles((p) => p.filter((f) => f._id !== file._id));
      notifyInfo(`Hid suggestion "${file.filename}" from Home`);
    } catch {
      toast.error("Could not dismiss suggestion.");
    }
  };

  const handleToggleSpam = async (file: TDriveFile, spam: boolean) => {
    try {
      await setFileSpamAPI(file._id, spam);
      notifySuccess(spam ? `Moved "${file.filename}" to Spam` : `Restored "${file.filename}" from Spam`);
      void refreshStorage();
      refreshView();
    } catch {
      toast.error("Failed to update spam status.");
    }
  };

  const handleStartComputerSync = async (existingDevice?: ComputerDevice) => {
    const picker = (window as unknown as {
      showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>;
    }).showDirectoryPicker;
    if (picker) {
      try {
        const dirHandle = await picker();
        const folderName = dirHandle.name || "SyncedFolder";
        const dev =
          existingDevice ||
          (await registerComputerAPI(
            window.navigator.platform || "My Computer",
            folderName
          ));
        setSyncingComputerId(dev._id);
        let syncedCount = 0;
        for await (const entry of (
          dirHandle as unknown as {
            values: () => AsyncIterable<FileSystemHandle>;
          }
        ).values()) {
          if (entry.kind === "file") {
            const fh = entry as FileSystemFileHandle;
            const fileObj = await fh.getFile();
            await uploadFileAPI(fileObj, dev.rootFolderId);
            syncedCount++;
          }
        }
        await pingComputerSyncAPI(dev._id, syncedCount);
        notifySuccess(`Synced ${syncedCount} file(s) from "${folderName}" to Telegram`);
        void refreshStorage();
        await refreshView();
      } catch (err) {
        if ((err as { name?: string })?.name !== "AbortError") {
          toast.error("Local folder sync failed.");
        }
      } finally {
        setSyncingComputerId(null);
      }
    } else if (existingDevice) {
      pendingComputerSyncRef.current = {
        devId: existingDevice._id,
        folderId: existingDevice.rootFolderId,
      };
      localSyncInputRef.current?.click();
    } else {
      const dev = await registerComputerAPI(
        window.navigator.platform || "My Computer",
        "BrowserSyncFolder"
      );
      pendingComputerSyncRef.current = { devId: dev._id, folderId: dev.rootFolderId };
      localSyncInputRef.current?.click();
    }
  };

  const handleSyncVault = useCallback(
    async (quiet = false) => {
      try {
        setSyncingVault(true);
        const res = await syncTelegramVaultAPI();
        if (res.syncedFiles > 0 || res.syncedFolders > 0) {
          notifySuccess(
            `Synced ${res.syncedFiles} file(s) and ${res.syncedFolders} folder(s) from Telegram vault`
          );
          void refreshStorage();
          await refreshView();
        } else if (!quiet) {
          notifyInfo(
            res.hasPinnedManifest
              ? "Vault is already up to date with Telegram."
              : "No cross-device manifest found in this Telegram group yet — upload a file on your other device with the updated T-Drive to pin it."
          );
        }
      } catch {
        if (!quiet) toast.error("Could not sync vault from Telegram.");
      } finally {
        setSyncingVault(false);
      }
    },
    [refreshView, refreshStorage, notifyInfo, notifySuccess]
  );

  // Automatic initial cross-device vault sync + restore interrupted uploads on load (notify once per session)
  useEffect(() => {
    if (
      tgStatus?.configured &&
      !tgStatus.frontendOnly &&
      !initialVaultSyncDoneRef.current
    ) {
      initialVaultSyncDoneRef.current = true;
      if (tgStatus.chatConfigured !== false) {
        void handleSyncVault(true);
      }
      void getResumableSessionsAPI()
        .then((sessions) => {
          let dismissed = new Set<string>();
          try {
            const raw = window.localStorage.getItem("tdrive.dismissedUploadSessions");
            if (raw) {
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed)) dismissed = new Set(parsed.map(String));
            }
          } catch {
            // ignore storage errors
          }
          const alreadyDismissedIds = sessions
            .filter((s) => dismissed.has(s.sessionId))
            .map((s) => s.sessionId);
          if (alreadyDismissedIds.length) {
            void dismissResumableSessionsAPI(alreadyDismissedIds).catch(() => {});
          }
          const unseen = sessions.filter((s) => !dismissed.has(s.sessionId));
          if (!unseen.length) return;
          const unseenIds = unseen.map((s) => s.sessionId);
          void dismissResumableSessionsAPI(unseenIds).catch(() => {});
          try {
            const merged = Array.from(new Set([...dismissed, ...unseenIds])).slice(-200);
            window.localStorage.setItem("tdrive.dismissedUploadSessions", JSON.stringify(merged));
          } catch {
            // ignore storage errors
          }
          setUploads((prev) => {
            const existingSids = new Set(prev.map((u) => u.sessionId).filter(Boolean));
            const recovered: UploadTaskItem[] = unseen
              .filter((s) => !existingSids.has(s.sessionId))
              .map((s) => {
                uploadMetaRef.current[`recover-${s.sessionId}`] = {
                  sessionId: s.sessionId,
                  partSize: s.partSize,
                  totalParts: s.totalParts,
                };
                return {
                  id: `recover-${s.sessionId}`,
                  name: s.filename,
                  size: s.totalSize,
                  progress: s.totalSize
                    ? Math.min(99, Math.round((s.uploadedBytes / s.totalSize) * 100))
                    : 0,
                  status: "interrupted",
                  parent: s.parent || "/",
                  sessionId: s.sessionId,
                  partSize: s.partSize,
                  partCount: s.totalParts,
                  currentPart: s.uploadedPartsCount,
                  uploadedPartIndices: s.uploadedPartIndices,
                };
              });
            return recovered.length ? [...prev, ...recovered] : prev;
          });
        })
        .catch(() => {});
    }
  }, [tgStatus?.configured, handleSyncVault]);

  // Instant search dropdown
  useEffect(() => {
    const q = searchInput.trim();
    if (!q || !tgStatus?.configured) {
      setInstantResults([]);
      return;
    }
    const timer = setTimeout(() => {
      getSuggestedFilesAPI(q, false)
        .then((res) => setInstantResults(res))
        .catch(() => setInstantResults([]));
    }, 200);
    return () => clearTimeout(timer);
  }, [searchInput, tgStatus?.configured]);

  // Filtered files by type chip
  const visibleFiles = useMemo(() => {
    if (typeFilter === "any") return files;
    return files.filter((f) => getFileKind(f) === typeFilter);
  }, [files, typeFilter]);

  // Storage view category filter
  const storageFilteredFiles = useMemo(() => {
    if (storageCategoryFilter === "all") return files;
    return files.filter((f) => {
      const k = getFileKind(f);
      if (storageCategoryFilter === "other") {
        return k !== "image" && k !== "video" && k !== "pdf" && k !== "text";
      }
      return k === storageCategoryFilter;
    });
  }, [files, storageCategoryFilter]);

  // Unified ordered rows for List view ("Folders: On top" vs "Mixed with files")
  const orderedListEntries = useMemo<SelectedItem[]>(() => {
    const folderEntries: SelectedItem[] =
      activeView === "home"
        ? []
        : folders.map((item) => ({ kind: "folder", item }));
    const fileEntries: SelectedItem[] = visibleFiles.map((item) => ({
      kind: "file",
      item,
    }));
    if (
      foldersOnTop ||
      (activeView !== "my-drive" && activeView !== "folder")
    ) {
      return [...folderEntries, ...fileEntries];
    }
    const combined = [...folderEntries, ...fileEntries];
    combined.sort((a, b) => {
      const nameA = (a.kind === "file" ? a.item.filename : a.item.name).toLowerCase();
      const nameB = (b.kind === "file" ? b.item.filename : b.item.name).toLowerCase();
      const dateA = new Date(
        a.kind === "file" ? a.item.uploadDate : a.item.updatedAt
      ).getTime();
      const dateB = new Date(
        b.kind === "file" ? b.item.uploadDate : b.item.updatedAt
      ).getTime();
      if (sortBy === "alp_asc") return nameA.localeCompare(nameB);
      if (sortBy === "alp_desc") return nameB.localeCompare(nameA);
      if (sortBy === "date_asc") return dateA - dateB;
      return dateB - dateA;
    });
    return combined;
  }, [activeView, folders, visibleFiles, foldersOnTop, sortBy]);

  const toggleViewMode = useCallback((mode: "list" | "grid") => {
    setViewMode(mode);
    localStorage.setItem("tdrive-view", mode);
  }, []);

  const saveRecentSearch = useCallback((term: string) => {
    const clean = term.trim();
    if (!clean) return;
    setRecentSearches((prev) => {
      const next = [clean, ...prev.filter((x) => x !== clean)].slice(0, 6);
      try {
        localStorage.setItem("tdrive-recent-searches", JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, []);

  // Upload handlers with Pause / Resume / Cancel / Retry support
  const runSingleUpload = async (taskId: string, file: File, targetParent: string) => {
    const controller = new AbortController();
    uploadControllersRef.current[taskId] = controller;
    pauseFlagsRef.current[taskId] = false;
    const useResumable = file.size > 512 * 1024;

    setUploads((prev) => {
      const exists = prev.some((u) => u.id === taskId);
      if (exists) {
        return prev.map((u) =>
          u.id === taskId ? { ...u, status: "uploading", error: undefined } : u
        );
      }
      return [
        {
          id: taskId,
          name: file.name,
          size: file.size,
          progress: 0,
          status: "uploading",
          file,
          parent: targetParent,
          partCount: Math.max(1, Math.ceil(file.size / (4 * 1024 * 1024))),
          currentPart: 1,
        },
        ...prev,
      ];
    });

    try {
      if (!useResumable) {
        await uploadFileAPI(
          file,
          targetParent,
          (pct) => {
            setUploads((prev) =>
              prev.map((u) => (u.id === taskId ? { ...u, progress: pct } : u))
            );
          },
          controller.signal
        );
      } else {
        // Pre-hash files <= 150 MB to unlock instant 0-byte SHA-256 deduplication; stream larger files concurrently
        const shaPromise = computeFileSha256Hex(file);
        const preSha = file.size <= 150 * 1024 * 1024 ? await shaPromise : undefined;
        let meta = uploadMetaRef.current[taskId] || {};
        let uploadedSet = new Set<number>();

        if (!meta.sessionId) {
          const initRes = await initResumableUploadAPI({
            filename: file.name,
            parent: targetParent,
            mimeType: file.type || undefined,
            totalSize: file.size,
            sha256: preSha,
            parallel: true,
          });
          if (initRes.deduplicated && initRes.file) {
            delete uploadMetaRef.current[taskId];
            setUploads((prev) =>
              prev.map((u) =>
                u.id === taskId ? { ...u, progress: 100, status: "completed" } : u
              )
            );
            notifySuccess(`${file.name}: Instant vault match (0 bytes re-uploaded)`);
            void refreshStorage();
            refreshView();
            return;
          }
          meta = {
            sessionId: initRes.sessionId!,
            partSize: initRes.partSize!,
            totalParts: initRes.totalParts!,
          };
          uploadMetaRef.current[taskId] = meta;
          setUploads((prev) =>
            prev.map((u) =>
              u.id === taskId
                ? {
                    ...u,
                    sessionId: initRes.sessionId,
                    partSize: initRes.partSize,
                    partCount: initRes.totalParts,
                    currentPart: 1,
                  }
                : u
            )
          );
        } else {
          const statusRes = await getResumableStatusAPI(meta.sessionId);
          meta.partSize = statusRes.partSize;
          meta.totalParts = statusRes.totalParts;
          const indices =
            statusRes.uploadedPartIndices ??
            Array.from({ length: statusRes.uploadedPartsCount }, (_, i) => i);
          uploadedSet = new Set(indices);
        }

        const partSize = meta.partSize!;
        const totalParts = meta.totalParts!;
        const missingIndices: number[] = [];
        const partBytesDone: Record<number, number> = {};
        for (let idx = 0; idx < totalParts; idx++) {
          const len = Math.min(file.size, (idx + 1) * partSize) - idx * partSize;
          if (uploadedSet.has(idx)) {
            partBytesDone[idx] = len;
          } else {
            partBytesDone[idx] = 0;
            missingIndices.push(idx);
          }
        }

        const updateParallelProgress = (doneCount: number) => {
          const loadedSum = Object.values(partBytesDone).reduce((a, b) => a + b, 0);
          const pct = Math.min(99, Math.round((loadedSum / Math.max(1, file.size)) * 100));
          setUploads((prev) =>
            prev.map((u) =>
              u.id === taskId
                ? { ...u, progress: pct, currentPart: doneCount, partCount: totalParts }
                : u
            )
          );
        };

        let nextCursor = 0;
        let completedParts = uploadedSet.size;
        const PARALLEL_CHUNKS = Math.min(6, Math.max(1, missingIndices.length));

        const worker = async () => {
          while (nextCursor < missingIndices.length) {
            if (pauseFlagsRef.current[taskId] || controller.signal.aborted) {
              throw Object.assign(new Error("Paused"), { name: "CanceledError" });
            }
            const idx = missingIndices[nextCursor++];
            const start = idx * partSize;
            const end = Math.min(file.size, start + partSize);
            const blob = file.slice(start, end);
            const chunkLen = end - start;

            await uploadResumableChunkAPI(
              meta.sessionId!,
              idx,
              blob,
              (chunkPct) => {
                partBytesDone[idx] = Math.round(chunkLen * (chunkPct / 100));
                updateParallelProgress(completedParts);
              },
              controller.signal
            );
            partBytesDone[idx] = chunkLen;
            completedParts += 1;
            updateParallelProgress(completedParts);
          }
        };

        await Promise.all(Array.from({ length: PARALLEL_CHUNKS }, () => worker()));

        const shaHex = await shaPromise;
        await finalizeResumableUploadAPI(meta.sessionId!, shaHex);
        delete uploadMetaRef.current[taskId];
      }

      setUploads((prev) =>
        prev.map((u) =>
          u.id === taskId ? { ...u, progress: 100, status: "completed" } : u
        )
      );
      void refreshStorage();
      refreshView();
    } catch (err: unknown) {
      const e = err as {
        code?: string;
        name?: string;
        response?: { data?: { error?: string } };
      };
      if (e?.code === "ERR_CANCELED" || e?.name === "CanceledError") {
        if (pauseFlagsRef.current[taskId]) {
          setUploads((prev) =>
            prev.map((u) =>
              u.id === taskId ? { ...u, status: "paused", error: undefined } : u
            )
          );
          return;
        }
        const sid = uploadMetaRef.current[taskId]?.sessionId;
        if (sid) {
          void cancelResumableUploadAPI(sid).catch(() => {});
          delete uploadMetaRef.current[taskId];
        }
        setUploads((prev) =>
          prev.map((u) =>
            u.id === taskId ? { ...u, status: "cancelled", error: "Cancelled" } : u
          )
        );
        return;
      }
      const msg = e?.response?.data?.error || "Upload failed";
      setUploads((prev) =>
        prev.map((u) => (u.id === taskId ? { ...u, status: "error", error: msg } : u))
      );
      toast.error(`${file.name}: ${msg}`);
    } finally {
      delete uploadControllersRef.current[taskId];
    }
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const arr = Array.from(fileList);
    if (!arr.length) return;
    const targetParent = activeView === "folder" ? currentFolderId : "/";

    const remaining: File[] = [];
    for (const file of arr) {
      if (prefs.convertUploads && file.size <= 5 * 1024 * 1024) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith(".txt") || lower.endsWith(".csv")) {
          try {
            const raw = await file.text();
            if (lower.endsWith(".txt")) {
              const baseTitle = file.name.replace(/\.txt$/i, "");
              await createDocAPI(baseTitle, targetParent, raw, {
                extension: ".md",
                mimeType: "text/markdown",
              });
              notifySuccess(`Converted "${file.name}" to T-Drive Doc`);
              void refreshStorage();
              refreshView();
              continue;
            }
            if (lower.endsWith(".csv")) {
              const lines = raw.replace(/\r\n/g, "\n").split("\n");
              const cells: Record<string, string> = {};
              let maxCols = 8;
              lines.forEach((line, r) => {
                if (!line.length && r === lines.length - 1) return;
                const cols = parseCsvLine(line);
                if (cols.length > maxCols) maxCols = Math.min(26, cols.length);
                cols.forEach((v, c) => {
                  const clean = v.trim();
                  if (clean && c < 26) {
                    cells[`${String.fromCharCode(65 + c)}${r + 1}`] = clean;
                  }
                });
              });
              const baseTitle = file.name.replace(/\.csv$/i, "");
              await createDocAPI(
                baseTitle,
                targetParent,
                JSON.stringify({ cols: maxCols, rows: Math.max(20, lines.length + 5), cells }, null, 2),
                { extension: ".tsheet", mimeType: "application/vnd.tdrive-sheet" }
              );
              notifySuccess(`Converted "${file.name}" to T-Drive Sheet`);
              void refreshStorage();
              refreshView();
              continue;
            }
          } catch {
            // Fall through to standard binary upload if text conversion fails
          }
        }
      }
      remaining.push(file);
    }

    if (!remaining.length) return;

    // Pack multiple small files together into encrypted container(s) instead of sequential 1-by-1 Telegram calls
    const smallBatch = remaining.filter((f) => f.size <= 2 * 1024 * 1024);
    const largeFiles = remaining.filter((f) => f.size > 2 * 1024 * 1024);

    if (smallBatch.length >= 2) {
      await handleUploadFolder(
        smallBatch.map((f) => ({ file: f, relativePath: f.name }))
      );
    } else {
      largeFiles.unshift(...smallBatch);
    }

    let cursor = 0;
    const workers = Array.from({ length: Math.min(2, largeFiles.length) }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= largeFiles.length) return;
        const f = largeFiles[idx];
        const taskId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        await runSingleUpload(taskId, f, targetParent);
      }
    });
    await Promise.all(workers);
  };

  const handlePauseUpload = (taskId: string) => {
    pauseFlagsRef.current[taskId] = true;
    const ctrl = uploadControllersRef.current[taskId];
    if (ctrl) ctrl.abort();
  };

  const markUploadSessionsDismissed = (sessionIds: string[]) => {
    if (!sessionIds.length) return;
    try {
      const raw = window.localStorage.getItem("tdrive.dismissedUploadSessions");
      const existing = raw ? JSON.parse(raw) : [];
      const merged = Array.from(
        new Set([...(Array.isArray(existing) ? existing.map(String) : []), ...sessionIds])
      ).slice(-200);
      window.localStorage.setItem("tdrive.dismissedUploadSessions", JSON.stringify(merged));
    } catch {
      // ignore storage errors
    }
  };

  const handleCancelUpload = (taskId: string) => {
    pauseFlagsRef.current[taskId] = false;
    const ctrl = uploadControllersRef.current[taskId];
    if (ctrl) {
      ctrl.abort();
    } else {
      const sid = uploadMetaRef.current[taskId]?.sessionId;
      if (sid) {
        markUploadSessionsDismissed([sid]);
        void dismissResumableSessionsAPI([sid]).catch(() => {});
        void cancelResumableUploadAPI(sid).catch(() => {});
        delete uploadMetaRef.current[taskId];
      }
      setUploads((prev) =>
        prev
          .filter((u) => !(u.id === taskId && (u.status === "interrupted" || u.status === "paused")))
          .map((u) =>
            u.id === taskId ? { ...u, status: "cancelled", error: "Cancelled" } : u
          )
      );
    }
  };

  const handleRetryUpload = (task: UploadTaskItem) => {
    if (!task.file) return;
    void runSingleUpload(task.id, task.file, task.parent || "/");
  };

  const handleUploadFolder = async (
    fileList: FileList | Array<{ file: File; relativePath?: string }>
  ) => {
    const rawArr: Array<File | { file: File; relativePath?: string }> =
      fileList instanceof FileList ? Array.from(fileList) : fileList;
    const entries = rawArr.map((item) =>
      item instanceof File
        ? { file: item, relativePath: item.webkitRelativePath || item.name }
        : item
    );
    if (!entries.length) return;
    const targetParent = activeView === "folder" ? currentFolderId : "/";
    const taskId = `folder-${Date.now()}`;
    const totalBytes = entries.reduce((s, e) => s + e.file.size, 0);
    setUploads((prev) => [
      {
        id: taskId,
        name: `Batch (0 / ${entries.length.toLocaleString()} files)`,
        size: totalBytes,
        progress: 0,
        status: "uploading",
      },
      ...prev,
    ]);
    try {
      const res = await uploadFolderAPI(entries, targetParent, (pct, done, total) => {
        setUploads((prev) =>
          prev.map((u) =>
            u.id === taskId
              ? {
                  ...u,
                  progress: pct,
                  name:
                    done !== undefined && total !== undefined
                      ? `Batch (${done.toLocaleString()} / ${total.toLocaleString()} files)`
                      : u.name,
                }
              : u
          )
        );
      });
      setUploads((prev) =>
        prev.map((u) =>
          u.id === taskId
            ? {
                ...u,
                progress: 100,
                status: "completed",
                name: `Batch (${res.uploadedFiles.toLocaleString()} files)`,
              }
            : u
        )
      );
      const dedupNote =
        res.deduplicatedFiles > 0
          ? ` (${res.deduplicatedFiles.toLocaleString()} instant vault matches)`
          : "";
      notifySuccess(
        res.createdFolders > 0
          ? `Uploaded ${res.uploadedFiles.toLocaleString()} files across ${res.createdFolders} folders${dedupNote}`
          : `Uploaded ${res.uploadedFiles.toLocaleString()} files${dedupNote}`
      );
      void refreshStorage();
      refreshView();
    } catch {
      setUploads((prev) =>
        prev.map((u) =>
          u.id === taskId ? { ...u, status: "error", error: "Folder upload failed" } : u
        )
      );
      toast.error("Folder upload failed.");
    }
  };

  // Drag & Drop (supports both loose files AND nested folders via webkitGetAsEntry)
  const onDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current += 1;
    if (e.dataTransfer.types.includes("Files")) setIsDragging(true);
  };
  const onDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current -= 1;
    if (dragCounter.current <= 0) {
      dragCounter.current = 0;
      setIsDragging(false);
    }
  };
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current = 0;
    setIsDragging(false);
    const dtItems = e.dataTransfer.items;
    if (dtItems?.length) {
      const entries: FileSystemEntry[] = [];
      for (let i = 0; i < dtItems.length; i++) {
        const entry = dtItems[i].webkitGetAsEntry?.();
        if (entry) entries.push(entry);
      }
      if (entries.some((en) => en.isDirectory)) {
        const collected: Array<{ file: File; relativePath: string }> = [];
        const walkEntry = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
          if (entry.isFile) {
            const file = await new Promise<File>((resolve, reject) =>
              (entry as FileSystemFileEntry).file(resolve, reject)
            );
            collected.push({ file, relativePath: `${prefix}${entry.name}` });
          } else if (entry.isDirectory) {
            const reader = (entry as FileSystemDirectoryEntry).createReader();
            const readBatch = (): Promise<FileSystemEntry[]> =>
              new Promise((resolve, reject) => reader.readEntries(resolve, reject));
            while (true) {
              const children = await readBatch();
              if (!children.length) break;
              for (const child of children) {
                await walkEntry(child, `${prefix}${entry.name}/`);
              }
            }
          }
        };
        for (const rootEntry of entries) {
          await walkEntry(rootEntry, "");
        }
        if (collected.length) {
          void handleUploadFolder(collected);
          return;
        }
      }
    }
    if (e.dataTransfer.files?.length) {
      void handleUploadFiles(e.dataTransfer.files);
    }
  };

  const handleFileUpdated = useCallback(
    (updated: TDriveFile) => {
      setFiles((prev) => prev.map((f) => (f._id === updated._id ? updated : f)));
      if (selected?.kind === "file" && selected.item._id === updated._id) {
        setSelected({ kind: "file", item: updated });
      }
      if (previewFile?._id === updated._id) setPreviewFile(updated);
      if (shareFile?._id === updated._id) setShareFile(updated);
    },
    [selected, setSelected, previewFile, shareFile]
  );

  const handleToggleLock = useCallback(
    async (file: TDriveFile) => {
      try {
        const updated = await setFileLockAPI(file._id, !file.metadata.locked);
        handleFileUpdated(updated);
        toast.success(
          updated.metadata.locked ? `"${file.filename}" locked` : `"${file.filename}" unlocked`
        );
      } catch {
        toast.error("Could not update lock state.");
      }
    },
    [handleFileUpdated]
  );

  const handleSetFolderColor = useCallback(
    async (folder: TDriveFolder, color?: string) => {
      try {
        const updated = await setFolderColorAPI(folder._id, color);
        setFolders((prev) => prev.map((f) => (f._id === updated._id ? updated : f)));
        setSidebarFolders((prev) => prev.map((f) => (f._id === updated._id ? updated : f)));
        if (selected?.kind === "folder" && selected.item._id === updated._id) {
          setSelected({ kind: "folder", item: updated });
        }
      } catch {
        toast.error("Could not update folder colour.");
      }
    },
    [selected, setSelected]
  );

  // Item actions
  const handleToggleStar = useCallback(async (target: SelectedItem) => {
    try {
      if (target.kind === "file") {
        const updated = await starFileAPI(target.item._id, !target.item.metadata.starred);
        setFiles((prev) => prev.map((f) => (f._id === updated._id ? updated : f)));
        if (selected?.kind === "file" && selected.item._id === updated._id) {
          setSelected({ kind: "file", item: updated });
        }
        if (previewFile?._id === updated._id) setPreviewFile(updated);
        if (shareFile?._id === updated._id) setShareFile(updated);
      } else {
        const updated = await starFolderAPI(target.item._id, !target.item.starred);
        setFolders((prev) => prev.map((f) => (f._id === updated._id ? updated : f)));
        if (selected?.kind === "folder" && selected.item._id === updated._id) {
          setSelected({ kind: "folder", item: updated });
        }
      }
      if (activeView === "starred") refreshView();
    } catch {
      toast.error("Could not update star.");
    }
  }, [activeView, previewFile, refreshView, selected, setSelected, shareFile]);

  const handleTrash = async (target: SelectedItem) => {
    try {
      if (target.kind === "file") {
        await trashFileAPI(target.item._id);
      } else {
        await trashFolderAPI(target.item._id);
      }
      notifySuccess("Moved to Trash");
      void refreshStorage();
      refreshView();
    } catch {
      toast.error("Failed to move item to Trash.");
    }
  };

  const handleRestore = async (target: SelectedItem) => {
    try {
      if (target.kind === "file") {
        await restoreFileAPI(target.item._id);
      } else {
        await restoreFolderAPI(target.item._id);
      }
      notifySuccess("Restored from Trash");
      void refreshStorage();
      refreshView();
    } catch {
      toast.error("Failed to restore item.");
    }
  };

  const handleDeleteForever = async (target: SelectedItem) => {
    try {
      if (target.kind === "file") {
        const rep = await deleteFileAPI(target.item._id);
        if (rep.telegram.deletedFromTelegram) {
          notifySuccess(
            `Deleted "${rep.filename}" from Telegram (${rep.telegram.deletedParts} parts) & crypto-shredded.`
          );
        } else {
          toast.warn(
            `"${rep.filename}" crypto-shredded & metadata deleted, but ${rep.telegram.undeletableParts.length} Telegram part(s) exceeded Telegram's 48h delete limit (tombstone logged).`
          );
        }
      } else {
        const reps = await deleteFolderAPI(target.item._id);
        const allDeleted = reps.every((r) => r.telegram.deletedFromTelegram);
        notifySuccess(
          allDeleted
            ? `Folder deleted (${reps.length} file(s) removed from Telegram).`
            : `Folder crypto-shredded; some >48h Telegram messages recorded as tombstones.`
        );
      }
      void refreshStorage();
      refreshView();
    } catch {
      toast.error("Permanent delete failed.");
    }
  };

  const handleEmptyTrash = async () => {
    try {
      const reps = await deleteAllTrashAPI();
      notifySuccess(`Cleared storage (${reps.length} file(s) processed).`);
      void refreshStorage();
      refreshView();
    } catch {
      toast.error("Failed to empty trash.");
    }
  };

  const handlePromptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promptModal) return;
    const val = promptModal.value.trim();
    if (!val) {
      setPromptError(
        promptModal.kind === "create-folder"
          ? "Please enter a folder name."
          : "Please enter a valid name."
      );
      return;
    }
    setPromptError("");
    try {
      if (promptModal.kind === "create-folder") {
        const parent = activeView === "folder" ? currentFolderId : "/";
        await createFolderAPI(val, parent);
        notifySuccess(`Created folder "${val}"`);
        void refreshStorage();
        if (activeView === "home") navigate("/my-drive");
        else refreshView();
      } else {
        if (promptModal.target.kind === "file") {
          const updated = await renameFileAPI(promptModal.target.item._id, val);
          setFiles((prev) => prev.map((f) => (f._id === updated._id ? updated : f)));
          if (selected?.kind === "file" && selected.item._id === updated._id) {
            setSelected({ kind: "file", item: updated });
          }
          if (previewFile?._id === updated._id) setPreviewFile(updated);
          if (shareFile?._id === updated._id) setShareFile(updated);
        } else {
          const updated = await renameFolderAPI(promptModal.target.item._id, val);
          setFolders((prev) => prev.map((f) => (f._id === updated._id ? updated : f)));
          if (selected?.kind === "folder" && selected.item._id === updated._id) {
            setSelected({ kind: "folder", item: updated });
          }
          void refreshStorage();
        }
        notifySuccess("Renamed");
      }
      setPromptModal(null);
    } catch {
      toast.error("Action failed.");
    }
  };

  const handleCopyFile = useCallback(async (file: TDriveFile) => {
    try {
      notifyInfo(`Creating encrypted copy of "${file.filename}"...`);
      const copied = await copyFileAPI(file._id);
      notifySuccess(`Created "${copied.filename}"`);
      void refreshStorage();
      refreshView();
    } catch {
      toast.error("Could not create file copy.");
    }
  }, [notifyInfo, notifySuccess, refreshStorage, refreshView]);

  const executeConfirmedDelete = async () => {
    if (!confirmDelete) return;
    const action = confirmDelete;
    setConfirmDelete(null);
    if (action.kind === "single") {
      await handleDeleteForever(action.target);
    } else if (action.kind === "bulk") {
      await handleBulkDeleteForever(action.items);
    } else if (action.kind === "empty-trash") {
      await handleEmptyTrash();
    }
  };

  const handleLogout = async () => {
    await logoutAPI().catch(() => {});
    await clearOfflineCache().catch(() => {});
    clearLocalVaultConfig();
    try {
      localStorage.removeItem("tdrive-recent-searches");
    } catch {
      // ignore storage errors
    }
    setUser(null);
    setTgStatus({ configured: false, userConfigured: false });
  };

  const handleCopyShareLink = async (file: TDriveFile) => {
    try {
      const res = await makePublicAPI(file._id, false);
      const url = `${window.location.origin}/public-download/${res.file._id}/${res.linkToken}`;
      await navigator.clipboard.writeText(url);
      handleFileUpdated(res.file);
      notifySuccess("Share link copied to clipboard");
    } catch {
      toast.error("Could not copy share link.");
    }
  };

  const handleBulkTrash = useCallback(async () => {
    if (!selectedItems.length) return;
    try {
      await trashMultiAPI(selectedItems.map((s) => ({ type: s.kind, id: s.item._id })));
      notifySuccess(`Moved ${selectedItems.length} item(s) to Trash`);
      void refreshStorage();
      refreshView();
    } catch {
      toast.error("Failed to move selection to Trash.");
    }
  }, [notifySuccess, refreshStorage, refreshView, selectedItems]);

  const handleBulkSpam = async () => {
    const fileIds = selectedItems.filter((s) => s.kind === "file").map((s) => s.item._id);
    if (!fileIds.length) return;
    try {
      await setMultiSpamAPI(fileIds, activeView !== "spam");
      notifySuccess(
        activeView !== "spam"
          ? `Moved ${fileIds.length} file(s) to Spam`
          : `Restored ${fileIds.length} file(s) from Spam`
      );
      void refreshStorage();
      refreshView();
    } catch {
      toast.error("Failed to update spam status.");
    }
  };

  const handleBulkRestore = async () => {
    if (!selectedItems.length) return;
    try {
      await restoreMultiAPI(selectedItems.map((s) => ({ type: s.kind, id: s.item._id })));
      notifySuccess(`Restored ${selectedItems.length} item(s)`);
      void refreshStorage();
      refreshView();
    } catch {
      toast.error("Failed to restore selection.");
    }
  };

  const handleBulkDeleteForever = async (itemsToDelete?: SelectedItem[]) => {
    const list = itemsToDelete || selectedItems;
    if (!list.length) return;
    try {
      const reps = await deleteMultiAPI(
        list.map((s) => ({ type: s.kind, id: s.item._id }))
      );
      notifySuccess(`Permanently deleted (${reps.length} file(s) shredded).`);
      void refreshStorage();
      refreshView();
    } catch {
      toast.error("Permanent delete failed.");
    }
  };

  // Close menus on click outside + Drive keyboard shortcuts
  useEffect(() => {
    const close = () => {
      setMenuAnchor(null);
      setNewMenuOpen(false);
      setAccountMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      const anyModalOpen = Boolean(
        previewFile ||
          shareFile ||
          (moveTargets && moveTargets.length > 0) ||
          editorModal ||
          promptModal ||
          confirmDelete ||
          shortcutsOpen ||
          advSearchOpen ||
          askAiState?.open ||
          desktopModalOpen ||
          shareFolderTarget ||
          shortcutFile
      );

      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
        e.preventDefault();
        setShortcutsOpen((o) => !o);
        return;
      }
      if (inInput) {
        if (e.key === "Escape") {
          (e.target as HTMLElement).blur();
          setSearchDropdownOpen(false);
        }
        return;
      }

      if (e.key === "Escape") {
        setMenuAnchor(null);
        setNewMenuOpen(false);
        setAccountMenuOpen(false);
        setConfirmDelete(null);
        setPromptModal(null);
        setPromptError("");
        setShortcutsOpen(false);
        setAdvSearchOpen(false);
        setShortcutFile(null);
        setAskAiState(null);
        setDesktopModalOpen(false);
        setShareFolderTarget(null);
        setMoveTargets(null);
        if (!previewFile && !shareFile && !moveTargets?.length && !editorModal) {
          setSelectedItems([]);
        }
        return;
      }

      if (anyModalOpen) return;

      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        setNewMenuOpen((o) => !o);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "c") {
        e.preventDefault();
        setPromptModal({ kind: "create-folder", value: "" });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === "v") {
        e.preventDefault();
        setDetailsOpen((d) => !d);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === "r" && selected?.kind === "file") {
        e.preventDefault();
        setShortcutDestId("/");
        setShortcutFile(selected.item);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === "s" && selected?.kind === "file") {
        e.preventDefault();
        setShareFile(selected.item);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === "o" && selected?.kind === "file") {
        e.preventDefault();
        void handleToggleOffline(selected.item);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "v") {
        e.preventDefault();
        altVChordRef.current = Date.now();
        return;
      }
      if (Date.now() - altVChordRef.current < 1200) {
        const ch = e.key.toLowerCase();
        if (ch === "l") {
          e.preventDefault();
          altVChordRef.current = 0;
          toggleViewMode(viewMode === "list" ? "grid" : "list");
          return;
        }
        if (ch === "d") {
          e.preventDefault();
          altVChordRef.current = 0;
          setDetailsOpen((d) => !d);
          return;
        }
      }

      if (e.key === "F2" && selected) {
        e.preventDefault();
        const curName = selected.kind === "file" ? selected.item.filename : selected.item.name;
        setPromptModal({ kind: "rename", target: selected, value: curName });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && orderedListEntries.length > 0 && activeView !== "settings" && activeView !== "storage") {
        e.preventDefault();
        setSelectedItems(orderedListEntries);
        return;
      }
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && orderedListEntries.length > 0) {
        e.preventDefault();
        const curIdx = selected
          ? orderedListEntries.findIndex(
              (x) => x.kind === selected.kind && x.item._id === selected.item._id
            )
          : -1;
        const nextIdx =
          e.key === "ArrowDown"
            ? Math.min(orderedListEntries.length - 1, curIdx + 1)
            : Math.max(0, curIdx <= 0 ? 0 : curIdx - 1);
        setSelectedItems([orderedListEntries[nextIdx]]);
        return;
      }

      // First-letter jump navigation (with optional accessibility audio chime)
      if (
        e.key.length === 1 &&
        /^[a-z0-9]$/i.test(e.key) &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !["n", "v", "i", "s", "l"].includes(e.key.toLowerCase()) &&
        orderedListEntries.length > 0
      ) {
        const ch = e.key.toLowerCase();
        const curIdx = selected
          ? orderedListEntries.findIndex(
              (x) => x.kind === selected.kind && x.item._id === selected.item._id
            )
          : -1;
        const rotated = [
          ...orderedListEntries.slice(curIdx + 1),
          ...orderedListEntries.slice(0, curIdx + 1),
        ];
        const match = rotated.find((entry) => {
          const name = (entry.kind === "file" ? entry.item.filename : entry.item.name).toLowerCase();
          return name.startsWith(ch);
        });
        if (match) {
          setSelectedItems([match]);
          if (prefs.navigationSounds) playNavChime("jump");
          return;
        }
      }

      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen((o) => !o);
      } else if (e.key === "/") {
        e.preventDefault();
        suppressNextSlashRef.current = true;
        setTimeout(() => {
          searchInputRef.current?.focus();
          setTimeout(() => {
            suppressNextSlashRef.current = false;
          }, 150);
        }, 10);
      } else if (
        e.key.toLowerCase() === "l" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        selected?.kind === "file"
      ) {
        e.preventDefault();
        void handleToggleLock(selected.item);
      } else if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "c" &&
        selected?.kind === "file" &&
        !window.getSelection()?.toString()
      ) {
        copiedFileRef.current = selected.item;
        notifyInfo(`Copied "${selected.item.filename}" — press Ctrl+V to duplicate`);
      } else if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "v" &&
        copiedFileRef.current &&
        !["trash", "shared-with-me", "storage", "spam", "computers", "settings"].includes(activeView)
      ) {
        e.preventDefault();
        void handleCopyFile(copiedFileRef.current);
      } else if (e.key === "v" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        toggleViewMode(viewMode === "list" ? "grid" : "list");
      } else if (e.key === "i" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        setDetailsOpen((d) => !d);
      } else if (e.key === "n" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setNewMenuOpen((o) => !o);
      } else if (e.key === "s" && !e.ctrlKey && !e.metaKey && !e.altKey && selected) {
        e.preventDefault();
        void handleToggleStar(selected);
      } else if (e.key === "Enter" && selectedItems.length === 1) {
        const one = selectedItems[0];
        if (one.kind === "file") openFileItem(one.item);
        else if (activeView === "trash") {
          notifyInfo("Restore this folder first to open it.");
        } else navigate(`/folder/${one.item._id}`);
      } else if ((e.key === "Delete" || e.key === "Backspace") && selectedItems.length > 0) {
        e.preventDefault();
        if (activeView === "trash") {
          setConfirmDelete(
            selectedItems.length === 1
              ? { kind: "single", target: selectedItems[0] }
              : { kind: "bulk", items: selectedItems }
          );
        } else {
          void handleBulkTrash();
        }
      }
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    selectedItems,
    selected,
    previewFile,
    shareFile,
    moveTargets,
    editorModal,
    promptModal,
    advSearchOpen,
    confirmDelete,
    shortcutsOpen,
    askAiState,
    desktopModalOpen,
    shareFolderTarget,
    shortcutFile,
    activeView,
    viewMode,
    orderedListEntries,
    prefs.navigationSounds,
    openFileItem,
    toggleViewMode,
    navigate,
    notifyInfo,
    handleToggleLock,
    handleToggleOffline,
    handleToggleStar,
    handleCopyFile,
    handleBulkTrash,
  ]);

  if (booting) {
    return (
      <div className="min-h-screen bg-[#F8FAFD] flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <TDriveLogo size={42} />
          <p className="text-sm text-[#444746]">Connecting to T-Drive...</p>
        </div>
      </div>
    );
  }

  // Only require Bot Token to open T-Drive (no email/password login, Chat ID is optional)
  if (tgStatus && !tgStatus.configured) {
    return (
      <>
        <ToastContainer position="bottom-right" />
        <TelegramSetupGate
          onConnected={async (info) => {
            if (info?.frontendOnly) {
              setUser(makeLocalUser(Boolean(info.chatConfigured)));
              setTgStatus({
                configured: true,
                userConfigured: true,
                chatConfigured: Boolean(info.chatConfigured),
                botUsername: info.botUsername,
                frontendOnly: true,
              });
              toast.success(
                info.chatConfigured
                  ? "Telegram Bot connected! T-Drive is open."
                  : "Bot Token saved! T-Drive is open — Chat ID can be added anytime in Settings."
              );
              return;
            }
            const [u, st] = await Promise.all([getUserAPI(), getTelegramStatusAPI()]);
            setUser(u);
            setTgStatus(st);
            toast.success(
              st.chatConfigured === false
                ? "Bot connected! T-Drive is open — add a Chat ID in Settings whenever you're ready to upload."
                : "Telegram storage connected! Welcome to T-Drive."
            );
          }}
        />
      </>
    );
  }

  const navItems: Array<{
    key: ActiveView;
    label: string;
    path: string;
    icon: React.ReactNode;
    group: 1 | 2 | 3;
  }> = [
    { key: "home", label: tr(lang, "home"), path: "/home", icon: <Home className="w-[18px] h-[18px]" />, group: 1 },
    { key: "projects", label: tr(lang, "projects"), path: "/projects", icon: <Briefcase className="w-[18px] h-[18px]" />, group: 1 },
    { key: "my-drive", label: tr(lang, "myDrive"), path: "/my-drive", icon: <HardDrive className="w-[18px] h-[18px]" />, group: 2 },
    { key: "shared-drives", label: "Shared drives", path: "/shared-drives", icon: <Users className="w-[18px] h-[18px]" />, group: 2 },
    { key: "computers", label: tr(lang, "computers"), path: "/computers", icon: <Laptop className="w-[18px] h-[18px]" />, group: 2 },
    { key: "shared-with-me", label: tr(lang, "sharedWithMe"), path: "/shared-with-me", icon: <Users className="w-[18px] h-[18px]" />, group: 2 },
    { key: "recent", label: tr(lang, "recent"), path: "/recent", icon: <Clock className="w-[18px] h-[18px]" />, group: 2 },
    { key: "starred", label: tr(lang, "starred"), path: "/starred", icon: <Star className="w-[18px] h-[18px]" />, group: 2 },
    { key: "spam", label: tr(lang, "spam"), path: "/spam", icon: <ShieldAlert className="w-[18px] h-[18px]" />, group: 3 },
    { key: "trash", label: tr(lang, "trash"), path: "/trash", icon: <Trash2 className="w-[18px] h-[18px]" />, group: 3 },
    { key: "storage", label: tr(lang, "storage"), path: "/storage", icon: <Cloud className="w-[18px] h-[18px]" />, group: 3 },
  ];

  const storageBytes = storageSummary?.totalBytes ?? 0;
  // Calm logarithmic hairline indicator for Unlimited Telegram storage (never shows "full")
  const barPercent =
    storageBytes === 0
      ? 0
      : Math.min(18, Math.max(2, 4 + Math.log10(1 + storageBytes / (1024 * 1024 * 1024)) * 6));
  const chunkLimitLabel =
    storageSummary?.isLocalBotApi || tgStatus?.isLocalBotApi ? "up to 256 MB" : "≤19 MB";

  const openItemMenu = (e: React.MouseEvent, item: SelectedItem) => {
    e.stopPropagation();
    e.preventDefault();
    const x = Math.max(12, Math.min(e.clientX, window.innerWidth - 236));
    const y = Math.max(12, Math.min(e.clientY, window.innerHeight - 480));
    setSelected(item);
    setMenuAnchor({ item, x, y });
  };

  return (
    <div
      className="h-screen w-screen bg-[#F8FAFD] flex flex-col overflow-hidden text-[#1F1F1F]"
      onDragEnter={onDragEnter}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <ToastContainer position="bottom-left" autoClose={3500} />

      {/* Hidden inputs for file & folder upload */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) handleUploadFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        // @ts-ignore
        webkitdirectory="true"
        className="hidden"
        onChange={(e) => {
          if (e.target.files) handleUploadFolder(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={resumeFileInputRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files?.[0];
          const targetTask = pendingResumeTaskRef.current;
          pendingResumeTaskRef.current = null;
          e.target.value = "";
          if (!picked || !targetTask) return;
          if (picked.size !== targetTask.size) {
            toast.error(
              `Selected file size (${formatBytes(picked.size)}) does not match interrupted upload "${targetTask.name}" (${formatBytes(targetTask.size)}).`
            );
            return;
          }
          setUploads((prev) =>
            prev.map((u) => (u.id === targetTask.id ? { ...u, file: picked } : u))
          );
          void runSingleUpload(targetTask.id, picked, targetTask.parent || "/");
        }}
      />

      {/* TOP HEADER BAR */}
      <header className="h-16 px-2 sm:px-4 flex items-center justify-between gap-2 sm:gap-4 shrink-0 min-w-0">
        <div className="flex items-center gap-1 sm:gap-3 lg:w-[236px] shrink-0">
          <button
            onClick={() => setMobileNavOpen((s) => !s)}
            className="lg:hidden p-2 rounded-full hover:bg-[#E8EDF5] text-[#444746] shrink-0"
            aria-label="Toggle navigation"
          >
            <Menu className="w-5 h-5" />
          </button>
          <button
            onClick={() => navigate("/home")}
            className="flex items-center cursor-pointer shrink-0"
            aria-label="T-Drive home"
          >
            <TDriveLogo size={32} />
          </button>
        </div>

        {/* Center Pill Search Bar */}
        <div className="flex-1 min-w-0 max-w-[720px] relative">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setSearchDropdownOpen(false);
              saveRecentSearch(searchInput);
              navigate(`/search/${encodeURIComponent(searchInput.trim())}`);
            }}
            className="flex items-center bg-[#E9EEF6] focus-within:bg-white focus-within:shadow-md rounded-full h-11 sm:h-12 px-2 sm:px-3 border border-transparent focus-within:border-[#E1E5EA] transition min-w-0"
          >
            <button
              type="submit"
              className="p-1.5 sm:p-2 rounded-full hover:bg-black/5 text-[#444746] shrink-0"
              title="Search T-Drive"
            >
              <Search className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>
            <input
              ref={searchInputRef}
              type="text"
              value={searchInput}
              onFocus={() => setSearchDropdownOpen(true)}
              onBlur={() => setTimeout(() => setSearchDropdownOpen(false), 180)}
              onKeyDown={(e) => {
                if (suppressNextSlashRef.current && e.key === "/") {
                  e.preventDefault();
                  suppressNextSlashRef.current = false;
                }
              }}
              onChange={(e) => {
                let nextVal = e.target.value;
                if (suppressNextSlashRef.current) {
                  suppressNextSlashRef.current = false;
                  if (nextVal.startsWith("/")) {
                    nextVal = nextVal.slice(1);
                  }
                }
                setSearchInput(nextVal);
                setSearchDropdownOpen(true);
              }}
              placeholder={tr(lang, "searchPlaceholder")}
              className="flex-1 min-w-0 w-full bg-transparent px-1.5 sm:px-2 text-sm sm:text-[15px] text-[#1F1F1F] placeholder-[#444746] focus:outline-none"
            />
            {searchInput && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setSearchInput("");
                  setInstantResults([]);
                }}
                className="p-1 sm:p-1.5 rounded-full hover:bg-black/5 text-[#444746] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setAdvSearchOpen(true)}
              className="p-1.5 sm:p-2 rounded-full hover:bg-black/5 text-[#444746] shrink-0"
              title="Advanced search"
              aria-label="Advanced search"
            >
              <SlidersHorizontal className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>
          </form>

          {/* Instant search suggestions or Recent searches */}
          {searchDropdownOpen &&
            (instantResults.length > 0 || (!searchInput.trim() && recentSearches.length > 0)) && (
              <div className="absolute left-0 right-0 top-[50px] z-40 bg-white rounded-2xl shadow-xl border border-[#E1E5EA] overflow-hidden py-1.5">
                {!searchInput.trim() && recentSearches.length > 0 ? (
                  <>
                    <div className="px-4 py-1 text-[11px] font-medium text-[#444746]">
                      Recent searches
                    </div>
                    {recentSearches.map((term) => (
                      <button
                        key={term}
                        type="button"
                        onMouseDown={() => {
                          setSearchDropdownOpen(false);
                          setSearchInput(term);
                          navigate(`/search/${encodeURIComponent(term)}`);
                        }}
                        className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left text-sm text-[#1F1F1F]"
                      >
                        <Clock className="w-4 h-4 text-[#444746] shrink-0" />
                        <span className="truncate">{term}</span>
                      </button>
                    ))}
                  </>
                ) : (
                  instantResults.map((f) => (
                    <button
                      key={f._id}
                      type="button"
                      onMouseDown={() => {
                        setSearchDropdownOpen(false);
                        openFileItem(f);
                      }}
                      className="w-full px-4 py-2.5 flex items-center justify-between hover:bg-[#F0F4F9] text-left"
                    >
                      <span className="flex items-center gap-3 min-w-0">
                        <FileTypeIcon file={f} className="w-4 h-4 shrink-0" />
                        <span className="text-sm text-[#1F1F1F] truncate">{f.filename}</span>
                      </span>
                      <span className="text-xs text-[#444746] shrink-0 ml-3">
                        {formatShortDate(f.uploadDate)}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
        </div>

        {/* Right Header Controls (no bot/secret details exposed) */}
        <div className="flex items-center gap-0.5 sm:gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setAskAiState({ open: true })}
            className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-gradient-to-r from-[#EDF2FA] to-[#F3E8FD] hover:from-[#D3E3FD] hover:to-[#E9D5FF] text-[#0B57D0] text-xs font-medium transition mr-1"
            title="Ask T-Drive AI"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {tr(lang, "askAi")}
          </button>
          <button
            onClick={() => setShortcutsOpen(true)}
            className="hidden sm:inline-flex p-2.5 rounded-full hover:bg-[#E8EDF5] text-[#444746]"
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
          >
            <HelpCircle className="w-5 h-5" />
          </button>
          <button
            onClick={() => navigate("/settings")}
            className="p-2 sm:p-2.5 rounded-full hover:bg-[#E8EDF5] text-[#444746]"
            title="Settings"
            aria-label="Settings"
          >
            <Settings className="w-5 h-5" />
          </button>
          <div className="relative" onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => setAccountMenuOpen((o) => !o)}
              className="ml-1 w-9 h-9 rounded-full bg-[#0B57D0] text-white text-sm font-medium flex items-center justify-center hover:bg-[#0842A0]"
              title={user?.email || "Account"}
            >
              {(user?.email?.[0] || "T").toUpperCase()}
            </button>
            {accountMenuOpen && (
              <div className="absolute right-0 top-11 z-50 w-64 bg-white rounded-2xl shadow-xl border border-[#E1E5EA] p-3 text-sm">
                <div className="px-2 py-1.5 border-b border-[#E1E5EA]">
                  <p className="text-xs font-medium text-[#1F1F1F] truncate">{user?.email}</p>
                  <p className="text-[11px] text-[#444746] mt-0.5">
                    Stored free on Telegram
                  </p>
                </div>
                <button
                  onClick={() => {
                    setAccountMenuOpen(false);
                    navigate("/settings");
                  }}
                  className="mt-1.5 w-full px-2.5 py-2 rounded-lg hover:bg-[#F0F4F9] text-left text-xs font-medium text-[#1F1F1F]"
                >
                  Settings
                </button>
                <button
                  onClick={handleLogout}
                  className="w-full px-2.5 py-2 rounded-lg hover:bg-[#FCE8E6] text-left text-xs font-medium text-[#B3261E]"
                >
                  Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* BODY: LEFT SIDEBAR + MAIN WHITE CARD + DETAILS DRAWER */}
      <div className="flex-1 flex gap-3 px-4 pb-4 min-h-0 relative">
        {/* LEFT SIDEBAR */}
        <aside
          className={`${
            mobileNavOpen ? "fixed inset-y-16 left-0 z-40 bg-[#F8FAFD] px-4 py-2 shadow-xl" : "hidden"
          } lg:flex lg:static lg:shadow-none w-[236px] shrink-0 flex-col justify-between select-none`}
        >
          <div>
            {/* + New Elevated Pill Button */}
            <div className="relative mb-4" onClick={(e) => e.stopPropagation()}>
              <button
                onClick={() => setNewMenuOpen((o) => !o)}
                className="inline-flex items-center gap-3 px-5 py-3.5 rounded-2xl bg-white hover:bg-[#EDF1FA] shadow-md border border-[#E1E5EA]/60 text-sm font-medium text-[#1F1F1F] transition cursor-pointer"
              >
                <Plus className="w-5 h-5 text-[#1F1F1F]" />
                <span>{tr(lang, "newBtn")}</span>
              </button>

              {newMenuOpen && (
                <div className="absolute left-0 top-14 z-50 w-64 bg-white rounded-xl shadow-xl border border-[#E1E5EA] py-1.5 text-sm">
                  <button
                    onClick={() => {
                      setNewMenuOpen(false);
                      setPromptModal({ kind: "create-folder", value: "" });
                    }}
                    className="w-full px-4 py-2.5 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                  >
                    <FolderPlus className="w-4 h-4 text-[#444746]" />
                    <span>New folder</span>
                  </button>
                  <div className="my-1 border-t border-[#E1E5EA]" />
                  <button
                    onClick={() => {
                      setNewMenuOpen(false);
                      fileInputRef.current?.click();
                    }}
                    className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                  >
                    <Upload className="w-4 h-4 text-[#444746]" />
                    <span>File upload</span>
                  </button>
                  <button
                    onClick={() => {
                      setNewMenuOpen(false);
                      folderInputRef.current?.click();
                    }}
                    className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                  >
                    <FolderUp className="w-4 h-4 text-[#444746]" />
                    <span>Folder upload</span>
                  </button>
                  <div className="my-1 border-t border-[#E1E5EA]" />
                  {connectedApps["tdrive-docs"]?.enabled !== false && (
                    <button
                      onClick={() => {
                        setNewMenuOpen(false);
                        setEditorModal({ kind: "doc", mode: "create" });
                      }}
                      className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                    >
                      <FileText className="w-4 h-4 text-[#0B57D0]" />
                      <span>T-Drive Docs</span>
                    </button>
                  )}
                  {connectedApps["tdrive-sheets"]?.enabled !== false && (
                    <button
                      onClick={() => {
                        setNewMenuOpen(false);
                        setEditorModal({ kind: "sheet", mode: "create" });
                      }}
                      className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                    >
                      <Table2 className="w-4 h-4 text-[#188038]" />
                      <span>T-Drive Sheets</span>
                    </button>
                  )}
                  {connectedApps["tdrive-slides"]?.enabled !== false && (
                    <button
                      onClick={() => {
                        setNewMenuOpen(false);
                        setEditorModal({ kind: "slide", mode: "create" });
                      }}
                      className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                    >
                      <Presentation className="w-4 h-4 text-[#F29900]" />
                      <span>T-Drive Slides</span>
                    </button>
                  )}
                  {connectedApps["tdrive-forms"]?.enabled !== false && (
                    <button
                      onClick={() => {
                        setNewMenuOpen(false);
                        setEditorModal({ kind: "form", mode: "create" });
                      }}
                      className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                    >
                      <ClipboardList className="w-4 h-4 text-[#7627BB]" />
                      <span>T-Drive Forms</span>
                    </button>
                  )}
                  {connectedApps["tdrive-drawings"]?.enabled !== false && (
                    <button
                      onClick={() => {
                        setNewMenuOpen(false);
                        setEditorModal({ kind: "drawing", mode: "create" });
                      }}
                      className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                    >
                      <PenTool className="w-4 h-4 text-[#D93025]" />
                      <span>T-Drive Drawings</span>
                    </button>
                  )}
                  {connectedApps["tdrive-vids"]?.enabled !== false && (
                    <button
                      onClick={() => {
                        setNewMenuOpen(false);
                        setEditorModal({ kind: "vid", mode: "create" });
                      }}
                      className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                    >
                      <Film className="w-4 h-4 text-[#007B83]" />
                      <span>T-Drive Vids</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Grouped Navigation with expandable My Drive folder tree */}
            <nav className="space-y-0.5 text-[14px]">
              {navItems.map((item, idx) => {
                const prevGroup = idx > 0 ? navItems[idx - 1].group : item.group;
                const isActive =
                  item.key === activeView ||
                  (item.key === "my-drive" && activeView === "folder");
                return (
                  <React.Fragment key={item.key}>
                    {idx > 0 && item.group !== prevGroup && (
                      <div className="my-2.5 border-t border-[#E1E5EA]" />
                    )}
                    <div className="flex items-center">
                      {item.key === "my-drive" && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSidebarTreeOpen((o) => !o);
                          }}
                          className="p-1 -ml-2 mr-0.5 rounded-full hover:bg-[#E8EDF5] text-[#444746]"
                          title={sidebarTreeOpen ? "Collapse folders" : "Expand folders"}
                        >
                          {sidebarTreeOpen ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                      <button
                        onClick={() => {
                          setMobileNavOpen(false);
                          navigate(item.path);
                        }}
                        className={`flex-1 px-3.5 py-1.5 rounded-full flex items-center gap-3 transition cursor-pointer ${
                          isActive
                            ? "bg-[#C2E7FF] text-[#001D35] font-medium"
                            : "text-[#444746] hover:bg-[#E8EDF5]"
                        }`}
                      >
                        {item.icon}
                        <span>{item.label}</span>
                      </button>
                    </div>
                    {item.key === "my-drive" && sidebarTreeOpen && sidebarFolders.length > 0 && (
                      <div className="pl-6 py-0.5 space-y-0.5">
                        {sidebarFolders.map((sf) => (
                          <button
                            key={sf._id}
                            onClick={() => {
                              setMobileNavOpen(false);
                              navigate(`/folder/${sf._id}`);
                            }}
                            className={`w-full px-3 py-1 rounded-full flex items-center gap-2 text-xs transition truncate ${
                              activeView === "folder" && params.id === sf._id
                                ? "bg-[#D3E3FD] text-[#001D35] font-medium"
                                : "text-[#444746] hover:bg-[#E8EDF5]"
                            }`}
                          >
                            <FolderIcon folder={sf} className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">{sf.name}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </nav>

            {/* Storage Meter */}
            <div className="mt-4 px-3.5 pt-2">
              <div
                className="h-1 w-full bg-[#E1E5EA] rounded-full overflow-hidden"
                role="progressbar"
                aria-label="Storage used out of unlimited Telegram capacity"
                aria-valuenow={Math.round(barPercent)}
                aria-valuemin={0}
                aria-valuemax={100}
                title={`${formatBytes(storageBytes)} used of Unlimited Telegram storage`}
              >
                <div
                  className="h-full bg-gradient-to-r from-[#0B57D0] to-[#1A73E8] rounded-full transition-all duration-300"
                  style={{ width: `${barPercent}%` }}
                />
              </div>
              <button
                onClick={() => navigate("/storage")}
                className="mt-2 text-left text-xs text-[#444746] hover:text-[#1F1F1F] block"
              >
                <span className="font-medium text-[#1F1F1F]">
                  {formatBytes(storageBytes)}
                </span>{" "}
                of <span className="font-medium text-[#1F1F1F]">Unlimited</span> used
                <div className="text-[11px] text-[#0B57D0] font-medium mt-0.5">
                  Stored free on Telegram
                </div>
              </button>
              <button
                type="button"
                onClick={() => setDesktopModalOpen(true)}
                className="mt-3 w-full px-3 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#EDF2FA] text-[11px] font-medium text-[#1F1F1F] inline-flex items-center justify-center gap-1.5"
              >
                <Laptop className="w-3.5 h-3.5 text-[#0B57D0]" />
                Get T-Drive for desktop
              </button>
            </div>
          </div>
        </aside>

        {/* MAIN WHITE ROUNDED SURFACE */}
        <main
          className="flex-1 bg-white rounded-2xl border border-[#E1E5EA]/70 flex flex-col min-w-0 overflow-hidden relative"
          onClick={() => setSelected(null)}
        >
          {/* Drag-Drop Overlay */}
          {isDragging && (
            <div className="absolute inset-0 z-30 bg-[#EDF2FA]/90 border-2 border-dashed border-[#0B57D0] rounded-2xl flex flex-col items-center justify-center pointer-events-none">
              <Upload className="w-12 h-12 text-[#0B57D0] mb-2" />
              <p className="text-base font-medium text-[#001D35]">
                Drop files to encrypt &amp; store on Telegram
              </p>
            </div>
          )}

          {/* Top Title & Toolbar inside Main Card */}
          <div className="px-6 pt-5 pb-3 shrink-0">
            <div className="flex items-center justify-between gap-4">
              {activeView === "home" && (
                <h1 className="text-[24px] font-normal text-[#1F1F1F]">
                  Welcome to T-Drive
                </h1>
              )}
              {(activeView === "my-drive" || activeView === "folder") && (
                <div className="flex items-center flex-wrap gap-1 min-w-0">
                  <button
                    onClick={() => navigate("/my-drive")}
                    className="text-[22px] font-normal text-[#1F1F1F] hover:bg-[#F0F4F9] px-2 py-0.5 rounded-lg"
                  >
                    My Drive
                  </button>
                  {breadcrumbs.map((b) => (
                    <React.Fragment key={b.id}>
                      <ChevronRight className="w-5 h-5 text-[#444746]" />
                      <button
                        onClick={() => navigate(`/folder/${b.id}`)}
                        className="text-[22px] font-normal text-[#1F1F1F] hover:bg-[#F0F4F9] px-2 py-0.5 rounded-lg truncate max-w-[220px]"
                      >
                        {b.name}
                      </button>
                    </React.Fragment>
                  ))}
                </div>
              )}
              {activeView === "shared-with-me" && (
                <h1 className="text-[24px] font-normal text-[#1F1F1F]">{tr(lang, "sharedWithMe")}</h1>
              )}
              {activeView === "shared-drives" && (
                <h1 className="text-[24px] font-normal text-[#1F1F1F]">Shared drives</h1>
              )}
            {activeView === "projects" && (
                <h1 className="text-[24px] font-normal text-[#1F1F1F]">{tr(lang, "projects")}</h1>
              )}
              {activeView === "computers" && (
                <h1 className="text-[24px] font-normal text-[#1F1F1F]">{tr(lang, "computers")}</h1>
              )}
              {activeView === "spam" && (
                <div className="flex items-center gap-4">
                  <h1 className="text-[24px] font-normal text-[#1F1F1F]">{tr(lang, "spam")}</h1>
                  {files.length > 0 && (
                    <button
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (!window.confirm("Permanently delete all files in Spam?")) return;
                        try {
                          await emptySpamAPI();
                          notifySuccess("Emptied Spam permanently");
                          void refreshStorage();
                          refreshView();
                        } catch {
                          toast.error("Failed to empty Spam.");
                        }
                      }}
                      className="px-3.5 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#FCE8E6] hover:border-[#F2B8B5] hover:text-[#B3261E] text-xs font-medium"
                    >
                      Empty spam now
                    </button>
                  )}
                </div>
              )}
              {activeView === "recent" && (
                <h1 className="text-[24px] font-normal text-[#1F1F1F]">{tr(lang, "recent")}</h1>
              )}
              {activeView === "starred" && (
                <h1 className="text-[24px] font-normal text-[#1F1F1F]">{tr(lang, "starred")}</h1>
              )}
              {activeView === "trash" && (
                <div className="flex items-center gap-3 flex-wrap">
                  <h1 className="text-[24px] font-normal text-[#1F1F1F]">{tr(lang, "trash")}</h1>
                  {(files.length > 0 || folders.length > 0) && (
                    <>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDelete({ kind: "empty-trash" });
                        }}
                        className="px-3.5 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#FCE8E6] hover:border-[#F2B8B5] hover:text-[#B3261E] text-xs font-medium"
                      >
                        Empty trash
                      </button>
                      <button
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (
                            !window.confirm(
                              "Permanently purge trashed files and folders older than 30 days?"
                            )
                          )
                            return;
                          try {
                            const res = await purgeExpiredTrashAPI(30);
                            notifyInfo(
                              `Auto-purge check: ${res.purgedFiles} file(s) and ${res.purgedFolders} folder(s) >30 days deleted.`
                            );
                            void refreshStorage();
                            refreshView();
                          } catch {
                            toast.error("Failed to purge expired Trash items.");
                          }
                        }}
                        className="px-3 py-1.5 rounded-full border border-[#E1E5EA] hover:bg-[#F0F4F9] text-xs text-[#444746]"
                      >
                        Purge &gt;30d now
                      </button>
                    </>
                  )}
                </div>
              )}
              {activeView === "storage" && (
                <h1 className="text-[24px] font-normal text-[#1F1F1F]">{tr(lang, "storage")}</h1>
              )}
              {activeView === "search" && (
                <h1 className="text-[22px] font-normal text-[#1F1F1F]">
                  Search results
                  {params.query ? ` for "${safeDecodeURIComponent(params.query)}"` : ""}
                </h1>
              )}
              {activeView === "settings" && <div />}

              {/* Right Toolbar: View Toggle or Contextual Selection Pill + Info (i) */}
              <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                {selectedItems.length > 0 &&
                activeView !== "settings" &&
                activeView !== "storage" ? (
                  <div className="flex items-center gap-1 bg-[#EDF2FA] px-2 py-1 rounded-full border border-[#C2E7FF]">
                    <button
                      onClick={() => setSelectedItems([])}
                      className="p-1.5 rounded-full hover:bg-black/5 text-[#1F1F1F]"
                      title="Clear selection (Esc)"
                    >
                      <X className="w-4 h-4" />
                    </button>
                    <span className="text-xs font-medium px-1.5 text-[#001D35]">
                      {selectedItems.length} selected
                    </span>
                    {selected?.kind === "file" && (
                      <>
                        <button
                          onClick={() => openFileItem(selected.item)}
                          className="p-1.5 rounded-full hover:bg-black/5 text-[#1F1F1F]"
                          title="Preview"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => setShareFile(selected.item)}
                          className="p-1.5 rounded-full hover:bg-black/5 text-[#1F1F1F]"
                          title="Share"
                        >
                          <Share2 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleCopyShareLink(selected.item)}
                          className="p-1.5 rounded-full hover:bg-black/5 text-[#1F1F1F]"
                          title="Copy share link"
                        >
                          <Link2 className="w-4 h-4" />
                        </button>
                        {canDownloadFile(selected.item) && (
                          <a
                            href={getDownloadUrl(selected.item._id)}
                            download={selected.item.filename}
                            className="p-1.5 rounded-full hover:bg-black/5 text-[#1F1F1F]"
                            title="Download"
                          >
                            <Download className="w-4 h-4" />
                          </a>
                        )}
                      </>
                    )}
                    {(selectedItems.length > 1 || selected?.kind === "folder") && (
                      <a
                        href={getDownloadZipUrl(
                          selectedItems.filter((s) => s.kind === "folder").map((s) => s.item._id),
                          selectedItems.filter((s) => s.kind === "file").map((s) => s.item._id)
                        )}
                        className="p-1.5 rounded-full hover:bg-black/5 text-[#1F1F1F]"
                        title="Download as ZIP"
                      >
                        <Download className="w-4 h-4" />
                      </a>
                    )}
                    {activeView !== "trash" ? (
                      <>
                        {selected && (
                          <button
                            onClick={() => handleToggleStar(selected)}
                            className="p-1.5 rounded-full hover:bg-black/5 text-[#1F1F1F]"
                            title={
                              (selected.kind === "file"
                                ? selected.item.metadata.starred
                                : selected.item.starred)
                                ? "Remove star"
                                : "Star"
                            }
                            aria-label={
                              (selected.kind === "file"
                                ? selected.item.metadata.starred
                                : selected.item.starred)
                                ? "Remove star"
                                : "Star"
                            }
                          >
                            <Star
                              className={`w-4 h-4 ${
                                (selected.kind === "file"
                                  ? selected.item.metadata.starred
                                  : selected.item.starred)
                                  ? "fill-amber-400 text-amber-400"
                                  : ""
                              }`}
                            />
                          </button>
                        )}
                        <button
                          onClick={() => setMoveTargets(selectedItems)}
                          className="p-1.5 rounded-full hover:bg-black/5 text-[#1F1F1F]"
                          title="Move"
                          aria-label="Move"
                        >
                          <FolderInput className="w-4 h-4" />
                        </button>
                        {selectedItems.some((s) => s.kind === "file") && (
                          <button
                            onClick={() => void handleBulkSpam()}
                            className="p-1.5 rounded-full hover:bg-black/5 text-[#B06000]"
                            title={activeView === "spam" ? "Not spam (restore)" : "Report spam"}
                            aria-label={activeView === "spam" ? "Not spam" : "Report spam"}
                          >
                            <ShieldAlert className="w-4 h-4" />
                          </button>
                        )}
                        <button
                          onClick={() =>
                            selectedItems.length > 1
                              ? handleBulkTrash()
                              : selected && handleTrash(selected)
                          }
                          className="p-1.5 rounded-full hover:bg-black/5 text-[#1F1F1F]"
                          title="Move to Trash (Delete)"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() =>
                            selectedItems.length > 1
                              ? handleBulkRestore()
                              : selected && handleRestore(selected)
                          }
                          className="px-2.5 py-1 rounded-full hover:bg-black/5 text-xs font-medium text-[#0B57D0]"
                        >
                          Restore
                        </button>
                        <button
                          onClick={() =>
                            setConfirmDelete(
                              selectedItems.length > 1
                                ? { kind: "bulk", items: selectedItems }
                                : selected
                                ? { kind: "single", target: selected }
                                : null
                            )
                          }
                          className="px-2.5 py-1 rounded-full hover:bg-[#FCE8E6] text-xs font-medium text-[#B3261E]"
                        >
                          Delete forever
                        </button>
                      </>
                    )}
                  </div>
                ) : (
                  activeView !== "settings" &&
                  activeView !== "storage" &&
                  activeView !== "home" && (
                    <div
                      role="radiogroup"
                      aria-label="List or grid layout"
                      className="inline-flex rounded-full border border-[#747775] overflow-hidden"
                    >
                      <button
                        onClick={() => toggleViewMode("list")}
                        className={`px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-medium ${
                          viewMode === "list"
                            ? "bg-[#C2E7FF] text-[#001D35]"
                            : "bg-white text-[#444746] hover:bg-[#F0F4F9]"
                        }`}
                        title="List layout"
                      >
                        {viewMode === "list" && <Check className="w-3.5 h-3.5" />}
                        <List className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => toggleViewMode("grid")}
                        className={`px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-medium border-l border-[#747775] ${
                          viewMode === "grid"
                            ? "bg-[#C2E7FF] text-[#001D35]"
                            : "bg-white text-[#444746] hover:bg-[#F0F4F9]"
                        }`}
                        title="Grid layout"
                      >
                        {viewMode === "grid" && <Check className="w-3.5 h-3.5" />}
                        <LayoutGrid className="w-4 h-4" />
                      </button>
                    </div>
                  )
                )}

                {activeView !== "settings" && (
                  <>
                    {pwaInstallPrompt && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await pwaInstallPrompt.prompt();
                            await pwaInstallPrompt.userChoice;
                            setPwaInstallPrompt(null);
                          } catch {
                            // ignore cancelled install
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#EDF2FA] hover:bg-[#D3E3FD] text-xs font-medium text-[#0B57D0]"
                        title="Install T-Drive as a standalone desktop/mobile app"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span className="hidden md:inline">Install App</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={syncingBotInbox}
                      onClick={async () => {
                        try {
                          setSyncingBotInbox(true);
                          const res = await syncTelegramBotInboxAPI();
                          if (res.ingestedFiles > 0 || res.commandsHandled > 0) {
                            notifySuccess(
                              `Telegram Bot: ${res.ingestedFiles} ingested, ${res.commandsHandled} command(s) answered`
                            );
                            void refreshStorage();
                            refreshView();
                          } else {
                            notifyInfo("Telegram Bot inbox is up to date.");
                          }
                        } catch {
                          toast.error("Failed to sync Telegram Bot inbox.");
                        } finally {
                          setSyncingBotInbox(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[#C4C7C5] bg-white hover:bg-[#F0F4F9] disabled:opacity-60 text-xs font-medium text-[#444746]"
                      title="Ingest files/media sent to your Telegram bot & answer /stats, /search, /get commands"
                    >
                      <Send className={`w-3.5 h-3.5 ${syncingBotInbox ? "animate-pulse text-[#0B57D0]" : ""}`} />
                      <span className="hidden md:inline">{syncingBotInbox ? "Checking..." : "Bot Inbox"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={syncingVault}
                      onClick={() => void handleSyncVault(false)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[#C4C7C5] bg-white hover:bg-[#F0F4F9] disabled:opacity-60 text-xs font-medium text-[#444746]"
                      title="Sync files & folders from Telegram vault across devices"
                    >
                      <RotateCw className={`w-3.5 h-3.5 ${syncingVault ? "animate-spin text-[#0B57D0]" : ""}`} />
                      <span className="hidden sm:inline">{syncingVault ? "Syncing..." : "Sync vault"}</span>
                    </button>
                    <button
                      onClick={() => setDetailsOpen((d) => !d)}
                    className={`p-2 rounded-full transition ${
                      detailsOpen
                        ? "bg-[#C2E7FF] text-[#001D35]"
                        : "hover:bg-[#F0F4F9] text-[#444746]"
                    }`}
                    title={detailsOpen ? "Hide details" : "View details"}
                  >
                    <Info className="w-5 h-5" />
                  </button>
                  </>
                )}
              </div>
            </div>

            {/* Filter & Sort bar for My Drive / Folder / Search / Starred */}
            {["my-drive", "folder", "search", "starred"].includes(activeView) && (
              <div
                className="mt-3 flex flex-wrap items-center justify-between gap-2"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      ["any", "All types"],
                      ["image", "Images"],
                      ["video", "Videos"],
                      ["pdf", "PDFs"],
                      ["text", "Text & Code"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      onClick={() => setTypeFilter(val)}
                      className={`px-3 py-1 rounded-lg text-xs font-medium border transition ${
                        typeFilter === val
                          ? "bg-[#C2E7FF] border-[#C2E7FF] text-[#001D35]"
                          : "bg-white border-[#C4C7C5] text-[#444746] hover:bg-[#F0F4F9]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                  {activeView === "search" && (
                    <>
                      <select
                        value={searchDateFilter}
                        onChange={(e) =>
                          setSearchDateFilter(e.target.value as DateFilterOption)
                        }
                        aria-label="Filter by date modified"
                        className="px-2.5 py-1 rounded-lg border border-[#C4C7C5] text-xs font-medium text-[#444746] bg-white focus:outline-none focus:border-[#0B57D0]"
                      >
                        <option value="any">Any time</option>
                        <option value="today">Today</option>
                        <option value="7d">Last 7 days</option>
                        <option value="30d">Last 30 days</option>
                        <option value="year">Last year</option>
                      </select>
                      <select
                        value={searchSizeFilter}
                        onChange={(e) =>
                          setSearchSizeFilter(e.target.value as SizeFilterOption)
                        }
                        aria-label="Filter by file size"
                        className="px-2.5 py-1 rounded-lg border border-[#C4C7C5] text-xs font-medium text-[#444746] bg-white focus:outline-none focus:border-[#0B57D0]"
                      >
                        <option value="any">Any size</option>
                        <option value="lt1mb">&lt; 1 MB</option>
                        <option value="1to19mb">1 – 19 MB</option>
                        <option value="gt19mb">&gt; 19 MB</option>
                      </select>
                      <input
                        type="text"
                        value={searchPerson}
                        onChange={(e) => setSearchPerson(e.target.value)}
                        placeholder="People (email)..."
                        aria-label="Filter by person"
                        className="w-36 px-2.5 py-1 rounded-lg border border-[#C4C7C5] text-xs text-[#1F1F1F] bg-white focus:outline-none focus:border-[#0B57D0]"
                      />
                      <select
                        value={searchSource}
                        onChange={(e) =>
                          setSearchSource(e.target.value as SourceFilterOption)
                        }
                        aria-label="Filter by source app"
                        className="px-2.5 py-1 rounded-lg border border-[#C4C7C5] text-xs font-medium text-[#444746] bg-white focus:outline-none focus:border-[#0B57D0]"
                      >
                        <option value="any">Source: Any</option>
                        <option value="docs">Docs</option>
                        <option value="sheets">Sheets</option>
                        <option value="slides">Slides</option>
                        <option value="forms">Forms</option>
                        <option value="drawings">Drawings</option>
                        <option value="vids">Vids</option>
                        <option value="uploads">Uploads</option>
                      </select>
                      <select
                        value={searchLocation}
                        onChange={(e) =>
                          setSearchLocation(e.target.value as LocationFilterOption)
                        }
                        aria-label="Filter by location"
                        className="px-2.5 py-1 rounded-lg border border-[#C4C7C5] text-xs font-medium text-[#444746] bg-white focus:outline-none focus:border-[#0B57D0]"
                      >
                        <option value="anywhere">Location: Anywhere</option>
                        <option value="my-drive">My Drive</option>
                        <option value="shared">Shared with me</option>
                        <option value="starred">Starred</option>
                        <option value="trash">Trash</option>
                      </select>
                      <select
                        value={searchTodo}
                        onChange={(e) =>
                          setSearchTodo(e.target.value as TodoFilterOption)
                        }
                        aria-label="Filter by to-do status"
                        className="px-2.5 py-1 rounded-lg border border-[#C4C7C5] text-xs font-medium text-[#444746] bg-white focus:outline-none focus:border-[#0B57D0]"
                      >
                        <option value="any">To do: Any</option>
                        <option value="comments">Open comments / suggestions</option>
                        <option value="locked">Locked files</option>
                        <option value="shared">Shared files</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => setSearchTitleOnly((v) => !v)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition ${
                          searchTitleOnly
                            ? "bg-[#C2E7FF] border-[#C2E7FF] text-[#001D35]"
                            : "bg-white border-[#C4C7C5] text-[#444746] hover:bg-[#F0F4F9]"
                        }`}
                      >
                        Title only
                      </button>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {(activeView === "my-drive" || activeView === "folder") && (
                    <button
                      type="button"
                      onClick={() => {
                        setFoldersOnTop((v) => {
                          const next = !v;
                          localStorage.setItem("tdrive-folders-on-top", String(next));
                          return next;
                        });
                      }}
                      className="px-3 py-1 rounded-lg border border-[#C4C7C5] text-xs font-medium text-[#444746] bg-white hover:bg-[#F0F4F9]"
                      title="Folder sort placement"
                    >
                      Folders: {foldersOnTop ? "On top" : "Mixed with files"}
                    </button>
                  )}
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value)}
                    className="px-3 py-1 rounded-lg border border-[#C4C7C5] text-xs font-medium text-[#444746] bg-white focus:outline-none focus:border-[#0B57D0]"
                  >
                    <option value="date_desc">Date modified (newest)</option>
                    <option value="date_asc">Date modified (oldest)</option>
                    <option value="alp_asc">Name (A to Z)</option>
                    <option value="alp_desc">Name (Z to A)</option>
                  </select>
                </div>
              </div>
            )}

            {/* AI Overview banner in Search view */}
            {activeView === "search" && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="mt-3 p-3.5 rounded-2xl bg-gradient-to-r from-[#EDF2FA] to-[#F3E8FD] border border-[#D3E3FD] flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-center gap-2.5 text-xs text-[#001D35]">
                  <Sparkles className="w-4 h-4 text-[#0B57D0] shrink-0" />
                  <span>
                    <strong>AI Overview:</strong> Get grounded answers &amp; summaries across your decrypted T-Drive files
                    {params.query ? ` for "${safeDecodeURIComponent(params.query)}"` : ""}.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setAskAiState({
                      open: true,
                      initialQuestion: params.query
                        ? safeDecodeURIComponent(params.query)
                        : "Summarize my matching files",
                    })
                  }
                  className="px-3.5 py-1.5 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white text-xs font-medium shrink-0"
                >
                  Get answers from T-Drive
                </button>
              </div>
            )}

            {/* Home section subheader (matches Drive Home: List/Grid toggle sits on Suggested row) */}
            {activeView === "home" && (
              <div className="mt-4 space-y-3">
                {folders.length > 0 && (
                  <div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setSuggestedFoldersExpanded((s) => !s);
                      }}
                      className="inline-flex items-center gap-2 text-sm font-medium text-[#1F1F1F] hover:bg-[#F0F4F9] px-2 py-1 rounded-lg -ml-2"
                    >
                      {suggestedFoldersExpanded ? (
                        <ChevronDown className="w-4 h-4" />
                      ) : (
                        <ChevronRight className="w-4 h-4" />
                      )}
                      <span>Suggested folders</span>
                    </button>
                    {suggestedFoldersExpanded && (
                      <div className="mt-2 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                        {folders.map((folder) => {
                          const isSel = isItemSelected("folder", folder._id);
                          return (
                            <div
                              key={folder._id}
                              onClick={(e) =>
                                handleSelectItem(e, { kind: "folder", item: folder })
                              }
                              onDoubleClick={() => navigate(`/folder/${folder._id}`)}
                              onContextMenu={(e) =>
                                openItemMenu(e, { kind: "folder", item: folder })
                              }
                              className={`select-none px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-2 cursor-pointer transition ${
                                isSel
                                  ? "bg-[#D3E3FD] border-[#0B57D0]"
                                  : "bg-[#F0F4F9] hover:bg-[#E8EDF5] border-transparent"
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <FolderIcon folder={folder} className="w-5 h-5 shrink-0" />
                                <span className="text-sm font-medium truncate">
                                  {folder.name}
                                </span>
                              </div>
                              <button
                                onClick={(e) =>
                                  openItemMenu(e, { kind: "folder", item: folder })
                                }
                                aria-label={`More actions for ${folder.name}`}
                                title="More actions"
                                className="p-1 rounded-full hover:bg-black/10 shrink-0"
                              >
                                <MoreVertical className="w-4 h-4 text-[#444746]" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-between">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setSuggestedExpanded((s) => !s);
                    }}
                    className="inline-flex items-center gap-2 text-sm font-medium text-[#1F1F1F] hover:bg-[#F0F4F9] px-2 py-1 rounded-lg -ml-2"
                  >
                    {suggestedExpanded ? (
                      <ChevronDown className="w-4 h-4" />
                    ) : (
                      <ChevronRight className="w-4 h-4" />
                    )}
                    <span>Suggested files</span>
                  </button>

                  <div
                    role="radiogroup"
                    aria-label="List or grid layout"
                    onClick={(e) => e.stopPropagation()}
                    className="inline-flex rounded-full border border-[#747775] overflow-hidden"
                  >
                    <button
                      onClick={() => toggleViewMode("list")}
                      className={`px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-medium ${
                        viewMode === "list"
                          ? "bg-[#C2E7FF] text-[#001D35]"
                          : "bg-white text-[#444746] hover:bg-[#F0F4F9]"
                      }`}
                      title="List layout"
                    >
                      {viewMode === "list" && <Check className="w-3.5 h-3.5" />}
                      <List className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => toggleViewMode("grid")}
                      className={`px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-medium border-l border-[#747775] ${
                        viewMode === "grid"
                          ? "bg-[#C2E7FF] text-[#001D35]"
                          : "bg-white text-[#444746] hover:bg-[#F0F4F9]"
                      }`}
                      title="Grid layout"
                    >
                      {viewMode === "grid" && <Check className="w-3.5 h-3.5" />}
                      <LayoutGrid className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {!isOnline && (
              <div className="mt-2 px-4 py-2 rounded-xl bg-[#FEF7E0] border border-[#FDD663] text-xs text-[#B06000] flex items-center gap-2">
                <WifiOff className="w-4 h-4 shrink-0" />
                <span>{tr(lang, "offlineMode")} ({offlineIds.size} cached)</span>
              </div>
            )}

            {/* Optional Chat ID / Standalone Frontend notice banner */}
            {activeView !== "settings" &&
              (tgStatus?.frontendOnly || tgStatus?.chatConfigured === false) && (
                <div className="mt-3 px-4 py-2.5 rounded-xl bg-[#EDF2FA] border border-[#C2E7FF] text-xs text-[#001D35] flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {tgStatus?.frontendOnly
                      ? tgStatus.chatConfigured
                        ? "Bot Token & Chat ID saved in browser (standalone preview mode). Connect a hosted T-Drive backend via VITE_BACKEND_URL to upload & store encrypted files."
                        : "Bot Token saved in browser (Chat ID optional). Set Chat ID in Settings → Storage Vault and connect VITE_BACKEND_URL for full encrypted storage."
                      : "Bot Token connected without a Chat ID. Add your bot to a private Telegram group and send /start, or enter Chat ID in Settings → Storage Vault before uploading."}
                  </span>
                  <button
                    type="button"
                    onClick={() => navigate("/settings")}
                    className="px-3 py-1 rounded-full bg-white border border-[#C2E7FF] text-[#0B57D0] font-medium hover:bg-[#D3E3FD] shrink-0"
                  >
                    Open Settings
                  </button>
                </div>
              )}

            {/* Trash notice banner */}
            {activeView === "trash" && (
              <div className="mt-3 px-4 py-2.5 rounded-xl bg-[#F0F4F9] text-xs text-[#444746] flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-[#B06000] shrink-0" />
                <span>
                  Items in Trash are automatically deleted forever after 30 days. Deleting forever removes chunks from
                  Telegram (&lt;48h) and crypto-shreds encryption keys.
                </span>
              </div>
            )}

            {activeView === "shared-drives" && (
              <div className="mt-3 space-y-3" onClick={(e) => e.stopPropagation()}>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!newSharedDriveName.trim() || creatingSharedDrive) return;
                    try {
                      setCreatingSharedDrive(true);
                      const created = await createSharedDriveAPI({ name: newSharedDriveName.trim() });
                      setSharedDrives((p) => [created, ...p]);
                      setSelectedSharedDriveId(created._id);
                      setNewSharedDriveName("");
                      notifySuccess(`Created Shared Drive "${created.name}"`);
                    } catch {
                      toast.error("Failed to create Shared Drive.");
                    } finally {
                      setCreatingSharedDrive(false);
                    }
                  }}
                  className="flex flex-wrap items-center gap-2"
                >
                  <input
                    type="text"
                    value={newSharedDriveName}
                    onChange={(e) => setNewSharedDriveName(e.target.value)}
                    placeholder="New team Shared Drive name..."
                    className="px-3 py-1.5 rounded-lg border border-[#C4C7C5] text-xs bg-white w-64"
                  />
                  <button
                    type="submit"
                    disabled={creatingSharedDrive || !newSharedDriveName.trim()}
                    className="px-4 py-1.5 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Create Shared Drive
                  </button>
                </form>

                {sharedDrives.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    {sharedDrives.map((sd) => (
                      <div
                        key={sd._id}
                        className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full border text-xs cursor-pointer ${
                          selectedSharedDriveId === sd._id
                            ? "bg-[#C2E7FF] border-[#0B57D0] text-[#001D35] font-medium"
                            : "bg-white border-[#C4C7C5] text-[#1F1F1F] hover:bg-[#F0F4F9]"
                        }`}
                        onClick={() => setSelectedSharedDriveId(sd._id)}
                      >
                        <Users className="w-3.5 h-3.5 text-[#0B57D0]" />
                        <span>{sd.name}</span>
                        <span className="text-[10px] opacity-70">({sd.members.length})</span>
                        {(!user || sd.owner === user._id) && (
                          <button
                            type="button"
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (!window.confirm(`Delete Shared Drive "${sd.name}"?`)) return;
                              try {
                                await deleteSharedDriveAPI(sd._id);
                                setSharedDrives((p) => p.filter((x) => x._id !== sd._id));
                                if (selectedSharedDriveId === sd._id) setSelectedSharedDriveId(null);
                                notifySuccess(`Deleted Shared Drive "${sd.name}"`);
                              } catch {
                                toast.error("Failed to delete Shared Drive.");
                              }
                            }}
                            className="text-[#444746] hover:text-[#B3261E]"
                            title="Delete Shared Drive"
                          >
                            ×
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {selectedSharedDriveId && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!sdMemberEmail.trim()) return;
                      try {
                        const updated = await addSharedDriveMemberAPI(
                          selectedSharedDriveId,
                          sdMemberEmail.trim(),
                          sdMemberRole
                        );
                        setSharedDrives((p) => p.map((x) => (x._id === updated._id ? updated : x)));
                        setSdMemberEmail("");
                        notifySuccess(`Added member to "${updated.name}"`);
                      } catch {
                        toast.error("Could not add member (check email or manager permission).");
                      }
                    }}
                    className="flex flex-wrap items-center gap-2 text-xs"
                  >
                    <input
                      type="email"
                      value={sdMemberEmail}
                      onChange={(e) => setSdMemberEmail(e.target.value)}
                      placeholder="Add team member email..."
                      className="px-3 py-1.5 rounded-lg border border-[#C4C7C5] bg-white w-56"
                    />
                    <select
                      value={sdMemberRole}
                      onChange={(e) =>
                        setSdMemberRole(
                          e.target.value as
                            | "manager"
                            | "contentManager"
                            | "contributor"
                            | "commenter"
                            | "viewer"
                        )
                      }
                      className="px-2.5 py-1.5 rounded-lg border border-[#C4C7C5] bg-white"
                    >
                      <option value="manager">Manager</option>
                      <option value="contentManager">Content manager</option>
                      <option value="contributor">Contributor</option>
                      <option value="commenter">Commenter</option>
                      <option value="viewer">Viewer</option>
                    </select>
                    <button
                      type="submit"
                      disabled={!sdMemberEmail.trim()}
                      className="px-3 py-1.5 rounded-full bg-[#EDF2FA] hover:bg-[#D3E3FD] text-[#0B57D0] font-medium inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <UserPlus className="w-3.5 h-3.5" /> Add member
                    </button>
                  </form>
                )}
              </div>
            )}

            {activeView === "projects" && (
              <div className="mt-3 space-y-3" onClick={(e) => e.stopPropagation()}>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!newProjectName.trim() || creatingProject) return;
                    try {
                      setCreatingProject(true);
                      const created = await createProjectAPI({ name: newProjectName.trim() });
                      setProjects((p) => [created, ...p]);
                      setSelectedProjectId(created._id);
                      setNewProjectName("");
                    } finally {
                      setCreatingProject(false);
                    }
                  }}
                  className="flex flex-wrap items-center gap-2"
                >
                  <input
                    type="text"
                    value={newProjectName}
                    onChange={(e) => setNewProjectName(e.target.value)}
                    placeholder="New project workspace name..."
                    className="px-3 py-1.5 rounded-lg border border-[#C4C7C5] text-xs bg-white w-64"
                  />
                  <button
                    type="submit"
                    disabled={creatingProject || !newProjectName.trim()}
                    className="px-4 py-1.5 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Create project
                  </button>
                </form>

                {projects.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {projects.map((proj) => (
                      <div
                        key={proj._id}
                        className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full border text-xs cursor-pointer ${
                          selectedProjectId === proj._id
                            ? "bg-[#C2E7FF] border-[#0B57D0] text-[#001D35] font-medium"
                            : "bg-white border-[#C4C7C5] text-[#1F1F1F] hover:bg-[#F0F4F9]"
                        }`}
                        onClick={() => setSelectedProjectId(proj._id)}
                      >
                        <Briefcase className="w-3.5 h-3.5 text-[#0B57D0]" />
                        <span>{proj.name}</span>
                        <button
                          type="button"
                          onClick={async (e) => {
                            e.stopPropagation();
                            if (!window.confirm(`Delete project workspace "${proj.name}"? Files inside remain in My Drive.`))
                              return;
                            try {
                              await deleteProjectAPI(proj._id);
                              setProjects((p) => p.filter((x) => x._id !== proj._id));
                              if (selectedProjectId === proj._id) setSelectedProjectId(null);
                              notifySuccess(`Deleted project "${proj.name}"`);
                            } catch {
                              toast.error("Failed to delete project.");
                            }
                          }}
                          className="text-[#444746] hover:text-[#B3261E]"
                          title="Delete project"
                          aria-label={`Delete project ${proj.name}`}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeView === "computers" && (
              <div className="mt-3 space-y-4" onClick={(e) => e.stopPropagation()}>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleStartComputerSync()}
                    className="px-4 py-2 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <FolderSync className="w-4 h-4" /> Sync local folder now
                  </button>
                  <button
                    type="button"
                    onClick={() => setDesktopModalOpen(true)}
                    className="px-4 py-2 rounded-full border border-[#C4C7C5] hover:bg-[#EDF2FA] text-[#1F1F1F] text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <Laptop className="w-4 h-4 text-[#0B57D0]" /> Get desktop watcher CLI
                  </button>
                </div>
                <input
                  ref={localSyncInputRef}
                  type="file"
                  className="hidden"
                  multiple
                  {...({ webkitdirectory: "" } as Record<string, string>)}
                  onChange={async (e) => {
                    const pending = pendingComputerSyncRef.current;
                    const fl = e.target.files;
                    try {
                      if (pending && fl && fl.length > 0) {
                        setSyncingComputerId(pending.devId);
                        for (const f of Array.from(fl)) {
                          await uploadFileAPI(f, pending.folderId);
                        }
                        await pingComputerSyncAPI(pending.devId, fl.length);
                        notifySuccess(`Synced ${fl.length} file(s) from computer folder`);
                        void refreshStorage();
                        await refreshView();
                      }
                    } catch {
                      toast.error("Local folder sync failed.");
                    } finally {
                      setSyncingComputerId(null);
                      e.target.value = "";
                    }
                  }}
                />
                {computers.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {computers.map((dev) => (
                      <div
                        key={dev._id}
                        className="p-4 rounded-2xl bg-[#F8FAFD] border border-[#E1E5EA] space-y-2 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2 font-medium text-[#1F1F1F]">
                            <Laptop className="w-4 h-4 text-[#0B57D0]" />
                            <span>{dev.name}</span>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!window.confirm(`Remove synced computer "${dev.name}"?`)) return;
                              try {
                                await deleteComputerAPI(dev._id);
                                setComputers((p) => p.filter((x) => x._id !== dev._id));
                                notifySuccess(`Removed "${dev.name}"`);
                              } catch {
                                toast.error("Failed to remove computer.");
                              }
                            }}
                            className="text-[#B3261E] hover:underline"
                          >
                            Remove
                          </button>
                        </div>
                        <div className="text-[#444746]">
                          Folder: <strong className="text-[#1F1F1F]">{dev.folderName}</strong> •{" "}
                          {dev.syncedFileCount} file(s) synced
                        </div>
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => navigate(`/folder/${dev.rootFolderId}`)}
                            className="px-3 py-1 rounded-full bg-[#EDF2FA] text-[#0B57D0] font-medium"
                          >
                            Open folder
                          </button>
                          <button
                            type="button"
                            disabled={syncingComputerId === dev._id}
                            onClick={() => void handleStartComputerSync(dev)}
                            className="px-3 py-1 rounded-full border border-[#C4C7C5] hover:bg-white text-[#1F1F1F] font-medium"
                          >
                            {syncingComputerId === dev._id ? "Syncing..." : "Re-sync"}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Scrollable Main Content */}
          <div className="flex-1 overflow-y-auto px-6 pb-8">
            {activeView === "settings" ? (
              <SettingsView
                user={user}
                storageSummary={storageSummary}
                telegramStatus={tgStatus}
                prefs={prefs}
                onUpdatePrefs={updatePrefs}
                recentSearchCount={recentSearches.length}
                onClearRecentSearches={() => {
                  setRecentSearches([]);
                  try {
                    localStorage.removeItem("tdrive-recent-searches");
                  } catch {
                    // ignore
                  }
                }}
                onOpenStorage={() => navigate("/storage")}
                onOpenShortcuts={() => setShortcutsOpen(true)}
                onGoBack={() => navigate(prefs.startPage === "my-drive" ? "/my-drive" : "/home")}
                onTelegramUpdated={(st) => setTgStatus(st)}
                onUserUpdated={(u) => setUser(u)}
                onSignedOutAll={() => navigate("/", { replace: true })}
                onConnectedAppsChange={setConnectedApps}
                refreshTelegramStatus={getTelegramStatusAPI}
              />
            ) : activeView === "storage" ? (
              <div className="space-y-6 pt-2">
                <div className="p-6 rounded-2xl bg-[#F8FAFD] border border-[#E1E5EA] flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-medium text-[#0B57D0] uppercase tracking-wider">
                      Stored free on Telegram
                    </div>
                    <div className="mt-1 text-3xl font-normal text-[#1F1F1F]">
                      {formatBytes(storageBytes)}{" "}
                      <span className="text-base text-[#444746]">of Unlimited used</span>
                    </div>
                    <p className="mt-1 text-xs text-[#444746]">
                      {(storageSummary?.activeFileCount ?? 0).toLocaleString()} active file(s) •{" "}
                      {(storageSummary?.trashedFileCount ?? 0).toLocaleString()} file(s) &amp;{" "}
                      {(storageSummary?.trashedFolderCount ?? 0).toLocaleString()} folder(s) in trash •{" "}
                      No total storage cap ({chunkLimitLabel} encrypted chunks)
                    </p>
                  </div>
                  <div className="px-4 py-2 rounded-full bg-[#C2E7FF] text-[#001D35] text-xs font-medium">
                    Unlimited • Stored free on Telegram
                  </div>
                </div>

                {/* Quota Breakdown by Category + Clean up space */}
                {storageSummary?.byCategory && (
                  <div className="p-5 rounded-2xl bg-white border border-[#E1E5EA] space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-[#444746]">
                        Breakdown by file type (Clean up space)
                      </h3>
                      {storageCategoryFilter !== "all" && (
                        <button
                          type="button"
                          onClick={() => setStorageCategoryFilter("all")}
                          className="text-xs text-[#0B57D0] hover:underline"
                        >
                          Show all files
                        </button>
                      )}
                    </div>
                    <div className="h-3 rounded-full bg-[#F0F4F9] overflow-hidden flex">
                      {(
                        [
                          ["image", storageSummary.byCategory.imagesBytes, "#D93025"],
                          ["video", storageSummary.byCategory.videosBytes, "#F29900"],
                          ["pdf", storageSummary.byCategory.pdfsBytes, "#9334E6"],
                          ["text", storageSummary.byCategory.docsBytes, "#0B57D0"],
                          ["other", storageSummary.byCategory.otherBytes, "#5F6368"],
                        ] as const
                      ).map(([key, bytes, color]) => {
                        const pct = storageBytes > 0 ? (bytes / storageBytes) * 100 : 0;
                        if (pct <= 0) return null;
                        return (
                          <div
                            key={key}
                            style={{ width: `${Math.max(2, pct)}%`, backgroundColor: color }}
                            title={`${key}: ${formatBytes(bytes)}`}
                          />
                        );
                      })}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          ["all", "All files", storageBytes, "#1F1F1F"],
                          ["image", "Images", storageSummary.byCategory.imagesBytes, "#D93025"],
                          ["video", "Videos", storageSummary.byCategory.videosBytes, "#F29900"],
                          ["pdf", "PDFs", storageSummary.byCategory.pdfsBytes, "#9334E6"],
                          ["text", "Docs & Text", storageSummary.byCategory.docsBytes, "#0B57D0"],
                          ["other", "Other", storageSummary.byCategory.otherBytes, "#5F6368"],
                        ] as const
                      ).map(([key, label, bytes, color]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setStorageCategoryFilter(key)}
                          className={`px-3 py-1.5 rounded-full border text-xs flex items-center gap-2 transition ${
                            storageCategoryFilter === key
                              ? "border-[#0B57D0] bg-[#EDF2FA] text-[#001D35] font-medium"
                              : "border-[#E1E5EA] bg-[#F8FAFD] text-[#444746] hover:bg-[#F0F4F9]"
                          }`}
                        >
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: color }}
                          />
                          <span>{label}</span>
                          <span className="font-mono text-[11px]">{formatBytes(bytes)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-[#E1E5EA] text-xs font-medium text-[#444746]">
                      <th className="py-2.5 pr-4">Name</th>
                      <th className="py-2.5 pr-4">Uploaded</th>
                      <th className="py-2.5 pr-4 text-right">Storage used</th>
                      <th className="py-2.5 w-20 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0F4F9]">
                    {loadingData ? (
                      <tr>
                        <td colSpan={4} className="py-10 text-center text-xs text-[#444746]">
                          Loading largest files...
                        </td>
                      </tr>
                    ) : storageFilteredFiles.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-10 text-center text-xs text-[#444746]">
                          No files found in this category.
                        </td>
                      </tr>
                    ) : (
                      storageFilteredFiles.map((f) => (
                        <tr
                          key={f._id}
                          onClick={(e) => handleSelectItem(e, { kind: "file", item: f })}
                          onDoubleClick={() => openFileItem(f)}
                          className="select-none hover:bg-[#F0F4F9] cursor-pointer"
                        >
                          <td className="py-2.5 pr-4 flex items-center gap-3">
                            <FileTypeIcon file={f} />
                            <span className="truncate max-w-[360px]">{f.filename}</span>
                          </td>
                          <td className="py-2.5 pr-4 text-xs text-[#444746]">
                            {formatShortDate(f.uploadDate)}
                          </td>
                          <td className="py-2.5 pr-4 text-right text-xs text-[#444746]">
                            {formatBytes(f.metadata.size)}
                          </td>
                          <td className="py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openFileItem(f)}
                                title="Preview"
                                aria-label={`Preview ${f.filename}`}
                                className="p-1.5 rounded-full hover:bg-black/10 text-[#444746]"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleTrash({ kind: "file", item: f })}
                                title="Move to Trash"
                                aria-label={`Move ${f.filename} to Trash`}
                                className="p-1.5 rounded-full hover:bg-[#FCE8E6] text-[#B3261E]"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            ) : loadingData ? (
              <div className="py-16 text-center text-sm text-[#444746]">
                Loading your encrypted Telegram files...
              </div>
            ) : activeView === "computers" ? (
              computers.length === 0 ? (
                <div className="py-16 text-center max-w-sm mx-auto">
                  <div className="w-16 h-16 rounded-full bg-[#EDF2FA] text-[#0B57D0] flex items-center justify-center mx-auto mb-3">
                    <Laptop className="w-8 h-8" />
                  </div>
                  <p className="text-base font-medium text-[#1F1F1F]">No synced computers yet</p>
                  <p className="mt-1 text-xs text-[#444746]">
                    Click &ldquo;Sync local folder now&rdquo; above or install the desktop watcher CLI.
                  </p>
                </div>
              ) : null
            ) : activeView === "home" && !suggestedExpanded ? null : folders.length === 0 &&
              visibleFiles.length === 0 ? (
              <div className="py-16 text-center max-w-sm mx-auto">
                <div className="w-16 h-16 rounded-full bg-[#EDF2FA] text-[#0B57D0] flex items-center justify-center mx-auto mb-3">
                  {activeView === "trash" ? (
                    <Trash2 className="w-8 h-8" />
                  ) : activeView === "starred" ? (
                    <Star className="w-8 h-8" />
                  ) : activeView === "spam" ? (
                    <ShieldAlert className="w-8 h-8" />
                  ) : activeView === "projects" ? (
                    <Briefcase className="w-8 h-8" />
                  ) : (
                    <Cloud className="w-8 h-8" />
                  )}
                </div>
                <p className="text-base font-medium text-[#1F1F1F]">
                  {activeView === "trash"
                    ? "Trash is empty"
                    : activeView === "starred"
                    ? "No starred files"
                    : activeView === "spam"
                    ? "No spam files"
                    : activeView === "projects"
                    ? projects.length === 0
                      ? "No project workspaces yet"
                      : "No items in this project yet"
                    : activeView === "search"
                    ? "No matching files or folders"
                    : activeView === "shared-with-me"
                    ? "No files shared with you yet"
                    : "Drop files here or click + New"}
                </p>
                <p className="mt-1 text-xs text-[#444746]">
                  {activeView === "starred"
                    ? "Add stars to files or folders you want to find quickly."
                    : activeView === "trash"
                    ? "Items moved to Trash appear here until restored or deleted forever."
                    : activeView === "spam"
                    ? "Files you report as spam appear here until restored or deleted forever."
                    : activeView === "projects"
                    ? projects.length === 0
                      ? "Create a project workspace above to organize related files and folders."
                      : "Right-click any file or folder and pick Add to Project."
                    : "Every file is AES-256 encrypted, SHA-256 verified, and stored free on Telegram."}
                </p>
              </div>
            ) : viewMode === "grid" ? (
              <div className="space-y-6">
                {activeView !== "home" && folders.length > 0 && (
                  <div>
                    <h3 className="text-xs font-medium text-[#444746] mb-2.5">Folders</h3>
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3">
                      {folders.map((folder) => {
                        const isSel = isItemSelected("folder", folder._id);
                        return (
                          <div
                            key={folder._id}
                            onClick={(e) =>
                              handleSelectItem(e, { kind: "folder", item: folder })
                            }
                            onDoubleClick={() => {
                              if (activeView === "trash") {
                                notifyInfo("Restore this folder first to open it.");
                              } else {
                                navigate(`/folder/${folder._id}`);
                              }
                            }}
                            onContextMenu={(e) =>
                              openItemMenu(e, { kind: "folder", item: folder })
                            }
                            className={`select-none px-3.5 py-3 rounded-xl border flex items-center justify-between gap-2 cursor-pointer transition ${
                              isSel
                                ? "bg-[#D3E3FD] border-[#0B57D0]"
                                : "bg-[#F0F4F9] hover:bg-[#E8EDF5] border-transparent"
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <FolderIcon folder={folder} className="w-5 h-5 shrink-0" />
                              <span className="text-sm font-medium truncate">
                                {folder.name}
                              </span>
                            </div>
                            <button
                              onClick={(e) =>
                                openItemMenu(e, { kind: "folder", item: folder })
                              }
                              className="p-1 rounded-full hover:bg-black/10 shrink-0"
                            >
                              <MoreVertical className="w-4 h-4 text-[#444746]" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {visibleFiles.length > 0 && (
                  <div>
                    {folders.length > 0 && (
                      <h3 className="text-xs font-medium text-[#444746] mb-2.5">Files</h3>
                    )}
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3.5">
                      {visibleFiles.map((file) => {
                        const isSel = isItemSelected("file", file._id);
                        return (
                          <div
                            key={file._id}
                            onClick={(e) =>
                              handleSelectItem(e, { kind: "file", item: file })
                            }
                            onDoubleClick={() => openFileItem(file)}
                            onContextMenu={(e) =>
                              openItemMenu(e, { kind: "file", item: file })
                            }
                            onMouseEnter={(e) => {
                              if (prefs.previewCards !== false) {
                                setHoveredFile({
                                  file,
                                  x: Math.min(e.clientX + 14, window.innerWidth - 290),
                                  y: Math.min(e.clientY + 14, window.innerHeight - 165),
                                });
                              }
                            }}
                            onMouseLeave={() =>
                              setHoveredFile((cur) => (cur?.file._id === file._id ? null : cur))
                            }
                            className={`select-none rounded-xl border p-2.5 flex flex-col cursor-pointer transition ${
                              isSel
                                ? "bg-[#D3E3FD] border-[#0B57D0]"
                                : "bg-[#F0F4F9] hover:bg-[#E8EDF5] border-transparent"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1.5 px-1 pb-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <FileTypeIcon file={file} className="w-4 h-4 shrink-0" />
                                <span className="text-xs font-medium truncate">
                                  {file.filename}
                                </span>
                                {file.metadata.locked && (
                                  <Lock
                                    className="w-3 h-3 text-[#B06000] shrink-0"
                                    aria-label="Locked"
                                  />
                                )}
                                {file.metadata.shortcutTargetId && (
                                  <CornerUpRight
                                    className="w-3 h-3 text-[#0B57D0] shrink-0"
                                    aria-label="Shortcut"
                                  />
                                )}
                              </div>
                              <button
                                onClick={(e) =>
                                  openItemMenu(e, { kind: "file", item: file })
                                }
                                className="p-1 rounded-full hover:bg-black/10 shrink-0"
                              >
                                <MoreVertical className="w-3.5 h-3.5 text-[#444746]" />
                              </button>
                            </div>
                            <div className="h-28 rounded-lg bg-white border border-[#E1E5EA] flex items-center justify-center overflow-hidden">
                              {file.metadata.hasThumbnail && file.metadata.thumbnailID ? (
                                <img
                                  src={getThumbnailUrl(file.metadata.thumbnailID)}
                                  alt={file.filename}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <FileTypeIcon file={file} className="w-10 h-10 opacity-80" />
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* LIST VIEW */
              <div>
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E1E5EA] text-xs font-medium text-[#444746]">
                      <th className="py-2.5 pr-4">Name</th>
                      {activeView === "home" ? (
                        <th className="py-2.5 pr-4">Reason suggested</th>
                      ) : (
                        <>
                          <th className="py-2.5 pr-4 hidden md:table-cell">Owner</th>
                          <th className="py-2.5 pr-4 hidden sm:table-cell">Date modified</th>
                          <th className="py-2.5 pr-4 hidden sm:table-cell">File size</th>
                        </>
                      )}
                      <th className="py-2.5 w-10 text-right" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E1E5EA]/70 text-sm">
                    {orderedListEntries.map((entry, idx) => {
                      if (entry.kind === "folder") {
                        const folder = entry.item;
                        const isSel = isItemSelected("folder", folder._id);
                        return (
                          <tr
                            key={`fld-${folder._id}`}
                            onClick={(e) => handleSelectItem(e, { kind: "folder", item: folder })}
                            onDoubleClick={() => {
                              if (activeView === "trash") {
                                notifyInfo("Restore this folder first to open it.");
                              } else {
                                navigate(`/folder/${folder._id}`);
                              }
                            }}
                            onContextMenu={(e) =>
                              openItemMenu(e, { kind: "folder", item: folder })
                            }
                            className={`select-none cursor-pointer transition ${
                              isSel ? "bg-[#D3E3FD]" : "hover:bg-[#F0F4F9]"
                            }`}
                          >
                            <td className={`${rowPadClass} pr-4`}>
                              <div className="flex items-center gap-3 min-w-0">
                                <FolderIcon folder={folder} className="w-5 h-5 shrink-0" />
                                <span className="font-medium truncate max-w-[360px]">
                                  {folder.name}
                                </span>
                                {folder.starred && (
                                  <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400 shrink-0" />
                                )}
                              </div>
                            </td>
                            <td className={`${rowPadClass} pr-4 text-xs text-[#444746] hidden md:table-cell`}>
                              {user?._id && folder.owner && folder.owner !== user._id ? "Shared" : "me"}
                            </td>
                            <td className={`${rowPadClass} pr-4 text-xs text-[#444746] hidden sm:table-cell`}>
                              {formatShortDate(folder.updatedAt)}
                            </td>
                            <td className={`${rowPadClass} pr-4 text-xs text-[#444746] hidden sm:table-cell`}>
                              —
                            </td>
                            <td className={`${rowPadClass} text-right`}>
                              <button
                                onClick={(e) =>
                                  openItemMenu(e, { kind: "folder", item: folder })
                                }
                                className="p-1.5 rounded-full hover:bg-black/10 text-[#444746]"
                                title="More actions"
                              >
                                <MoreVertical className="w-4 h-4" />
                              </button>
                            </td>
                          </tr>
                        );
                      }

                      const file = entry.item;
                      const isSel = isItemSelected("file", file._id);
                      const bucket =
                        activeView === "recent" ? getRecentBucket(file.uploadDate) : null;
                      const prevEntry = activeView === "recent" && idx > 0 ? orderedListEntries[idx - 1] : null;
                      const prevBucket =
                        prevEntry && prevEntry.kind === "file"
                          ? getRecentBucket(prevEntry.item.uploadDate)
                          : null;
                      return (
                        <React.Fragment key={`fil-${file._id}`}>
                          {bucket && bucket !== prevBucket && (
                            <tr>
                              <td
                                colSpan={5}
                                className="pt-4 pb-1.5 text-xs font-medium text-[#444746] bg-white"
                              >
                                {bucket}
                              </td>
                            </tr>
                          )}
                          <tr
                            onClick={(e) => handleSelectItem(e, { kind: "file", item: file })}
                            onDoubleClick={() => openFileItem(file)}
                            onContextMenu={(e) =>
                              openItemMenu(e, { kind: "file", item: file })
                            }
                            onMouseEnter={(e) => {
                              if (prefs.previewCards !== false) {
                                setHoveredFile({
                                  file,
                                  x: Math.min(e.clientX + 14, window.innerWidth - 290),
                                  y: Math.min(e.clientY + 14, window.innerHeight - 165),
                                });
                              }
                            }}
                            onMouseLeave={() =>
                              setHoveredFile((cur) => (cur?.file._id === file._id ? null : cur))
                            }
                            className={`select-none cursor-pointer transition ${
                              isSel ? "bg-[#D3E3FD]" : "hover:bg-[#F0F4F9]"
                            }`}
                          >
                            <td className={`${rowPadClass} pr-4`}>
                              <div className="flex items-center gap-3 min-w-0">
                                <FileTypeIcon file={file} className="w-5 h-5 shrink-0" />
                                <span className="truncate max-w-[360px] text-[#1F1F1F]">
                                  {file.filename}
                                </span>
                                {file.metadata.shortcutTargetId && (
                                  <CornerUpRight
                                    className="w-3.5 h-3.5 text-[#0B57D0] shrink-0"
                                    aria-label="Shortcut"
                                  />
                                )}
                                {file.metadata.locked && (
                                  <Lock
                                    className="w-3.5 h-3.5 text-[#B06000] shrink-0"
                                    aria-label="Locked"
                                  />
                                )}
                                {offlineIds.has(file._id) && (
                                  <span
                                    title="Available offline"
                                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-[#E6F4EA] text-[#137333] text-[10px] font-medium shrink-0"
                                  >
                                    <CheckCircle2 className="w-3 h-3" /> Offline
                                  </span>
                                )}
                                {file.metadata.starred && (
                                  <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400 shrink-0" />
                                )}
                              </div>
                            </td>
                            {activeView === "home" ? (
                              <td className={`${rowPadClass} pr-4 text-xs text-[#444746]`}>
                                {reasonSuggested(file)}
                              </td>
                            ) : (
                              <>
                                <td className={`${rowPadClass} pr-4 text-xs text-[#444746] hidden md:table-cell`}>
                                  {activeView === "shared-with-me" ? (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#EDF2FA] text-[#0B57D0] text-[11px] font-medium capitalize">
                                      {getUserRoleForFile(file)}
                                    </span>
                                  ) : user?._id && file.metadata.owner !== user._id ? (
                                    "Shared"
                                  ) : (
                                    "me"
                                  )}
                                </td>
                                <td className={`${rowPadClass} pr-4 text-xs text-[#444746] hidden sm:table-cell`}>
                                  {formatShortDate(file.uploadDate)}
                                </td>
                                <td className={`${rowPadClass} pr-4 text-xs text-[#444746] hidden sm:table-cell`}>
                                  {formatBytes(file.metadata.size)}
                                </td>
                              </>
                            )}
                            <td className={`${rowPadClass} text-right`}>
                              <button
                                onClick={(e) =>
                                  openItemMenu(e, { kind: "file", item: file })
                                }
                                className="p-1.5 rounded-full hover:bg-black/10 text-[#444746]"
                                title="More actions"
                              >
                                <MoreVertical className="w-4 h-4" />
                              </button>
                            </td>
                          </tr>
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>

                {activeView === "home" && files.length > 0 && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowAllHome((s) => !s);
                    }}
                    className="mt-4 ml-2 text-xs font-medium text-[#0B57D0] hover:bg-[#EDF2FA] px-3 py-1.5 rounded-full"
                  >
                    {showAllHome ? "Show fewer" : "View more"}
                  </button>
                )}
              </div>
            )}
          </div>
        </main>

        {/* RIGHT DETAILS DRAWER */}
        {detailsOpen && activeView !== "settings" && (
          <DetailsDrawer
            selected={selected}
            currentUserId={user?._id}
            onClose={() => setDetailsOpen(false)}
            onShareFile={
              selected?.kind === "file" ? () => setShareFile(selected.item) : undefined
            }
            onToggleStar={selected ? () => handleToggleStar(selected) : undefined}
            onFileUpdated={handleFileUpdated}
          />
        )}

        {/* RIGHT COMPANION SIDE PANEL (Calendar, Keep, Tasks, Contacts, Add-ons) */}
        <CompanionPanel
          activeTab={companionTab}
          onSelectTab={setCompanionTab}
          onToast={notifyInfo}
          enabledApps={connectedApps}
        />
      </div>

      {/* CONTEXT / MORE ACTIONS FLOATING MENU */}
      {menuAnchor && (() => {
        const isFileMenu = menuAnchor.item.kind === "file";
        const menuFile = isFileMenu ? (menuAnchor.item.item as TDriveFile) : null;
        const menuFolder = !isFileMenu ? (menuAnchor.item.item as TDriveFolder) : null;
        const menuRole = menuFile ? getUserRoleForFile(menuFile) : user?._id && menuFolder?.owner && menuFolder.owner !== user._id ? "viewer" : "owner";
        const canWriteMenu = menuRole === "owner" || menuRole === "editor";
        const canDownloadMenu = menuFile ? canDownloadFile(menuFile) : true;
        const itemProjectIds = new Set(
          isFileMenu ? menuFile?.metadata.projectIds || [] : menuFolder?.projectIds || []
        );
        return (
        <div
          style={{ left: menuAnchor.x, top: menuAnchor.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-56 max-h-[80vh] overflow-y-auto bg-white rounded-xl shadow-xl border border-[#E1E5EA] py-1.5 text-sm"
        >
          {menuAnchor.item.kind === "file" && (
            <>
              <button
                onClick={() => {
                  const f = menuAnchor.item.item as TDriveFile;
                  setMenuAnchor(null);
                  setPreviewFile(f);
                }}
                className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
              >
                <Eye className="w-4 h-4 text-[#444746]" />
                <span>Preview</span>
              </button>
              <button
                onClick={() => {
                  const f = menuAnchor.item.item as TDriveFile;
                  setMenuAnchor(null);
                  setAskAiState({
                    open: true,
                    targetFileIds: [f._id],
                    targetLabel: f.filename,
                  });
                }}
                className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
              >
                <Sparkles className="w-4 h-4 text-[#0B57D0]" />
                <span>Ask T-Drive AI</span>
              </button>
              {(getFileKind(menuAnchor.item.item as TDriveFile) === "text" ||
                getFileKind(menuAnchor.item.item as TDriveFile) === "sheet" ||
                getFileKind(menuAnchor.item.item as TDriveFile) === "slide" ||
                getFileKind(menuAnchor.item.item as TDriveFile) === "form" ||
                getFileKind(menuAnchor.item.item as TDriveFile) === "drawing" ||
                getFileKind(menuAnchor.item.item as TDriveFile) === "vid") && (
                <button
                  onClick={() => {
                    const f = menuAnchor.item.item as TDriveFile;
                    const fk = getFileKind(f);
                    setMenuAnchor(null);
                    setEditorModal({
                      kind: fk === "text" ? "doc" : (fk as "sheet" | "slide" | "form" | "drawing" | "vid"),
                      mode: "edit",
                      file: f,
                    });
                  }}
                  className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                >
                  <FileText className="w-4 h-4 text-[#0B57D0]" />
                  <span>
                    {(() => {
                      const f = menuAnchor.item.item as TDriveFile;
                      const fk = getFileKind(f);
                      if (fk !== "text") return `Open in T-Drive ${fk.charAt(0).toUpperCase() + fk.slice(1)}s`.replace("Formss", "Forms");
                      const role = getUserRoleForFile(f);
                      if (role === "owner" || role === "editor") return "Edit / Co-edit doc";
                      if (role === "commenter") return "Comments & Suggest";
                      return "View comments";
                    })()}
                  </span>
                </button>
              )}
              {canDownloadFile(menuAnchor.item.item as TDriveFile) && (
                <a
                  href={getDownloadUrl(menuAnchor.item.item._id)}
                  download={(menuAnchor.item.item as TDriveFile).filename}
                  onClick={() => setMenuAnchor(null)}
                  className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                >
                  <Download className="w-4 h-4 text-[#444746]" />
                  <span>Download</span>
                </a>
              )}
              <button
                onClick={() => {
                  const f = menuAnchor.item.item as TDriveFile;
                  setMenuAnchor(null);
                  setShareFile(f);
                }}
                className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
              >
                <Share2 className="w-4 h-4 text-[#444746]" />
                <span>Share</span>
              </button>
              <button
                onClick={() => {
                  const f = menuAnchor.item.item as TDriveFile;
                  setMenuAnchor(null);
                  handleCopyShareLink(f);
                }}
                className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
              >
                <Link2 className="w-4 h-4 text-[#444746]" />
                <span>Copy link</span>
              </button>
              {canDownloadFile(menuAnchor.item.item as TDriveFile) && (
                <button
                  onClick={() => {
                    const f = menuAnchor.item.item as TDriveFile;
                    setMenuAnchor(null);
                    void handleCopyFile(f);
                  }}
                  className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                >
                  <Copy className="w-4 h-4 text-[#444746]" />
                  <span>Make a copy</span>
                </button>
              )}
            </>
          )}
          {menuAnchor.item.kind === "folder" && (
            <a
              href={getDownloadZipUrl([menuAnchor.item.item._id], [])}
              onClick={() => setMenuAnchor(null)}
              className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
            >
              <Download className="w-4 h-4 text-[#444746]" />
              <span>Download ZIP</span>
            </a>
          )}

          {activeView !== "trash" ? (
            <>
              {canWriteMenu && (
                <button
                  onClick={() => {
                    const t = menuAnchor.item;
                    const curName = t.kind === "file" ? t.item.filename : t.item.name;
                    setMenuAnchor(null);
                    setPromptModal({ kind: "rename", target: t, value: curName });
                  }}
                  className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                >
                  <Pencil className="w-4 h-4 text-[#444746]" />
                  <span>Rename</span>
                </button>
              )}
              <button
                onClick={() => {
                  const t = menuAnchor.item;
                  setMenuAnchor(null);
                  handleToggleStar(t);
                }}
                className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
              >
                <Star className="w-4 h-4 text-[#444746]" />
                <span>
                  {(menuAnchor.item.kind === "file"
                    ? menuAnchor.item.item.metadata.starred
                    : menuAnchor.item.item.starred)
                    ? "Remove from Starred"
                    : "Add to Starred"}
                </span>
              </button>
              {canWriteMenu && (
                <button
                  onClick={() => {
                    const t = menuAnchor.item;
                    setMenuAnchor(null);
                    setMoveTargets([t]);
                  }}
                  className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                >
                  <FolderInput className="w-4 h-4 text-[#444746]" />
                  <span>Move</span>
                </button>
              )}
              {menuAnchor.item.kind === "file" && (
                <>
                  {canDownloadMenu && (
                    <button
                      onClick={() => {
                        const f = menuAnchor.item.item as TDriveFile;
                        setMenuAnchor(null);
                        void handleToggleOffline(f);
                      }}
                      className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                    >
                      <WifiOff className="w-4 h-4 text-[#188038]" />
                      <span>
                        {offlineIds.has((menuAnchor.item.item as TDriveFile)._id)
                          ? "Remove from offline"
                          : "Make available offline"}
                      </span>
                    </button>
                  )}
                  {canWriteMenu && (
                    <button
                      onClick={() => {
                        const f = menuAnchor.item.item as TDriveFile;
                        setMenuAnchor(null);
                        setShortcutDestId("/");
                        setShortcutFile(f);
                      }}
                      className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                    >
                      <CornerUpRight className="w-4 h-4 text-[#444746]" />
                      <span>Add shortcut</span>
                    </button>
                  )}
                  {activeView === "home" && (
                    <button
                      onClick={() => {
                        const f = menuAnchor.item.item as TDriveFile;
                        setMenuAnchor(null);
                        void handleDismissSuggestion(f);
                      }}
                      className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                    >
                      <ThumbsDown className="w-4 h-4 text-[#444746]" />
                      <span>Not a helpful suggestion</span>
                    </button>
                  )}
                  {canWriteMenu && (
                    <>
                      <button
                        onClick={() => {
                          const f = menuAnchor.item.item as TDriveFile;
                          setMenuAnchor(null);
                          void handleToggleSpam(f, activeView !== "spam");
                        }}
                        className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                      >
                        <ShieldAlert className="w-4 h-4 text-[#B06000]" />
                        <span>{activeView === "spam" ? "Not spam (restore)" : "Report spam"}</span>
                      </button>
                      <button
                        onClick={() => {
                          const f = menuAnchor.item.item as TDriveFile;
                          setMenuAnchor(null);
                          void handleToggleLock(f);
                        }}
                        className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                      >
                        {(menuAnchor.item.item as TDriveFile).metadata.locked ? (
                          <>
                            <LockOpen className="w-4 h-4 text-[#B06000]" />
                            <span>Unlock file</span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-4 h-4 text-[#444746]" />
                            <span>Lock file</span>
                          </>
                        )}
                      </button>
                    </>
                  )}
                </>
              )}
              {menuAnchor.item.kind === "folder" && canWriteMenu && (
                <>
                  <button
                    onClick={() => {
                      const fld = menuAnchor.item.item as TDriveFolder;
                      setMenuAnchor(null);
                      setShareFolderTarget(fld);
                    }}
                    className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
                  >
                    <Share2 className="w-4 h-4 text-[#0B57D0]" />
                    <span>Share folder (ACL)</span>
                  </button>
                <div className="px-4 py-2 space-y-1.5 border-t border-[#E1E5EA] mt-1">
                  <div className="flex items-center gap-2 text-xs text-[#444746]">
                    <Palette className="w-3.5 h-3.5" />
                    <span>Folder colour</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {FOLDER_COLORS.map((c) => (
                      <button
                        key={c.hex}
                        type="button"
                        title={c.label}
                        aria-label={`Folder colour ${c.label}`}
                        onClick={() => {
                          const fld = menuAnchor.item.item as TDriveFolder;
                          setMenuAnchor(null);
                          void handleSetFolderColor(fld, c.hex);
                        }}
                        className="w-5 h-5 rounded-full border border-black/15 hover:scale-110 transition"
                        style={{ backgroundColor: c.hex }}
                      />
                    ))}
                    <button
                      type="button"
                      title="Default grey"
                      onClick={() => {
                        const fld = menuAnchor.item.item as TDriveFolder;
                        setMenuAnchor(null);
                        void handleSetFolderColor(fld, undefined);
                      }}
                      className="w-5 h-5 rounded-full border border-[#C4C7C5] bg-[#444746]/25 hover:scale-110 transition text-[10px]"
                    >
                      ×
                    </button>
                  </div>
                </div>
                </>
              )}
              {projects.length > 0 && canWriteMenu && (
                <div className="px-4 py-1.5 border-t border-[#E1E5EA] space-y-1">
                  <div className="text-[11px] font-medium text-[#444746] flex items-center gap-1">
                    <Briefcase className="w-3 h-3" /> Projects
                  </div>
                  <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                    {projects.map((p) => {
                      const assigned = itemProjectIds.has(p._id);
                      return (
                        <button
                          key={p._id}
                          type="button"
                          onClick={async () => {
                            const t = menuAnchor.item;
                            setMenuAnchor(null);
                            try {
                              await assignProjectAPI(p._id, t.item._id, t.kind, !assigned);
                              notifySuccess(
                                assigned
                                  ? `Removed from project "${p.name}"`
                                  : `Added to project "${p.name}"`
                              );
                              refreshView();
                            } catch {
                              toast.error("Could not update project assignment.");
                            }
                          }}
                          className={`px-2 py-0.5 rounded-full text-[11px] inline-flex items-center gap-1 ${
                            assigned
                              ? "bg-[#C2E7FF] text-[#001D35] font-medium"
                              : "bg-[#F0F4F9] hover:bg-[#D3E3FD] text-[#001D35]"
                          }`}
                        >
                          {assigned && <Check className="w-2.5 h-2.5" />}
                          {p.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <button
                onClick={() => {
                  setDetailsOpen(true);
                  setMenuAnchor(null);
                }}
                className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
              >
                <Info className="w-4 h-4 text-[#444746]" />
                <span>File details</span>
              </button>
              {canWriteMenu && (
                <>
                  <div className="my-1 border-t border-[#E1E5EA]" />
                  {activeView === "spam" && (
                    <button
                      onClick={() => {
                        const t = menuAnchor.item;
                        setMenuAnchor(null);
                        setConfirmDelete({ kind: "single", target: t });
                      }}
                      className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#FCE8E6] text-[#B3261E] text-left"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Delete forever</span>
                    </button>
                  )}
                  <button
                    onClick={() => {
                      const t = menuAnchor.item;
                      setMenuAnchor(null);
                      handleTrash(t);
                    }}
                    className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#FCE8E6] text-[#B3261E] text-left"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Move to Trash</span>
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <button
                onClick={() => {
                  const t = menuAnchor.item;
                  setMenuAnchor(null);
                  handleRestore(t);
                }}
                className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#F0F4F9] text-left"
              >
                <RotateCcw className="w-4 h-4 text-[#0B57D0]" />
                <span>Restore</span>
              </button>
              <button
                onClick={() => {
                  const t = menuAnchor.item;
                  setMenuAnchor(null);
                  setConfirmDelete({ kind: "single", target: t });
                }}
                className="w-full px-4 py-2 flex items-center gap-3 hover:bg-[#FCE8E6] text-[#B3261E] text-left"
              >
                <Trash2 className="w-4 h-4" />
                <span>Delete forever</span>
              </button>
            </>
          )}
        </div>
        );
      })()}

      {/* UPLOAD PROGRESS DRAWER */}
      {uploads.length > 0 && (() => {
        const hasUploading = uploads.some((u) => u.status === "uploading");
        const hasError = uploads.some((u) => u.status === "error");
        const hasPausedOrInterrupted = uploads.some(
          (u) => u.status === "paused" || u.status === "interrupted"
        );
        const allCancelled = uploads.every((u) => u.status === "cancelled");
        const headerText = hasUploading
          ? "Encrypting & uploading to Telegram..."
          : hasError
          ? "Uploads finished with errors"
          : hasPausedOrInterrupted
          ? "Paused / interrupted uploads"
          : allCancelled
          ? "Uploads cancelled"
          : "Uploads complete";
        const uploadDrawerRightClass =
          companionTab && detailsOpen && activeView !== "settings"
            ? "right-4 md:right-[680px]"
            : detailsOpen && activeView !== "settings"
            ? "right-4 md:right-[384px]"
            : companionTab
            ? "right-4 md:right-[368px]"
            : "right-4 md:right-[68px]";
        return (
        <div
          className={`fixed bottom-4 ${uploadDrawerRightClass} z-40 w-80 max-w-[calc(100vw-2rem)] bg-white rounded-2xl shadow-xl border border-[#E1E5EA] overflow-hidden`}
        >
          <div className="px-4 py-2.5 bg-[#1F1F1F] text-white flex items-center justify-between text-xs font-medium gap-2">
            <span className="truncate">{headerText}</span>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setUploadsCollapsed((c) => !c)}
                aria-label={uploadsCollapsed ? "Expand upload panel" : "Minimize upload panel"}
                title={uploadsCollapsed ? "Expand" : "Minimize"}
                className="p-1 rounded-full hover:bg-white/10"
              >
                {uploadsCollapsed ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                onClick={() => {
                  const sids = uploads
                    .map((u) => u.sessionId)
                    .filter((s): s is string => Boolean(s));
                  markUploadSessionsDismissed(sids);
                  if (sids.length) void dismissResumableSessionsAPI(sids).catch(() => {});
                  setUploads([]);
                }}
                aria-label="Dismiss upload panel"
                className="p-1 rounded-full hover:bg-white/10"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          {!uploadsCollapsed && (
          <div className="max-h-56 overflow-y-auto divide-y divide-[#F0F4F9]">
            {uploads.map((u) => (
              <div key={u.id} className="px-4 py-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-[#1F1F1F]">{u.name}</div>
                    {u.partCount &&
                      u.partCount > 1 &&
                      (u.status === "uploading" || u.status === "paused" || u.status === "interrupted") && (
                      <div className="text-[10px] text-[#444746]">
                        {u.status === "interrupted"
                          ? `${u.currentPart || 0}/${u.partCount} parts saved on Telegram — re-select file to resume`
                          : `Part ${u.currentPart || 1} of ${u.partCount} (parallel encrypted chunks)`}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <span className="text-[#444746]">
                      {u.status === "completed"
                        ? "Done"
                        : u.status === "paused"
                        ? `Paused (${u.progress}%)`
                        : u.status === "interrupted"
                        ? `Saved (${u.progress}%)`
                        : u.status === "cancelled"
                        ? "Cancelled"
                        : u.status === "error"
                        ? "Error"
                        : `${u.progress}%`}
                    </span>
                    {u.status === "interrupted" && (
                      <button
                        type="button"
                        onClick={() => {
                          pendingResumeTaskRef.current = u;
                          resumeFileInputRef.current?.click();
                        }}
                        title="Select file to resume upload"
                        className="px-2 py-0.5 rounded-full bg-[#EDF2FA] hover:bg-[#D3E3FD] text-[#0B57D0] text-[10px] font-medium"
                      >
                        Resume
                      </button>
                    )}
                    {u.status === "uploading" && u.size > 512 * 1024 && (
                      <button
                        type="button"
                        onClick={() => handlePauseUpload(u.id)}
                        title="Pause upload"
                        aria-label={`Pause ${u.name}`}
                        className="p-1 rounded-full hover:bg-[#EDF2FA] text-[#0B57D0]"
                      >
                        <Pause className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {u.status === "paused" && u.file && (
                      <button
                        type="button"
                        onClick={() => handleRetryUpload(u)}
                        title="Resume upload"
                        aria-label={`Resume ${u.name}`}
                        className="p-1 rounded-full hover:bg-[#EDF2FA] text-[#0B57D0]"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {(u.status === "uploading" || u.status === "paused" || u.status === "interrupted") && (
                      <button
                        type="button"
                        onClick={() => handleCancelUpload(u.id)}
                        title="Cancel upload"
                        aria-label={`Cancel ${u.name}`}
                        className="p-1 rounded-full hover:bg-[#FCE8E6] text-[#B3261E]"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {(u.status === "error" || u.status === "cancelled") && u.file && (
                      <button
                        type="button"
                        onClick={() => handleRetryUpload(u)}
                        title="Retry upload"
                        aria-label={`Retry ${u.name}`}
                        className="p-1 rounded-full hover:bg-[#EDF2FA] text-[#0B57D0]"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="mt-1.5 h-1.5 w-full bg-[#E1E5EA] rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      u.status === "error" || u.status === "cancelled"
                        ? "bg-[#B3261E]"
                        : u.status === "completed"
                        ? "bg-[#188038]"
                        : "bg-[#0B57D0]"
                    }`}
                    style={{ width: `${u.progress}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
          )}
        </div>
        );
      })()}

      {/* CREATE FOLDER / RENAME MODAL */}
      {promptModal && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setPromptModal(null);
              setPromptError("");
            }
          }}
        >
          <form
            onSubmit={handlePromptSubmit}
            className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-xl border border-[#E1E5EA]"
          >
            <h3 className="text-base font-medium text-[#1F1F1F]">
              {promptModal.kind === "create-folder" ? "New folder" : "Rename"}
            </h3>
            <input
              autoFocus
              type="text"
              value={promptModal.value}
              onChange={(e) => {
                setPromptError("");
                setPromptModal({ ...promptModal, value: e.target.value });
              }}
              placeholder={
                promptModal.kind === "create-folder" ? "Untitled folder" : "New name"
              }
              className="mt-4 w-full px-3.5 py-2 rounded-lg border border-[#0B57D0] text-sm focus:outline-none"
            />
            {promptError && (
              <p className="mt-2 text-xs text-[#B3261E]">{promptError}</p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setPromptModal(null);
                  setPromptError("");
                }}
                className="px-4 py-2 rounded-full text-xs font-medium text-[#444746] hover:bg-[#F0F4F9]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white text-xs font-medium"
              >
                {promptModal.kind === "create-folder" ? "Create" : "Save"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* DELETE FOREVER CONFIRMATION MODAL */}
      {confirmDelete && (
        <div
          role="dialog"
          aria-label="Confirm permanent deletion"
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfirmDelete(null);
          }}
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-[#E1E5EA]">
            <h3 className="text-base font-medium text-[#1F1F1F]">
              {confirmDelete.kind === "empty-trash"
                ? "Empty Trash?"
                : "Delete forever?"}
            </h3>
            <p className="mt-2 text-xs text-[#444746] leading-relaxed">
              {confirmDelete.kind === "empty-trash"
                ? "All items in Trash will be crypto-shredded and their chunks (<48h) deleted from Telegram. This action cannot be undone."
                : "Selected item(s) will be crypto-shredded and chunks (<48h) deleted from Telegram. This action cannot be undone."}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="px-4 py-2 rounded-full text-xs font-medium text-[#444746] hover:bg-[#F0F4F9]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void executeConfirmedDelete()}
                className="px-5 py-2 rounded-full bg-[#B3261E] hover:bg-[#8C1D18] text-white text-xs font-medium"
              >
                Delete forever
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PREVIEW, SHARE, MOVE, ADVANCED SEARCH, SHORTCUTS MODALS */}
      {shortcutsOpen && (
        <KeyboardShortcutsModal onClose={() => setShortcutsOpen(false)} />
      )}
      {previewFile && (
        <PreviewModal
          file={previewFile}
          files={activeView === "storage" ? storageFilteredFiles : visibleFiles}
          userRole={getUserRoleForFile(previewFile)}
          onClose={() => setPreviewFile(null)}
          onSelectFile={(f) => setPreviewFile(f)}
          onRename={(f) =>
            setPromptModal({
              kind: "rename",
              target: { kind: "file", item: f },
              value: f.filename,
            })
          }
          onShare={(f) => setShareFile(f)}
          onToggleStar={(f) => handleToggleStar({ kind: "file", item: f })}
          onEditDoc={(f) => {
            setPreviewFile(null);
            setEditorModal({ kind: "doc", mode: "edit", file: f });
          }}
        />
      )}

      {editorModal?.kind === "doc" && (
        <DocEditorModal
          file={editorModal.mode === "edit" ? editorModal.file : null}
          parentId={activeView === "folder" ? currentFolderId : "/"}
          userRole={
            editorModal.mode === "edit"
              ? getUserRoleForFile(editorModal.file)
              : "owner"
          }
          currentUserEmail={user?.email}
          onClose={() => setEditorModal(null)}
          onSaved={(saved, isNew) => {
            if (isNew) {
              toast.success(`Saved "${saved.filename}" to Telegram`);
              refreshView();
            } else {
              handleFileUpdated(saved);
              toast.success(`Updated "${saved.filename}"`);
            }
          }}
        />
      )}

      {editorModal?.kind === "sheet" && (
        <SheetEditorModal
          file={editorModal.mode === "edit" ? editorModal.file : null}
          parentId={activeView === "folder" ? currentFolderId : "/"}
          userRole={
            editorModal.mode === "edit"
              ? getUserRoleForFile(editorModal.file)
              : "owner"
          }
          onClose={() => setEditorModal(null)}
          onSaved={(saved, isNew) => {
            if (isNew) {
              toast.success(`Saved "${saved.filename}" to Telegram`);
              refreshView();
            } else {
              handleFileUpdated(saved);
              toast.success(`Updated "${saved.filename}"`);
            }
          }}
        />
      )}

      {editorModal?.kind === "slide" && (
        <SlidesEditorModal
          file={editorModal.mode === "edit" ? editorModal.file : null}
          parentId={activeView === "folder" ? currentFolderId : "/"}
          userRole={
            editorModal.mode === "edit"
              ? getUserRoleForFile(editorModal.file)
              : "owner"
          }
          onClose={() => setEditorModal(null)}
          onSaved={(saved, isNew) => {
            if (isNew) {
              toast.success(`Saved "${saved.filename}" to Telegram`);
              refreshView();
            } else {
              handleFileUpdated(saved);
              toast.success(`Updated "${saved.filename}"`);
            }
          }}
        />
      )}

      {editorModal?.kind === "form" && (
        <FormEditorModal
          file={editorModal.mode === "edit" ? editorModal.file : null}
          parentId={activeView === "folder" ? currentFolderId : "/"}
          userRole={
            editorModal.mode === "edit"
              ? getUserRoleForFile(editorModal.file)
              : "owner"
          }
          onClose={() => setEditorModal(null)}
          onSaved={(saved, isNew) => {
            if (isNew) {
              toast.success(`Saved "${saved.filename}" to Telegram`);
              refreshView();
            } else {
              handleFileUpdated(saved);
              toast.success(`Updated "${saved.filename}"`);
            }
          }}
        />
      )}

      {editorModal?.kind === "drawing" && (
        <DrawingEditorModal
          file={editorModal.mode === "edit" ? editorModal.file : null}
          parentId={activeView === "folder" ? currentFolderId : "/"}
          userRole={
            editorModal.mode === "edit"
              ? getUserRoleForFile(editorModal.file)
              : "owner"
          }
          onClose={() => setEditorModal(null)}
          onSaved={(saved, isNew) => {
            if (isNew) {
              toast.success(`Saved "${saved.filename}" to Telegram`);
              refreshView();
            } else {
              handleFileUpdated(saved);
              toast.success(`Updated "${saved.filename}"`);
            }
          }}
        />
      )}

      {editorModal?.kind === "vid" && (
        <VidsModal
          file={editorModal.mode === "edit" ? editorModal.file : null}
          parentId={activeView === "folder" ? currentFolderId : "/"}
          userRole={
            editorModal.mode === "edit"
              ? getUserRoleForFile(editorModal.file)
              : "owner"
          }
          onClose={() => setEditorModal(null)}
          onSaved={(saved, isNew) => {
            if (isNew) {
              toast.success(`Saved "${saved.filename}" to Telegram`);
              refreshView();
            } else {
              handleFileUpdated(saved);
              toast.success(`Updated "${saved.filename}"`);
            }
          }}
        />
      )}

      {shortcutFile && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShortcutFile(null);
          }}
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-[#E1E5EA] space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-medium text-[#1F1F1F] flex items-center gap-2">
                <CornerUpRight className="w-4 h-4 text-[#0B57D0]" />
                Add zero-copy shortcut
              </h3>
              <button
                type="button"
                onClick={() => setShortcutFile(null)}
                className="p-1.5 rounded-full hover:bg-[#F0F4F9] text-[#444746]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#444746]">
              Choose where to place a shortcut to &ldquo;{shortcutFile.filename}&rdquo; (uses
              0 extra Telegram bytes).
            </p>
            <select
              value={shortcutDestId}
              onChange={(e) => setShortcutDestId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#C4C7C5] text-xs text-[#1F1F1F] bg-white"
            >
              <option value="/">My Drive (Root)</option>
              {sidebarFolders.map((sf) => (
                <option key={sf._id} value={sf._id}>
                  Folder: {sf.name}
                </option>
              ))}
            </select>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShortcutFile(null)}
                className="px-4 py-1.5 rounded-full text-xs font-medium text-[#444746] hover:bg-[#F0F4F9]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const sc = await createShortcutAPI(shortcutFile._id, shortcutDestId);
                    setShortcutFile(null);
                    toast.success(`Added shortcut "${sc.filename}"`);
                    refreshView();
                  } catch {
                    toast.error("Failed to add shortcut.");
                  }
                }}
                className="px-4 py-1.5 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white text-xs font-medium"
              >
                Add shortcut
              </button>
            </div>
          </div>
        </div>
      )}

      {hoveredFile && !menuAnchor && !previewFile && (
        <div
          style={{ left: hoveredFile.x, top: hoveredFile.y }}
          className="fixed z-40 pointer-events-none w-64 bg-white/95 backdrop-blur rounded-xl shadow-lg border border-[#E1E5EA] p-3 text-xs space-y-1.5"
        >
          {hoveredFile.file.metadata.hasThumbnail && hoveredFile.file.metadata.thumbnailID && (
            <div className="h-28 w-full rounded-lg overflow-hidden bg-[#F0F4F9] border border-[#E1E5EA]">
              <img
                src={getThumbnailUrl(hoveredFile.file.metadata.thumbnailID)}
                alt={hoveredFile.file.filename}
                className="w-full h-full object-cover"
              />
            </div>
          )}
          <div className="font-medium text-[#1F1F1F] truncate">
            {hoveredFile.file.filename}
          </div>
          <div className="text-[11px] text-[#444746]">
            {hoveredFile.file.metadata.mimeType || "Binary"} •{" "}
            {formatBytes(hoveredFile.file.metadata.size)} •{" "}
            {hoveredFile.file.metadata.partCount} Telegram part(s)
          </div>
          {hoveredFile.file.metadata.description && (
            <div className="text-[11px] text-[#1F1F1F] line-clamp-2 pt-1 border-t border-[#F0F4F9]">
              {hoveredFile.file.metadata.description}
            </div>
          )}
          <div className="text-[10px] text-[#0B57D0]">
            {hoveredFile.file.metadata.locked ? "Locked • " : ""}
            {hoveredFile.file.metadata.shortcutTargetId ? "Zero-copy shortcut • " : ""}
            AES-256 encrypted
          </div>
        </div>
      )}

      {shareFile && (
        <ShareModal
          file={shareFile}
          isOwner={!user || shareFile.metadata.owner === user._id}
          onClose={() => setShareFile(null)}
          onUpdated={handleFileUpdated}
        />
      )}

      {moveTargets && moveTargets.length > 0 && (
        <MoveModal
          targets={moveTargets}
          onClose={() => setMoveTargets(null)}
          onMoved={() => {
            void refreshStorage();
            refreshView();
          }}
        />
      )}

      {advSearchOpen && (
        <AdvancedSearchModal
          initial={{
            query: searchInput,
            location: searchLocation,
            typeFilter,
            dateFilter: searchDateFilter,
            sizeFilter: searchSizeFilter,
            person: searchPerson,
            source: searchSource,
            titleOnly: searchTitleOnly,
            todo: searchTodo,
          }}
          onClose={() => setAdvSearchOpen(false)}
          onApply={(vals: SearchFilterValues) => {
            setSearchInput(vals.query);
            setSearchLocation(vals.location);
            setTypeFilter(vals.typeFilter);
            setSearchDateFilter(vals.dateFilter);
            setSearchSizeFilter(vals.sizeFilter);
            setSearchPerson(vals.person);
            setSearchSource(vals.source);
            setSearchTitleOnly(vals.titleOnly);
            setSearchTodo(vals.todo);
            saveRecentSearch(vals.query);
            navigate(`/search/${encodeURIComponent(vals.query)}`);
          }}
        />
      )}

      {desktopModalOpen && (
        <DesktopSyncModal
          onClose={() => setDesktopModalOpen(false)}
          onSyncLocalFolderNow={() => {
            navigate("/computers");
            void handleStartComputerSync();
          }}
        />
      )}

      {shareFolderTarget && (
        <ShareFolderModal
          folder={shareFolderTarget}
          onClose={() => setShareFolderTarget(null)}
          onUpdated={(updated) => {
            setFolders((p) => p.map((x) => (x._id === updated._id ? updated : x)));
            setShareFolderTarget(updated);
          }}
        />
      )}

      {askAiState?.open && (
        <AskAiModal
          initialQuestion={askAiState.initialQuestion}
          targetFileIds={askAiState.targetFileIds}
          targetLabel={askAiState.targetLabel}
          onClose={() => setAskAiState(null)}
          onOpenFileId={(fid) => {
            setAskAiState(null);
            const match = files.find((x) => x._id === fid);
            if (match) {
              openFileItem(match);
            } else {
              getFileInfoAPI(fid)
                .then((fetched) => openFileItem(fetched))
                .catch(() => toast.error("Could not open cited file."));
            }
          }}
        />
      )}
    </div>
  );
};
