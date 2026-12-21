# QALB Backend

Node.js (ES modules) Express + PostgreSQL + MQTT + Socket.IO backend for QALB.

> **Safety Notice:** QALB is a research and monitoring prototype. It is not a medical device and must not be used for diagnosis or treatment decisions.

## Implemented Capabilities

- **PostgreSQL & SQL Migrations (`src/db/`)**: `001_init.sql` and `002_ecg_batches_unique.sql` (`patients`, `devices`, `ecg_batches` with `JSONB` sample arrays, `alerts`, `analyses`).
- **MQTT Ingestion (`src/mqtt/`)**:
  - `qalb/patient/+/ecg/clean` — validates 120 Hz cleaned ECG batches, upserts patient/device telemetry, deduplicates by `(patient_id, device_id, seq)`, and persists batches.
  - `qalb/patient/+/ml/results` — validates live ML window results, updates patient `status`/`heart_rate`/`last_alert_*`, and inserts mapped alerts (`critical` / `warning` / `normal`).
- **Auth (`src/auth/`, `src/routes/auth.js`)**: `users` table with scrypt password hashes; `POST /api/auth/register` (always creates a patient), `POST /api/auth/login`, `GET /api/auth/me`. Logins return a signed JWT (HS256, 12 h, needs `JWT_SECRET`). Every other `/api` route and every Socket.IO connection requires `Authorization: Bearer <token>` / `auth: { token }`. The role and patient come from the token only. A patient sees only their own patient record, ECG, alerts, devices and analyses; anything else returns 404, the same as a missing record.
- **Device pairing**: `devices.patient_id` in the database decides which patient a device belongs to. The `patient_id` in MQTT messages is ignored. A device that publishes but is not paired is recorded as available (`patientId: ""`, announced to clinicians over Socket.IO) and its ECG and ML results are not stored. Clinicians pair, register or unpair with `PUT /api/devices/:id/pairing` `{ "patientId": "P-0042" | null }`.
- **Seed (`npm run seed`)**: runs migrations, then adds 6 demo patients (`P-0042`, `P-0017`, `P-0023`, `P-0031`, `P-0058`, `P-0064`), their paired devices `ESP32-01..06`, and the two demo accounts from `frontend/src/lib/auth/demo.ts`. Re-running adds nothing. It never changes an existing patient, user or paired device, and only re-pairs a demo device that is currently unpaired.
- **REST APIs (`src/routes/`)**:
  - `GET /health` (public)
  - `GET /api/patients`, `GET /api/patients/:id`, `GET /api/patients/:id/ecg/latest`, `GET /api/patients/:id/ecg/history`
  - `GET /api/alerts`, `PATCH /api/alerts/:id/acknowledge`
  - `GET /api/devices`, `PUT /api/devices/:id/pairing` (clinician)
  - `GET /api/broker` (clinician): subscriber connection state, broker URL and device counts
  - `GET /api/analyses` (own; `?patientId=` for analyses about a patient you may see), `GET /api/analyses/:id`, `POST /api/analyses` (owner = caller), `DELETE /api/analyses/:id` (owner only), `DELETE /api/analyses` (clear your own)
- **Socket.IO v4 Gateway (`src/realtime/socket.js`)**: Room subscriptions (`patient:<id>`, `clinician:all`) broadcasting `samples`, `device`, `status`, `beats`, `alert`, and `alert:acknowledged` events.

## Setup & Commands

1. Copy environment variables:
   ```bash
   cp .env.example .env
   ```
   Set `JWT_SECRET` (required, at least 32 characters; the server refuses to start without it):
   `node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"`.
   Adjust `DATABASE_URL`, `CORS_ORIGIN`, `MQTT_BROKER_URL`, `MQTT_TOPIC_ECG_CLEAN`, and `MQTT_TOPIC_ML_RESULTS` as needed.
   `MQTT_USERNAME` and `MQTT_PASSWORD` are optional: when `MQTT_USERNAME` is
   empty the subscriber connects anonymously (for example to
   `mqtt://broker.hivemq.com:1883`); set both for the local Mosquitto in
   `platform/` (user `qalb_backend`).
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run PostgreSQL migrations and add the demo data (ensure PostgreSQL is running and `DATABASE_URL` in `.env` is valid):
   ```bash
   npm run migrate
   npm run seed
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
7. Clear telemetry and history (optional). `npm run db:clean` only prints what
   would be deleted (`analyses`, `ecg_batches`, `alerts`, plus the
   `ecg_batches.id` sequence) and exits without touching the database. To
   really delete, confirm with `--yes`:
   ```bash
   npm run db:clean -- --yes
   ```
   Schema, migrations, patients, devices and users are kept.
