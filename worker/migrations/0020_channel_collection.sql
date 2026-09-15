ALTER TABLE channels ADD COLUMN is_collected INTEGER NOT NULL DEFAULT 0 CHECK (is_collected IN (0, 1));

-- Preserve the previous advertising behavior for channels that already exist.
UPDATE channels SET is_collected = 1;

CREATE INDEX IF NOT EXISTS idx_channels_ad_targets
  ON channels (tenant_id, category_id, is_collected, status, updated_at DESC);
