ALTER TABLE categories ADD COLUMN IF NOT EXISTS ad_rotation_created_at TEXT;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS ad_rotation_id TEXT;

CREATE INDEX IF NOT EXISTS idx_ad_posts_rotation
  ON ad_posts (tenant_id, category_id, status, created_at, id);
