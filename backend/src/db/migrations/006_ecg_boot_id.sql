-- Task 5: Allow ESP32 reboots to reuse seq numbers by scoping uniqueness with boot_id and ts.

ALTER TABLE ecg_batches
  ADD COLUMN IF NOT EXISTS boot_id TEXT NOT NULL DEFAULT '';

ALTER TABLE ecg_batches
  DROP CONSTRAINT IF EXISTS uq_ecg_batches_patient_device_seq;

ALTER TABLE ecg_batches
  ADD CONSTRAINT uq_ecg_batches_session_seq
  UNIQUE (patient_id, device_id, boot_id, seq, ts);
