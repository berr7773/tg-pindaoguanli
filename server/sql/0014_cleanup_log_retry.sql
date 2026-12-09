ALTER TABLE channel_cleanup_logs
  ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0
  CHECK (attempt_count >= 0);
