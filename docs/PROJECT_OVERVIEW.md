# QALB (قلب) — Project Overview

> **Safety Notice:** QALB is a research and monitoring prototype. It is not a medical device and must not be used for diagnosis or treatment decisions.

---

## 1. Project Introduction

**QALB (قلب)** is an Internet of Medical Things (IoMT) remote cardiac monitoring prototype. It demonstrates an end-to-end pipeline that streams electrocardiogram (ECG) waveforms from a simulated wearable device, cleans and analyzes the signal in near real time to detect abnormal heartbeats and arrhythmias, stores telemetry and alerts in a central database, and visualizes everything in a role-based web portal for clinicians and patients.

### Problem Addressed
Remote cardiac monitoring requires bridging constrained wearable sensors, noisy physiological signals, real-time anomaly detection, and responsive clinician dashboards without overwhelming network bandwidth or databases with raw high-frequency telemetry.

### Core Objectives
- **Continuous ECG Acquisition:** Replay real clinical ECG recordings (PhysioNet MIT-BIH Arrhythmia database) at 360 Hz from an ESP32 microcontroller over MQTT.
- **Edge Signal Processing:** Clean baseline wander and noise at the edge, downsample waveforms to 120 Hz for efficient UI streaming, and forward full-resolution 360 Hz windows for ML inference.
- **Automated Arrhythmia Detection:** Classify individual heartbeats into AAMI classes (`N`, `S`, `V`, `F`, `Q`) and raise rule-based rhythm alerts (e.g., ventricular runs, irregular rhythm, tachycardia/bradycardia).
- **Secure Real-Time Monitoring & History:** Persist telemetry, alerts, device pairings, and uploaded ECG analyses in PostgreSQL, and stream live updates to a Next.js web portal with role-scoped access (`clinician` vs. `patient`).

---

## 2. Technology Stack

| Layer | Technologies | Purpose |
|---|---|---|
| **Wearable / Firmware** | PlatformIO (`esp32dev`), Arduino framework, Wokwi simulator, `PubSubClient`, `ArduinoJson` v7 | Simulates an ESP32 wearable replaying 360 Hz ECG batches over Wi-Fi + MQTT |
| **Message Broker** | MQTT (HiveMQ public broker `broker.hivemq.com:1883` by default, or local Eclipse Mosquitto 2 via Docker) | Decoupled pub/sub transport between firmware, edge processor, and backend |
| **Edge / Fog Layer** | Python 3.10+, `paho-mqtt` v2, NumPy, SciPy, shared `qalb_ml` preprocessing | Buffers 360 Hz streams, filters noise, downsamples to 120 Hz, and invokes ML inference |
| **ML Service** | Python FastAPI, Uvicorn, scikit-learn (Gradient Boosting), optional PyTorch (1D CNN), `wfdb`, `pywt` | Beat classification, signal quality scoring, rhythm alert rules, batch file analysis, and SSE replay fallback |
| **Backend** | Node.js 22 (ES modules), Express, `pg` (raw SQL migrations), `mqtt`, Socket.IO v4, HS256 JWT + scrypt | MQTT ingestion, device pairing, PostgreSQL persistence, authenticated REST APIs, and real-time WebSocket rooms |
| **Database** | PostgreSQL | Stores users, patients, devices, cleaned ECG batches (`JSONB`), alerts, and saved analyses |
| **Frontend** | Next.js 16 (App Router), React 19, TypeScript (strict), Tailwind CSS v4, Socket.IO client, Three.js | Role-based clinician/patient portal: live ECG monitor, file upload analyzer, history, alerts, and device management |
| **Testing** | `node --test` (backend), Vitest + ESLint + TypeScript (frontend), `pytest` (edge & ML) | Automated verification across all software layers |

---

## 3. Component Breakdown

### 1. Firmware (`firmware/`)
- **Status:** Implemented (Wokwi ESP32 simulation).
- **Responsibilities:** Connects to simulated Wi-Fi (`Wokwi-GUEST`), syncs wall-clock time via NTP, and replays a 10-second loop (3,600 samples @ 360 Hz) of MIT-BIH record `233` embedded in flash (`PROGMEM`).
- **Inputs:** Embedded `include/ecg_sample.h` waveform array.
- **Outputs:** Publishes 90-sample JSON batches every 250 ms over MQTT to `qalb/patient/P-0042/ecg` (using `MQTT_MAX_PACKET_SIZE=2048`). Drives a status LED on GPIO 2.
- **Interactions:** Publishes to the MQTT broker; consumed by the Edge layer.
- **Incomplete / Planned:** Does not yet publish MQTT Last Will and Testament (LWT) or periodic heartbeat messages on `qalb/device/<id>/status`.

