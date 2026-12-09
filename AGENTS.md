# AGENTS.md

Guidance for coding agents working in the **QALB (قلب)** repository — an IoMT remote cardiac monitoring prototype (ECG replay/upload, signal cleaning, arrhythmia classification, and web dashboard).

> **Safety notice:** QALB is a research and monitoring prototype. It is not a medical device and must not be used for diagnosis or treatment decisions. Preserve this disclaimer in UI, API responses, and docs.

---

## 1. Repository Status & Layout

`ml/`, `frontend/`, `firmware/`, `edge/`, `backend/` (Stages 1–4 + `ml/results` ingestion), `platform/` (broker config), and `docs/` contain implemented files. Only `data/` remains a placeholder:

| Folder | Status | Purpose |
|---|---|---|
| `ml/` | **Implemented** | PhysioNet MIT-BIH/BIDMC dataset download, ECG preprocessing, feature extraction, baseline & improved training, FastAPI inference (`POST /analyze`, `POST /analyze-samples`) + SSE live replay service, pytest suite, saved model weights. |
| `frontend/` | **Implemented** | Next.js 16 web portal (dashboard/live monitor, ECG upload & analysis, history, patients, alerts, devices, settings, 3D hero heart, design showcase). Integrated with `backend/` REST & Socket.IO (with local auth and `replay`/`mock` fallbacks), plus Next.js proxy routes to `ml/`. |
| `firmware/` | **Implemented** | PlatformIO `esp32dev` / Wokwi ESP32 sketch replaying 360 Hz ECG batches (90 samples / 250 ms) over MQTT (`qalb/patient/P-0042/ecg`). |
| `edge/` | **Implemented (Cleaning, Downsampling & Live ML)** | Python `paho-mqtt` v2 service subscribing to `qalb/patient/+/ecg`, buffering 360 Hz samples, reusing `qalb_ml.preprocess` (`clean_signal`, `resample`), publishing 120 Hz cleaned batches to `qalb/patient/<id>/ecg/clean`, and forwarding 360 Hz windows to `ml/` (`POST /analyze-samples`) to publish `qalb/patient/<id>/ml/results` (19 pytest tests). |
| `backend/` | **Stages 1–4 Implemented** | Node.js ES module Express + PostgreSQL (`pg`) + MQTT + Socket.IO v4 (`GET /health`, SQL migrations in `src/db/migrations/`, `ecg/clean` & `ml/results` MQTT ingestion, REST APIs for patients/alerts/devices/analyses, Socket.IO room broadcasting, 21 `node --test` tests). Stage 5 E2E verification remains next. |
| `platform/` | **Config only** | `docker-compose.yml` for Eclipse Mosquitto (`1883` MQTT, `9001` WebSockets) and commented-out ThingsBoard fallback; `mosquitto/mosquitto.conf`. |
| `data/` | Placeholder | Target directory for downloaded PhysioNet datasets (`data/raw/` is git-ignored; never commit datasets). |
| `docs/` | **Active** | Architecture assessment and implementation plans. **Refer to `docs/`** (`docs/IMPLEMENTATION_ASSESSMENT.md`, `docs/BACKEND_IMPLEMENTATION_PLAN.md`) for system architecture, component contracts, and the staged backend roadmap. |

Root config files: `.env.example`, `.gitignore`, `.github/pull_request_template.md`, `.github/ISSUE_TEMPLATE/`.

---

## 2. `ml/` — Arrhythmia Detection & Inference Service

### Key Files & Modules
- **Library (`ml/qalb_ml/`)**:
  - `config.py`: Shared constants (`FS = 360`, `PRE = 90`, `POST = 144`, `BEAT_LEN = 234`, `BAND = (0.5, 40.0)`, `LEAD = "MLII"`, `CLASSES = ["N", "S", "V", "F", "Q"]`, `PACED_RECORDS`, `DS1`, `DS2`, `DISCLAIMER`).
  - `data.py`, `dataset.py`, `labels.py`: WFDB loading from `data/raw/mitdb`, AAMI class mapping, paced record exclusion.
  - `preprocess.py`, `filters.py`, `quality.py`: Resampling to 360 Hz, two-stage median baseline removal, 0.5–40 Hz band-pass, R-peak detection, per-beat z-scoring, signal quality scoring (`< 0.35` triggers warning / `InputError`).
  - `features.py` (v1, 174 features), `features_v2.py` (v2, +81 features = 255 total).
  - `models.py`, `cnn.py`, `ensemble.py`, `imbalance.py`, `thresholds.py`, `cv.py`, `evaluate.py`, `plots.py`.
  - `inference.py`, `alerts.py`, `schema.py`: Beat/window prediction, rhythm-level alert rules (`ventricular_run`, `ventricular_couplet`, `frequent_ventricular_beats`, `irregular_rhythm`, `fast_rate`, `slow_rate`), and result schema v1.0.
