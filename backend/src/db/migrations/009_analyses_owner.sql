-- Analysis ownership: every saved analysis belongs to the account that created it.
-- Rows saved before this migration have no owner; they stay in the table but
-- no account can see or delete them through the API.

ALTER TABLE analyses
  ADD COLUMN IF NOT EXISTS owner_id TEXT REFERENCES users(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_analyses_owner_created
  ON analyses(owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_analyses_patient_created
  ON analyses(patient_id, created_at DESC);
