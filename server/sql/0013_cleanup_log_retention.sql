ALTER TABLE categories
  ADD COLUMN IF NOT EXISTS cleanup_log_retention_days INTEGER NOT NULL DEFAULT 30
  CHECK (cleanup_log_retention_days BETWEEN 1 AND 3650);
