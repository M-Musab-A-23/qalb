# QALB (قلب) — Implementation Assessment & Architecture Blueprint

> **Safety Notice:** QALB is a research and monitoring prototype. It is not a medical device and must not be used for diagnosis or treatment decisions. Preserve this disclaimer across all UI views, API responses, and documentation.

---

## 1. Current Implementation Status

Based on direct inspection of the repository, **`ml/`**, **`frontend/`**, **`firmware/`**, **`edge/`**, and **`platform/`** (broker configuration only) contain implemented code. The remaining top-level directories (`backend/`, `data/`, and `docs/` aside from this assessment) contain `README.md` placeholders only.

| Component | Path | Status | Details |
|---|---|---|---|
| **ML Pipeline & Service** | `ml/` | **Implemented** | PhysioNet MIT-BIH/BIDMC downloader (`download_data.py`), preprocessing (`qalb_ml/preprocess.py`, `filters.py`, `quality.py`), v1 (174) & v2 (255) feature extractors, Gradient Boosting + optional 1D CNN ensemble (`models/qalb_beat_classifier.joblib`, `models/qalb_beat_cnn.pt`), rhythm alert rules (`qalb_ml/alerts.py`), FastAPI service (`api.py`: `GET /health`, `POST /analyze`), SSE live replay stand-in (`live.py`: `GET /live/records`, `GET /live/{record}`), and 19 pytest modules (`ml/tests/`). |
| **Web Portal** | `frontend/` | **Implemented (with local/mock stand-ins)** | Next.js `16.4.6` (App Router, React `19.3.0`, TypeScript strict, Tailwind CSS `4.3.3`), Vitest `5.1.0`, Three.js 3D hero heart, role-based UI (`clinician` vs `patient`), `/dashboard` live monitor, `/analyze` ECG upload, `/history`, `/patients`, `/alerts`, `/devices`, `/settings`, `/design`. Uses `localStorage`/`sessionStorage` for auth & history and mock data for patients/devices/alerts, behind swappable interfaces. Proxies `/api/analyze` and `/api/live/*` to `ML_API_URL`. |
| **MQTT Broker Config** | `platform/` | **Config Only** | `docker-compose.yml` for `eclipse-mosquitto:2` (`1883` MQTT, `9001` WebSockets) and commented-out ThingsBoard fallback (`thingsboard/tb-postgres`). `mosquitto/mosquitto.conf` is an unauthenticated dev config (`allow_anonymous true`). No `docker-compose.yml` services exist yet for PostgreSQL, Node.js backend, edge worker, or ML service. |
| **Backend (Node.js)** | `backend/` | **Stage 1 Implemented** | Express.js (ES modules) + `pg` foundation (`GET /health`, SQL schema & migration runner in `src/db/`, `tests/health.test.js`). See [`BACKEND_IMPLEMENTATION_PLAN.md`](./BACKEND_IMPLEMENTATION_PLAN.md) for Stages 2–5 (MQTT, REST APIs, Socket.IO, E2E tests). |
| **Edge / Fog Layer** | `edge/` | **Implemented (Signal Cleaning & Downsampling)** | Python `paho-mqtt` v2 service (`processor.py`, `main.py`, `requirements.txt`, `pytest.ini`, `tests/test_edge.py`). Subscribes to `qalb/patient/+/ecg` on `broker.hivemq.com:1883`, validates JSON batches, maintains a 10 s (3,600-sample) 360 Hz `PatientBuffer` (priming at 270 samples) for future ML inference, reuses `qalb_ml.preprocess` (`clean_signal`, `resample`) to downsample to `120 Hz`, and publishes to `qalb/patient/<id>/ecg/clean`. Verified with 15 passing `pytest` unit tests. ML inference forwarding (`ml/results`) is not yet wired. |
| **Firmware (Wokwi ESP32)** | `firmware/` | **Implemented** | PlatformIO `esp32dev` (Arduino) project (`platformio.ini`, `src/main.cpp`, `include/ecg_sample.h`, `diagram.json`, `wokwi.toml`). Replays 10 s (3,600 samples @ `360 Hz`) of MIT-BIH record `233` from `PROGMEM` in `90`-sample JSON batches every `250 ms`. Verified PlatformIO build, Wokwi simulation, and live MQTT publishing to `broker.hivemq.com:1883` on `qalb/patient/P-0042/ecg`. |
| **Datasets** | `data/` | **Placeholder** | `README.md` only (`data/raw/` is git-ignored). |
| **Documentation** | `docs/` | **Placeholder** | `README.md` only (no `architecture/`, `report/`, `weekly/`, or `QALB_Project_Plan.docx` committed). |

