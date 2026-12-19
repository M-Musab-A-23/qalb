-- Task 4: Store edge-assigned stream start time and stream ID on ECG batches.

ALTER TABLE ecg_batches
  ADD COLUMN IF NOT EXISTS stream_t0 DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS stream_id TEXT;
