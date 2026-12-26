import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  CheckCircle2,
  Eye,
  EyeOff,
  HardDrive,
  Keyboard,
  KeyRound,
  Lock,
  LogOut,
  Monitor,
  Moon,
  Puzzle,
  RefreshCw,
  Shield,
  ShieldCheck,
  Sun,
  Trash2,
} from "lucide-react";
import { toast } from "react-toastify";
import { AxiosError } from "axios";
import {
  ConnectedAppState,
  TDRIVE_APPS_CATALOG,
  loadConnectedAppsState,
  saveConnectedAppsState,
} from "./connectedApps";
import {
  changePasswordAPI,
  cleanupUploadSessionsAPI,
  clearTombstonesAPI,
  detectTelegramChatsAPI,
  disable2faAPI,
  dismissTombstoneAPI,
  getAuditLogAPI,
  getVaultBackupUrl,
  listTombstonesAPI,
  logoutAllAPI,
  reindexFileContentsAPI,
  retryTombstoneAPI,
  setup2faAPI,
  setupTelegramAPI,
  syncTelegramBotInboxAPI,
  updateUserPreferencesAPI,
  verifyVaultBackupAPI,
  type AuditLogEvent,
  verify2faAPI,
} from "../../api/tdrive";
import { LANGUAGE_LABELS, TDriveLanguage } from "./i18n";
import { clearOfflineCache, listOfflineEntries } from "./offlineCache";
import {
  DetectedChat,
  StorageSummary,
  TDriveUser,
  TelegramStatus,
  TombstoneItem,
} from "../../types/tdrive";
import { formatBytes } from "./utils";

export type AppearanceMode = "light" | "dark" | "system";
export type DensityMode = "comfortable" | "cosy" | "compact";
export type StartPageMode = "home" | "my-drive";
export type OpenPdfMode = "preview" | "new-tab";

export interface TDrivePreferences {
  appearance: AppearanceMode;
  density: DensityMode;
  startPage: StartPageMode;
  openPdfs: OpenPdfMode;
  toastNotifications: boolean;
  previewCards?: boolean;
  convertUploads?: boolean;
  language?: TDriveLanguage;
  navigationSounds?: boolean;
}

type SettingsTab = "general" | "apps" | "security" | "vault" | "privacy";

interface SettingsViewProps {
  user: TDriveUser | null;
  storageSummary: StorageSummary | null;
  telegramStatus?: TelegramStatus | null;
  prefs: TDrivePreferences;
  onUpdatePrefs: (patch: Partial<TDrivePreferences>) => void;
  recentSearchCount: number;
  onClearRecentSearches: () => void;
  onOpenStorage: () => void;
  onOpenShortcuts: () => void;
  onGoBack: () => void;
  onTelegramUpdated: (status: TelegramStatus) => void;
  onUserUpdated?: (user: TDriveUser) => void;
  onSignedOutAll: () => void;
  refreshTelegramStatus: () => Promise<TelegramStatus>;
  onConnectedAppsChange?: (next: Record<string, ConnectedAppState>) => void;
}

function getPasswordStrength(pw: string): {
  label: string;
  color: string;
  width: string;
} {
  if (!pw) return { label: "", color: "bg-transparent", width: "w-0" };
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  if (pw.length < 6 || score <= 1) {
    return { label: "Weak", color: "bg-[#B3261E]", width: "w-1/3" };
  }
  if (score <= 3) {
    return { label: "Good", color: "bg-[#B06000]", width: "w-2/3" };
  }
  return { label: "Strong", color: "bg-[#188038]", width: "w-full" };
}