### 2. MQTT Broker (`platform/` or HiveMQ)
- **Status:** Development config only (`platform/docker-compose.yml` for `eclipse-mosquitto:2`).
- **Responsibilities:** Routes MQTT messages between firmware, edge processor, and backend.
- **Configuration:** By default, `firmware/`, `edge/`, and `backend/.env.example` point to the public broker `broker.hivemq.com:1883`. A local Mosquitto container (`1883` MQTT, `9001` WebSockets) is provided in `platform/` with anonymous dev access.
- **Incomplete / Planned:** Broker authentication (`passwd` / ACLs), TLS (`8883`), and a unified Docker Compose stack for PostgreSQL, backend, edge, and ML are not yet implemented.

### 3. Edge / Fog Processor (`edge/`)
- **Status:** Implemented.
- **Responsibilities:** Subscribes to raw 360 Hz ECG streams, validates incoming JSON batches, maintains a per-patient 10-second rolling buffer, cleans and downsamples waveforms for UI visualization, and periodically forwards 360 Hz windows to the ML service.
- **Inputs:** Raw MQTT messages on `qalb/patient/+/ecg`; HTTP JSON responses from `ml/` (`POST /analyze-samples`).
- **Outputs:**
  - Cleaned 120 Hz ECG batches published to `qalb/patient/<id>/ecg/clean`.
  - Deduplicated live ML classifications, vitals, and alerts published to `qalb/patient/<id>/ml/results`.
- **Interactions:** Imports `qalb_ml.preprocess` directly from the sibling `ml/` directory to avoid filter drift; calls `ml/` over HTTP; publishes results back to MQTT for `backend/`.

### 4. ML Pipeline & Inference Service (`ml/`)
- **Status:** Implemented (trained v2.0 models committed in `ml/models/`).
- **Responsibilities:**
  - Provides shared ECG signal cleaning and quality assessment (`qalb_ml/`).
  - Runs beat-by-beat classification (Gradient Boosting + optional PyTorch 1D CNN ensemble) and rhythm alert rules.
  - Exposes FastAPI endpoints for both real-time edge windows (`POST /analyze-samples`) and user-uploaded ECG files (`POST /analyze`).
  - Hosts an SSE live-replay stand-in (`live.py`) that streams 6 held-out MIT-BIH test records when hardware/backend live feeds are unavailable.
- **Inputs:** JSON sample arrays from `edge/`; multipart CSV/TXT/WFDB uploads from `frontend/` proxy; HTTP requests for SSE replay.
- **Outputs:** Standardized Result Schema v1.0 JSON (`beats`, `rhythm`, `alerts`, `quality`, `warnings`, `disclaimer`) and SSE event streams.
- **Interactions:** Called by `edge/` (HTTP JSON) and by `frontend/` server-side API routes (never directly by the browser).

### 5. Backend Server (`backend/`)
- **Status:** Implemented (auth, pairing, ingestion, REST, Socket.IO).
- **Responsibilities:**
  - Subscribes to cleaned ECG and ML result topics on MQTT.
  - Enforces database-backed device-to-patient pairing (unpaired devices are announced to clinicians as "Available devices" and their data is not stored).
  - Persists ECG batches, alerts, patient status, device telemetry, users, and uploaded analyses in PostgreSQL.
  - Serves JWT-authenticated, role-scoped REST APIs and broadcasts real-time events via Socket.IO v4 rooms.
- **Inputs:** MQTT messages (`ecg/clean`, `ml/results`); HTTP REST requests and Socket.IO connections from `frontend/`.
- **Outputs:** SQL reads/writes to PostgreSQL; JSON REST responses; Socket.IO events (`samples`, `beats`, `status`, `device`, `alert`, `alert:acknowledged`).
- **Interactions:** Connects to PostgreSQL, MQTT broker, and `frontend/`.

