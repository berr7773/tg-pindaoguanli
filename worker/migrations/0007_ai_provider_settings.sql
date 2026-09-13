CREATE TABLE IF NOT EXISTS ai_provider_settings (
  id TEXT PRIMARY KEY CHECK (id = 'default'),
  provider TEXT NOT NULL DEFAULT 'ALIYUN',
  base_url TEXT NOT NULL,
  api_key TEXT NOT NULL,
  text_model TEXT NOT NULL,
  image_model TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
