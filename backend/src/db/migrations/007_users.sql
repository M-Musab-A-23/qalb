-- Task 1: Server-side accounts. Passwords are stored only as scrypt hashes.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('clinician', 'patient')),
  password_hash TEXT NOT NULL,
  -- The patient record a patient account belongs to (NULL for clinicians and
  -- for newly registered patients that have not been linked yet).
  patient_id TEXT REFERENCES patients(id) ON DELETE SET NULL,
  demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (email = LOWER(email))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_patient_id
  ON users(patient_id) WHERE patient_id IS NOT NULL;