### 6. Web Portal (`frontend/`)
- **Status:** Implemented.
- **Responsibilities:**
  - Role-based UI for **Clinicians** (all patients, devices, device pairing, alerts, live monitor, history, upload analyzer) and **Patients** (own device, live monitor, upload analyzer, own history).
  - Real-time scrolling ECG canvas with beat markers (`N`, `S`, `V`, `F`, `Q`), heart rate, rhythm, quality indicator, and live alerts.
  - Upload page (`/analyze`) supporting CSV, TXT, and WFDB (`.dat` + `.hea`) files up to 25 MB, with a 3D Three.js interactive hero heart on the landing page.
- **Inputs:** Backend REST API & Socket.IO streams (`:4000`); Next.js server-side proxy routes to ML service (`:8000`); user file uploads.
- **Outputs:** Interactive UI views, alert acknowledgements, device pairing updates, and saved analysis records.
- **Interactions:** Talks directly to `backend/` with Bearer JWT tokens; proxies `/api/analyze` and `/api/live/*` through Next.js API routes to `ml/`.

### 7. Datasets (`data/`)
- **Status:** Placeholder directory (`data/raw/` is git-ignored).
- **Purpose:** Stores downloaded PhysioNet MIT-BIH Arrhythmia and BIDMC CHF datasets when running `ml/download_data.py` locally for training or full ML tests.

---

## 4. Complete System Flow

### Overall Architecture

```mermaid
flowchart LR
    FW["Wokwi ESP32 Firmware\n(360 Hz MIT-BIH Replay)"]
    MQTT["MQTT Broker\n(HiveMQ / Local Mosquitto)"]
    EDGE["Python Edge Processor\n(Filter, 120 Hz Downsample,\n10 s Ring Buffer)"]
    ML["FastAPI ML Service\n(GBDT + Optional 1D CNN\n& Rhythm Rules)"]
    BE["Node.js Backend\n(Express + MQTT + Socket.IO)"]
    DB[("PostgreSQL\n(6 Tables)")]
    FE["Next.js 16 Web Portal\n(Browser + API Proxy)"]

    FW -- "MQTT: qalb/patient/+/ecg\n(90 samples / 250 ms @ 360 Hz)" --> MQTT
    MQTT -- "Subscribe: ecg" --> EDGE
    EDGE -- "HTTP POST /analyze-samples\n(360 Hz window every 2 s)" --> ML
    ML -- "JSON: beats, rhythm, alerts" --> EDGE
    EDGE -- "MQTT: ecg/clean (120 Hz)\n& ml/results" --> MQTT
    MQTT -- "Subscribe: ecg/clean\n& ml/results" --> BE
    BE <--> DB
    BE -- "Socket.IO v4\n(samples, beats, status, alert, device)" --> FE
    FE <-- "REST API (JWT Auth)" --> BE
    FE -- "Server Proxy: /api/analyze\n& /api/live/* (SSE Fallback)" --> ML
```

### End-to-End Live ECG Journey

1. **Acquisition (`firmware/`):** Every `250 ms`, the ESP32 packages `90` ECG samples (`360 Hz`) from `PROGMEM` into a JSON payload with `device_id`, `ts`, `fs`, and an incrementing `seq` number, and publishes it to `qalb/patient/P-0042/ecg`.
2. **Edge Cleaning & Downsampling (`edge/`):** The edge worker receives the raw packet, validates it, and appends the samples to the patient's 10-second (`3,600`-sample) rolling buffer. Once primed (`>= 270` samples), it runs `qalb_ml.preprocess.clean_signal()` (baseline removal + 0.5–40 Hz bandpass), downsamples the latest chunk to `120 Hz` (`~30` samples), and publishes it to `qalb/patient/<id>/ecg/clean`.
3. **Live ML Inference (`edge/` → `ml/`):** Once at least `4 s` (`1,440` samples) are buffered, the edge worker posts the rolling `360 Hz` window every `2.0 s` to `POST http://localhost:8000/analyze-samples`. The ML service detects R-peaks, classifies beats, scores signal quality, and evaluates arrhythmia alert rules. The edge worker deduplicates overlapping beats (`0.15 s` refractory) and repeated alerts (`10 s` cooldown) and publishes the summary to `qalb/patient/<id>/ml/results`.
4. **Backend Ingestion & Pairing Check (`backend/`):** The Node.js MQTT subscriber receives both topics and looks up `device_id` in PostgreSQL's `devices` table (ignoring the `patient_id` field inside the MQTT payload):
   - If the device is **unpaired** (`patient_id IS NULL`), it updates `last_seen_at` and emits a `device` event to `clinician:all` so clinicians see it under "Available devices"; its ECG and ML data are not stored.
   - If the device is **paired**, it persists the cleaned `120 Hz` batch to `ecg_batches` (deduplicated per boot session), updates `patients` (`status`, `heart_rate`, `last_alert_*`), inserts mapped alerts into `alerts`, and broadcasts real-time events via Socket.IO.
