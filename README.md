# QALB (قلب)

**IoMT remote cardiac monitoring.** A simulated wearable streams ECG data over MQTT, an edge layer cleans and downsamples it, a Node.js backend persists and broadcasts telemetry over Socket.IO, an ML service classifies heartbeats and flags arrhythmias, and a Next.js web portal visualizes live and uploaded recordings.

> **Safety notice:** QALB is a research and monitoring prototype. It is not a medical device and must not be used for diagnosis or treatment decisions.

## Architecture

```
Wokwi ESP32 (ECG replay, 360 Hz)
  --MQTT (qalb/patient/+/ecg)--> Edge processor (filter + downsample to 120 Hz)
                                   |--HTTP (POST /analyze-samples)--> ML service (FastAPI)
                                   |--MQTT (qalb/patient/+/ecg/clean & ml/results)--> Backend (Express + PostgreSQL + Socket.IO)
                                                                                         \--> Frontend (Next.js 16 on :3000)
```

| Layer | Tool |
|---|---|
| Sensing | Wokwi ESP32 simulator (`firmware/`), replaying PhysioNet MIT-BIH records at 360 Hz |
| Network | WiFi (simulated) + MQTT (`broker.hivemq.com:1883` or local Mosquitto in `platform/`) |
| Edge / fog | Python `paho-mqtt` + `qalb_ml.preprocess` filtering and 120 Hz downsampling (`edge/`) |
| Backend | Node.js 22 ES modules, Express REST API, PostgreSQL (`pg`), Socket.IO (`backend/`) |
| ML | Python FastAPI inference & SSE replay, scikit-learn + optional PyTorch 1D CNN (`ml/`) |
| Frontend | Next.js 16 (App Router), React 19, Tailwind CSS v4, Three.js (`frontend/`) |

## Repo layout

| Folder | Contents |
|---|---|
| `firmware/` | PlatformIO `esp32dev` / Wokwi project (`src/main.cpp`, `diagram.json`, `wokwi.toml`) |
| `edge/` | Python MQTT edge cleaner & downsampler (`main.py`, `processor.py`, pytest suite) |
| `ml/` | PhysioNet dataset downloader, preprocessing, training, saved weights, FastAPI service (`api.py`, `live.py`) |
| `platform/` | `docker-compose.yml` for local Eclipse Mosquitto (`1883`, `9001`) |
| `backend/` | Express REST APIs, SQL migrations, MQTT subscriber, Socket.IO gateway |
| `frontend/` | Next.js 16 web portal (live monitor, ECG upload/analysis, history, patients, alerts, devices) |
| `docs/` | Architecture assessment and staged backend implementation plan |
| `data/` | Placeholder only; datasets are downloaded locally (`data/raw/` is git-ignored) |

## How to run the project

### Prerequisites

- **Node.js 22 LTS** and `npm`
- **Python 3.10+** and `pip`
- **PostgreSQL** (running locally on port `5432`, or via Docker)
- **Docker** (optional, for local Mosquitto broker in `platform/`)
- **PlatformIO / Wokwi** (optional, for running the simulated ESP32 firmware)

### 1. Create a PostgreSQL database

Create a PostgreSQL database (you can name the database, user, and password anything you like — just update `DATABASE_URL` in `backend/.env` accordingly). To match the default in `backend/.env.example` (`postgresql://qalb:qalb@localhost:5432/qalb`):

```bash
psql -U postgres -c "CREATE USER qalb WITH PASSWORD 'qalb';"
psql -U postgres -c "CREATE DATABASE qalb OWNER qalb;"
```

Or start the `postgres` service from `platform/docker-compose.yml`, which
creates exactly this user and database (see "Run everything locally" below).

### 2. Start the ML inference service (`ml/`, port `8000`)

```bash
cd ml
pip install -r requirements.txt
# Optional: pip install -r requirements-torch.txt   # enables 1D CNN + GBDT ensemble
# Optional: python download_data.py                 # downloads MIT-BIH & BIDMC into ../data/raw/
uvicorn api:app --host 0.0.0.0 --port 8000
```

