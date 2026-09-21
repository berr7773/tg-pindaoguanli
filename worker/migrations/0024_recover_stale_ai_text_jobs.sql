UPDATE ai_titles
SET status = 'FAILED',
    error_message = 'AI 任务执行超时或 Worker 中断，请手动重试',
    finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE status = 'RUNNING'
  AND (started_at IS NULL OR datetime(started_at) <= datetime('now', '-4 minutes'));

UPDATE ai_articles
SET status = 'FAILED',
    error_message = 'AI 任务执行超时或 Worker 中断，请手动重试',
    finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE status = 'RUNNING'
  AND (started_at IS NULL OR datetime(started_at) <= datetime('now', '-4 minutes'));