5. **Frontend Visualization (`frontend/`):** Authenticated browser clients connected via Socket.IO receive `samples` to draw the scrolling 12-second ECG trace, `beats` to overlay colored AAMI class badges, `status` to update heart rate/rhythm/quality tiles, and `alert` to populate the live alert feed.

```mermaid
sequenceDiagram
    participant ESP as Wokwi ESP32
    participant MQ as MQTT Broker
    participant ED as Edge Processor
    participant ML as ML Service (:8000)
    participant BE as Backend (:4000)
    participant DB as PostgreSQL
    participant UI as Next.js UI (:3000)

    loop Every 250 ms (360 Hz)
        ESP->>MQ: PUBLISH qalb/patient/P-0042/ecg (90 samples)
        MQ->>ED: Deliver raw batch
        ED->>ED: Buffer (10 s) + Clean + Downsample (120 Hz)
        ED->>MQ: PUBLISH qalb/patient/P-0042/ecg/clean (~30 samples)
        MQ->>BE: Deliver cleaned batch
        BE->>DB: Check device pairing & INSERT ecg_batches
        BE->>UI: Socket.IO emit("samples", "device", "status")
    end

    loop Every 2.0 s (after 4 s primed)
        ED->>ML: POST /analyze-samples (360 Hz rolling window)
        ML-->>ED: 200 OK (beats, rhythm, alerts, quality)
        ED->>ED: Deduplicate beats & alerts
        ED->>MQ: PUBLISH qalb/patient/P-0042/ml/results
        MQ->>BE: Deliver ML results
        BE->>DB: UPDATE patients & INSERT alerts
        BE->>UI: Socket.IO emit("status", "beats", "alert")
    end
```

### Secondary Flows
- **Batch ECG Upload (`/analyze`):** The user uploads a CSV, TXT, or WFDB (`.dat` + `.hea`) file in the browser. Next.js proxies the multipart upload via `POST /api/analyze` to `ML_API_URL/analyze` (26 MB proxy cap, 120 s timeout). The frontend renders the trace/timeline, beat table, and alerts, and saves the result to PostgreSQL via `POST /api/analyses`.
- **Live Replay Fallback (`ml/live.py`):** If the backend live device feed is unavailable (and `NEXT_PUBLIC_LIVE_FEED=auto` or `replay`), the frontend opens an SSE stream to `GET /api/live/{record}`, which proxies `ML_API_URL/live/{record}` to replay one of 6 held-out MIT-BIH test records at 1x, 2x, or 5x speed. If the ML service is also down, `auto` falls back to an in-browser synthetic ECG generator (`mock`).

---

## 5. Communication Flow

### 5.1 MQTT Topics & Payloads

All MQTT communication uses QoS 0 and JSON payloads.

| Topic | Publisher | Subscriber | Cadence / Rate | Purpose |
|---|---|---|---|---|
| `qalb/patient/<id>/ecg` | Firmware (`firmware/`) | Edge (`edge/`) | Every 250 ms (90 samples @ 360 Hz) | Raw ECG replay batches |
| `qalb/patient/<id>/ecg/clean` | Edge (`edge/`) | Backend (`backend/`) | Every 250 ms (~30 samples @ 120 Hz) | Filtered, downsampled ECG for UI & storage |
| `qalb/patient/<id>/ml/results` | Edge (`edge/`) | Backend (`backend/`) | Every 2.0 s (once >= 4 s buffered) | Beat classifications, HR, rhythm, quality, alerts |
| `qalb/device/<id>/status` *(planned)* | Firmware | Backend | On connect / LWT | Device heartbeat & offline detection (not yet implemented) |