- **Entrypoints (`ml/`)**:
  - `predict.py`: `predict_beats()`, `predict_window()`, `analyse_recording()`, and CLI demo (`--record`, `--file`).
  - `inputs.py`: `load_ecg()` for CSV/TSV/TXT (1-col or time+value) and WFDB (`.hea` + `.dat`). Enforces 50–5000 Hz, 5 s–60 min duration, quality `>= 0.35`.
  - `api.py`: FastAPI app (`GET /health`, `POST /analyze` with 25 MB limit, `POST /analyze-samples` JSON window inference, mounts `live.py`).
  - `live.py`: SSE replay router (`GET /live/records`, `GET /live/{record}?speed=1|2|5&offset=0&samples=true&truth=true&ticks=N`).
  - `train.py`, `experiments/step1_features.py`..`step6_ensemble.py`, `final_eval.py`, `report_final.py`, `benchmark.py`, `download_data.py`, `make_samples.py`.
- **Committed Model Artifacts (`ml/models/`)**:
  - `qalb_beat_classifier.joblib` and `qalb_beat_cnn.pt` are explicitly un-ignored in `.gitignore` and committed (v2.0 ensemble). Other `.joblib`/`.pt`/`.pkl`/`.npz` files are git-ignored.

### ML Conventions & Guardrails
- **Strict DS1 / DS2 inter-patient split**: `DS1` (22 records) is for training and 4-fold patient-grouped CV; `DS2` (22 records) is held-out test data. Never use `DS2` for model selection, hyperparameter tuning, or threshold tuning. `live.py` only exposes a curated subset of `DS2` records (`100`, `123`, `105`, `200`, `221`, `233`).
- **Optional PyTorch**: `torch` is in `ml/requirements-torch.txt`, not `ml/requirements.txt`. Inference (`predict.py`, `api.py`) must gracefully fall back to `gradient_boosting` alone if `torch` is not installed or `qalb_beat_cnn.pt` is missing.
- **Training vs inference peaks**: Training uses annotated R-peaks; `preprocess_window` / upload / live paths use the R-peak detector.
- **Caching**: `ml/.cache/` caches extracted features (git-ignored).

### ML Commands (run from `ml/`)
```bash
pip install -r requirements.txt                 # core + FastAPI + pytest
pip install -r requirements-torch.txt           # optional 1D CNN support
python download_data.py                         # downloads MIT-BIH & BIDMC into ../data/raw/
pytest                                          # runs ml/tests/ (skips MIT-BIH tests if data/raw missing)
uvicorn api:app --host 0.0.0.0 --port 8000      # starts /health, /analyze, /live/*
python train.py --quick                         # smoke-test baseline training
python final_eval.py --dry-run                  # rehearse final eval on DS1 slice only
```

---

## 3. `frontend/` — Next.js Web Portal

### Stack & Structure
- **Framework**: Next.js `16.4.6` (App Router, `cacheComponents: true`, `partialPrefetching: true`, Turbopack), React `19.3.0`, TypeScript `^5` (`strict: true`), Tailwind CSS `4.3.3` (`@tailwindcss/turbopack`), Motion `^14.12.0`, Three.js `0.187.0` + `@react-three/fiber` + `@react-three/drei`.
- **Testing**: Vitest `^5.1.0` (`environment: "node"`, `include: ["src/**/*.test.ts"]`, path alias `@/*` -> `./src/*`).
- **Routes (`frontend/src/app/`)**:
  - Public: `/` (`page.tsx`, Hero 3D heart), `/login`, `/register`, `/design` (UI/token showcase).
  - Authenticated app (`(app)/`): `/dashboard` (Live monitor), `/analyze` (ECG upload), `/history`, `/patients` (clinician only), `/alerts`, `/devices`, `/settings`.
  - API proxies (`app/api/`):
    - `POST /api/analyze` -> proxies multipart uploads to `${ML_API_URL}/analyze` (default `http://localhost:8000`).
    - `GET /api/live/records` & `GET /api/live/[record]` -> proxies SSE replay from `ML_API_URL`.

