# QALB (قلب) — Backend Implementation Plan

> **Safety Notice:** QALB is a research and monitoring prototype. It is not a medical device and must not be used for diagnosis or treatment decisions. Preserve this disclaimer in all API responses, UI views, and documentation.

---

## 1. Purpose & Design Principles

This roadmap defines an incremental, academic-appropriate Node.js backend in `backend/` to connect the existing **Wokwi ESP32 firmware** (`firmware/`), **Python edge processor** (`edge/`), **FastAPI ML service** (`ml/`), and **Next.js 16 frontend** (`frontend/`).

### Key Decisions & Guardrails
- **Runtime & Modules:** Node.js 22 LTS using **JavaScript ES modules** (`"type": "module"` in `backend/package.json`).
- **Simple Stack:** Express.js + `pg` (with plain SQL migrations) + `mqtt` + `socket.io` v4. Avoids ORMs, microservices, complex auth/RBAC, or production-only infrastructure.
- **No Per-Sample SQL Rows:** Cleaned ECG batches (`120 Hz`, ~30 samples per 250 ms packet from `edge/processor.py`) are stored as `JSONB` arrays in `ecg_batches` rather than one row per sample.
- **Preserve Existing Components:**
  - `firmware/` (`qalb/patient/P-0042/ecg` @ 360 Hz) and `edge/` (`qalb/patient/<id>/ecg/clean` @ 120 Hz) remain untouched.
  - `ml/` (`GET /health`, `POST /analyze`, `GET /live/*`) remains the ML inference and replay service; `frontend/src/app/api/analyze` and `frontend/src/app/api/live/*` continue to work unchanged.
  - `frontend/` already decouples data behind `src/lib/data/index.ts`, `src/lib/live/index.ts`, and `src/lib/mock/types.ts`; REST and Socket.IO contracts align with those types.

---

## 2. Database Schema Overview (PostgreSQL)

Five simple tables in `backend/src/db/migrations/001_init.sql`:

| Table | Purpose | Key Columns |
|---|---|---|
| `patients` | Monitored patients | `id` (TEXT PK, e.g. `P-0042`), `display_name`, `assigned_record`, `status`, `heart_rate`, `last_alert_at`, `last_alert_label`, `updated_at` |
| `devices` | Edge/wearable devices | `id` (TEXT PK, e.g. `ESP32-01`), `patient_id` (FK), `firmware`, `sample_rate`, `mqtt_topic`, `connected`, `signal_dbm`, `last_seen_at` |
| `ecg_batches` | Cleaned 120 Hz ECG batches | `id` (BIGSERIAL PK), `patient_id` (FK), `device_id` (FK), `ts` (BIGINT ms), `fs` (INTEGER), `seq` (INTEGER), `samples` (JSONB), `created_at` |
| `alerts` | Rhythm & ML alerts | `id` (UUID/TEXT PK), `patient_id` (FK), `device_id`, `alert_type`, `severity`, `confidence`, `title`, `detail`, `note`, `source`, `acknowledged`, `created_at` |
| `analyses` | Saved ECG upload analyses | `id` (UUID PK), `patient_id` (FK nullable), `file_name`, `result_json` (JSONB), `signal_json` (JSONB nullable), `created_at` |

---

## 3. Incremental Stages

### Stage 1 — Backend Foundation (`backend/`)
- **Scope:**
  - Initialize `backend/package.json` (`"type": "module"`, `express`, `pg`, `cors`, `dotenv`).
  - Add `backend/.env.example` and `backend/src/config.js` for environment configuration (`BACKEND_PORT`, `DATABASE_URL`, `CORS_ORIGIN`, `MQTT_BROKER_URL`, `ML_API_URL`).
  - Create PostgreSQL pool (`backend/src/db/pool.js`), initial schema (`backend/src/db/migrations/001_init.sql`), and idempotent SQL migration runner (`backend/src/db/migrate.js`).
  - Create Express app (`backend/src/app.js`) and server entrypoint (`backend/src/server.js`) with `GET /health` verifying PostgreSQL connectivity (`SELECT 1`) and returning the safety disclaimer.
- **Verification:** Run `npm run migrate` against PostgreSQL, run `npm test` (`node --test`), and verify `GET /health` returns HTTP `200` when DB is up and `503` when DB is unreachable.

### Stage 2 — MQTT Integration
- **Scope:**
  - Add `mqtt` client (`backend/src/mqtt/subscriber.js`) connecting to `MQTT_BROKER_URL` (default `mqtt://broker.hivemq.com:1883` or local Mosquitto `mqtt://localhost:1883`).
  - Subscribe to `qalb/patient/+/ecg/clean` (and optionally `qalb/patient/+/ml/results` when edge ML forwarding is enabled).
  - Validate incoming JSON payloads matching `edge/processor.py`:
    `{ patient_id, device_id, ts, fs, seq, samples[] }`.
  - Upsert `patients` and `devices` (`last_seen_at`, `connected = true`, `sample_rate`), and insert the batch into `ecg_batches` (`samples` stored as `JSONB`).
- **Verification:** Unit tests for payload validation and DB persistence; integration test publishing a sample `ecg/clean` message and verifying a single batch row in `ecg_batches` and updated `devices.last_seen_at`.

### Stage 3 — REST APIs
- **Scope:** Expose JSON endpoints matching `frontend/src/lib/mock/types.ts` and `frontend/src/lib/data/index.ts`, including `disclaimer` metadata:
  - `GET /api/patients` & `GET /api/patients/:id` — patient roster and current status/heart rate.
  - `GET /api/patients/:id/ecg/latest?limit=20` — latest cleaned ECG batches (`ecg_batches`) for chart hydration.
  - `GET /api/patients/:id/ecg/history?from=&to=&limit=` — historical ECG batches.
  - `GET /api/alerts` & `PATCH /api/alerts/:id/acknowledge` — list alerts and mark acknowledged.
  - `GET /api/devices` — device roster with computed `connected` / `lastMessageSeconds` from `last_seen_at`.
  - `GET /api/analyses` & `POST /api/analyses` — persist/list upload analysis results (schema v1.0 from `ml/api.py`).
- **Verification:** Supertest HTTP tests for all endpoints (happy paths, 404s, validation errors) against PostgreSQL.

### Stage 4 — Real-Time Communication (Socket.IO v4)
- **Scope:**
  - Attach `socket.io` v4 to the HTTP server in `backend/src/realtime/socket.js`.
  - Support room subscriptions (`patient:<id>`, `clinician:all`).
  - Forward validated `ecg/clean` MQTT batches and new alerts as Socket.IO events (`samples`, `alert`, `status`) aligned with `frontend/src/lib/live/types.ts` (`LiveEvent`).
- **Verification:** `socket.io-client` test verifying room join and real-time event delivery when an MQTT `ecg/clean` batch or alert arrives.

### Stage 5 — Testing & End-to-End Pipeline Verification
- **Scope:**
  - Consolidate unit and integration tests in `backend/tests/` (`npm test`).
  - Verify full pipeline end-to-end: `firmware/` (or synthetic MQTT publisher) → `edge/` (`ecg/clean`) → `backend/` (PostgreSQL + REST + Socket.IO) alongside `ml/` (`POST /analyze`).
  - Document startup and verification commands in `backend/README.md`.
- **Verification:** All `backend/tests/*.test.js`, `edge` pytest, `ml` pytest, and `frontend` `npm run verify` pass without regressions.