**Example raw ECG message (`qalb/patient/P-0042/ecg`):**
```json
{
  "patient_id": "P-0042",
  "device_id": "ESP32-01",
  "ts": 1730000000123,
  "fs": 360,
  "seq": 42,
  "samples": [-0.165, -0.175, -0.180]
}
```

> **Device Pairing Authority:** The backend ignores `patient_id` inside MQTT payloads. It maps `device_id` to a patient strictly via `devices.patient_id` in PostgreSQL.

### 5.2 REST APIs

#### Backend API (`http://localhost:4000`)
All `/api/*` routes except `/api/auth/login` and `/api/auth/register` require `Authorization: Bearer <token>` (HS256 JWT, 12-hour expiry). Role (`clinician` or `patient`) and `patientId` are extracted strictly from the token; patients requesting another patient's resources receive `404`.

| Endpoint | Auth / Role | Purpose |
|---|---|---|
| `GET /health` | Public | Verifies PostgreSQL connectivity (`200` / `503`) and returns disclaimer |
| `POST /api/auth/register` | Public | Registers a new `patient` account (scrypt password hash) |
| `POST /api/auth/login` | Public | Authenticates user and returns signed JWT |
| `GET /api/auth/me` | Authenticated | Returns current user profile from token |
| `GET /api/patients` | Authenticated | Lists patients (all for clinician; own record for patient) |
| `GET /api/patients/:id` | Scoped | Returns patient details, status, heart rate, and last alert |
| `GET /api/patients/:id/ecg/latest` | Scoped | Fetches latest cleaned `ecg_batches` for chart hydration (`?limit=20`) |
| `GET /api/patients/:id/ecg/history` | Scoped | Queries historical ECG batches (`?from=&to=&limit=`) |
| `GET /api/alerts` | Scoped | Lists alerts ordered by newest first |
| `PATCH /api/alerts/:id/acknowledge` | Scoped | Marks an alert acknowledged and broadcasts `alert:acknowledged` |
| `GET /api/devices` | Scoped | Lists devices with computed `connected` state (`<= 15 s` since `last_seen_at`) |
| `PUT /api/devices/:id/pairing` | Clinician only | Pairs/unpairs a device (`{ "patientId": "P-0042" \| null }`) |
| `GET /api/analyses` & `GET /api/analyses/:id` | Scoped | Lists or retrieves saved ECG upload analyses (`?patientId=` supported) |
| `POST /api/analyses` | Authenticated | Saves an uploaded ECG analysis owned by the caller |
| `DELETE /api/analyses` & `DELETE /api/analyses/:id` | Owner only | Deletes one or all analyses owned by the caller |
| `GET /api/broker` | Authenticated | Reports MQTT broker connection status, transport, connected device count, and message count |

#### ML Service API (`http://localhost:8000`)
| Endpoint | Caller | Purpose |
|---|---|---|
| `GET /health` | Ops / Frontend check | Confirms model loaded (`boosting_cnn_ensemble` or `gradient_boosting`) |
| `POST /analyze` | Next.js `/api/analyze` | Multipart upload analysis (`file`, optional `header`, `fs`); max 25 MB |
| `POST /analyze-samples` | Edge (`edge/ml_client.py`) | Low-overhead JSON window inference (`{ "fs": 360, "samples": [...] }`) |
| `GET /live/records` | Next.js `/api/live/records` | Lists the 6 allowed DS2 demo records (`100`, `123`, `105`, `200`, `221`, `233`) |
| `GET /live/{record}` | Next.js `/api/live/[record]` | SSE replay stream (`?speed=1\|2\|5&offset=0`) |

### 5.3 Socket.IO v4 Gateway (`backend/src/realtime/socket.js`)

