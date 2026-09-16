ALTER TABLE categories ADD COLUMN post_channel_cursor INTEGER NOT NULL DEFAULT 0;

ALTER TABLE ai_articles ADD COLUMN publish_status TEXT NOT NULL DEFAULT 'UNSENT'
  CHECK (publish_status IN ('UNSENT', 'SENDING', 'FAILED', 'SENT'));
ALTER TABLE ai_articles ADD COLUMN assigned_channel_id TEXT;
ALTER TABLE ai_articles ADD COLUMN assigned_channel_name TEXT;
ALTER TABLE ai_articles ADD COLUMN assigned_channel_chat_id TEXT;
ALTER TABLE ai_articles ADD COLUMN publish_error TEXT;
ALTER TABLE ai_articles ADD COLUMN publish_attempt_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_articles ADD COLUMN publish_attempted_at TEXT;

UPDATE ai_articles
SET publish_status = CASE WHEN published_at IS NULL THEN 'UNSENT' ELSE 'SENT' END;

CREATE INDEX IF NOT EXISTS idx_ai_articles_publish_queue
  ON ai_articles (tenant_id, category_id, publish_status, created_at ASC);