### 3. Migrate and start the backend (`backend/`, port `4000`)

```bash
cd backend
cp .env.example .env            # adjust DATABASE_URL, CORS_ORIGIN, MQTT_BROKER_URL if needed
# set JWT_SECRET in .env (required, 32+ chars):
node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"
npm install
npm run migrate                 # applies SQL migrations in src/db/migrations/
npm run seed                    # demo patients, paired devices and the two demo accounts (safe to re-run)
npm start                       # starts REST API + Socket.IO on http://localhost:4000
```

To clear stored ECG batches, alerts and analyses (keeps patients, devices and
users), run `npm run db:clean -- --yes`. Without `--yes` it only prints what it
would delete.

Accounts live in the backend. Sign-in, the demo buttons and every API call need
the backend running; the demo buttons work after `npm run seed`. A device is
paired to a patient in the database (Devices page, clinicians only); an ESP32
that is not paired shows up under "Available devices" and its data is not
stored until a clinician pairs it.

| Role | Sees | Pages |
|---|---|---|
| Clinician | All patients, all alerts, all devices, broker status, device pairing | Overview, Live monitor, Analyze ECG, History, Patients, Alerts, Devices, Settings |
| Patient | Only their own device, their own alerts and their own analyses | Overview, Live monitor, Analyze ECG, History, Alerts, Devices, Settings |

Verify health: `curl http://localhost:4000/health`

### 4. Start the frontend (`frontend/`, port `3000`)

```bash
cd frontend
cp .env.example .env.local      # points ML_API_URL=:8000 and NEXT_PUBLIC_BACKEND_URL=:4000
npm install
npm run dev                     # web portal on http://localhost:3000
```

### 5. Optional: Edge processor, local MQTT broker & Wokwi firmware

- **Edge processor (`edge/`)**:
  ```bash
  cd edge
  python3 -m venv .venv
  source .venv/bin/activate
  pip install -r requirements.txt
  python main.py
  ```
- **Local Mosquitto broker (`platform/`)**: create the MQTT users, then `cd platform && docker compose up -d` (exposes `1883` and `9001`, authentication required; see "MQTT security" below). `backend/.env.example` and `edge/.env.example` point at this broker; the firmware and the code defaults still use the public `broker.hivemq.com:1883`.
- **Firmware (`firmware/`)**: build with `pio run -d firmware` and start the simulation from `firmware/diagram.json` in Wokwi.

### Running tests

```bash
cd backend && npm test          # Node.js test runner (REST + Socket.IO)
cd frontend && npm run verify   # ESLint + TypeScript + Vitest
cd ml && pytest                 # ML unit/API tests (MIT-BIH tests skip if data/raw is absent)
cd edge && .venv/bin/pytest -v  # Edge processor tests
```

## Team

| Member | Role |
|---|---|
| Muhammad Musab Abdullah | Web portal, ML |
| Muneeb Rifaq | TBD |
| Hassan Shahid | TBD |
| Hassan Irfan | TBD |

## Workflow

- Never push to `main`. Branch as `feat/...`, `fix/...` or `docs/...`, then open a pull request.
- Every PR needs 1 approval from another member, and all review comments resolved. PRs are merged with rebase so each commit is kept.
- Link each PR to its issue (`Closes #12`) and its milestone.
- Commit messages: `feat: ...`, `fix: ...`, `docs: ...`, `chore: ...`.

## Milestones

| Week | Milestone |
|---|---|
| 3 | Device publishing real ECG replay over MQTT |
| 5 | Cloud MVP with live chart |
| 7 | Full end-to-end pipeline with ML alerts |
| 10 | Final: report, slides, demo |

## Data

ECG data comes from [PhysioNet](https://physionet.org/) (MIT-BIH Arrhythmia, BIDMC CHF). It is de-identified and public, and is downloaded by `ml/download_data.py`.

## License

MIT
