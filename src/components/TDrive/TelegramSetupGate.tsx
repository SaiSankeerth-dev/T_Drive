import React, { useState } from "react";
import { AxiosError } from "axios";
import {
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  MessageSquarePlus,
  Send,
  ShieldCheck,
} from "lucide-react";
import { setupTelegramAPI } from "../../api/tdrive";
import { DetectedChat } from "../../types/tdrive";
import { TDriveLogo } from "./TDriveLogo";

interface TelegramSetupGateProps {
  userEmail: string;
  onConnected: () => void;
  onLogout: () => void;
}

export const TelegramSetupGate: React.FC<TelegramSetupGateProps> = ({
  userEmail,
  onConnected,
  onLogout,
}) => {
  const [botToken, setBotToken] = useState("");
  const [chatId, setChatId] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [showManualChatId, setShowManualChatId] = useState(false);
  const [detectedChats, setDetectedChats] = useState<DetectedChat[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const handleSave = async (overrideChatId?: string) => {
    setError("");
    const token = botToken.trim();
    if (!token || !token.includes(":")) {
      setError(
        "Paste your Telegram Bot Token from @BotFather (example format: 1234567890:AAH...)."
      );
      return;
    }

    try {
      setSaving(true);
      const res = await setupTelegramAPI(token, overrideChatId ?? chatId);
      if (res.needsChatSelection && res.chats?.length) {
        setDetectedChats(res.chats);
        return;
      }
      if (res.configured) {
        onConnected();
      }
    } catch (err) {
      if (err instanceof AxiosError) {
        const msg = (err.response?.data as { error?: string } | undefined)?.error;
        setError(msg || "Could not verify Telegram bot token or chat.");
      } else {
        setError("Unexpected error contacting T-Drive backend.");
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F0F4F9] flex flex-col">
      {/* Minimal top bar */}
      <header className="px-6 py-4 flex items-center justify-between">
        <TDriveLogo size={34} />
        <div className="flex items-center gap-3 text-sm text-[#444746]">
          <span className="hidden sm:inline">{userEmail}</span>
          <button
            onClick={onLogout}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-[#C4C7C5] bg-white hover:bg-[#E8EDF5] text-xs font-medium text-[#1F1F1F]"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign out
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 pb-10">
        <div className="w-full max-w-[960px] bg-white rounded-[28px] border border-[#E1E5EA] shadow-sm overflow-hidden grid grid-cols-1 lg:grid-cols-12">
          {/* Step-by-step Procedure */}
          <div className="lg:col-span-6 p-8 bg-[#F8FAFD] border-b lg:border-b-0 lg:border-r border-[#E1E5EA]">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#C2E7FF] text-[#001D35] text-xs font-medium">
              <Send className="w-3.5 h-3.5" />
              One-time setup required to open T-Drive
            </div>
            <h1 className="mt-4 text-2xl font-normal text-[#1F1F1F]">
              Connect your free Telegram storage vault
            </h1>
            <p className="mt-2 text-sm text-[#444746]">
              T-Drive stores all your files encrypted in your own private Telegram group—never on
              Google Cloud or our disk. Follow these 3 quick steps:
            </p>

            <ol className="mt-6 space-y-5 text-sm">
              <li className="flex gap-3">
                <span className="w-6 h-6 rounded-full bg-[#0B57D0] text-white text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  1
                </span>
                <div>
                  <p className="font-medium text-[#1F1F1F]">Create a Bot with @BotFather</p>
                  <p className="text-[#444746] text-xs mt-1 leading-relaxed">
                    Open{" "}
                    <a
                      href="https://t.me/BotFather"
                      target="_blank"
                      rel="noreferrer"
                      className="text-[#0B57D0] font-medium underline inline-flex items-center gap-0.5"
                    >
                      https://t.me/BotFather
                      <ExternalLink className="w-3 h-3" />
                    </a>{" "}
                    on Telegram, send <code className="px-1.5 py-0.5 bg-[#E9EEF6] rounded">/newbot</code>,
                    choose a name &amp; username ending in <code>bot</code>, and copy the{" "}
                    <strong>HTTP API Token</strong>.
                  </p>
                </div>
              </li>

              <li className="flex gap-3">
                <span className="w-6 h-6 rounded-full bg-[#0B57D0] text-white text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  2
                </span>
                <div>
                  <p className="font-medium text-[#1F1F1F]">
                    Create a Private Group &amp; Make Bot Admin
                  </p>
                  <p className="text-[#444746] text-xs mt-1 leading-relaxed">
                    Open{" "}
                    <a
                      href="https://web.telegram.org/"
                      target="_blank"
                      rel="noreferrer"
                      className="text-[#0B57D0] font-medium underline inline-flex items-center gap-0.5"
                    >
                      Telegram Web / App
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    , create a private group (e.g. <em>T-Drive Vault</em>), add your bot as a member,
                    promote it to <strong>Administrator</strong> (with{" "}
                    <em>Delete Messages</em> enabled), and send{" "}
                    <code className="px-1.5 py-0.5 bg-[#E9EEF6] rounded">/start</code> inside that
                    group.
                  </p>
                </div>
              </li>

              <li className="flex gap-3">
                <span className="w-6 h-6 rounded-full bg-[#0B57D0] text-white text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  3
                </span>
                <div>
                  <p className="font-medium text-[#1F1F1F]">Paste Bot Token &amp; Click Save</p>
                  <p className="text-[#444746] text-xs mt-1 leading-relaxed">
                    Paste your token on the right and click <strong>Save &amp; Open T-Drive</strong>.
                    T-Drive will verify your bot, auto-detect your group chat, encrypt your token
                    with your session key, and open T-Drive automatically.
                  </p>
                </div>
              </li>
            </ol>

            <div className="mt-6 p-3.5 rounded-xl bg-white border border-[#E1E5EA] flex items-start gap-2.5 text-xs text-[#444746]">
              <ShieldCheck className="w-4 h-4 text-[#0B57D0] shrink-0 mt-0.5" />
              <span>
                Your bot token is encrypted before saving and never shown again in T-Drive.
              </span>
            </div>
          </div>

          {/* Token Input & Save Box */}
          <div className="lg:col-span-6 p-8 flex flex-col justify-center">
            <h2 className="text-lg font-medium text-[#1F1F1F] flex items-center gap-2">
              <KeyRound className="w-5 h-5 text-[#0B57D0]" />
              Paste Telegram Bot Token
            </h2>
            <p className="text-xs text-[#444746] mt-1">
              T-Drive stays locked until a valid bot and storage group are connected.
            </p>

            <div className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[#444746] mb-1.5">
                  Telegram Bot Token
                </label>
                <div className="relative">
                  <input
                    type={showToken ? "text" : "password"}
                    value={botToken}
                    onChange={(e) => setBotToken(e.target.value)}
                    placeholder="1234567890:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                    className="w-full pr-10 pl-3.5 py-2.5 rounded-xl border border-[#747775] text-sm font-mono focus:outline-none focus:border-[#0B57D0] focus:ring-1 focus:ring-[#0B57D0]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken((s) => !s)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#444746] hover:text-[#1F1F1F] p-1"
                    title={showToken ? "Hide token" : "Show token"}
                  >
                    {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => setShowManualChatId((v) => !v)}
                  className="text-xs font-medium text-[#0B57D0] hover:underline inline-flex items-center gap-1"
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" />
                  {showManualChatId
                    ? "Hide manual Chat ID"
                    : "Optional: enter Group Chat ID manually"}
                </button>

                {showManualChatId && (
                  <div className="mt-2">
                    <label className="block text-xs font-medium text-[#444746] mb-1">
                      Private Group Chat ID (accepts -100..., bare group number, or web.telegram.org / t.me/c link)
                    </label>
                    <input
                      type="text"
                      value={chatId}
                      onChange={(e) => setChatId(e.target.value)}
                      placeholder="-1001234567890 or https://web.telegram.org/k/#-1234567890"
                      className="w-full px-3.5 py-2 rounded-xl border border-[#C4C7C5] text-sm font-mono focus:outline-none focus:border-[#0B57D0]"
                    />
                  </div>
                )}
              </div>

              {detectedChats.length > 0 && (
                <div className="p-3.5 rounded-xl bg-[#EDF2FA] border border-[#C2E7FF] space-y-2">
                  <p className="text-xs font-medium text-[#001D35]">
                    Multiple chats found. Click your storage group to finish:
                  </p>
                  <div className="space-y-1.5">
                    {detectedChats.map((c) => (
                      <button
                        key={c.chatId}
                        type="button"
                        onClick={() => {
                          setChatId(c.chatId);
                          handleSave(c.chatId);
                        }}
                        className="w-full text-left px-3 py-2 rounded-lg bg-white hover:bg-[#D3E3FD] border border-[#C2E7FF] text-xs flex items-center justify-between"
                      >
                        <span className="font-medium text-[#1F1F1F]">
                          {c.title}{" "}
                          <span className="text-[#444746] font-normal">({c.type})</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {error && (
                <div className="rounded-xl bg-[#FCE8E6] text-[#B3261E] text-xs px-3.5 py-2.5 leading-relaxed">
                  {error}
                </div>
              )}

              <button
                type="button"
                disabled={saving}
                onClick={() => handleSave()}
                className="w-full py-3 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                {saving ? "Verifying & connecting..." : "Save & Open T-Drive"}
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
