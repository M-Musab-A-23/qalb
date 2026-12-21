-- Device pairing: the database, not the device's MQTT message, decides which patient
-- owns a device. devices.patient_id IS NULL means "available, not paired".
-- Existing rows keep their current patient so running deployments keep working.

ALTER TABLE devices
  ADD COLUMN IF NOT EXISTS paired_at TIMESTAMPTZ;

UPDATE devices SET paired_at = updated_at
  WHERE patient_id IS NOT NULL AND paired_at IS NULL;