### Architecture & Backend-Swap Seams
Pages and hooks do **not** import mock/local implementations directly; keep new code behind these interfaces:
- **Auth (`src/lib/auth/index.ts`)**: `getAuth()` returns an `AuthService` (currently `localStorage`/`sessionStorage` + WebCrypto PBKDF2 in `src/lib/auth/local.ts`, plus seeded demo clinician/patient accounts in `demo.ts`). Roles (`clinician` vs `patient`) are enforced via `canAccess` in `access.ts`.
- **Data & History (`src/lib/data/index.ts`)**: Role-scoped getters (`getPatientsFor`, `getDevicesFor`, `getAlertsFor`), session live-alert store (`live-alerts.ts`), and async per-user analysis history (`analyses.ts` backed by `localStorage`).
- **Live Feed (`src/lib/live/index.ts`)**: `createLiveFeed()` returns a `LiveFeed` (`replay`, `mock`, or `auto` fallback). Consumed via `useLiveMonitor` and `useRoster` in `src/lib/hooks/`.
- **Analysis (`src/lib/analysis/`)**: Result schema parsing (`parse.ts`), upload validation, API client, and proxy helper (`proxy.ts`).
- **3D Hero Heart (`src/lib/heart/` + `src/components/home/HeroHeart` + `heart/`)**: Procedural Three.js heart (`ssr: false` dynamic import, skipped on Save-Data / reduced-data / missing WebGL, static under `prefers-reduced-motion`). Reads CSS design tokens dynamically on theme toggle.
- **Styling (`src/styles/` + `src/app/globals.css`)**: Custom CSS tokens in `primitives.css`, `theme-light.css`, `theme-dark.css`, `glass.css`, `scale.css`, `surfaces.css` mapped into Tailwind v4 `@theme inline`. Use design tokens rather than hardcoded hex colors.
- **Sample files**: `frontend/public/samples/` contains copies of `ml/samples/*.csv` (`sample_normal_100.csv`, `sample_ventricular_233.csv`).

### Environment Variables (`frontend/.env.example`)
- `ML_API_URL=http://localhost:8000` (server-side only; used by `/api/analyze` and `/api/live/*` routes)
- `NEXT_PUBLIC_LIVE_FEED=auto` (`auto` | `replay` | `mock`; inlined at build time)

### Frontend Commands (run from `frontend/`)
```bash
npm install
npm run dev          # http://localhost:3000
npm run lint         # eslint
npm run typecheck    # tsc --noEmit
npm test             # vitest run (src/**/*.test.ts)
npm run test:heart   # vitest run src/lib/heart
npm run verify       # lint && typecheck && test
npm run build        # production Next.js build
```

---

## 4. `backend/`, `edge/`, `firmware/` & `platform/`

- **Backend (`backend/`)**: Node.js 22 LTS using **JavaScript ES modules** (`"type": "module"`), Express, `pg` with plain SQL migrations (`src/db/migrations/`), `mqtt`, and `socket.io` v4 (Stages 1–4 + `ml/results` ingestion implemented; never store individual ECG samples as separate SQL rows). Commands from `backend/`: `npm install`, `npm run migrate`, `npm test`, `npm start`.
- **Edge (`edge/`)**: Python MQTT worker (`main.py`, `processor.py`, `ml_client.py`) reusing `qalb_ml.preprocess` and forwarding buffered 360 Hz windows to `ml/` (`POST /analyze-samples`). Tests: `edge/.venv/bin/pytest -v`.
- **Firmware (`firmware/`)**: PlatformIO `esp32dev` project (`src/main.cpp`, `wokwi.toml`). Build: `pio run -d firmware`.
- **MQTT Broker (`platform/`)**: `cd platform && docker compose up -d` starts `eclipse-mosquitto:2` on `1883` and `9001`. Development config allows anonymous connections; `platform/mosquitto/passwd`, `data/`, and `log/` are git-ignored.
- **Git & PR Conventions** (from `README.md` and `.github/pull_request_template.md`):
  - Never push directly to `main`; branch as `feat/...`, `fix/...`, or `docs/...`.
  - Commit prefixes: `feat:`, `fix:`, `docs:`, `chore:`.
  - Never commit `.env`, secrets, keys/certs, datasets (`data/raw/`, `*.dat`, `*.hea`, `*.atr`), or untracked model weights.
