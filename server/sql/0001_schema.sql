CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default' REFERENCES tenants(id) ON DELETE CASCADE,
  parent_id TEXT,
  name TEXT NOT NULL,
  description TEXT,
  color TEXT NOT NULL DEFAULT '#246bfe',
  status TEXT NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'PAUSED', 'DRAFT')),
  content_prompt TEXT,
  content_format TEXT,
  publish_interval_hours INTEGER NOT NULL DEFAULT 0,
  ad_pool_enabled INTEGER NOT NULL DEFAULT 0,
  ad_interval_days INTEGER NOT NULL DEFAULT 7,
  ad_last_published_at TEXT,
  post_channel_cursor INTEGER NOT NULL DEFAULT 0,
  post_last_cycle_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, tenant_id),
  FOREIGN KEY (parent_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_categories_tenant_updated ON categories (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories (tenant_id, parent_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  username TEXT,
  token_hint TEXT,
  token_ciphertext TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('ACTIVE', 'INACTIVE', 'PENDING', 'ERROR')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_bots_category ON bots (tenant_id, category_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS buttons (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'PENDING', 'ERROR')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_buttons_category ON buttons (tenant_id, category_id, sort_order, updated_at DESC);

CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  username TEXT,
  chat_id TEXT NOT NULL,
  account_key TEXT,
  is_collected INTEGER NOT NULL DEFAULT 0 CHECK (is_collected IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('ACTIVE', 'INACTIVE', 'PENDING', 'ERROR')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE,
  UNIQUE (tenant_id, chat_id)
);
CREATE INDEX IF NOT EXISTS idx_channels_category ON channels (tenant_id, category_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_channels_ad_targets ON channels (tenant_id, category_id, is_collected, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS button_templates (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  description TEXT,
  buttons_json TEXT NOT NULL DEFAULT '[]',
  silent INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'PENDING', 'ERROR')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_button_templates_category ON button_templates (tenant_id, category_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS template_buttons (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES button_templates(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_template_buttons_template ON template_buttons (tenant_id, category_id, template_id, sort_order);

CREATE TABLE IF NOT EXISTS tenant_members (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'VIEWER' CHECK (role IN ('OWNER', 'ADMIN', 'EDITOR', 'VIEWER')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INVITED', 'DISABLED')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_tenant_members_user ON tenant_members (user_id, status, tenant_id);

CREATE TABLE IF NOT EXISTS platform_admins (
  user_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_accounts (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_iterations INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  workspace_id TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_accounts_status ON user_accounts (status, username);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_expiry ON auth_sessions (user_id, expires_at);

CREATE TABLE IF NOT EXISTS ai_provider_settings (
  id TEXT PRIMARY KEY CHECK (id = 'default'),
  provider TEXT NOT NULL DEFAULT 'ALIYUN',
  base_url TEXT NOT NULL,
  api_key TEXT NOT NULL,
  text_model TEXT NOT NULL,
  image_model TEXT NOT NULL,
  thumbnail_width INTEGER NOT NULL DEFAULT 1200,
  thumbnail_height INTEGER NOT NULL DEFAULT 675,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenant_ai_settings (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'ALIYUN',
  base_url TEXT NOT NULL DEFAULT '',
  text_model TEXT NOT NULL DEFAULT '',
  image_model TEXT NOT NULL DEFAULT '',
  thumbnail_width INTEGER NOT NULL DEFAULT 1200,
  thumbnail_height INTEGER NOT NULL DEFAULT 675,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_api_keys (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  base_url TEXT NOT NULL DEFAULT '',
  text_base_url TEXT NOT NULL DEFAULT '',
  image_base_url TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL,
  key_hint TEXT NOT NULL,
  text_api_url TEXT NOT NULL DEFAULT '',
  text_api_key TEXT NOT NULL DEFAULT '',
  text_key_hint TEXT NOT NULL DEFAULT '',
  text_protocol TEXT NOT NULL DEFAULT 'OPENAI_CHAT',
  text_model TEXT NOT NULL DEFAULT '',
  image_api_url TEXT NOT NULL DEFAULT '',
  image_api_key TEXT NOT NULL DEFAULT '',
  image_key_hint TEXT NOT NULL DEFAULT '',
  image_protocol TEXT NOT NULL DEFAULT 'ALIYUN_DASHSCOPE',
  image_model TEXT NOT NULL DEFAULT '',
  max_concurrency INTEGER NOT NULL DEFAULT 1 CHECK (max_concurrency > 0),
  running_count INTEGER NOT NULL DEFAULT 0 CHECK (running_count >= 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'DELETED')),
  last_assigned_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_api_keys_schedule ON ai_api_keys (tenant_id, status, running_count, last_assigned_at);

CREATE TABLE IF NOT EXISTS ai_titles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  title TEXT NOT NULL,
  instruction TEXT,
  status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at TEXT,
  finished_at TEXT,
  auto_pipeline INTEGER NOT NULL DEFAULT 0,
  ai_key_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ai_titles_category ON ai_titles (tenant_id, category_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_titles_key_status ON ai_titles (tenant_id, ai_key_id, status);

CREATE TABLE IF NOT EXISTS ai_articles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  title_id TEXT NOT NULL REFERENCES ai_titles(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at TEXT,
  finished_at TEXT,
  auto_thumbnail INTEGER NOT NULL DEFAULT 0,
  ai_key_id TEXT,
  published_at TEXT,
  publish_status TEXT NOT NULL DEFAULT 'UNSENT' CHECK (publish_status IN ('UNSENT', 'SENDING', 'FAILED', 'SENT')),
  assigned_channel_id TEXT,
  assigned_channel_name TEXT,
  assigned_channel_chat_id TEXT,
  publish_error TEXT,
  publish_attempt_count INTEGER NOT NULL DEFAULT 0,
  publish_attempted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE,
  UNIQUE (title_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_articles_category ON ai_articles (tenant_id, category_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_articles_published ON ai_articles (tenant_id, category_id, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_articles_key_status ON ai_articles (tenant_id, ai_key_id, status);
CREATE INDEX IF NOT EXISTS idx_ai_articles_publish_queue ON ai_articles (tenant_id, category_id, publish_status, created_at ASC);

CREATE TABLE IF NOT EXISTS ai_thumbnails (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  article_id TEXT NOT NULL REFERENCES ai_articles(id) ON DELETE CASCADE,
  article_title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  asset_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at TEXT,
  finished_at TEXT,
  provider_task_id TEXT,
  provider_request_id TEXT,
  provider_status TEXT,
  provider_submitted_at TEXT,
  provider_base_url TEXT,
  provider_model TEXT,
  provider_protocol TEXT,
  poll_count INTEGER NOT NULL DEFAULT 0,
  next_poll_at TEXT,
  ai_key_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ai_thumbnails_category ON ai_thumbnails (tenant_id, category_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_thumbnails_status ON ai_thumbnails (status, updated_at);
CREATE INDEX IF NOT EXISTS idx_ai_thumbnails_key_status ON ai_thumbnails (tenant_id, ai_key_id, status);
CREATE INDEX IF NOT EXISTS idx_ai_thumbnails_provider_poll ON ai_thumbnails (status, next_poll_at) WHERE status = 'RUNNING' AND provider_task_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS generation_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('TITLE', 'ARTICLE', 'THUMBNAIL')),
  status TEXT NOT NULL CHECK (status IN ('SUCCESS', 'FAILED')),
  item_name TEXT,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_generation_logs_tenant_created ON generation_logs (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_task_log_hidden (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('TITLE', 'ARTICLE', 'THUMBNAIL')),
  task_id TEXT NOT NULL,
  hidden_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, stage, task_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_task_log_hidden_tenant ON ai_task_log_hidden (tenant_id, hidden_at DESC);

CREATE TABLE IF NOT EXISTS ad_posts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL,
  content TEXT NOT NULL,
  image_url TEXT NOT NULL,
  buttons TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  last_published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ad_posts_category ON ad_posts (tenant_id, category_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app_ui_settings (
  id TEXT PRIMARY KEY CHECK (id = 'default'),
  sidebar_bg TEXT NOT NULL,
  sidebar_text TEXT NOT NULL,
  sidebar_accent TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS production_jobs (
  id BIGSERIAL PRIMARY KEY,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'RUNNING')),
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_by TEXT,
  locked_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_production_jobs_claim ON production_jobs (status, available_at, id);
CREATE INDEX IF NOT EXISTS idx_production_jobs_lease ON production_jobs (status, locked_at) WHERE status = 'RUNNING';

INSERT INTO tenants (id, name, slug, status, created_at)
VALUES ('default', '默认数据空间', 'default', 'ACTIVE', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
ON CONFLICT (id) DO NOTHING;

INSERT INTO app_ui_settings (id, sidebar_bg, sidebar_text, sidebar_accent, updated_at)
VALUES ('default', '#ffffff', '#596579', '#246bfe', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
ON CONFLICT (id) DO NOTHING;
