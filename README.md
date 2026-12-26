<div align="center">
  <img src="public/favicon.svg" alt="T-Drive Logo" width="76" height="76" />
  <h1>T-Drive</h1>
  <p><strong>Self-hosted, Google Drive–style encrypted cloud storage backed by Telegram.</strong></p>
  <p>
    Built with <strong>Rust (Axum)</strong>, <strong>MongoDB</strong>, and <strong>React + TypeScript + Vite</strong>.<br/>
    Per-file AES-256-CBC encryption · Parallel resumable uploads up to 50 GB · Shared Drives · Docs/Sheets/Slides · TOTP 2FA · Installable PWA
  </p>
  <p>
    <a href="https://t-drive-ten.vercel.app"><strong>Live Frontend (Vercel)</strong></a> ·
    <a href="#demo-video">Demo Video</a> ·
    <a href="#features">Features</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#deploy-on-vercel">Vercel Deploy</a> ·
    <a href="#self-hosting-full-stack">Self-Hosting</a> ·
    <a href="#security">Security</a>
  </p>
</div>

---

<a id="demo-video"></a>

## 🎬 Demo Video

- **Launch Demo (1080p MP4, 20 s):** [github_images/tdrive-demo.mp4](github_images/tdrive-demo.mp4) *(rendered with HyperFrames using real T-Drive UI captures)*

### Real UI Screenshots

| Storage Breakdown (`132,667` active files) | Vault Backup & Account Audit Log |
| :---: | :---: |
| ![T-Drive Storage](github_images/tdrive-storage.png) | ![T-Drive Settings](github_images/tdrive-settings.png) |

| Clean Home Workspace |
| :---: |
| ![T-Drive Home](github_images/tdrive-home.png) |

---

<a id="features"></a>

## ✨ Key Features

- **Unlimited Telegram-Backed Storage (Encrypted):**
  - Per-file **AES-256-CBC** encryption with **SHA-256** integrity verification and crypto-shredding on permanent delete.
  - Automatic tombstone tracking for Telegram's 48-hour Bot API deletion limit.
  - Content-addressed SHA-256 deduplication and small-file packing.
- **Parallel Resumable Uploads & Streaming Downloads:**
  - Out-of-order `per-part-cbc` resumable uploads up to **50 GB** per file with 6× parallel browser chunk workers and 8×/16× dynamic Telegram concurrency.
  - Parallel download prefetching (8× cloud / 16× Local Bot API) and server-persisted one-time interrupted-upload notifications.
  - Optional self-hosted **Local Bot API Server** ([`docker-compose.local-bot-api.yml`](docker-compose.local-bot-api.yml)) raises chunk size from **19 MB → 256 MB**.
- **Full Drive Experience:**
  - Folders, previews & media carousel, sharing links, collaborator roles, comments, Trash (30-day auto-purge), Spam, Projects, Storage breakdown, and team **Shared Drives** (`/shared-drives`).
  - Compound MongoDB indexing + 5-minute mutation-invalidated `storage_summary_cache` for large vaults (`132,667+` files).
- **Built-In Editors & Office Interop:**
  - Docs, Sheets, Slides, Forms, Drawings, and Vids with zero-dependency **`.docx` / `.xlsx` / `.pptx`** import/export (with decompression-bomb limits).
  - Live SSE co-editing in Docs, Sheets, and debounced Slides.
- **Version History & Streaming ZIP Exports:**
  - Keeps up to **100** auto-retained versions with **"Keep forever"** pinning and stale search-index cleanup on restore.
  - Temp-file-backed streaming ZIP exports up to **5,000 files / 4 GB**.
- **Full-Vault Search, PDF Indexing & Optional AI / OCR:**
  - MongoDB `$text` search over UTF-8 files & pure-Rust `flate2` PDF text extraction, plus Levenshtein fuzzy filename fallback.
  - Optional **Gemini 2.5 Flash** Q&A (`Ask T-Drive`) and Vision OCR (`POST /file-service/search/ocr/:id`) when `GEMINI_API_KEY` is set.
- **Telegram Bot Inbox & Desktop Two-Way Sync:**
  - Interactive bot commands (`/start`, `/help`, `/stats`, `/recent`, `/search`, `/mkdir`, `/get`) and `#folder` media auto-ingest restricted strictly to your configured vault `chat_id`.
  - Upgraded Python CLI sync (`--two-way` sync, SHA-256 skip, `(conflict <stamp>)` copies, and Ransomware Anomaly Guard).
