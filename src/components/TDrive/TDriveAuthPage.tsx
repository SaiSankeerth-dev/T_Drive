import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AxiosError } from "axios";
import { ShieldCheck, Lock, Send } from "lucide-react";
import {
  forgotPasswordAPI,
  getUserAPI,
  loginAPI,
  registerAPI,
  resetPasswordAPI,
} from "../../api/tdrive";
import { TDriveLogo } from "./TDriveLogo";
import { TDriveUser } from "../../types/tdrive";

interface TDriveAuthPageProps {
  onAuthenticated?: (user: TDriveUser) => void;
}

const getPreferredStartRoute = () => {
  try {
    const raw = localStorage.getItem("tdrive-prefs");
    if (raw) {
      const parsed = JSON.parse(raw) as { startPage?: string };
      if (parsed.startPage === "my-drive") return "/my-drive";
    }
  } catch {
    // ignore storage errors
  }
  return "/home";
};

export const TDriveAuthPage: React.FC<TDriveAuthPageProps> = ({
  onAuthenticated,
}) => {
  const [mode, setMode] = useState<"login" | "register" | "forgot">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [requires2fa, setRequires2fa] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [resetGeneratedToken, setResetGeneratedToken] = useState("");
  const [infoMessage, setInfoMessage] = useState("");
  const [checkingSession, setCheckingSession] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    getUserAPI()
      .then((user) => {
        if (!active) return;
        onAuthenticated?.(user);
        navigate(getPreferredStartRoute(), { replace: true });
      })
      .catch(() => {
        if (active) setCheckingSession(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setInfoMessage("");

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes("@")) {
      setError("Enter a valid email address.");
      return;
    }

    if (mode === "forgot") {
      try {
        setSubmitting(true);
        if (!resetGeneratedToken && !resetToken.trim()) {
          const res = await forgotPasswordAPI(trimmedEmail);
          setInfoMessage(res.message);
          if (res.resetToken) {
            setResetGeneratedToken(res.resetToken);
            setResetToken(res.resetToken);
          }
        } else {
          if (password.length < 6) {
            setError("New password must be at least 6 characters.");
            return;
          }
          const res = await resetPasswordAPI(trimmedEmail, resetToken.trim(), password);
          setInfoMessage(res.message);
          setMode("login");
          setResetGeneratedToken("");
          setResetToken("");
          setPassword("");
        }
      } catch (err) {
        if (err instanceof AxiosError) {
          const apiMsg = (err.response?.data as { error?: string } | undefined)?.error;
          setError(apiMsg || "Password reset failed.");
        } else {
          setError("Unable to reach T-Drive backend.");
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (password.length < 6) {
      setError("Password must be at least 6 characters.");
      return;
    }
    if (mode === "register" && password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    try {
      setSubmitting(true);
      if (mode === "login") {
        const clean2fa = totpCode.trim();
        const isRecovery = clean2fa.includes("-");
        const res = await loginAPI(
          trimmedEmail,
          password,
          requires2fa && clean2fa
            ? isRecovery
              ? { recoveryCode: clean2fa }
              : { totpCode: clean2fa }
            : undefined
        );
        if (res.requires2fa) {
          setRequires2fa(true);
          setInfoMessage("Enter the 6-digit authenticator code or a recovery code.");
          return;
        }
        if (res.user) {
          onAuthenticated?.(res.user);
        }
      } else {
        const res = await registerAPI(trimmedEmail, password);
        onAuthenticated?.(res.user);
      }
      navigate(getPreferredStartRoute(), { replace: true });
    } catch (err) {
      if (err instanceof AxiosError) {
        const apiMsg = (err.response?.data as { error?: string } | undefined)?.error;
        setError(apiMsg || "Authentication failed. Check your credentials.");
      } else {
        setError("Unable to reach T-Drive backend.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-[#F0F4F9] flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <TDriveLogo size={44} />
          <p className="text-sm text-[#444746]">Loading T-Drive...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F0F4F9] flex flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-[920px] bg-white rounded-[28px] shadow-sm border border-[#E1E5EA] grid grid-cols-1 md:grid-cols-2 overflow-hidden">
        {/* Left info pane */}
        <div className="p-8 md:p-10 flex flex-col justify-between bg-[#F8FAFD] border-b md:border-b-0 md:border-r border-[#E1E5EA]">
          <div>
            <TDriveLogo size={38} />
            <h1 className="mt-7 text-[28px] leading-tight font-normal text-[#1F1F1F]">
              {mode === "login"
                ? "Sign in"
                : mode === "register"
                ? "Create account"
                : "Reset password"}
            </h1>
            <p className="mt-2 text-sm text-[#444746]">
              to continue to <span className="font-medium text-[#1F1F1F]">T-Drive</span>
            </p>
          </div>

          <div className="mt-8 space-y-4 text-xs text-[#444746]">
            <div className="flex items-start gap-3">
              <Send className="w-4 h-4 text-[#0B57D0] shrink-0 mt-0.5" />
              <span>
                <strong className="text-[#1F1F1F]">Stored free on Telegram:</strong> files are
                split into encrypted chunks (≤19 MB cloud Bot API, up to 256 MB Local Bot API) and
                saved directly in your private Telegram group.
              </span>
            </div>
            <div className="flex items-start gap-3">
              <Lock className="w-4 h-4 text-[#0B57D0] shrink-0 mt-0.5" />
              <span>
                <strong className="text-[#1F1F1F]">Zero-plaintext storage:</strong> encrypted with
                AES-256-CBC before leaving your server; keys never sit in MongoDB.
              </span>
            </div>
            <div className="flex items-start gap-3">
              <ShieldCheck className="w-4 h-4 text-[#0B57D0] shrink-0 mt-0.5" />
              <span>
                <strong className="text-[#1F1F1F]">SHA-256 verified:</strong> every upload and
                download verifies end-to-end cryptographic integrity.
              </span>
            </div>
          </div>
        </div>

        {/* Right form pane */}
        <form onSubmit={handleSubmit} className="p-8 md:p-10 flex flex-col justify-center">
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#444746] mb-1.5">
                Email
              </label>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full px-3.5 py-2.5 rounded-lg border border-[#747775] text-sm text-[#1F1F1F] focus:outline-none focus:border-[#0B57D0] focus:ring-1 focus:ring-[#0B57D0]"
              />
            </div>

            {mode !== "forgot" && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-medium text-[#444746]">
                    Password
                  </label>
                  {mode === "login" && (
                    <button
                      type="button"
                      onClick={() => {
                        setMode("forgot");
                        setError("");
                        setInfoMessage("");
                      }}
                      className="text-xs text-[#0B57D0] hover:underline"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <input
                  type="password"
                  required
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#747775] text-sm text-[#1F1F1F] focus:outline-none focus:border-[#0B57D0] focus:ring-1 focus:ring-[#0B57D0]"
                />
              </div>
            )}

            {mode === "login" && requires2fa && (
              <div>
                <label className="block text-xs font-medium text-[#444746] mb-1.5">
                  2FA Authenticator or Recovery Code
                </label>
                <input
                  type="text"
                  autoFocus
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="123456 or A1B2C-D3E4F"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#0B57D0] text-sm font-mono text-[#1F1F1F] focus:outline-none focus:ring-1 focus:ring-[#0B57D0]"
                />
              </div>
            )}

            {mode === "forgot" && (resetGeneratedToken || resetToken) && (
              <>
                <div>
                  <label className="block text-xs font-medium text-[#444746] mb-1.5">
                    Reset token
                  </label>
                  <input
                    type="text"
                    required
                    value={resetToken}
                    onChange={(e) => setResetToken(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-lg border border-[#747775] text-xs font-mono text-[#1F1F1F]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#444746] mb-1.5">
                    New password
                  </label>
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 6 characters"
                    className="w-full px-3.5 py-2.5 rounded-lg border border-[#747775] text-sm text-[#1F1F1F]"
                  />
                </div>
              </>
            )}

            {mode === "register" && (
              <div>
                <label className="block text-xs font-medium text-[#444746] mb-1.5">
                  Confirm password
                </label>
                <input
                  type="password"
                  required
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-[#747775] text-sm text-[#1F1F1F] focus:outline-none focus:border-[#0B57D0] focus:ring-1 focus:ring-[#0B57D0]"
                />
              </div>
            )}

            {infoMessage && (
              <div className="rounded-lg bg-[#EDF2FA] text-[#0B57D0] text-xs px-3.5 py-2.5">
                {infoMessage}
              </div>
            )}

            {error && (
              <div className="rounded-lg bg-[#FCE8E6] text-[#B3261E] text-xs px-3.5 py-2.5">
                {error}
              </div>
            )}
          </div>

          <div className="mt-8 flex items-center justify-between gap-4">
            <button
              type="button"
              onClick={() => {
                setMode(mode === "login" ? "register" : "login");
                setRequires2fa(false);
                setError("");
                setInfoMessage("");
              }}
              className="text-sm font-medium text-[#0B57D0] hover:bg-[#EDF2FA] px-3 py-2 rounded-full transition"
            >
              {mode === "login" ? "Create account" : "Sign in instead"}
            </button>

            <button
              type="submit"
              disabled={submitting}
              className="px-6 py-2.5 rounded-full bg-[#0B57D0] hover:bg-[#0842A0] disabled:opacity-60 text-white text-sm font-medium transition cursor-pointer"
            >
              {submitting
                ? "Please wait..."
                : mode === "forgot"
                ? resetGeneratedToken || resetToken
                  ? "Reset password"
                  : "Get reset token"
                : mode === "login"
                ? requires2fa
                  ? "Verify & sign in"
                  : "Sign in"
                : "Create account"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
