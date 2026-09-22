PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS tenant_ai_settings (
  tenant_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'ALIYUN',
  base_url TEXT NOT NULL DEFAULT '',
  text_model TEXT NOT NULL DEFAULT '',
  image_model TEXT NOT NULL DEFAULT '',
  thumbnail_width INTEGER NOT NULL DEFAULT 1200,
  thumbnail_height INTEGER NOT NULL DEFAULT 675,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ai_api_keys (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  api_key TEXT NOT NULL,
  key_hint TEXT NOT NULL,
  max_concurrency INTEGER NOT NULL DEFAULT 1 CHECK (max_concurrency > 0),
  running_count INTEGER NOT NULL DEFAULT 0 CHECK (running_count >= 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'DELETED')),
  last_assigned_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ai_api_keys_schedule
  ON ai_api_keys (tenant_id, status, running_count, last_assigned_at);

ALTER TABLE ai_titles ADD COLUMN ai_key_id TEXT;
ALTER TABLE ai_articles ADD COLUMN ai_key_id TEXT;
ALTER TABLE ai_thumbnails ADD COLUMN ai_key_id TEXT;

CREATE INDEX IF NOT EXISTS idx_ai_titles_key_status ON ai_titles (tenant_id, ai_key_id, status);
CREATE INDEX IF NOT EXISTS idx_ai_articles_key_status ON ai_articles (tenant_id, ai_key_id, status);
CREATE INDEX IF NOT EXISTS idx_ai_thumbnails_key_status ON ai_thumbnails (tenant_id, ai_key_id, status);

INSERT OR IGNORE INTO tenant_ai_settings (
  tenant_id, provider, base_url, text_model, image_model,
  thumbnail_width, thumbnail_height, created_at, updated_at
)
SELECT tenants.id, settings.provider, settings.base_url, settings.text_model, settings.image_model,
       settings.thumbnail_width, settings.thumbnail_height, settings.updated_at, settings.updated_at
FROM tenants
CROSS JOIN ai_provider_settings settings
WHERE settings.id = 'default';

INSERT OR IGNORE INTO ai_api_keys (
  id, tenant_id, api_key, key_hint, max_concurrency, running_count,
  status, created_at, updated_at
)
SELECT 'legacy_' || tenants.id, tenants.id, settings.api_key,
       '****' || substr(settings.api_key, -4), 1, 0,
       CASE WHEN length(settings.api_key) > 0 THEN 'ACTIVE' ELSE 'INACTIVE' END,
       settings.updated_at, settings.updated_at
FROM tenants
CROSS JOIN ai_provider_settings settings
WHERE settings.id = 'default' AND tenants.id = 'default' AND length(settings.api_key) > 0;

UPDATE ai_titles
SET status = 'FAILED',
    error_message = 'AI 多 Key 调度已升级，请手动重试',
    finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE status IN ('QUEUED', 'RUNNING');

UPDATE ai_articles
SET status = 'FAILED',
    error_message = 'AI 多 Key 调度已升级，请手动重试',
    finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE status IN ('QUEUED', 'RUNNING');

UPDATE ai_thumbnails
SET status = 'FAILED',
    error_message = 'AI 多 Key 调度已升级，请手动重试',
    finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    next_poll_at = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE status IN ('QUEUED', 'RUNNING');