- **Authentication:** Every client must pass `{ auth: { token } }` in the handshake.
- **Auto-joined Rooms:** Clinicians automatically join `clinician:all`; patients automatically join `patient:<patientId>`.
- **Client → Server Events:** `subscribe` and `unsubscribe` (validated against the user's role so patients can only subscribe to their own room).
- **Server → Client Events:**
  - `samples` → `patient:<id>` — Cleaned 120 Hz waveform chunk (`values[]`, `fs`, `seq`, `ts`, `t0`, `streamId`).
  - `beats` → `patient:<id>` — Newly classified beats (`t`, `recordT`, `cls`, `confidence`).
  - `status` → `patient:<id>` & `clinician:all` — Streaming state, `heartRate`, `rhythm`, `quality`, `nBeats`, `warnings`.
  - `device` → `patient:<id>` & `clinician:all` (or `clinician:all` only for unpaired devices) — Live device telemetry and pairing updates.
  - `alert` → `patient:<id>` & `clinician:all` — Newly persisted rhythm/ML alert.
  - `alert:acknowledged` → `patient:<id>` & `clinician:all` — Alert acknowledgement update.

---

## 6. Data Processing

### 6.1 Buffering & Signal Preprocessing (`edge/` + `ml/qalb_ml/preprocess.py`)
To avoid filter discrepancies between edge and ML, `edge/` directly reuses `qalb_ml.preprocess`:
1. **Rolling Buffer (`edge/processor.py`):** Maintains a per-patient `deque` holding up to 10 seconds (`3,600` samples @ 360 Hz) and tracks sequence gaps.
2. **Priming:** Waits until `>= 270` samples are buffered before emitting cleaned 120 Hz batches, and until `>= 1,440` samples (4 s) before invoking ML inference.
3. **Cleaning (`clean_signal`):**
   - Polyphase resampling to `360 Hz` (if input rate differs; valid range `50–5000 Hz`).
   - Two-stage median filter for baseline wander removal.
   - `0.5–40 Hz` zero-phase Butterworth band-pass filter.
4. **Visualization Downsampling:** Polyphase downsampling from `360 Hz` to `120 Hz` for `ecg/clean` wire efficiency, while keeping the full `360 Hz` window for ML inference.

### 6.2 Beat Classification & ML Inference (`ml/qalb_ml/`)
- **R-Peak Detection & Windowing:** Energy-envelope R-peak detector locates beats (98–100% recall within 20 ms on tested MIT-BIH records). Each beat is sliced to 234 samples (`90` before and `144` after the R-peak, ~0.65 s) and z-score normalized.
- **Target Classes (AAMI standard):** `N` (Normal), `S` (Supraventricular ectopic), `V` (Ventricular ectopic), `F` (Fusion), `Q` (Unknown/unclassifiable).
- **Model Architecture (v2.0):**
  - **Gradient Boosting (`qalb_beat_classifier.joblib`, 1.15 MB):** Trained on **255 v2 features** (RR-interval context, level-5 `db4` wavelet bands/entropy, morphological shape ratios & statistics, and subsampled raw waveform) with rare-class oversampling to 50% of `N`.
  - **Optional 1D CNN (`qalb_beat_cnn.pt`, 0.13 MB):** 3-block 1D CNN (~30k parameters) over the 234-sample beat concatenated with 26 RR features.
  - **Ensemble:** 50/50 average of Gradient Boosting and CNN class probabilities. If `torch` is not installed, `ml/` automatically falls back to `gradient_boosting` with the exact same output schema (~31–35 ms per 10 s window on CPU).
- **Signal Quality (`qalb_ml/quality.py`):** Scores `0.0–1.0` from flatline fraction, noise ratio, beat agreement, and rate plausibility. Uploads below `0.35` are rejected as too noisy; live windows below `0.35` attach a warning.
- **Measured Performance (Held-Out MIT-BIH DS2, 22 unseen patients):**
  - Overall macro-F1 (N, S, V, F): `0.555` (accuracy `92.4%`).
  - **Ventricular (`V`):** `96.8%` sensitivity, `89%` precision (strong basis for ventricular alerts).
  - **Normal (`N`):** `95.6%` sensitivity, `96%` precision.
  - **Supraventricular (`S`):** `25.6%` sensitivity, `41%` precision (cross-patient S beats remain challenging).
  - **Fusion (`F`):** `3.9%` sensitivity (essentially unrecognized due to rarity in training data).

### 6.3 Arrhythmia Detection & Alert Mapping (`qalb_ml/alerts.py`)
Beat labels and RR intervals are converted into rhythm-level alerts:

| Alert Type | Trigger Rule | ML Severity | Backend DB Severity |
|---|---|---|---|
| `ventricular_run` | 3 or more consecutive `V` beats | `high` | `critical` |
| `ventricular_couplet` | Exactly 2 consecutive `V` beats | `medium` | `warning` |
| `frequent_ventricular_beats` | `>= 3` `V` beats and `>= 10%` of window | `medium` | `warning` |
| `irregular_rhythm` | RR CV `> 0.15` and `> 25%` successive RR jumps `> 20%` (min 8 beats) | `medium` | `warning` |
| `fast_rate` / `slow_rate` | Mean HR `> 100` bpm or `< 50` bpm | `low` | `normal` |

To prevent alert storms across overlapping 2-second inference windows, `edge/processor.py` applies a `0.15 s` beat refractory window and a `10 s` per-alert-type cooldown before publishing to `ml/results`.

---

## 7. Database

QALB uses **PostgreSQL** via the `pg` driver with plain, idempotent SQL migrations in `backend/src/db/migrations/` (`001`–`009`).

```mermaid
erDiagram
    users ||--o| patients : "linked_to (patient_id)"
    users ||--o{ analyses : "owns (owner_id)"
    patients ||--o{ devices : "paired_with (patient_id)"
    patients ||--o{ ecg_batches : "has"
    patients ||--o{ alerts : "has"
    patients ||--o{ analyses : "subject_of (optional)"

    users {
        text id PK
        text email UK
        text name
        text role "clinician | patient"
        text password_hash "scrypt"
        text patient_id FK
        boolean demo
    }
    patients {
        text id PK "e.g. P-0042"
        text display_name
        text assigned_record
        text status "normal | warning | critical"
        int heart_rate
        timestamptz last_alert_at
        text last_alert_label
    }
    devices {
        text id PK "e.g. ESP32-01"
        text patient_id FK "NULL = unpaired"
        text firmware
        int sample_rate
        text mqtt_topic
        boolean connected
        int signal_dbm
        timestamptz paired_at
        timestamptz last_seen_at
    }
    ecg_batches {
        bigserial id PK
        text patient_id FK
        text device_id
        bigint ts
        int fs
        int seq
        text boot_id
        double stream_t0
        text stream_id
        jsonb samples "120 Hz array"
    }
    alerts {
        text id PK
        text patient_id FK
        text device_id
        text alert_type
        text severity "normal | warning | critical"
        double confidence
        text title
        text detail
        text source "mqtt-edge | upload"
        boolean acknowledged
    }
    analyses {
        text id PK
        text owner_id FK
        text patient_id FK
        text file_name
        jsonb result_json "Schema v1.0"
        jsonb signal_json
    }
```

### Key Schema Design Choices
- **Batch `JSONB` Storage (`ecg_batches`):** Instead of storing one SQL row per ECG sample, each 250 ms cleaned chunk (~30 samples at 120 Hz) is stored as a single row with a `JSONB` array.
- **Reboot-Safe Deduplication:** `ecg_batches` enforces a unique constraint on `(patient_id, device_id, boot_id, seq, ts)`, allowing an ESP32 to reboot and restart `seq` at `0` without colliding with prior sessions.
- **Database-Driven Pairing:** `devices.patient_id IS NULL` represents an unpaired device discovered over MQTT.
- **Analysis Ownership:** Every saved upload in `analyses` has an `owner_id` referencing `users(id)` so users can manage and clear only their own history.

---

## 8. Project Structure

```text
qalb/
├── firmware/           # PlatformIO esp32dev + Wokwi simulation (src/main.cpp, include/ecg_sample.h, diagram.json)
├── edge/               # Python MQTT edge worker (main.py, processor.py, ml_client.py, tests/)
├── ml/                 # FastAPI ML service (api.py, live.py), training scripts, saved models/, qalb_ml/ library
├── backend/            # Node.js Express + PostgreSQL + MQTT + Socket.IO server
│   ├── src/auth/       # scrypt password hashing, HS256 JWT tokens, role/room middleware
│   ├── src/db/         # pg pool, SQL migrations (001–009), seed script
│   ├── src/mqtt/       # Subscriber & ingestion handlers for ecg/clean and ml/results
│   ├── src/realtime/   # Socket.IO v4 gateway and room broadcasting
│   └── src/routes/     # REST endpoints (auth, patients, alerts, devices, analyses, broker)
├── frontend/           # Next.js 16 App Router portal
│   ├── src/app/        # Pages (/dashboard, /analyze, /history, /patients, /alerts, /devices, /settings) & API proxies
│   ├── src/components/ # UI components, live ECG canvas, results views, 3D HeroHeart
│   └── src/lib/        # Swappable client layers (auth/, data/, live/, analysis/, hooks/)
├── platform/           # Local Eclipse Mosquitto Docker Compose config (mosquitto.conf)
├── docs/               # Project documentation, architecture assessment, and backend plan
└── data/               # Placeholder for locally downloaded PhysioNet datasets (data/raw/ is git-ignored)
```

---

## 9. Execution Flow

### Running Services & Ports

When the full system is running locally, each service operates independently and communicates over HTTP, TCP/MQTT, or WebSockets:

| Order | Service | Directory | Port / Endpoint | Startup Command |
|---|---|---|---|---|
| 1 | **PostgreSQL** | System / Docker | `5432` | Local Postgres service (`qalb` database) |
| 2 | **MQTT Broker** | HiveMQ or `platform/` | `1883` (`9001` WS) | Uses `broker.hivemq.com:1883` by default, or `cd platform && docker compose up -d` |
| 3 | **ML Service** | `ml/` | `http://localhost:8000` | `uvicorn api:app --host 0.0.0.0 --port 8000` |
| 4 | **Backend** | `backend/` | `http://localhost:4000` | `npm run migrate && npm run seed && npm start` (requires `JWT_SECRET` in `.env`) |
| 5 | **Frontend** | `frontend/` | `http://localhost:3000` | `npm run dev` |
| 6 | **Edge Processor** *(optional for replay/upload)* | `edge/` | Connects to MQTT + `:8000` | `python main.py` |
| 7 | **ESP32 Firmware** *(optional for replay/upload)* | `firmware/` | Connects to MQTT | `pio run -d firmware` + Wokwi simulation (`diagram.json`) |

### Runtime Modes & Graceful Degradation
- **Authentication & Demo Data:** Accounts live exclusively in PostgreSQL. Running `npm run seed` in `backend/` creates 6 demo patients (`P-0042`, `P-0017`, `P-0023`, `P-0031`, `P-0058`, `P-0064`), 6 paired devices (`ESP32-01`..`ESP32-06`), and two demo accounts (`clinician@demo.qalb` and `patient@demo.qalb`). Self-registered users always start as `patient` accounts with empty state.
- **Live Feed Fallback Chain (`NEXT_PUBLIC_LIVE_FEED`):**
  - `auto` *(default)*: Connects to the backend Socket.IO live device feed (`socket`); if unavailable, falls back to the ML service's SSE replay (`replay`); if that is also down, falls back to an in-browser synthetic waveform (`mock`).
  - `socket`, `replay`, or `mock`: Pins the dashboard to a single feed source without silent fallback.
- **Upload Analyzer Availability:** If the ML service (`:8000`) is offline, `/analyze` displays an unavailable notice and offers a clearly labeled offline sample result (not saved to history).

---

## Summary: Implemented vs. Planned / Incomplete

| Area | Implemented Today | Planned / Incomplete |
|---|---|---|
| **Firmware (`firmware/`)** | Wokwi ESP32 replaying 10 s of MIT-BIH 233 @ 360 Hz to MQTT | Device LWT/heartbeat on `qalb/device/<id>/status`; physical wearable hardware |
| **Broker & Infra (`platform/`)** | Local Mosquitto 2 dev config (`allow_anonymous true`) | Mosquitto password auth, topic ACLs, TLS (`8883`), unified Docker Compose for all services |
| **Edge (`edge/`)** | 360 Hz buffering, `qalb_ml` cleaning, 120 Hz downsampling, live ML forwarding & dedup | Packaged `qalb_ml` dependency for containerized deployment (currently imports sibling `ml/`) |
| **ML (`ml/`)** | v2.0 GBDT + optional PyTorch 1D CNN ensemble, FastAPI `/analyze` & `/analyze-samples`, SSE replay | Higher cross-patient sensitivity for `S` and `F` beats |
| **Backend (`backend/`)** | Express REST, PostgreSQL migrations + seed, scrypt/JWT auth, DB device pairing, MQTT ingestion, Socket.IO rooms | Live PostgreSQL + MQTT end-to-end automated smoke test (current tests mock DB/MQTT) |
| **Frontend (`frontend/`)** | Role-based Next.js 16 portal, live monitor (`auto` fallback), ECG upload/history, device pairing UI, 3D heart | Automated browser E2E tests (e.g., Playwright) |
