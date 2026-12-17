ALTER TABLE categories ADD COLUMN IF NOT EXISTS post_rotation_created_at TEXT;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS post_rotation_id TEXT;

CREATE INDEX IF NOT EXISTS idx_ai_articles_rotation
  ON ai_articles (tenant_id, category_id, status, created_at, id);
