ALTER TABLE ai_titles ADD COLUMN updated_at TEXT;
ALTER TABLE ai_articles ADD COLUMN updated_at TEXT;
UPDATE ai_titles SET updated_at = created_at WHERE updated_at IS NULL;
UPDATE ai_articles SET updated_at = created_at WHERE updated_at IS NULL;