- **Installable PWA:**
  - Offline-shell service worker ([`public/sw.js`](public/sw.js)), [`manifest.json`](public/manifest.json) with `share_target`, and in-app install prompt.

---

<a id="architecture"></a>

## 🏗️ Architecture

```mermaid
flowchart LR
  U["Browser / Installable PWA (React + Vite)"] -->|"HTTPS / Cookies / CSRF Guard"| API["Rust Backend (Axum)"]
  API -->|"Metadata, Audit Log, $text Index"| DB["MongoDB"]
  API -->|"AES-256-CBC Encrypted Parts"| TG["Telegram Bot API (Cloud or Local)"]
  API -.->|"Optional x-goog-api-key"| AI["Gemini 2.5 Flash (Q&A & OCR)"]
```

| Layer | Technology | Entry Point |
| :--- | :--- | :--- |
| **Frontend** | React 18, TypeScript, Vite, Tailwind CSS | `src/components/TDrive/`, [`vercel.json`](vercel.json) |
| **Backend** | Rust, Axum 0.7, Tokio, Reqwest, AES/CBC/SHA-256 | [`backend-rust/`](backend-rust/), [`backend-rust/Dockerfile`](backend-rust/Dockerfile) |
| **Database** | MongoDB 8 (metadata, users, versions, `$text` index, audit log) | `MONGODB_URL` |
| **Blob Storage** | Telegram Bot API (or optional Local Bot API) | [`docker-compose.local-bot-api.yml`](docker-compose.local-bot-api.yml) |

---

<a id="deploy-on-vercel"></a>

## ▲ Deploy Frontend on Vercel

The repository includes [`vercel.json`](vercel.json) pre-configured to build `dist-frontend/` with SPA routing and security headers.

1. Import `SaiSankeerth-dev/T_Drive` in Vercel.
2. Build settings (auto-loaded from `vercel.json`):
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build:frontend`
   - **Output Directory:** `dist-frontend`
3. Set **`VITE_BACKEND_URL`** to your deployed Rust backend HTTPS URL (e.g., `https://tdrive-api.example.com`) so the live frontend connects to your real MongoDB + Telegram vault.
   *(Note: Vercel hosts the static frontend SPA; host the stateful Rust Axum backend + MongoDB with Docker/Render/Railway/Fly or your own server using [`backend-rust/Dockerfile`](backend-rust/Dockerfile).)*

---

<a id="self-hosting-full-stack"></a>

## 🐳 Self-Hosting (Full Stack: Rust Backend + MongoDB)

```bash
git clone https://github.com/SaiSankeerth-dev/T_Drive.git
cd T_Drive
cp .env.example .env
# Fill in TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, KEY, PASSWORD_ACCESS, PASSWORD_REFRESH, PASSWORD_COOKIE
docker compose -f docker-compose.tdrive.yml up -d --build
```

### Optional: Local Telegram Bot API Server (256 MB Chunks)
1. Get free `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` from https://my.telegram.org.
2. Add them (plus `TELEGRAM_API_BASE=http://host.docker.internal:8081`) to `.env`.
3. Run:
   ```bash
   docker compose --env-file .env -f docker-compose.local-bot-api.yml up -d
   ```

### Optional: Gemini 2.5 Flash OCR & AI Q&A
Add `GEMINI_API_KEY=...` to `.env` (never commit `.env`). Sent strictly via the `x-goog-api-key` header (never in URLs).

---

<a id="security"></a>

## 🔒 Security Highlights

- **RFC 6238 TOTP 2FA**, recovery codes, and token-version-invalidating password reset.
- **CSRF Origin Guard**, strict **CSP** headers, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, and `Cache-Control: no-store, must-revalidate` on HTML.
- **Vault Metadata Backup & Verification** (`GET /file-service/vault/backup` + `POST /file-service/vault/backup/verify`, 32 MB limit, SHA-256 envelope).
- **Account Audit Log** with formula-injection-safe CSV export.
- **Strict Telegram Bot Chat Isolation:** Bot commands and `/get` only respond to the configured vault `chat_id`, with sanitized filenames on ingestion.
- **Safe Office Import:** Streaming decompression limits (100 entries / 4 MB per entry / 16 MB total) prevent browser ZIP-bomb DoS.

---

## Credits & License

Originally forked from [subnub/myDrive](https://github.com/subnub/myDrive) and extended with the Rust (Axum) Telegram-backed engine, T-Drive UI, security hardening, and feature suite.  
Licensed under **GNU General Public License v3.0** ([`LICENSE`](LICENSE)).
