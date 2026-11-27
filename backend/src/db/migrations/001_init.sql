-- QALB Stage 1 Initial Schema
-- Stores ECG batches as JSONB arrays rather than one row per sample.

CREATE TABLE IF NOT EXISTS patients (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  assigned_record TEXT,
  status TEXT NOT NULL DEFAULT 'normal'
    CHECK (status IN ('normal', 'warning', 'critical')),
  heart_rate INTEGER,
  last_alert_at TIMESTAMPTZ,
  last_alert_label TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  patient_id TEXT REFERENCES patients(id) ON DELETE SET NULL,
  firmware TEXT NOT NULL DEFAULT 'unknown',
  sample_rate INTEGER NOT NULL DEFAULT 360,
  mqtt_topic TEXT,
  connected BOOLEAN NOT NULL DEFAULT FALSE,
  signal_dbm INTEGER,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_devices_patient_id ON devices(patient_id);

CREATE TABLE IF NOT EXISTS ecg_batches (
  id BIGSERIAL PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  ts BIGINT NOT NULL,
  fs INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  samples JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ecg_batches_patient_ts
  ON ecg_batches(patient_id, ts DESC, id DESC);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  device_id TEXT,
  alert_type TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('normal', 'warning', 'critical')),
  confidence DOUBLE PRECISION,
  title TEXT NOT NULL,
  detail TEXT,
  note TEXT,
  source TEXT NOT NULL DEFAULT 'mqtt-edge',
  acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_alerts_patient_created
  ON alerts(patient_id, created_at DESC);

CREATE TABLE IF NOT EXISTS analyses (
  id TEXT PRIMARY KEY,
  patient_id TEXT REFERENCES patients(id) ON DELETE SET NULL,
  file_name TEXT NOT NULL,
  result_json JSONB NOT NULL,
  signal_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_analyses_created_at
  ON analyses(created_at DESC);
