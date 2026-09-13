PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  description TEXT,
  color TEXT NOT NULL DEFAULT '#246bfe',
  status TEXT NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'PAUSED', 'DRAFT')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_categories_tenant_updated ON categories (tenant_id, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_id_tenant ON categories (id, tenant_id);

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
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('ACTIVE', 'INACTIVE', 'PENDING', 'ERROR')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_channels_tenant_chat ON channels (tenant_id, chat_id);
CREATE INDEX IF NOT EXISTS idx_channels_category ON channels (tenant_id, category_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS button_templates (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  description TEXT,
  buttons_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'PENDING', 'ERROR')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_button_templates_category ON button_templates (tenant_id, category_id, updated_at DESC);

INSERT OR IGNORE INTO categories (id, tenant_id, name, description, color, status, created_at, updated_at)
VALUES
  ('cat_product', 'default', '产品资讯', '产品发布与行业动态', '#246bfe', 'RUNNING', datetime('now'), datetime('now')),
  ('cat_growth', 'default', '增长运营', '增长案例与运营方法', '#0e9f6e', 'PAUSED', datetime('now'), datetime('now'));

INSERT OR IGNORE INTO bots (id, category_id, tenant_id, name, username, token_hint, status, created_at, updated_at)
VALUES ('bot_product', 'cat_product', 'default', '产品助手', 'product_helper', '••••••:A1B2', 'ACTIVE', datetime('now'), datetime('now'));

INSERT OR IGNORE INTO channels (id, category_id, tenant_id, name, username, chat_id, status, created_at, updated_at)
VALUES
  ('channel_product', 'cat_product', 'default', '产品发布频道', 'product_news', '-1001234567890', 'ACTIVE', datetime('now'), datetime('now')),
  ('channel_growth', 'cat_growth', 'default', '增长案例频道', 'growth_notes', '-1001234567891', 'PENDING', datetime('now'), datetime('now'));

INSERT OR IGNORE INTO buttons (id, category_id, tenant_id, name, label, url, sort_order, status, created_at, updated_at)
VALUES ('button_product', 'cat_product', 'default', '产品详情', '查看产品详情', 'https://example.com/products', 0, 'ACTIVE', datetime('now'), datetime('now'));

INSERT OR IGNORE INTO button_templates (id, category_id, tenant_id, name, description, buttons_json, status, created_at, updated_at)
VALUES ('template_product', 'cat_product', 'default', '产品发布模板', '产品推文默认按钮', '[{"label":"了解更多","url":"https://example.com"}]', 'ACTIVE', datetime('now'), datetime('now'));