---

## 2. Existing Architecture

### 2.1 Frontend ↔ ML Communication

The browser **never** calls the FastAPI ML service (`ML_API_URL`, default `http://localhost:8000`) directly, avoiding CORS complexity:

1. **Batch ECG Upload (`POST /api/analyze`)**:
   - `frontend/src/app/api/analyze/route.ts` calls `forwardToMlService()` in `frontend/src/lib/analysis/proxy.ts`.
   - Enforces a 26 MB request limit (`MAX_REQUEST_BYTES`, leaving headroom for multipart headers around the ML service's 25 MB `MAX_UPLOAD_BYTES`) and a 120 s timeout (`REQUEST_TIMEOUT_MS`).
   - Forwards multipart `file`, optional `header` (`.hea` for WFDB), and `fs` to `${ML_API_URL}/analyze`.
   - Returns **Result Schema v1.0** (`ml/qalb_ml/schema.py`), parsed on the client by `frontend/src/lib/analysis/parse.ts`:
     - `schema_version`: `"1.0"`
     - `model`: `{ name: "boosting_cnn_ensemble" | "gradient_boosting", version: "2.0" }`
     - `sampling_rate_in`, `sampling_rate_model` (`360.0`), `duration_s`
     - `beats[]`: `{ sample, time_s, class: "N"|"S"|"V"|"F"|"Q", confidence }`
     - `rhythm`: `{ n_beats, class_counts, mean_hr_bpm, rr_mean_s, rr_cv, rr_jump_fraction, rhythm }`
     - `alerts[]`: `{ type, severity: "low"|"medium"|"high", confidence, start_sample, end_sample, message }`
     - `quality`: `{ score, flatline_fraction, noise_ratio, beat_agreement, rate_plausibility }`
     - `warnings[]`, `disclaimer`, and `input` metadata.

2. **Live Monitor (`GET /api/live/[record]` & `GET /api/live/records`)**:
   - `frontend/src/app/api/live/[record]/route.ts` proxies Server-Sent Events (SSE) from `${ML_API_URL}/live/{record}`.
   - `ml/live.py` (`ReplaySession`) replays 6 curated DS2 test records (`100`, `123`, `105`, `200`, `221`, `233`) at `speed` `1 | 2 | 5`.
   - Every `250 ms` (`TICK_S = 0.25`), emits a `samples` event downsampled from `360 Hz` to `120 Hz` (`WIRE_FS = 120`).
   - Every `2.0 s` (`ANALYSIS_S = 2.0`), runs `predict_window` on the latest `10 s` (or `11 s` at 5x) and emits `beats`, `alert` (episode-deduplicated with `ALERT_GAP_S = 1.0`), and `status` events.
   - `frontend/src/lib/live/replay-feed.ts` consumes SSE with exponential backoff, 8 s stall detection, and resume via `offset`.

### 2.2 Frontend Swappable Seams

Pages and hooks (`useLiveMonitor`, `useRoster`) are already decoupled from mock/local implementations:
- **Auth (`frontend/src/lib/auth/index.ts`)**: `getAuth()` returns `AuthService` (`register`, `login`, `loginDemo`, `logout`, `currentUser`, `subscribe`). Currently backed by `local.ts` (browser `localStorage`/`sessionStorage` + WebCrypto PBKDF2) and `demo.ts`.
- **Data & History (`frontend/src/lib/data/index.ts`)**: Exposes role-scoped getters (`getPatientsFor`, `getDevicesFor`, `getAlertsFor`), session live-alert store (`live-alerts.ts`), and async `AnalysisStore` (`listAnalyses`, `getAnalysis`, `saveAnalysis`, `deleteAnalysis`, `clearAnalyses`).
- **Live Feed (`frontend/src/lib/live/index.ts`)**: `createLiveFeed()` returns a `LiveFeed` (`replay`, `mock`, or `auto` fallback).

### 2.3 ML Pipeline Details

- **Strict DS1/DS2 Split**: `DS1` (22 records) is used for training and 4-fold patient-grouped CV; `DS2` (22 records) is held-out test data. `live.py` asserts all demo records belong to `DS2` and exclude `PACED_RECORDS`.
- **Optional PyTorch**: `torch` is in `ml/requirements-torch.txt` (not `requirements.txt`). `qalb_ml/inference.py` lazily loads `qalb_beat_cnn.pt` and falls back to `gradient_boosting` if `torch` or the weights file is absent.
- **Signal Requirements**: `ml/inputs.py` enforces `50–5000 Hz`, `5 s–60 min` duration, and `quality >= 0.35`.

---

## 3. Missing Components & Integration Gaps

### 3.1 Missing Components
1. **Wokwi + PlatformIO Firmware (`firmware/`) — Completed**: Implemented `esp32dev` Arduino firmware, verified PlatformIO build, ran Wokwi simulation, and confirmed `90`-sample JSON batch publishing every `250 ms` to HiveMQ (`broker.hivemq.com:1883`) on `qalb/patient/P-0042/ecg`.
2. **Edge Layer (`edge/`) — Signal Cleaning & Downsampling Completed**: Implemented Python MQTT subscriber (`main.py`, `processor.py`) reading raw ECG from `qalb/patient/+/ecg`, validating payloads, buffering 360 Hz samples, reusing `qalb_ml.preprocess` (`clean_signal`, `resample`), and publishing `120 Hz` cleaned waveforms to `qalb/patient/<id>/ecg/clean`. Forwarding buffered 360 Hz windows to `ml/` and publishing `qalb/patient/<id>/ml/results` remains pending.
3. **Node.js Backend (`backend/`)**: No Express/Fastify server, `mqtt.js` subscriber, PostgreSQL persistence, JWT/session auth, REST endpoints, or Socket.IO v4 real-time gateway.
4. **Database & Orchestration**: No PostgreSQL instance or schema in `platform/docker-compose.yml`, and no unified compose/startup for `backend`, `edge`, and `ml`.
5. **Mosquitto Security**: `platform/mosquitto/mosquitto.conf` allows anonymous plaintext connections (`allow_anonymous true`, no TLS, no ACLs).

### 3.2 Duplicated Functionality & Architectural Conflicts
1. **Stand-in vs. Real Pipeline (`ml/live.py` vs. `firmware/` + `edge/` + `backend/`)**:
   - Currently, `ml/live.py` acts as a monolithic stand-in for device + MQTT + edge + backend. Once the real pipeline is built, `ml/live.py` should remain only as a fallback/demo mode (e.g., `NEXT_PUBLIC_LIVE_FEED=replay`), while live hardware/Wokwi streams flow through `Mosquitto → Edge → Backend → Socket.IO`.
2. **Preprocessing Duplication Risk (`edge/` vs. `ml/qalb_ml/preprocess.py`)**:
   - `ml/qalb_ml/preprocess.py` (`clean_signal`, `resample`, `detect_r_peaks`) and `ml/qalb_ml/filters.py` (`bandpass`, `remove_baseline`) are already explicitly designed to accept plain 1-D NumPy arrays so the edge layer can reuse them.
   - **Conflict to avoid**: Re-implementing different filter coefficients in `edge/` or sending `120 Hz` downsampled data to ML inference (which expects raw or `360 Hz` data and performs its own `0.5–40 Hz` + median baseline cleaning). **Resolution**: `edge/` should import `qalb_ml.filters` / `qalb_ml.preprocess` directly (or share the exact filter parameters), publish `120 Hz` cleaned samples on `ecg/clean` for **visualization**, and forward/buffer `360 Hz` (or raw `fs`) windows for **ML inference**.
3. **Mock Device/Patient Roster vs. Real DB (`frontend/src/lib/live/config.ts` & `frontend/src/lib/mock/`)**:
   - `frontend/src/lib/live/config.ts` hardcodes `P-0042 ↔ ESP32-01 ↔ record 233`. A real backend must own device-to-patient pairing and device telemetry (`connected`, `signal`, `lastMessageSeconds`, `sampleRate`).
4. **Schema Alignment (`ml/live.py` vs. `frontend/src/lib/live/types.ts`)**:
   - `ml/live.py` sends snake_case (`record_t`, `alert_type`, `end_t`, `hr_bpm`, `n_beats`), which `frontend/src/lib/live/parse.ts` maps to camelCase (`recordT`, `alertType`, `endT`, `heartRate`, `nBeats`). Any new Socket.IO events from `backend/` must either match this contract or be adapted inside a new `LiveFeed` implementation in `frontend/src/lib/live/`.
5. **ESP32 MQTT Packet Size Limit**:
   - `PubSubClient` defaults to `MQTT_MAX_PACKET_SIZE = 128` (or `256`) bytes. Publishing `360 Hz` ECG batches (e.g., `0.25 s` = 90 floats ≈ 650–800 bytes of JSON) will **silently fail** unless the buffer size is raised (`setBufferSize(2048)` / `#define MQTT_MAX_PACKET_SIZE 2048`) or an async/ESP-IDF client is used.

---

## 4. Recommended Architecture

### 4.1 End-to-End Data Flow

```text
[Wokwi ESP32 (PlatformIO)]
   │  MQTT (JSON batches @ 360 Hz, every 250 ms = 90 samples)
   │  Topic: qalb/patient/<patient_id>/ecg
   ▼
[Eclipse Mosquitto 2.x] (1883/8883 MQTT, 9001 WebSockets)
   ├──► [Edge Layer (Python + paho-mqtt + qalb_ml)]
   │       • Cleans 360 Hz signal (median baseline + 0.5–40 Hz bandpass)
   │       • Downsamples to 120 Hz for UI wire efficiency
   │       • Publishes: qalb/patient/<patient_id>/ecg/clean
   │       • Rolling 10 s buffer (every 2 s) → POST http://ml:8000/analyze-window (or JSON endpoint)
   │       • Publishes ML results/alerts: qalb/patient/<patient_id>/ml/results
   │
   └──► [Node.js Backend (Express + mqtt.js + Socket.IO v4 + PostgreSQL)]
           • Subscribes to: qalb/patient/+/ecg/clean, qalb/patient/+/ml/results, qalb/device/+/status
           • Persists vitals summary, beats/alerts, device heartbeats, and analysis history to PostgreSQL
           • Serves REST API (auth, patients, devices, alerts, analyses)
           • Broadcasts real-time rooms (`patient:<id>`) via Socket.IO v4 to Next.js
           ▼
[Next.js 16 Frontend]
   • AuthService → Backend REST (/api/auth/*)
   • Data / History → Backend REST (/api/patients, /api/devices, /api/alerts, /api/analyses)
   • LiveFeed → Socket.IO v4 client (with fallback to ML SSE replay / mock)
```

### 4.2 Firmware (Wokwi + PlatformIO) Requirements
- **Build System**: PlatformIO (`platformio.ini` targeting `esp32dev` / `board-esp32-devkit-v1`, framework `arduino` or `espidf`).
- **Wokwi Integration**:
  - `diagram.json` with `board-esp32-devkit-v1` (plus optional status LED / OLED).
  - `wokwi.toml` pointing to `.pio/build/esp32dev/firmware.bin` and `.elf`, plus `[net] gateway = "ws://localhost:9011"` for local broker access via **Wokwi Private IoT Gateway (`wokwigw`)** and hostname `host.wokwi.internal` (requires Wokwi Club/Pro for private gateway; otherwise public test broker or serial-bridge fallback).
- **Libraries**: `WiFi.h`, `PubSubClient` (with `client.setBufferSize(2048)` or `#define MQTT_MAX_PACKET_SIZE 2048`) or `AsyncMqttClient` / `PsychicMqttClient`, and `ArduinoJson` v7.
- **Payload Contract (`qalb/patient/<id>/ecg`)**:
  ```json
  { "patient_id": "100", "device_id": "ESP32-01", "ts": 1730000000123, "fs": 360, "seq": 42, "samples": [0.12, 0.15, ...] }
  ```
  - Replay pre-packaged MIT-BIH DS2 arrays (stored as `PROGMEM` / `const float[]` or LittleFS CSV chunks) paced at `250 ms` intervals (90 samples/packet at `360 Hz`) to avoid blocking the Wi-Fi/MQTT loop.
  - Also publish LWT (Last Will and Testament) and periodic heartbeat on `qalb/device/<device_id>/status`.
- **Current Implementation & Verification (`firmware/`)**:
  - **Build Verification**: `pio run -d firmware` succeeded (`[SUCCESS]`, `esp32dev`, RAM `14.5%` / 47,436 B, Flash `70.5%` / 924,090 B).
  - **Simulation & Broker Verification**: Wokwi Community simulation (`Wokwi-GUEST` Wi-Fi, ESP32 DevKit v1 + GPIO 2 status LED) ran successfully and published live ECG batches to the HiveMQ public MQTT broker (`broker.hivemq.com:1883`).
  - **Active MQTT Topic & Message Structure**:
    - Topic: `qalb/patient/P-0042/ecg`
    - Payload (`90` samples every `250 ms` = `360 Hz`, replaying 3,600 samples / 10 s of MIT-BIH record `233`):
      ```json
      { "patient_id": "P-0042", "device_id": "ESP32-01", "ts": 1730000000123, "fs": 360, "seq": 0, "samples": [-0.165, -0.175, ...] }
      ```

### 4.3 Edge-Processing (`edge/`) Requirements
- **Runtime**: Python 3.11+ with `paho-mqtt`, `numpy`, `scipy`, `httpx`, reusing `qalb_ml.filters` and `qalb_ml.preprocess` (either via local editable install or shared package).
- **Responsibilities**:
  1. Subscribe to `qalb/patient/+/ecg` (QoS 0 or 1).
  2. Maintain a per-patient sliding ring buffer (e.g., 10–12 s at `360 Hz`).
  3. Apply `clean_signal()` (two-stage median baseline removal + `0.5–40 Hz` Butterworth bandpass) and `resample_poly` downsampling (`360 Hz → 120 Hz`) for wire efficiency.
  4. Publish cleaned `120 Hz` chunks to `qalb/patient/<id>/ecg/clean`.
  5. Every `2.0 s` (once ≥ 4 s buffered), invoke ML inference (either HTTP call to `ml/` or direct `predict_window` if co-located) and publish beat classifications, rhythm summary, quality score, and alerts to `qalb/patient/<id>/ml/results`.
- **ML Service Note**: Currently `ml/api.py` only exposes `POST /analyze` for **file uploads** (`UploadFile`). Adding a lightweight JSON endpoint (e.g., `POST /analyze-samples` accepting `{ "fs": 360, "samples": [...] }`) will let `edge/` call `ml/` cleanly without multipart file serialization overhead.
- **Current Implementation & Verification (`edge/`)**:
  - **Implemented Modules**: `edge/processor.py` (`parse_ecg_message`, `PatientBuffer`, `EdgeProcessor`), `edge/main.py` (`paho-mqtt` v2 client with reconnect backoff and error handling), `edge/requirements.txt`, `edge/pytest.ini`, and `edge/tests/test_edge.py`.
  - **ML Reuse**: Imports `FS` (`360`) from `qalb_ml.config` and `clean_signal`, `resample` from `qalb_ml.preprocess` via the sibling `ml/` directory (no changes to `ml/`).
  - **Buffering & Downsampling**: Maintains a 10 s (`3,600` samples @ `360 Hz`) rolling `deque` per patient, primes until `MIN_FILTER_SAMPLES = 270` (avoiding `medfilt` 600 ms edge zero-padding), retains raw 360 Hz samples via `get_inference_window()` for future ML inference, and publishes `120 Hz` cleaned batches to `qalb/patient/<patient_id>/ecg/clean`.
  - **Verification**: `edge/.venv/bin/pytest -v` passed all **15** unit tests covering JSON/schema validation, rolling buffer & sequence-gap tracking, priming, `360 -> 120 Hz` downsampling, baseline removal, and resampling from non-360 Hz input rates.

### 4.4 Mosquitto (`platform/`) Requirements
- **Current**: `listener 1883`, `listener 9001 (websockets)`, `allow_anonymous true`.
- **Hardening (Mosquitto 2.0+)**:
  - Mosquitto 2.0+ defaults to `allow_anonymous false` and localhost-only binding unless listeners are configured.
  - Add `per_listener_settings true` if mixing listener auth rules, generate credentials via `mosquitto_passwd -c /mosquitto/config/passwd qalb_device` (plus separate accounts for `qalb_edge` and `qalb_backend`), and enforce topic ACLs (`acl_file`) so devices can only publish to their own `qalb/patient/<id>/ecg` and `qalb/device/<id>/status`.
  - Add TLS (`listener 8883`, `cafile`, `certfile`, `keyfile`) when moving beyond local Docker development.

### 4.5 Node.js Backend, PostgreSQL & Socket.IO Architecture (`backend/`)
- **Stack**: Node.js 22 LTS + TypeScript + Express (or Fastify) + `socket.io` (v4) + `mqtt` (`mqtt.js`) + `pg` (with Prisma or Drizzle ORM).
- **PostgreSQL Schema (Core Tables)**:
  - `users`: `id (uuid)`, `name`, `email (unique)`, `password_hash`, `role ('clinician'|'patient')`, `patient_id (FK nullable)`, `created_at`.
  - `patients`: `id (text PK, e.g. 'P-0042')`, `display_name`, `assigned_record`, `status`, `created_at`.
  - `devices`: `id (text PK, e.g. 'ESP32-01')`, `patient_id (FK)`, `firmware_version`, `sample_rate`, `mqtt_topic`, `connected`, `signal_dbm`, `last_seen_at`.
  - `analyses`: `id (uuid)`, `user_id (FK)`, `patient_id (FK nullable)`, `file_name`, `result_json (jsonb)`, `signal_json (jsonb nullable)`, `created_at`.
  - `alerts`: `id (uuid)`, `patient_id (FK)`, `device_id (FK)`, `alert_type`, `severity`, `confidence`, `message`, `source ('mqtt-edge'|'upload')`, `acknowledged`, `acknowledged_by`, `created_at`.
  - `telemetry_windows` (optional time-series summary): `id`, `patient_id`, `device_id`, `ts`, `hr_bpm`, `rhythm`, `quality_score`, `class_counts (jsonb)`. *(Note: avoid storing every raw `360 Hz` sample as an individual SQL row; store 2-second window summaries or compressed chunk blobs.)*
- **Socket.IO v4 Integration**:
  - Instantiate `socket.io-client` in a `"use client"` singleton module in `frontend/` (per Socket.IO + Next.js App Router guidance) to prevent duplicate connections during React StrictMode/SSR.
  - Use Socket.IO rooms (`patient:<patientId>`, `clinician:all`) authenticated via handshake token/cookie.
  - Emit events matching `LiveEvent` (`samples`, `beats`, `alert`, `status`) so `frontend/src/lib/live/` can swap in a `createSocketFeed()` implementation without changing any UI component.

---

## 5. Useful MCPs & Agent Skills

| Tool / MCP / Skill | Purpose | Setup / Notes | Official Link |
|---|---|---|---|
| **Wokwi CLI MCP** (`wokwi-cli mcp`) | Lets AI agents compile/boot ESP32 simulations, read serial output, and verify firmware in a closed loop. | Requires `WOKWI_CLI_TOKEN` (`wok_...` from Wokwi CI Dashboard). Configured via `stdio` in MCP config. | [Wokwi CLI Docs](https://docs.wokwi.com/wokwi-ci/getting-started) / [Wokwi MCP](https://github.com/wokwi/wokwi-cli) |
| **Wokwi Agent Skills** (`wokwi/skills`) | Pre-built `SKILL.md` workflows (`debug-esp32-firmware`, `find-memory-leaks`, `verify-esp-idf-build`). | Installable in compatible agent harnesses (`/plugin marketplace add wokwi/skills`). | [Wokwi Agent Skills](https://docs.wokwi.com/) |
| **Wokwi Private IoT Gateway** (`wokwigw`) | Bridges Wokwi simulated ESP32 Wi-Fi to local `host.wokwi.internal:1883` Mosquitto broker. | Requires Wokwi Club/Pro subscription; configured via `[net] gateway = "ws://localhost:9011"` in `wokwi.toml`. | [wokwigw GitHub](https://github.com/wokwi/wokwigw) |
| **PostgreSQL MCP** (`@microsoft/postgres-mcp` or `crystaldba/postgres-mcp`) | Schema inspection, `EXPLAIN` query plan analysis, and safe DB diagnostics during backend development. | Note: `@modelcontextprotocol/server-postgres` is **archived**; use Microsoft's or CrystalDBA's maintained servers with least-privilege DB roles. | [MCP Docs](https://modelcontextprotocol.io) / [Microsoft Postgres MCP](https://github.com/microsoft/postgres-mcp) |
| **Context7 MCP** *(already configured)* | Fetches up-to-date docs for Next.js 16, Socket.IO v4, Prisma/Drizzle, `mqtt.js`, and FastAPI. | Available via `resolve-library-id` and `query-docs`. | [Context7](https://context7.com) |
| **PlatformIO CLI** (`pio`) | Headless firmware builds (`pio run`) and unit testing (`pio test`) for ESP32. | Pairs directly with `wokwi.toml` pointing to `.pio/build/esp32dev/firmware.bin`. | [PlatformIO Docs](https://docs.platformio.org/) |

### Key Official Documentation References
- **Wokwi PlatformIO & `wokwi.toml`**: https://docs.wokwi.com/guides/platformio
- **Eclipse Mosquitto 2.0 Configuration & Auth**: https://mosquitto.org/man/mosquitto-conf-5.html
- **Socket.IO v4 + Next.js Guide**: https://socket.io/how-to/use-with-nextjs
- **MQTT.js**: https://github.com/mqttjs/MQTT.js
- **node-postgres (`pg`)**: https://node-postgres.com/
- **Next.js App Router Docs**: https://nextjs.org/docs

---

## 6. Prioritized Implementation Roadmap

1. **Phase 1 — Infrastructure & Broker Hardening (`platform/`)**
   - Add `postgres` (with healthcheck and volume) and `ml` service definitions to `platform/docker-compose.yml` alongside `mosquitto`.
   - Keep `allow_anonymous true` for local bring-up, then add `passwd` + `acl_file` in `mosquitto.conf` for device/edge/backend isolation.
2. **Phase 2 — Wokwi ESP32 Firmware (`firmware/`) — Completed**
   - Implemented PlatformIO `esp32dev` project with `ArduinoJson` v7 + `PubSubClient` (`MQTT_MAX_PACKET_SIZE=2048`).
   - Embedded 10 s (3,600 samples @ `360 Hz`) of MIT-BIH record `233` in `PROGMEM` and implemented non-blocking `250 ms` (`90`-sample) JSON publishing to `qalb/patient/P-0042/ecg`.
   - Verified PlatformIO build, Wokwi simulation, and live ECG publishing to the HiveMQ public MQTT broker (`broker.hivemq.com:1883`).
3. **Phase 3 — Python Edge Processor (`edge/`) & ML JSON Endpoint (`ml/`) — Partially Completed**
   - **Completed (`edge/` signal pipeline)**: Implemented `edge/processor.py` and `edge/main.py` subscribing to `qalb/patient/+/ecg` on `broker.hivemq.com:1883`, validating payloads, buffering 360 Hz samples (`PatientBuffer`), reusing `qalb_ml.preprocess` (`clean_signal`, `resample`), and publishing `120 Hz` cleaned waveforms to `qalb/patient/<id>/ecg/clean` (15 `pytest` unit tests passing).
   - **Remaining (ML window inference)**: Add `POST /analyze-samples` to `ml/api.py` for low-overhead JSON window inference, and wire `edge/` to forward `10 s` 360 Hz windows every `2 s` to `ml/` and emit `qalb/patient/<id>/ml/results`.
4. **Phase 4 — Node.js Backend & PostgreSQL (`backend/`)**
   - Scaffold TypeScript Express/Fastify + `pg` (Prisma/Drizzle) + `mqtt.js` + `socket.io` v4.
   - Implement DB migrations (`users`, `patients`, `devices`, `analyses`, `alerts`, `telemetry_windows`).
   - Build REST endpoints for auth, patients, devices, alerts, and analysis history, plus Socket.IO room broadcasting from MQTT `ecg/clean` and `ml/results`.
5. **Phase 5 — Frontend Backend-Swap (`frontend/`)**
   - Implement `createApiAuth()` in `src/lib/auth/`, API-backed `data/` getters & `AnalysisStore` in `src/lib/data/`, and `createSocketFeed()` in `src/lib/live/` behind the existing interfaces.
   - Preserve `mock` and `replay` modes as explicit fallbacks for offline demos.

---

## 7. Testing Strategy

| Layer | Existing Tests | Target Tests to Add |
|---|---|---|
| **ML (`ml/`)** | 19 pytest suites (`ml/tests/`), synthetic & MIT-BIH tests. | Add tests for `POST /analyze-samples` JSON endpoint. |
| **Firmware (`firmware/`)** | PlatformIO build (`esp32dev`), Wokwi simulation, and HiveMQ MQTT publish verified. | Add PlatformIO native unit tests (`pio test`) for JSON serialization & ring buffer if needed. |
| **Edge (`edge/`)** | 15 `pytest` unit tests (`edge/tests/test_edge.py`) covering validation, rolling 360 Hz buffering, sequence gaps, priming, `360 → 120 Hz` downsampling, and `clean_signal` integration. | Add live/mocked MQTT broker integration tests and `httpx` ML inference client tests once `POST /analyze-samples` is wired. |
| **Backend (`backend/`)** | None | Vitest/Jest + Supertest for REST API & RBAC (`clinician` vs `patient`), PostgreSQL integration tests (test DB), and `socket.io-client` integration tests for MQTT→Socket.IO event delivery. |
| **Frontend (`frontend/`)** | Vitest suite (`npm run verify`: lint + typecheck + `src/**/*.test.ts`). | Add unit tests for `createSocketFeed()` and API-backed `AuthService`/`AnalysisStore`; add Playwright E2E smoke test covering login → live monitor → upload → history. |

---

## 8. Decisions Requiring Clarification

1. **Wokwi Network Access (Private Gateway vs. Public Broker)**:
   - Connecting Wokwi to local Mosquitto (`host.wokwi.internal`) requires **Wokwi Club/Pro** (`wokwigw`). Do team members have Wokwi Club licenses, or should development support a fallback (e.g., HiveMQ/EMQX public broker with unique topic prefix, or a local Python serial-to-MQTT bridge)?
2. **Edge Layer Packaging**:
   - `edge/` currently imports `qalb_ml` directly from the sibling `ml/` directory (`sys.path`), eliminating filter drift without modifying `ml/`. For Docker deployment, confirm whether to mount/copy `ml/qalb_ml` or package `qalb_ml` as an editable/installable dependency.
3. **Node.js Backend ORM & Auth Mechanism**:
   - Preference between **Prisma** vs. **Drizzle** vs. raw **`pg`** for PostgreSQL, and **HTTP-only cookie sessions** vs. **JWT Bearer tokens** for Next.js + Socket.IO authentication? *(Recommendation: Drizzle/Prisma + HTTP-only cookies or JWT passed in Socket.IO `auth` handshake.)*
4. **Raw ECG Persistence Scope**:
   - Should PostgreSQL store raw/cleaned continuous ECG streams (e.g., as compressed 2–10 s chunks or TimescaleDB hypertables), or only **uploaded analyses + 2 s vitals/alert summaries** while live waveforms stay ephemeral over MQTT/Socket.IO? *(Recommendation: ephemeral live waveforms + persisted window summaries, alerts, and uploaded analyses.)*
5. **Mosquitto TLS Timeline**:
   - Will the final demo run strictly on `localhost` / Docker Compose (where password auth without self-signed TLS certs may suffice), or across separate machines requiring TLS (`8883`/`8084`)?
