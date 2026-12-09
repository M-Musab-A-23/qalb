# QALB Backend

Node.js (ES modules) Express + PostgreSQL + MQTT + Socket.IO backend for QALB.

> **Safety Notice:** QALB is a research and monitoring prototype. It is not a medical device and must not be used for diagnosis or treatment decisions.

## Implemented Capabilities

- **PostgreSQL & SQL Migrations (`src/db/`)**: `001_init.sql` and `002_ecg_batches_unique.sql` (`patients`, `devices`, `ecg_batches` with `JSONB` sample arrays, `alerts`, `analyses`).
- **MQTT Ingestion (`src/mqtt/`)**:
  - `qalb/patient/+/ecg/clean` — validates 120 Hz cleaned ECG batches, upserts patient/device telemetry, deduplicates by `(patient_id, device_id, seq)`, and persists batches.
  - `qalb/patient/+/ml/results` — validates live ML window results, updates patient `status`/`heart_rate`/`last_alert_*`, and inserts mapped alerts (`critical` / `warning` / `normal`).
- **REST APIs (`src/routes/`)**:
  - `GET /health`
  - `GET /api/patients`, `GET /api/patients/:id`, `GET /api/patients/:id/ecg/latest`, `GET /api/patients/:id/ecg/history`
  - `GET /api/alerts`, `PATCH /api/alerts/:id/acknowledge`
  - `GET /api/devices`
  - `GET /api/analyses`, `POST /api/analyses`, `DELETE /api/analyses/:id`
- **Socket.IO v4 Gateway (`src/realtime/socket.js`)**: Room subscriptions (`patient:<id>`, `clinician:all`) broadcasting `samples`, `device`, `status`, `beats`, `alert`, and `alert:acknowledged` events.

## Setup & Commands

1. Copy environment variables:
   ```bash
   cp .env.example .env
   ```
   Adjust `DATABASE_URL`, `CORS_ORIGIN`, `MQTT_BROKER_URL`, `MQTT_TOPIC_ECG_CLEAN`, and `MQTT_TOPIC_ML_RESULTS` as needed.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run PostgreSQL migrations (ensure PostgreSQL is running and `DATABASE_URL` in `.env` is valid):
   ```bash
   npm run migrate
   ```
4. Start the server:
   ```bash
   npm start
   ```
5. Check health:
   ```bash
   curl http://localhost:4000/health
   ```
6. Run tests:
   ```bash
   npm test
   ```
