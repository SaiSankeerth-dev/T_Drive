import React, { useState } from "react";
import { AxiosError } from "axios";
import {
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Send,
  ShieldCheck,
} from "lucide-react";
import {
  guestSessionAPI,
  isHtmlLikePayload,
  saveLocalVaultConfig,
  setupTelegramAPI,
} from "../../api/tdrive";
import { DetectedChat } from "../../types/tdrive";
import { TDriveLogo } from "./TDriveLogo";

interface TelegramSetupGateProps {
  onConnected: (info?: { frontendOnly?: boolean; chatConfigured?: boolean; botUsername?: string }) => void;
}

const isValidBotTokenFormat = (token: string): boolean => {
  const parts = token.split(":");
  return (
    parts.length === 2 &&
    parts[0].length >= 5 &&
    /^\d+$/.test(parts[0]) &&
    parts[1].length >= 16 &&
    !/\s/.test(token)
  );
};

export const TelegramSetupGate: React.FC<TelegramSetupGateProps> = ({
  onConnected,
}) => {
  const [botToken, setBotToken] = useState("");
  const [chatId, setChatId] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [detectedChats, setDetectedChats] = useState<DetectedChat[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const connectBrowserLocal = async (token: string, rawChatId: string) => {
    let botUsername: string | undefined;
    let resolvedChatId = rawChatId.trim();

    // Best-effort browser verification against Telegram Bot API
    try {
      const meResp = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`);
      if (meResp.ok) {
        const meJson = (await meResp.json()) as {
          ok?: boolean;
          result?: { username?: string };
        };
        if (meJson.ok === false) {
          throw new Error("INVALID_TOKEN");
        }
        botUsername = meJson.result?.username;
      } else if (meResp.status === 401 || meResp.status === 404) {
        throw new Error("INVALID_TOKEN");
      }
    } catch (e) {
      if (e instanceof Error && e.message === "INVALID_TOKEN") {
        setError("Telegram rejected that Bot Token. Double-check the token from @BotFather.");
        return;
      }
      // CORS/offline fallback: keep valid format and open T-Drive
    }

    // Best-effort auto-detect Chat ID if omitted (never blocks opening T-Drive)
    if (!resolvedChatId) {
      try {
        const updResp = await fetch(
          `https://api.telegram.org/bot${encodeURIComponent(token)}/getUpdates?limit=25`
        );
        if (updResp.ok) {
          const updJson = (await updResp.json()) as {
            ok?: boolean;
            result?: Array<{
              message?: { chat?: { id?: number; type?: string; title?: string } };
              channel_post?: { chat?: { id?: number; type?: string; title?: string } };
            }>;
          };
          const seen = new Map<string, DetectedChat>();
          for (const u of updJson.result || []) {
            const c = u.message?.chat || u.channel_post?.chat;
            if (!c || c.id === undefined) continue;
            const idStr = String(c.id);
            if (!seen.has(idStr)) {
              seen.set(idStr, {
                chatId: idStr,
                type: c.type || "group",
                title: c.title || `Chat ${idStr}`,
              });
            }
          }
          const groups = Array.from(seen.values()).filter(
            (c) => c.type === "group" || c.type === "supergroup" || c.type === "channel"
          );
          if (groups.length === 1) {
            resolvedChatId = groups[0].chatId;
          } else if (seen.size === 1) {
            resolvedChatId = Array.from(seen.values())[0].chatId;
          }
        }
      } catch {
        // optional auto-detect only
      }
    }

    saveLocalVaultConfig({
      botToken: token,
      chatId: resolvedChatId,
      botUsername,
      configured: true,
    });
    onConnected({
      frontendOnly: true,
      chatConfigured: Boolean(resolvedChatId),
      botUsername,
    });
  };

  const handleSave = async (overrideChatId?: string) => {
    setError("");
    const token = botToken.trim();
    const chosenChat = (overrideChatId ?? chatId).trim();

    if (!isValidBotTokenFormat(token)) {
      setError(
        "Paste a valid Telegram Bot Token from @BotFather (example format: 1234567890:AAH...)."
      );
      return;
    }

    try {
      setSaving(true);
      let res;
      try {
        res = await setupTelegramAPI(token, chosenChat || undefined);
      } catch (firstErr) {
        if (firstErr instanceof AxiosError && firstErr.response?.status === 401) {
          await guestSessionAPI();
          res = await setupTelegramAPI(token, chosenChat || undefined);
        } else {
          throw firstErr;
        }
      }

      if (isHtmlLikePayload(res)) {
        await connectBrowserLocal(token, chosenChat);
        return;
      }

      if (res.needsChatSelection && res.chats?.length) {
        setDetectedChats(res.chats);
        return;
      }
      if (res.configured) {
        onConnected({
          frontendOnly: false,
          chatConfigured: res.chatConfigured ?? true,
          botUsername: res.botUsername,
        });
        return;
      }

      // Unexpected empty/SPA response -> fall back to browser-local vault mode
      await connectBrowserLocal(token, chosenChat);
    } catch (err) {
      if (err instanceof AxiosError) {
        const status = err.response?.status;
        const rawData = err.response?.data;
        if (
          !err.response ||
          status === 404 ||
          status === 405 ||
          isHtmlLikePayload(rawData)
        ) {
          // No Rust backend connected (e.g. standalone Vercel deployment) -> save locally & open T-Drive
          await connectBrowserLocal(token, chosenChat);
          return;
        }
        const msg = (rawData as { error?: string } | undefined)?.error;
        setError(msg || "Could not verify Telegram bot token.");
      } else {
        await connectBrowserLocal(token, chosenChat);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F0F4F9] flex flex-col">
      <header className="px-6 py-4 flex items-center justify-between">
        <TDriveLogo size={34} />
        <span className="text-xs font-medium text-[#444746] px-3 py-1 rounded-full bg-white border border-[#E1E5EA]">
          No login required
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 pb-10">
        <div className="w-full max-w-[960px] bg-white rounded-[28px] border border-[#E1E5EA] shadow-sm overflow-hidden grid grid-cols-1 lg:grid-cols-12">
          {/* Step-by-step Procedure */}
          <div className="lg:col-span-6 p-8 bg-[#F8FAFD] border-b lg:border-b-0 lg:border-r border-[#E1E5EA]">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#C2E7FF] text-[#001D35] text-xs font-medium">
              <Send className="w-3.5 h-3.5" />
              Bot Token only · Chat ID optional
            </div>
            <h1 className="mt-4 text-2xl font-normal text-[#1F1F1F]">
              Connect your free Telegram storage vault
            </h1>
            <p className="mt-2 text-sm text-[#444746]">
              No account or password needed. Paste your Telegram Bot Token to open T-Drive
              immediately. Chat ID is optional—T-Drive auto-detects it when available, or you can
              set it later in Settings.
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
                    and copy the <strong>HTTP API Token</strong>.
                  </p>
                </div>
              </li>

              <li className="flex gap-3">
                <span className="w-6 h-6 rounded-full bg-[#0B57D0] text-white text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  2
                </span>
                <div>
                  <p className="font-medium text-[#1F1F1F]">
                    Optional: Add Bot to a Private Group
                  </p>
                  <p className="text-[#444746] text-xs mt-1 leading-relaxed">
                    To upload files, add your bot as Admin in a private Telegram group and send{" "}
                    <code className="px-1.5 py-0.5 bg-[#E9EEF6] rounded">/start</code> inside it (or
                    paste the Chat ID on the right). You can skip this and open T-Drive right away.
                  </p>
                </div>
              </li>

              <li className="flex gap-3">
                <span className="w-6 h-6 rounded-full bg-[#0B57D0] text-white text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  3
                </span>
                <div>
                  <p className="font-medium text-[#1F1F1F]">Click Save &amp; Open T-Drive</p>
                  <p className="text-[#444746] text-xs mt-1 leading-relaxed">
                    T-Drive opens straight into your workspace—no sign-up or login screen.
                  </p>
                </div>
              </li>
            </ol>

            <div className="mt-6 p-3.5 rounded-xl bg-white border border-[#E1E5EA] flex items-start gap-2.5 text-xs text-[#444746]">
              <ShieldCheck className="w-4 h-4 text-[#0B57D0] shrink-0 mt-0.5" />
              <span>
                When connected to a T-Drive backend, your bot token is encrypted with your vault key
                and never shown again.
              </span>
            </div>
          </div>

          {/* Token Input & Optional Chat ID */}
          <div className="lg:col-span-6 p-8 flex flex-col justify-center">
            <h2 className="text-lg font-medium text-[#1F1F1F] flex items-center gap-2">
              <KeyRound className="w-5 h-5 text-[#0B57D0]" />
              Open T-Drive
            </h2>
            <p className="text-xs text-[#444746] mt-1">
              Enter your Bot Token. Leave Chat ID blank if you want to open T-Drive first and set it
              later.
            </p>

            <form
              className="mt-5 space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSave();
              }}
            >
              <div>
                <label className="block text-xs font-medium text-[#444746] mb-1.5">
                  Telegram Bot Token <span className="text-[#B3261E]">*</span>
                </label>
                <div className="relative">
                  <input
                    type={showToken ? "text" : "password"}
                    value={botToken}
                    onChange={(e) => setBotToken(e.target.value)}
                    placeholder="1234567890:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                    className="w-full pr-10 pl-3.5 py-2.5 rounded-xl border border-[#747775] text-sm font-mono focus:outline-none focus:border-[#0B57D0] focus:ring-1 focus:ring-[#0B57D0]"
                    required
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
                <label className="block text-xs font-medium text-[#444746] mb-1.5">
                  Group Chat ID <span className="text-[#5F6368] font-normal">(optional)</span>
                </label>
                <input
                  type="text"
                  value={chatId}
                  onChange={(e) => setChatId(e.target.value)}
                  placeholder="-1001234567890 (leave blank to open anyway)"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#C4C7C5] text-sm font-mono focus:outline-none focus:border-[#0B57D0]"
                />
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
                          void handleSave(c.chatId);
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
                type="submit"
                disabled={saving}
                className="w-full py-3 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                {saving ? "Connecting..." : "Save & Open T-Drive"}
              </button>
            </form>
          </div>
        </div>
      </main>
    </div>
  );
};
