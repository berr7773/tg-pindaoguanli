ALTER TABLE ai_titles ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_titles ADD COLUMN error_message TEXT;
ALTER TABLE ai_titles ADD COLUMN started_at TEXT;
ALTER TABLE ai_titles ADD COLUMN finished_at TEXT;
ALTER TABLE ai_titles ADD COLUMN auto_pipeline INTEGER NOT NULL DEFAULT 0;

ALTER TABLE ai_articles ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_articles ADD COLUMN error_message TEXT;
ALTER TABLE ai_articles ADD COLUMN started_at TEXT;
ALTER TABLE ai_articles ADD COLUMN finished_at TEXT;
ALTER TABLE ai_articles ADD COLUMN auto_thumbnail INTEGER NOT NULL DEFAULT 0;

ALTER TABLE ai_thumbnails ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_thumbnails ADD COLUMN error_message TEXT;
ALTER TABLE ai_thumbnails ADD COLUMN started_at TEXT;
ALTER TABLE ai_thumbnails ADD COLUMN finished_at TEXT;
ALTER TABLE ai_thumbnails ADD COLUMN provider_task_id TEXT;
ALTER TABLE ai_thumbnails ADD COLUMN provider_request_id TEXT;
ALTER TABLE ai_thumbnails ADD COLUMN provider_status TEXT;
ALTER TABLE ai_thumbnails ADD COLUMN provider_submitted_at TEXT;
ALTER TABLE ai_thumbnails ADD COLUMN poll_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_thumbnails ADD COLUMN next_poll_at TEXT;

CREATE INDEX IF NOT EXISTS idx_ai_thumbnails_provider_poll
  ON ai_thumbnails (status, next_poll_at)
  WHERE status = 'RUNNING' AND provider_task_id IS NOT NULL;

UPDATE ai_titles
SET status = 'FAILED', error_message = '任务系统已升级，请手动重试', finished_at = datetime('now'), updated_at = datetime('now')
WHERE status IN ('QUEUED', 'RUNNING');

UPDATE ai_articles
SET status = 'FAILED', error_message = '任务系统已升级，请手动重试', finished_at = datetime('now'), updated_at = datetime('now')
WHERE status IN ('QUEUED', 'RUNNING');

UPDATE ai_thumbnails
SET status = 'FAILED', error_message = '任务系统已升级，请手动重试', finished_at = datetime('now'), next_poll_at = NULL, updated_at = datetime('now')
WHERE status IN ('QUEUED', 'RUNNING');
