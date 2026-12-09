ALTER TABLE channels ADD COLUMN IF NOT EXISTS ad_cleanup_enabled INTEGER NOT NULL DEFAULT 0 CHECK (ad_cleanup_enabled IN (0, 1));
ALTER TABLE categories ADD COLUMN IF NOT EXISTS ad_cleanup_mode TEXT NOT NULL DEFAULT 'OFF' CHECK (ad_cleanup_mode IN ('OFF', 'OBSERVE', 'DELETE'));
ALTER TABLE bots ADD COLUMN IF NOT EXISTS webhook_secret TEXT;

CREATE TABLE IF NOT EXISTS outbound_channel_messages (
  tenant_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  message_id BIGINT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('AD', 'POST')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, chat_id, message_id)
);

CREATE TABLE IF NOT EXISTS ad_block_rules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  match_type TEXT NOT NULL CHECK (match_type IN ('BUTTON_URL', 'KEYWORD', 'AUTHOR_SIGNATURE', 'FULL_TEXT')),
  pattern TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ad_block_rules_category ON ad_block_rules (tenant_id, category_id, enabled, created_at);

CREATE TABLE IF NOT EXISTS channel_cleanup_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  message_id BIGINT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('OBSERVED', 'DELETED', 'FAILED', 'PENDING')),
  reason TEXT NOT NULL,
  snippet TEXT,
  retry_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE,
  UNIQUE (tenant_id, chat_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_channel_cleanup_logs_category ON channel_cleanup_logs (tenant_id, category_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_channel_cleanup_logs_pending ON channel_cleanup_logs (action, retry_at, created_at);

CREATE TABLE IF NOT EXISTS channel_post_buffer (
  tenant_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  message_id BIGINT NOT NULL,
  media_group_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, chat_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_channel_post_buffer_group ON channel_post_buffer (tenant_id, chat_id, media_group_id, created_at);

CREATE TABLE IF NOT EXISTS channel_cleanup_groups (
  tenant_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  media_group_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, chat_id, media_group_id)
);
