-- Stage 2: Prevent duplicate ECG batch records per (patient_id, device_id, seq).

ALTER TABLE ecg_batches
  ADD CONSTRAINT uq_ecg_batches_patient_device_seq
  UNIQUE (patient_id, device_id, seq);