function extractApiError(err: unknown, fallback: string): string {
  if (err instanceof AxiosError) {
    const msg = (err.response?.data as { error?: string } | undefined)?.error;
    if (msg) return msg;
  }
  return fallback;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  storageSummary,
  telegramStatus,
  prefs,
  onUpdatePrefs,
  recentSearchCount,
  onClearRecentSearches,
  onOpenStorage,
  onOpenShortcuts,
  onGoBack,
  onTelegramUpdated,
  onUserUpdated,
  onSignedOutAll,
  refreshTelegramStatus,
  onConnectedAppsChange,
}) => {
  const [tab, setTab] = useState<SettingsTab>("general");
  const [offlineInfo, setOfflineInfo] = useState<{ count: number; bytes: number }>({
    count: 0,
    bytes: 0,
  });

  useEffect(() => {
    listOfflineEntries()
      .then((rows) =>
        setOfflineInfo({
          count: rows.length,
          bytes: rows.reduce((acc, r) => acc + r.size, 0),
        })
      )
      .catch(() => {});
  }, [tab]);
  const [appsState, setAppsState] = useState<Record<string, ConnectedAppState>>(() =>
    loadConnectedAppsState()
  );

  const toggleAppSetting = (
    id: string,
    patch: Partial<ConnectedAppState>
  ) => {
    setAppsState((prev) => {
      const next = {
        ...prev,
        [id]: { ...(prev[id] || { enabled: true, useByDefault: true }), ...patch },
      };
      saveConnectedAppsState(next);
      onConnectedAppsChange?.(next);
      return next;
    });
  };

  // Password form state
  const [oldPass, setOldPass] = useState("");
  const [newPass, setNewPass] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState("");
  const [pwSuccess, setPwSuccess] = useState("");
  const [confirmLogoutAll, setConfirmLogoutAll] = useState(false);

  // Vault / Token rotation security state
  const [vaultPassword, setVaultPassword] = useState("");
  const [newBotToken, setNewBotToken] = useState("");
  const [newChatId, setNewChatId] = useState("");
  const [newApiBase, setNewApiBase] = useState("");
  const [ackRotateWarning, setAckRotateWarning] = useState(false);
  const [showBotToken, setShowBotToken] = useState(false);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultError, setVaultError] = useState("");
  const [vaultSuccess, setVaultSuccess] = useState("");
  const [detectedChats, setDetectedChats] = useState<DetectedChat[]>([]);
  const [tombstones, setTombstones] = useState<TombstoneItem[]>([]);
  const [tombLoading, setTombLoading] = useState(false);
  const [cleaningSessions, setCleaningSessions] = useState(false);
  const [twoFaSetup, setTwoFaSetup] = useState<{
    secret: string;
    otpauthUrl: string;
    recoveryCodes: string[];
  } | null>(null);
  const [twoFaCode, setTwoFaCode] = useState("");
  const [twoFaDisablePass, setTwoFaDisablePass] = useState("");
  const [twoFaBusy, setTwoFaBusy] = useState(false);
  const [twoFaError, setTwoFaError] = useState("");
  const [botSyncing, setBotSyncing] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [auditEvents, setAuditEvents] = useState<AuditLogEvent[]>([]);
  const [auditFilter, setAuditFilter] = useState("");
  const [auditLoading, setAuditLoading] = useState(false);
  const [backupVerifyResult, setBackupVerifyResult] = useState<{
    valid: boolean;
    computedSha256: string;
    counts?: { folders?: number; files?: number; sharedDrives?: number; tombstones?: number };
  } | null>(null);

  const loadAuditLog = async (actionFilter?: string) => {
    try {
      setAuditLoading(true);
      const list = await getAuditLogAPI(100, actionFilter ?? auditFilter);
      setAuditEvents(list);
    } catch {
      setAuditEvents([]);
    } finally {
      setAuditLoading(false);
    }
  };

  const loadTombstones = async () => {
    try {
      setTombLoading(true);
      const list = await listTombstonesAPI();
      setTombstones(list);
    } catch {
      setTombstones([]);
    } finally {
      setTombLoading(false);
    }
  };

  useEffect(() => {
    if (tab === "vault") {
      void loadTombstones();
      void loadAuditLog("");
    }
  }, [tab]);

  const strength = getPasswordStrength(newPass);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwError("");
    setPwSuccess("");
    if (newPass.length < 6) {
      setPwError("New password must be at least 6 characters.");
      return;
    }
    if (newPass !== confirmPass) {
      setPwError("New passwords do not match.");
      return;
    }
    if (oldPass === newPass) {
      setPwError("New password must be different from current password.");
      return;
    }
    try {
      setPwBusy(true);
      await changePasswordAPI(oldPass, newPass);
      setOldPass("");
      setNewPass("");
      setConfirmPass("");
      setPwSuccess("Password updated & other sessions invalidated.");
      if (prefs.toastNotifications) toast.success("Account password updated.");
    } catch (err) {
      setPwError(extractApiError(err, "Failed to update password."));
    } finally {
      setPwBusy(false);
    }
  };

  const submitTokenRotation = async (explicitChatId?: string) => {
    setVaultError("");
    setVaultSuccess("");
    if (!vaultPassword) {
      setVaultError("Enter your current account password to authorize changing the token.");
      return;
    }
    if (!newBotToken.trim() || !newBotToken.includes(":")) {
      setVaultError("Paste a valid BotFather token (e.g. 123456:ABC...).");
      return;
    }
    if (!ackRotateWarning) {
      setVaultError("Please acknowledge the storage migration note above before saving.");
      return;
    }
    try {
      setVaultBusy(true);
      const res = await setupTelegramAPI(
        newBotToken.trim(),
        explicitChatId ?? newChatId,
        vaultPassword,
        newApiBase
      );
      if (res.needsChatSelection && res.chats) {
        setDetectedChats(res.chats);
        return;
      }
      setDetectedChats([]);
      setVaultPassword("");
      setNewBotToken("");
      setNewChatId("");
      setNewApiBase("");
      setAckRotateWarning(false);
      onTelegramUpdated(await refreshTelegramStatus());
      setVaultSuccess("Storage bot token verified & updated securely.");
      if (prefs.toastNotifications) toast.success("Storage connection updated.");
    } catch (err) {
      setVaultError(extractApiError(err, "Could not update Telegram storage token."));
    } finally {
      setVaultBusy(false);
    }
  };

  const handleLogoutAll = async () => {
    try {
      setPwBusy(true);
      await logoutAllAPI();
      onSignedOutAll();
    } catch {
      toast.error("Could not sign out other sessions.");
    } finally {
      setPwBusy(false);
      setConfirmLogoutAll(false);
    }
  };

  const tabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: "general", label: "General", icon: <HardDrive className="w-4 h-4" /> },
    { id: "apps", label: "Manage apps", icon: <Puzzle className="w-4 h-4" /> },
    { id: "security", label: "Security & Password", icon: <Lock className="w-4 h-4" /> },
    { id: "vault", label: "Storage Vault", icon: <KeyRound className="w-4 h-4" /> },
    { id: "privacy", label: "Privacy & Alerts", icon: <Shield className="w-4 h-4" /> },
  ];

  return (
    <div className="max-w-4xl pt-1 pb-8" onClick={(e) => e.stopPropagation()}>
      {/* Drive-style Settings Top Strip */}
      <div className="flex items-center gap-3 pb-4 mb-5 border-b border-[#E1E5EA]">
        <button
          type="button"
          onClick={onGoBack}
          className="p-2 -ml-2 rounded-full hover:bg-[#F0F4F9] text-[#444746]"
          title="Back to files"
          aria-label="Back to files"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div>
          <h2 className="text-lg font-medium text-[#1F1F1F]">T-Drive Settings</h2>
          <p className="text-xs text-[#444746]">{user?.email}</p>
        </div>
      </div>

      <div className="flex flex-col md:flex-row gap-6">
        {/* Left Drive-style Settings Navigation Rail */}
        <nav
          role="menubar"
          aria-label="Settings sections"
          className="md:w-52 shrink-0 flex md:flex-col gap-1 overflow-x-auto pb-1"
        >
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="menuitem"
              onClick={() => setTab(t.id)}
              className={`px-3.5 py-2.5 rounded-full flex items-center gap-2.5 text-xs font-medium whitespace-nowrap transition ${
                tab === t.id
                  ? "bg-[#C2E7FF] text-[#001D35]"
                  : "text-[#444746] hover:bg-[#F0F4F9]"
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </nav>

        {/* Right Settings Content Pane */}
        <div className="flex-1 min-w-0 space-y-6">
          {tab === "general" && (
            <div className="space-y-6">
              {/* Storage */}
              <section className="p-5 rounded-2xl border border-[#E1E5EA] bg-[#F8FAFD] space-y-2.5">
                <h3 className="text-sm font-medium text-[#1F1F1F]">Storage</h3>
                <p className="text-xs text-[#444746]">
                  <strong className="text-[#1F1F1F]">
                    {formatBytes(storageSummary?.totalBytes ?? 0)}
                  </strong>{" "}
                  of <strong className="text-[#1F1F1F]">Unlimited</strong> used •{" "}
                  <span className="text-[#0B57D0] font-medium">
                    Stored free on Telegram
                  </span>
                </p>
                <button
                  type="button"
                  onClick={onOpenStorage}
                  className="text-xs font-medium text-[#0B57D0] hover:underline"
                >
                  View items taking up storage
                </button>
              </section>

              {/* Start page */}
              <section className="p-5 rounded-2xl border border-[#E1E5EA] space-y-3">
                <div>
                  <h3 className="text-sm font-medium text-[#1F1F1F]">Start page</h3>
                  <p className="text-xs text-[#444746]">
                    Choose which page opens when you sign in to T-Drive.
                  </p>
                </div>
                <div role="radiogroup" aria-label="Start page" className="flex flex-wrap gap-3">
                  {(
                    [
                      ["home", "Home"],
                      ["my-drive", "My Drive"],
                    ] as const
                  ).map(([val, label]) => (
                    <label
                      key={val}
                      className={`px-3.5 py-2 rounded-xl border text-xs font-medium cursor-pointer flex items-center gap-2 ${
                        prefs.startPage === val
                          ? "border-[#0B57D0] bg-[#EDF2FA] text-[#001D35]"
                          : "border-[#C4C7C5] text-[#444746] hover:bg-[#F0F4F9]"
                      }`}
                    >
                      <input
                        type="radio"
                        name="tdrive-start-page"
                        checked={prefs.startPage === val}
                        onChange={() => onUpdatePrefs({ startPage: val })}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </section>

              {/* Appearance */}
              <section className="p-5 rounded-2xl border border-[#E1E5EA] space-y-3">
                <div>
                  <h3 className="text-sm font-medium text-[#1F1F1F]">Appearance</h3>
                  <p className="text-xs text-[#444746]">
                    Switch between Light, Dark, or follow your device theme.
                  </p>
                </div>
                <div role="radiogroup" aria-label="Appearance" className="flex flex-wrap gap-3">
                  {(
                    [
                      ["light", "Light", <Sun className="w-3.5 h-3.5" key="sun" />],
                      ["dark", "Dark", <Moon className="w-3.5 h-3.5" key="moon" />],
                      ["system", "Device default", <Monitor className="w-3.5 h-3.5" key="sys" />],
                    ] as const
                  ).map(([val, label, icon]) => (
                    <label
                      key={val}
                      className={`px-3.5 py-2 rounded-xl border text-xs font-medium cursor-pointer flex items-center gap-2 ${
                        prefs.appearance === val
                          ? "border-[#0B57D0] bg-[#EDF2FA] text-[#001D35]"
                          : "border-[#C4C7C5] text-[#444746] hover:bg-[#F0F4F9]"
                      }`}
                    >
                      <input
                        type="radio"
                        name="tdrive-appearance"
                        checked={prefs.appearance === val}
                        onChange={() => onUpdatePrefs({ appearance: val })}
                      />
                      {icon}
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </section>

              {/* Density */}
              <section className="p-5 rounded-2xl border border-[#E1E5EA] space-y-3">
                <div>
                  <h3 className="text-sm font-medium text-[#1F1F1F]">Density</h3>
                  <p className="text-xs text-[#444746]">
                    Adjust vertical spacing of file and folder rows.
                  </p>
                </div>
                <div role="radiogroup" aria-label="Density" className="flex flex-wrap gap-3">
                  {(
                    [
                      ["comfortable", "Comfortable"],
                      ["cosy", "Cosy"],
                      ["compact", "Compact"],
                    ] as const
                  ).map(([val, label]) => (
                    <label
                      key={val}
                      className={`px-3.5 py-2 rounded-xl border text-xs font-medium cursor-pointer flex items-center gap-2 ${
                        prefs.density === val
                          ? "border-[#0B57D0] bg-[#EDF2FA] text-[#001D35]"
                          : "border-[#C4C7C5] text-[#444746] hover:bg-[#F0F4F9]"
                      }`}
                    >
                      <input
                        type="radio"
                        name="tdrive-density"
                        checked={prefs.density === val}
                        onChange={() => onUpdatePrefs({ density: val })}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </section>

              {/* Open PDFs & Keyboard Shortcuts */}
              <section className="p-5 rounded-2xl border border-[#E1E5EA] space-y-4">
                <div>
                  <h3 className="text-sm font-medium text-[#1F1F1F]">Open PDFs</h3>
                  <div role="radiogroup" aria-label="Open PDFs" className="mt-2 flex flex-wrap gap-3">
                    {(
                      [
                        ["preview", "Preview modal"],
                        ["new-tab", "New tab"],
                      ] as const
                    ).map(([val, label]) => (
                      <label
                        key={val}
                        className={`px-3.5 py-2 rounded-xl border text-xs font-medium cursor-pointer flex items-center gap-2 ${
                          prefs.openPdfs === val
                            ? "border-[#0B57D0] bg-[#EDF2FA] text-[#001D35]"
                            : "border-[#C4C7C5] text-[#444746] hover:bg-[#F0F4F9]"
                        }`}
                      >
                        <input
                          type="radio"
                          name="tdrive-open-pdfs"
                          checked={prefs.openPdfs === val}
                          onChange={() => onUpdatePrefs({ openPdfs: val })}
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="pt-3 border-t border-[#E1E5EA] flex items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-medium text-[#1F1F1F]">Convert uploads</div>
                    <div className="text-[11px] text-[#444746]">
                      Convert uploaded text (.txt) and CSV (.csv) files to T-Drive Docs (.md) and Sheets (.tsheet) format automatically
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    aria-label="Convert uploads"
                    checked={Boolean(prefs.convertUploads)}
                    onChange={(e) => onUpdatePrefs({ convertUploads: e.target.checked })}
                    className="w-4 h-4 accent-[#0B57D0]"
                  />
                </div>

                <div className="pt-3 border-t border-[#E1E5EA] flex items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-medium text-[#1F1F1F]">Language</div>
                    <div className="text-[11px] text-[#444746]">
                      Display language for T-Drive navigation and controls
                    </div>
                  </div>
                  <select
                    aria-label="Display language"
                    value={prefs.language || (user?.preferredLanguage as TDriveLanguage) || "en"}
                    onChange={async (e) => {
                      const lang = e.target.value as TDriveLanguage;
                      onUpdatePrefs({ language: lang });
                      try {
                        const updated = await updateUserPreferencesAPI({ preferredLanguage: lang });
                        onUserUpdated?.(updated);
                      } catch {
                        // localStorage already persisted
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg border border-[#C4C7C5] bg-white text-xs text-[#1F1F1F]"
                  >
                    {Object.entries(LANGUAGE_LABELS).map(([code, label]) => (
                      <option key={code} value={code}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="pt-3 border-t border-[#E1E5EA] flex items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-medium text-[#1F1F1F]">Accessibility navigation sounds</div>
                    <div className="text-[11px] text-[#444746]">
                      Play a subtle audio chime on first-letter jump navigation and completion events
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    aria-label="Accessibility navigation sounds"
                    checked={Boolean(prefs.navigationSounds)}
                    onChange={(e) => onUpdatePrefs({ navigationSounds: e.target.checked })}
                    className="w-4 h-4 accent-[#0B57D0]"
                  />
                </div>

                <div className="pt-3 border-t border-[#E1E5EA] flex items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-medium text-[#1F1F1F]">Offline browser cache</div>
                    <div className="text-[11px] text-[#444746]">
                      {offlineInfo.count} file(s) ({formatBytes(offlineInfo.bytes)}) cached in IndexedDB for offline access
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={offlineInfo.count === 0}
                    onClick={async () => {
                      await clearOfflineCache();
                      setOfflineInfo({ count: 0, bytes: 0 });
                      if (prefs.toastNotifications) toast.success("Cleared offline browser cache.");
                    }}
                    className="px-3 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#FCE8E6] hover:text-[#B3261E] disabled:opacity-50 text-xs font-medium"
                  >
                    Clear offline cache
                  </button>
                </div>

                <div className="pt-3 border-t border-[#E1E5EA] flex items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-medium text-[#1F1F1F]">Hover preview cards</div>
                    <div className="text-[11px] text-[#444746]">
                      Show file type, size, encryption parts, and description when hovering a file
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    aria-label="Hover preview cards"
                    checked={prefs.previewCards !== false}
                    onChange={(e) => onUpdatePrefs({ previewCards: e.target.checked })}
                    className="w-4 h-4 accent-[#0B57D0]"
                  />
                </div>

                <div className="pt-3 border-t border-[#E1E5EA] flex items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-medium text-[#1F1F1F]">Keyboard shortcuts</div>
                    <div className="text-[11px] text-[#444746]">
                      Press <kbd className="px-1.5 py-0.5 bg-[#F0F4F9] rounded">?</kbd> anytime
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenShortcuts}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#F0F4F9] text-xs font-medium text-[#1F1F1F]"
                  >
                    <Keyboard className="w-3.5 h-3.5" />
                    View shortcuts
                  </button>
                </div>
              </section>
            </div>
          )}

          {tab === "security" && (
            <div className="space-y-6">
              {/* Change Password with strength meter, confirm field, and inline errors */}
              <form
                onSubmit={handlePasswordSubmit}
                className="p-5 rounded-2xl border border-[#E1E5EA] space-y-3.5"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-medium text-[#1F1F1F] flex items-center gap-2">
                      <Lock className="w-4 h-4 text-[#0B57D0]" />
                      Change account password
                    </h3>
                    <p className="text-xs text-[#444746] mt-0.5">
                      Re-wraps your master encryption key with Argon2id without losing access to
                      your Telegram files.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowPasswords((s) => !s)}
                    className="p-1.5 rounded-full hover:bg-[#F0F4F9] text-[#444746]"
                    title={showPasswords ? "Hide passwords" : "Show passwords"}
                    aria-label={showPasswords ? "Hide passwords" : "Show passwords"}
                  >
                    {showPasswords ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#444746] mb-1">
                    Current password
                  </label>
                  <input
                    type={showPasswords ? "text" : "password"}
                    required
                    autoComplete="current-password"
                    value={oldPass}
                    onChange={(e) => setOldPass(e.target.value)}
                    placeholder="Enter current password"
                    className="w-full px-3.5 py-2 rounded-xl border border-[#C4C7C5] text-sm focus:outline-none focus:border-[#0B57D0]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#444746] mb-1">
                    New password
                  </label>
                  <input
                    type={showPasswords ? "text" : "password"}
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={newPass}
                    onChange={(e) => setNewPass(e.target.value)}
                    placeholder="New password (8+ strong characters recommended)"
                    className="w-full px-3.5 py-2 rounded-xl border border-[#C4C7C5] text-sm focus:outline-none focus:border-[#0B57D0]"
                  />
                  {newPass && (
                    <div className="mt-1.5 flex items-center gap-2">
                      <div className="flex-1 h-1.5 rounded-full bg-[#E1E5EA] overflow-hidden">
                        <div className={`h-full transition-all ${strength.color} ${strength.width}`} />
                      </div>
                      <span className="text-[11px] font-medium text-[#444746]">
                        {strength.label}
                      </span>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#444746] mb-1">
                    Confirm new password
                  </label>
                  <input
                    type={showPasswords ? "text" : "password"}
                    required
                    autoComplete="new-password"
                    value={confirmPass}
                    onChange={(e) => setConfirmPass(e.target.value)}
                    placeholder="Re-enter new password"
                    className="w-full px-3.5 py-2 rounded-xl border border-[#C4C7C5] text-sm focus:outline-none focus:border-[#0B57D0]"
                  />
                </div>

                {pwError && (
                  <p role="alert" className="text-xs text-[#B3261E] bg-[#FCE8E6] px-3 py-2 rounded-xl">
                    {pwError}
                  </p>
                )}
                {pwSuccess && (
                  <p className="text-xs text-[#137333] bg-[#E6F4EA] px-3 py-2 rounded-xl flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{pwSuccess}</span>
                  </p>
                )}

                <div className="pt-1 flex justify-end">
                  <button
                    disabled={pwBusy}
                    type="submit"
                    className="px-5 py-2 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-50 text-white text-xs font-medium"
                  >
                    {pwBusy ? "Updating..." : "Update password"}
                  </button>
                </div>
              </form>

              {/* Two-Factor Authentication (TOTP 2FA) */}
              <section className="p-5 rounded-2xl border border-[#E1E5EA] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-medium text-[#1F1F1F] flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-[#0B57D0]" />
                      Two-Factor Authentication (TOTP 2FA)
                    </h3>
                    <p className="text-xs text-[#444746] mt-0.5">
                      Protect your vault with an authenticator app (Google Authenticator / Authy / 1Password) and 8 one-time recovery codes.
                    </p>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium ${
                      user?.totpEnabled
                        ? "bg-[#E6F4EA] text-[#137333]"
                        : "bg-[#F0F4F9] text-[#444746]"
                    }`}
                  >
                    {user?.totpEnabled ? "Enabled" : "Disabled"}
                  </span>
                </div>

                {!user?.totpEnabled && !twoFaSetup && (
                  <button
                    type="button"
                    disabled={twoFaBusy}
                    onClick={async () => {
                      try {
                        setTwoFaBusy(true);
                        setTwoFaError("");
                        setTwoFaSetup(await setup2faAPI());
                      } catch {
                        setTwoFaError("Could not initialize 2FA setup.");
                      } finally {
                        setTwoFaBusy(false);
                      }
                    }}
                    className="px-4 py-2 rounded-full bg-[#EDF2FA] hover:bg-[#D3E3FD] text-[#0B57D0] text-xs font-medium"
                  >
                    Enable 2FA
                  </button>
                )}

                {twoFaSetup && !user?.totpEnabled && (
                  <div className="p-4 rounded-xl bg-[#F8FAFD] border border-[#E1E5EA] space-y-3 text-xs">
                    <div>
                      <div className="font-medium text-[#1F1F1F]">1. Add secret key to your authenticator app:</div>
                      <code className="mt-1 block p-2 rounded-lg bg-white border border-[#E1E5EA] font-mono select-all break-all">
                        {twoFaSetup.secret}
                      </code>
                    </div>
                    <div>
                      <div className="font-medium text-[#1F1F1F]">2. Save these 8 one-time recovery codes:</div>
                      <div className="mt-1 grid grid-cols-2 sm:grid-cols-4 gap-1.5 font-mono">
                        {twoFaSetup.recoveryCodes.map((c) => (
                          <span key={c} className="px-2 py-1 rounded bg-white border border-[#E1E5EA] text-center">
                            {c}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="flex gap-2 items-center pt-1">
                      <input
                        type="text"
                        value={twoFaCode}
                        onChange={(e) => setTwoFaCode(e.target.value)}
                        placeholder="Enter 6-digit code"
                        className="px-3 py-1.5 rounded-lg border border-[#C4C7C5] bg-white font-mono text-xs w-44"
                      />
                      <button
                        type="button"
                        disabled={twoFaBusy || twoFaCode.trim().length < 6}
                        onClick={async () => {
                          try {
                            setTwoFaBusy(true);
                            setTwoFaError("");
                            const u = await verify2faAPI(twoFaCode.trim());
                            onUserUpdated?.(u);
                            setTwoFaSetup(null);
                            setTwoFaCode("");
                            toast.success("2FA enabled on your account!");
                          } catch {
                            setTwoFaError("Invalid 6-digit authenticator code.");
                          } finally {
                            setTwoFaBusy(false);
                          }
                        }}
                        className="px-4 py-1.5 rounded-full bg-[#0B57D0] text-white font-medium disabled:opacity-50"
                      >
                        Verify &amp; activate
                      </button>
                      <button
                        type="button"
                        onClick={() => setTwoFaSetup(null)}
                        className="px-3 py-1.5 rounded-full text-[#444746] hover:bg-[#E1E5EA]"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {user?.totpEnabled && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <input
                      type="password"
                      value={twoFaDisablePass}
                      onChange={(e) => setTwoFaDisablePass(e.target.value)}
                      placeholder="Current password"
                      className="px-3 py-1.5 rounded-lg border border-[#C4C7C5] w-44"
                    />
                    <input
                      type="text"
                      value={twoFaCode}
                      onChange={(e) => setTwoFaCode(e.target.value)}
                      placeholder="2FA or recovery code"
                      className="px-3 py-1.5 rounded-lg border border-[#C4C7C5] font-mono w-44"
                    />
                    <button
                      type="button"
                      disabled={twoFaBusy || !twoFaDisablePass || !twoFaCode.trim()}
                      onClick={async () => {
                        try {
                          setTwoFaBusy(true);
                          setTwoFaError("");
                          const u = await disable2faAPI(twoFaDisablePass, twoFaCode.trim());
                          onUserUpdated?.(u);
                          setTwoFaDisablePass("");
                          setTwoFaCode("");
                          toast.info("2FA disabled.");
                        } catch {
                          setTwoFaError("Incorrect password or 2FA code.");
                        } finally {
                          setTwoFaBusy(false);
                        }
                      }}
                      className="px-4 py-1.5 rounded-full border border-[#F2B8B5] text-[#B3261E] hover:bg-[#FCE8E6] font-medium disabled:opacity-50"
                    >
                      Disable 2FA
                    </button>
                  </div>
                )}
                {twoFaError && <p className="text-xs text-[#B3261E]">{twoFaError}</p>}
              </section>

              {/* Session Security */}
              <section className="p-5 rounded-2xl border border-[#E1E5EA] space-y-3">
                <h3 className="text-sm font-medium text-[#1F1F1F]">Active sessions</h3>
                <p className="text-xs text-[#444746]">
                  Revoke every refresh token across all browsers and sign out immediately.
                </p>
                {!confirmLogoutAll ? (
                  <button
                    type="button"
                    onClick={() => setConfirmLogoutAll(true)}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-[#F2B8B5] text-[#B3261E] hover:bg-[#FCE8E6] text-xs font-medium"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Sign out all sessions
                  </button>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={pwBusy}
                      onClick={handleLogoutAll}
                      className="px-4 py-2 rounded-full bg-[#B3261E] hover:bg-[#8C1D18] text-white text-xs font-medium"
                    >
                      Confirm sign out everywhere
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmLogoutAll(false)}
                      className="px-4 py-2 rounded-full text-xs font-medium text-[#444746] hover:bg-[#F0F4F9]"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </section>
            </div>
          )}

          {tab === "vault" && (
            <div className="space-y-5">
              {/* Storage Vault Card — password-gated token rotation */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitTokenRotation();
                }}
                className="p-5 rounded-2xl border border-[#E1E5EA] bg-[#F8FAFD] space-y-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-medium text-[#1F1F1F] flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-[#0B57D0]" />
                      Telegram Storage Vault
                    </h3>
                    <p className="text-xs text-[#444746] mt-0.5">
                      Status:{" "}
                      <strong className={telegramStatus?.configured ? "text-[#188038]" : "text-[#B3261E]"}>
                        {telegramStatus?.configured ? "Connected" : "Not connected"}
                      </strong>{" "}
                      • End-to-end AES-256-CBC encrypted (credentials hidden).
                    </p>
                    <p className="text-[11px] text-[#444746] mt-0.5">
                      Endpoint:{" "}
                      {telegramStatus?.isLocalBotApi
                        ? "Custom Local Bot API Server (up to 256 MB chunks)"
                        : "Telegram Cloud Bot API (4× parallel encrypted chunks ≤19 MB — configure Local Bot API URL below to raise limit up to 256 MB)"}
                    </p>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-[#FEF7E0] border border-[#F9AB00]/35 text-xs text-[#5F4200] flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-[#B06000] shrink-0 mt-0.5" />
                  <span>
                    Changing your Bot Token affects future uploads. Keep the same private Telegram
                    group or promote your new bot to <strong>Administrator</strong> in your existing
                    group so older files remain downloadable.
                  </span>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#444746] mb-1">
                    Current account password (required to authorize token change)
                  </label>
                  <input
                    type="password"
                    required
                    autoComplete="current-password"
                    value={vaultPassword}
                    onChange={(e) => {
                      setVaultError("");
                      setVaultPassword(e.target.value);
                    }}
                    placeholder="Verify current password"
                    className="w-full px-3.5 py-2 rounded-xl border border-[#C4C7C5] bg-white text-sm focus:outline-none focus:border-[#0B57D0]"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-[#444746]">
                      New Telegram Bot Token
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowBotToken((s) => !s)}
                      className="text-[11px] text-[#0B57D0] hover:underline"
                    >
                      {showBotToken ? "Mask token" : "Reveal"}
                    </button>
                  </div>
                  <input
                    type={showBotToken ? "text" : "password"}
                    required
                    value={newBotToken}
                    onChange={(e) => {
                      setVaultError("");
                      setNewBotToken(e.target.value);
                    }}
                    placeholder="123456789:ABCdefGHI..."
                    className="w-full px-3.5 py-2 rounded-xl border border-[#C4C7C5] bg-white text-sm font-mono focus:outline-none focus:border-[#0B57D0]"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-[#444746]">
                      Private Group Chat ID (optional — keeps current group if blank, or paste -100... / Telegram Web link)
                    </label>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          setVaultError("");
                          const res = await detectTelegramChatsAPI();
                          if (res.chats.length === 0) {
                            setVaultError("No recent chats found — send /start inside your private group first.");
                          } else {
                            setDetectedChats(res.chats);
                          }
                        } catch {
                          setVaultError("Could not detect chats using your current connected bot.");
                        }
                      }}
                      className="text-[11px] text-[#0B57D0] hover:underline shrink-0"
                    >
                      Re-detect chats
                    </button>
                  </div>
                  <input
                    type="text"
                    value={newChatId}
                    onChange={(e) => setNewChatId(e.target.value)}
                    placeholder="-100... or https://web.telegram.org/k/#-..."
                    className="w-full px-3.5 py-2 rounded-xl border border-[#C4C7C5] bg-white text-sm font-mono focus:outline-none focus:border-[#0B57D0]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#444746] mb-1">
                    Bot API Server URL (optional — leave blank for https://api.telegram.org; Local Bot API raises part cap to 256 MB)
                  </label>
                  <input
                    type="text"
                    value={newApiBase}
                    onChange={(e) => setNewApiBase(e.target.value)}
                    placeholder="https://api.telegram.org (or http://host.docker.internal:8081)"
                    className="w-full px-3.5 py-2 rounded-xl border border-[#C4C7C5] bg-white text-sm font-mono focus:outline-none focus:border-[#0B57D0]"
                  />
                </div>

                <label className="flex items-start gap-2.5 text-xs text-[#444746] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={ackRotateWarning}
                    onChange={(e) => setAckRotateWarning(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    I confirmed my new bot is Administrator in my private vault group and want to
                    rotate the storage token.
                  </span>
                </label>

                {detectedChats.length > 0 && (
                  <div className="p-3 rounded-xl bg-white border border-[#E1E5EA] space-y-2">
                    <p className="text-xs font-medium text-[#1F1F1F]">
                      Select target Telegram group:
                    </p>
                    <div className="space-y-1.5">
                      {detectedChats.map((c) => (
                        <button
                          key={c.chatId}
                          type="button"
                          onClick={() => void submitTokenRotation(c.chatId)}
                          className="w-full px-3 py-2 rounded-lg border border-[#C4C7C5] hover:bg-[#EDF2FA] text-left text-xs flex justify-between"
                        >
                          <span className="font-medium text-[#1F1F1F]">{c.title}</span>
                          <span className="text-[#444746]">{c.type}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {vaultError && (
                  <p role="alert" className="text-xs text-[#B3261E] bg-[#FCE8E6] px-3 py-2 rounded-xl">
                    {vaultError}
                  </p>
                )}
                {vaultSuccess && (
                  <p className="text-xs text-[#137333] bg-[#E6F4EA] px-3 py-2 rounded-xl flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{vaultSuccess}</span>
                  </p>
                )}

                <div className="flex justify-end">
                  <button
                    disabled={
                      vaultBusy || !vaultPassword || !newBotToken.trim() || !ackRotateWarning
                    }
                    type="submit"
                    className="px-5 py-2 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-50 text-white text-xs font-medium"
                  >
                    {vaultBusy ? "Verifying..." : "Verify & update token"}
                  </button>
                </div>
              </form>

              {/* Telegram Bot Inbox + Full-Text Search/AI Indexing */}
              <section className="p-5 rounded-2xl border border-[#E1E5EA] bg-white space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-medium text-[#1F1F1F]">
                      Telegram Bot Inbox &amp; Whole-Vault Search Index
                    </h3>
                    <p className="text-xs text-[#444746] mt-0.5">
                      Send files, photos, videos, or voice notes directly to your Telegram bot (add <code>#folder</code> in caption) or use <code>/stats</code>, <code>/recent</code>, <code>/search</code>, <code>/mkdir</code>, and <code>/get</code> inside Telegram.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={botSyncing}
                      onClick={async () => {
                        try {
                          setBotSyncing(true);
                          const res = await syncTelegramBotInboxAPI();
                          toast.success(
                            `Telegram Bot synced: ${res.ingestedFiles} file(s) ingested, ${res.commandsHandled} command(s) answered.`
                          );
                        } catch {
                          toast.error("Could not sync Telegram Bot inbox.");
                        } finally {
                          setBotSyncing(false);
                        }
                      }}
                      className="px-3.5 py-1.5 rounded-full bg-[#EDF2FA] hover:bg-[#D3E3FD] text-[#0B57D0] text-xs font-medium disabled:opacity-50"
                    >
                      {botSyncing ? "Syncing Bot..." : "Sync Telegram Bot Inbox"}
                    </button>
                    <button
                      type="button"
                      disabled={reindexing}
                      onClick={async () => {
                        try {
                          setReindexing(true);
                          const res = await reindexFileContentsAPI();
                          toast.success(
                            `Indexed ${res.indexed} new file(s) (${res.totalIndexed} total searchable in full-text & AI index).`
                          );
                        } catch {
                          toast.error("Failed to reindex vault contents.");
                        } finally {
                          setReindexing(false);
                        }
                      }}
                      className="px-3.5 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#F0F4F9] text-[#1F1F1F] text-xs font-medium disabled:opacity-50"
                    >
                      {reindexing ? "Indexing..." : "Index Text & PDFs for Search/AI"}
                    </button>
                  </div>
                </div>
              </section>

              {/* Vault Backup & Checksum Verification */}
              <section className="p-5 rounded-2xl border border-[#E1E5EA] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-medium text-[#1F1F1F]">
                      Vault Metadata Backup &amp; Integrity Verification
                    </h3>
                    <p className="text-xs text-[#444746] mt-0.5">
                      Export a SHA-256-checksummed JSON snapshot of folders, file metadata, and Shared Drives,
                      or verify an existing backup file against tampering.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <a
                      href={getVaultBackupUrl()}
                      className="px-3.5 py-1.5 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] text-white text-xs font-medium"
                    >
                      Download Vault Backup
                    </a>
                    <label className="px-3.5 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#F0F4F9] text-[#1F1F1F] text-xs font-medium cursor-pointer">
                      Verify Backup JSON
                      <input
                        type="file"
                        accept=".json,application/json"
                        className="hidden"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          e.target.value = "";
                          if (!f) return;
                          try {
                            const parsed = JSON.parse(await f.text());
                            const res = await verifyVaultBackupAPI(parsed);
                            setBackupVerifyResult(res);
                            if (res.valid) {
                              toast.success("Backup SHA-256 checksum verified!");
                            } else {
                              toast.error("Backup checksum mismatch — file may be modified or corrupted!");
                            }
                          } catch {
                            toast.error("Invalid backup JSON file.");
                          }
                        }}
                      />
                    </label>
                  </div>
                </div>
                {backupVerifyResult && (
                  <div
                    className={`p-3 rounded-xl text-xs border ${
                      backupVerifyResult.valid
                        ? "bg-[#E6F4EA] border-[#CEEAD6] text-[#137333]"
                        : "bg-[#FCE8E6] border-[#F5C2C0] text-[#B3261E]"
                    }`}
                  >
                    <div className="font-medium">
                      {backupVerifyResult.valid ? "Checksum Valid (SHA-256 Matched)" : "Checksum Mismatch"}
                    </div>
                    <div className="text-[11px] opacity-90 mt-0.5 break-all">
                      SHA-256: <code>{backupVerifyResult.computedSha256}</code>
                    </div>
                    {backupVerifyResult.counts && (
                      <div className="text-[11px] opacity-90 mt-0.5">
                        Files: {backupVerifyResult.counts.files ?? 0} · Folders:{" "}
                        {backupVerifyResult.counts.folders ?? 0} · Shared Drives:{" "}
                        {backupVerifyResult.counts.sharedDrives ?? 0} · Tombstones:{" "}
                        {backupVerifyResult.counts.tombstones ?? 0}
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* Account Audit Log */}
              <section className="p-5 rounded-2xl border border-[#E1E5EA] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-medium text-[#1F1F1F]">Account Audit Log</h3>
                    <p className="text-xs text-[#444746] mt-0.5">
                      Recent uploads, renames, shares, restores, and deletions across your files.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={auditFilter}
                      onChange={(e) => setAuditFilter(e.target.value)}
                      placeholder="Filter action..."
                      className="px-2.5 py-1 rounded-lg border border-[#C4C7C5] text-xs w-36"
                    />
                    <button
                      type="button"
                      onClick={() => void loadAuditLog(auditFilter)}
                      className="px-3 py-1 rounded-full border border-[#C4C7C5] hover:bg-[#F0F4F9] text-xs font-medium"
                    >
                      Refresh
                    </button>
                    <button
                      type="button"
                      disabled={auditEvents.length === 0}
                      onClick={() => {
                        const csvSafe = (raw: string) => {
                          const s = raw.replace(/"/g, '""');
                          return /^[=+\-@\t\r]/.test(s) ? `"'${s}"` : `"${s}"`;
                        };
                        const rows = [
                          "Timestamp,Actor,Action,ItemId,Detail",
                          ...auditEvents.map((ev) =>
                            [
                              ev.createdAt,
                              ev.actorEmail,
                              ev.action,
                              ev.itemId,
                              ev.detail || "",
                            ]
                              .map(csvSafe)
                              .join(",")
                          ),
                        ].join("\n");
                        const blob = new Blob([rows], { type: "text/csv;charset=utf-8" });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = "tdrive-audit-log.csv";
                        a.click();
                        setTimeout(() => URL.revokeObjectURL(url), 1000);
                      }}
                      className="px-3 py-1 rounded-full border border-[#C4C7C5] hover:bg-[#F0F4F9] text-xs font-medium disabled:opacity-50"
                    >
                      Export CSV
                    </button>
                  </div>
                </div>
                {auditLoading ? (
                  <div className="text-xs text-[#444746]">Loading audit events...</div>
                ) : auditEvents.length === 0 ? (
                  <div className="text-xs text-[#444746]">No matching audit events.</div>
                ) : (
                  <div className="max-h-56 overflow-y-auto border border-[#E1E5EA] rounded-xl">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#F8FAFD] text-[#444746] sticky top-0">
                        <tr>
                          <th className="px-3 py-2 font-medium">When</th>
                          <th className="px-3 py-2 font-medium">Actor</th>
                          <th className="px-3 py-2 font-medium">Action</th>
                          <th className="px-3 py-2 font-medium">Detail</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F0F4F9]">
                        {auditEvents.map((ev) => (
                          <tr key={ev._id}>
                            <td className="px-3 py-1.5 whitespace-nowrap text-[#444746]">
                              {new Date(ev.createdAt).toLocaleString()}
                            </td>
                            <td className="px-3 py-1.5 truncate max-w-[140px]">{ev.actorEmail}</td>
                            <td className="px-3 py-1.5 font-medium text-[#1F1F1F]">{ev.action}</td>
                            <td className="px-3 py-1.5 text-[#444746] truncate max-w-[180px]">
                              {ev.detail || ev.itemId}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Vault Hygiene: >48h Tombstones & Abandoned Resumable Sessions */}
              <section className="p-5 rounded-2xl border border-[#E1E5EA] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-medium text-[#1F1F1F]">
                      Crypto-Shredded Tombstones (&gt;48h Telegram Delete Log)
                    </h3>
                    <p className="text-xs text-[#444746] mt-0.5">
                      Telegram forbids bots from calling <code>deleteMessage</code> on messages sent
                      over 48 hours ago. T-Drive destroys all decryption keys permanently (making
                      leftover Telegram ciphertext unreadable) and logs undeleted message IDs here.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={cleaningSessions}
                      onClick={async () => {
                        try {
                          setCleaningSessions(true);
                          const rep = await cleanupUploadSessionsAPI();
                          toast.info(
                            `Cleaned ${rep.cleanedSessions} abandoned session(s), removed ${rep.deletedParts} partial chunk(s).`
                          );
                          await loadTombstones();
                        } catch {
                          toast.error("Failed cleaning abandoned upload sessions.");
                        } finally {
                          setCleaningSessions(false);
                        }
                      }}
                      className="px-3 py-1.5 rounded-full border border-[#C4C7C5] hover:bg-[#F0F4F9] text-xs font-medium text-[#1F1F1F]"
                    >
                      {cleaningSessions ? "Cleaning..." : "Clean abandoned uploads"}
                    </button>
                    {tombstones.length > 0 && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.confirm(`Clear all ${tombstones.length} tombstone log entries?`)) return;
                          try {
                            await clearTombstonesAPI();
                            setTombstones([]);
                            toast.success("Cleared acknowledged tombstone log.");
                          } catch {
                            toast.error("Could not clear tombstone log.");
                          }
                        }}
                        className="px-3 py-1.5 rounded-full border border-[#F2B8B5] text-[#B3261E] hover:bg-[#FCE8E6] text-xs font-medium"
                      >
                        Clear log ({tombstones.length})
                      </button>
                    )}
                  </div>
                </div>

                {tombLoading ? (
                  <p className="text-xs text-[#444746]">Loading tombstone records...</p>
                ) : tombstones.length === 0 ? (
                  <p className="text-xs text-[#188038] bg-[#E6F4EA] px-3 py-2 rounded-xl">
                    No pending tombstone records — all deleted files under 48h were cleanly removed from Telegram.
                  </p>
                ) : (
                  <div className="divide-y divide-[#E1E5EA] border border-[#E1E5EA] rounded-xl overflow-hidden max-h-60 overflow-y-auto">
                    {tombstones.map((t) => (
                      <div
                        key={t._id}
                        className="p-3 bg-white flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-medium text-[#1F1F1F]">
                            Telegram msg #{t.messageId} •{" "}
                            <span
                              className={
                                t.olderThan48Hours ? "text-[#B06000]" : "text-[#0B57D0]"
                              }
                            >
                              {t.olderThan48Hours
                                ? ">48h (keys shredded — unreadable ciphertext)"
                                : "<48h (retryable)"}
                            </span>
                          </div>
                          <div className="text-[11px] text-[#444746] truncate max-w-md">
                            Attempts: {t.attempts} • {t.reason}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const res = await retryTombstoneAPI(t._id);
                                if (res.deleted) {
                                  toast.success(`Deleted msg #${t.messageId} from Telegram.`);
                                } else {
                                  toast.info(res.reason || "Telegram still blocks deletion.");
                                }
                                await loadTombstones();
                              } catch {
                                toast.error("Retry request failed.");
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#EDF2FA] hover:bg-[#D3E3FD] text-[#0B57D0] font-medium text-[11px]"
                          >
                            <RefreshCw className="w-3 h-3" />
                            Retry delete
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await dismissTombstoneAPI(t._id);
                                setTombstones((prev) => prev.filter((x) => x._id !== t._id));
                              } catch {
                                toast.error("Could not dismiss tombstone entry.");
                              }
                            }}
                            className="px-2.5 py-1 rounded-full border border-[#C4C7C5] hover:bg-[#F0F4F9] text-[#444746] text-[11px]"
                          >
                            Dismiss
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {tab === "privacy" && (
            <div className="space-y-6">
              <section className="p-5 rounded-2xl border border-[#E1E5EA] space-y-3">
                <h3 className="text-sm font-medium text-[#1F1F1F] flex items-center gap-2">
                  <Shield className="w-4 h-4 text-[#0B57D0]" />
                  Privacy &amp; Zero-Knowledge Storage
                </h3>
                <ul className="text-xs text-[#444746] space-y-2 list-disc pl-5">
                  <li>
                    Files are AES-256-CBC encrypted and split into encrypted chunks (≤19 MB on cloud Bot API, up to 256 MB on Local Bot API) before upload to your private Telegram group.
                  </li>
                  <li>
                    Your master <code className="px-1 bg-[#F0F4F9] rounded">userKey</code> is never
                    stored in MongoDB and never exposed in share URLs.
                  </li>
                  <li>
                    Deleting forever deletes chunks (&lt;48h Telegram limit) and crypto-shreds per-file
                    encryption keys cleanly.
                  </li>
                </ul>
              </section>

              <section className="p-5 rounded-2xl border border-[#E1E5EA] flex items-center justify-between gap-4">
                <div>
                  <h3 className="text-sm font-medium text-[#1F1F1F]">Recent search history</h3>
                  <p className="text-xs text-[#444746] mt-0.5">
                    {recentSearchCount} recent search query(s) saved locally in this browser.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={recentSearchCount === 0}
                  onClick={() => {
                    onClearRecentSearches();
                    if (prefs.toastNotifications) toast.success("Search history cleared.");
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full border border-[#C4C7C5] hover:bg-[#FCE8E6] hover:border-[#F2B8B5] hover:text-[#B3261E] disabled:opacity-50 text-xs font-medium"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear history
                </button>
              </section>

              <section className="p-5 rounded-2xl border border-[#E1E5EA] space-y-3">
                <h3 className="text-sm font-medium text-[#1F1F1F] flex items-center gap-2">
                  <Bell className="w-4 h-4 text-[#0B57D0]" />
                  Notifications
                </h3>
                <label className="flex items-center gap-2.5 text-xs text-[#1F1F1F] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prefs.toastNotifications}
                    onChange={(e) => onUpdatePrefs({ toastNotifications: e.target.checked })}
                  />
                  <span>Show in-app confirmation banners for uploads, copies, and settings updates</span>
                </label>
                <label className="flex items-center gap-2.5 text-xs text-[#1F1F1F] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(user?.emailNotifications)}
                    onChange={async (e) => {
                      try {
                        const updated = await updateUserPreferencesAPI({
                          emailNotifications: e.target.checked,
                        });
                        onUserUpdated?.(updated);
                        if (prefs.toastNotifications) {
                          toast.success(
                            e.target.checked
                              ? "Email & security notifications enabled."
                              : "Email notifications turned off."
                          );
                        }
                      } catch {
                        toast.error("Could not update notification preference.");
                      }
                    }}
                  />
                  <span>Receive email activity &amp; security notifications for shared files and comments</span>
                </label>
              </section>
            </div>
          )}

          {tab === "apps" && (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl border border-[#E1E5EA] bg-[#F8FAFD] flex items-center justify-between gap-4">
                <div>
                  <h3 className="text-sm font-medium text-[#1F1F1F]">
                    Connected T-Drive Apps ({TDRIVE_APPS_CATALOG.length})
                  </h3>
                  <p className="text-xs text-[#444746] mt-0.5">
                    Enable or set default in-browser editors, viewers, and companion workspace tools.
                  </p>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-[#D3E3FD] text-[#001D35] text-[11px] font-medium shrink-0">
                  {Object.values(appsState).filter((a) => a.enabled).length} connected
                </span>
              </div>

              <div className="rounded-2xl border border-[#E1E5EA] divide-y divide-[#E1E5EA] bg-white overflow-hidden">
                {TDRIVE_APPS_CATALOG.map((app) => {
                  const st = appsState[app.id] || { enabled: true, useByDefault: app.builtIn };
                  return (
                    <div
                      key={app.id}
                      className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <div
                          className="w-9 h-9 rounded-xl flex items-center justify-center text-white text-xs font-bold shrink-0"
                          style={{ backgroundColor: app.color }}
                        >
                          {app.name.replace("T-Drive ", "").slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-medium text-[#1F1F1F]">
                              {app.name}
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-[#F0F4F9] text-[#444746] text-[10px] font-medium">
                              {app.category}
                            </span>
                            <span className="text-[11px] text-[#444746] font-mono">
                              {app.formats}
                            </span>
                          </div>
                          <p className="text-xs text-[#444746] mt-0.5">{app.description}</p>
                        </div>
                      </div>

                      <div className="flex items-center gap-4 shrink-0 text-xs">
                        <label className="inline-flex items-center gap-1.5 text-[#444746] cursor-pointer">
                          <input
                            type="checkbox"
                            disabled={!st.enabled}
                            checked={st.useByDefault && st.enabled}
                            onChange={(e) =>
                              toggleAppSetting(app.id, { useByDefault: e.target.checked })
                            }
                            className="accent-[#0B57D0]"
                          />
                          <span>Use by default</span>
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            toggleAppSetting(app.id, { enabled: !st.enabled })
                          }
                          className={`px-3 py-1 rounded-full text-xs font-medium border transition ${
                            st.enabled
                              ? "border-[#C4C7C5] text-[#1F1F1F] hover:bg-[#FCE8E6] hover:text-[#B3261E] hover:border-[#F2B8B5]"
                              : "bg-[#0B57D0] border-[#0B57D0] text-white hover:bg-[#0842A0]"
                          }`}
                        >
                          {st.enabled ? "Connected" : "Connect"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
