ALTER TABLE ai_thumbnails ADD COLUMN updated_at TEXT;
UPDATE ai_thumbnails SET updated_at = created_at WHERE updated_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_ai_thumbnails_status ON ai_thumbnails (status, updated_at);
