# Verbatim

**Turn client conversations into living agreements.**

A **HackOdisha 6.0** project that turns Hinglish and English client voice notes, contract PDFs, and typed specs into structured, source-cited agreements with Git-style scope diffs, versioned client approvals, shareable review links, and PDF exports.

---

## Why Verbatim? (The Problem)

Freelancers and small service teams constantly deal with clients who send long voice notes, drop feature requests across chats, and blur what was originally agreed upon:

- [How do you handle clients who prefer sending long voice notes? (`r/freelance`)](https://www.reddit.com/r/freelance/comments/1uqoptb/how_do_you_handle_clients_who_prefer_sending_long/)
- [Client keeps asking for more and more features (`r/freelance`)](https://www.reddit.com/r/freelance/comments/1o7e5c0/client_keeps_asking_for_more_and_more_features/)
- [Half my project scope lives in WhatsApp voice notes (`r/smallbusinessowner`)](https://www.reddit.com/r/smallbusinessowner/comments/1tuqsxq/half_my_project_scope_lives_in_whatsapp_voice/)

Verbatim turns unstructured conversations into a single source of truth—so every clause, exclusion, and scope change traces back to the exact timestamp or PDF page where it came from.

---

## Core Features

- **Create an Agreement (V1 Baseline)**
  - Start from a **voice note** (`WAV`, `MP3`, `M4A`, `WebM`—upload, record in-browser, or reuse a note), a **contract PDF** (up to 100 pages / 60,000 characters with page citations), or **manual specifications**.
  - Clauses are automatically categorized into **Included Scope**, **Excluded from Scope**, and **Others / Outside agreement**.
  - Every clause carries clickable `S#` source citations linked to its transcript passage, PDF page, or audio playback clip.
  - Edit, add, remove, or recategorize clauses before freezing **V1**.

- **Git-Style Scope Diff & Versioning**
  - Compare any follow-up voice note, updated PDF, or typed request against the current approved baseline.
  - Review every proposed change (`added`, `modified`, `removed`) side by side: **Accept**, **Edit** wording/category, or **Dismiss** individual items.
  - Preview the resulting draft (`V2 Draft`, `V3 Draft`, etc.) and track per-version diffs and sources across the entire agreement history.

- **Client Share Links, One-Click Approval & PDF Export**
  - Generate read-only `/share/{token}` review links pinned to a specific version or draft.
  - Clients can inspect clauses, verify source citations, download a formatted PDF, and approve directly—recording version, timestamp, and approval channel (`direct` or `link`).
  - Viewing, sharing, or downloading a draft never counts as approval.

- **Summarise a Conversation & Ask AI**
  - Transcribe Hinglish/English audio (via Gnani `transliterate` or `codemix` modes) with quiet-point audio splitting for longer recordings.
  - Extract transcripts, English translations, summaries, decisions, action items, and open questions.
  - Ask grounded follow-up questions against any voice note or agreement with source citations.

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite, Lucide Icons, Vitest (`web/`)
- **Backend:** FastAPI, Pydantic, PyMuPDF (PDF extraction & export), `imageio-ffmpeg` (`api/`)
- **Speech & LLM:** Gnani Speech-to-Text + Adaption (`qwen3.5-397b` default)
- **Database & Object Storage:** Neon Postgres (`psycopg`) + Neon Object Storage (`boto3` S3-compatible)
- **Deployment:** Multi-stage Docker (`Dockerfile` + `railway.toml`) serving `web/dist` and `/api/*` from a single FastAPI app

---

## Local Setup

### 1. Prerequisites

- **Python 3.12+**
- **Node.js 20+** (for building/running `web/`)
- Keys & credentials for Gnani, Adaption, Neon Postgres, and Neon Object Storage (S3)

### 2. Configure Environment Variables

Copy `.env.example` to `.env` in the repository root and fill in your credentials:

```env
GNANI_API_KEY=
ADAPTION_API_KEY=
ADAPTION_MODEL=qwen3.5-397b

# Neon Postgres
DATABASE_URL=
DATABASE_URL_POOLED=

# Neon Object Storage (S3-compatible)
AWS_ENDPOINT_URL_S3=
AWS_ACCESS_KEY_ID=
AWS_SECRET_ACCESS_KEY=
S3_BUCKET=
AWS_REGION=us-east-1
```

### 3. Run Locally (Development)

**Backend (PowerShell):**

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
.\.venv\Scripts\python -m uvicorn api.main:app --reload
```

**Frontend (in a second terminal):**

```powershell
cd web
npm install
npm run dev
```

- Web UI: `http://localhost:5173` (Vite proxies `/api` and `/health` to `http://127.0.0.1:8000`)
- FastAPI Swagger docs: `http://127.0.0.1:8000/docs`

### 4. Run as a Single Production App

Build the frontend and serve everything through FastAPI:

```powershell
cd web
npm ci
npm run build
cd ..
.\.venv\Scripts\python -m uvicorn api.main:app --host 0.0.0.0 --port 8000
```

### 5. Deploy on Railway

The repository includes `Dockerfile` and `railway.toml` configured for single-container deployment:

1. Connect the repository in Railway.
2. Add the environment variables from `.env.example` in Railway **Variables**.
3. Generate a public domain in Railway **Networking**—the healthcheck runs against `/health`.

---

## Running Tests

**Backend (unittest):**

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

**Frontend (Vitest):**

```powershell
cd web
npm test
```

---

## Project Layout

- `api/` — FastAPI app (`main.py`), agreements & versioning (`agreements.py`, `contracts.py`), diff engine (`comparison.py`), sharing & PDF export (`sharing.py`, `pdf.py`), speech/LLM providers (`speech.py`, `summary.py`, `qa.py`, `providers.py`), and Neon persistence (`db.py`, `storage.py`)
- `web/` — React + TypeScript + Vite SPA
- `tests/` — Backend unit and integration tests
- `Dockerfile`, `.dockerignore`, `railway.toml` — Production build and Railway deployment config
