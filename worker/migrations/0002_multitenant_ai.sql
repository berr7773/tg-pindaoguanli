PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tenant_members (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'VIEWER' CHECK (role IN ('OWNER', 'ADMIN', 'EDITOR', 'VIEWER')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INVITED', 'DISABLED')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_tenant_members_user ON tenant_members (user_id, status, tenant_id);

CREATE TABLE IF NOT EXISTS ai_titles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  title TEXT NOT NULL,
  instruction TEXT,
  status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED')),
  created_at TEXT NOT NULL,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ai_titles_category ON ai_titles (tenant_id, category_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_articles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  title_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED')),
  created_at TEXT NOT NULL,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (title_id) REFERENCES ai_titles(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ai_articles_category ON ai_articles (tenant_id, category_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_thumbnails (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  article_id TEXT NOT NULL,
  article_title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  asset_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED')),
  created_at TEXT NOT NULL,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (article_id) REFERENCES ai_articles(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ai_thumbnails_category ON ai_thumbnails (tenant_id, category_id, created_at DESC);

INSERT OR IGNORE INTO tenants (id, name, slug, status, created_at) VALUES
  ('default', '默认租户', 'default', 'ACTIVE', datetime('now')),
  ('tenant_demo', '演示租户', 'demo', 'ACTIVE', datetime('now'));
INSERT OR IGNORE INTO tenant_members (tenant_id, user_id, role, status, created_at) VALUES
  ('default', 'local-admin', 'OWNER', 'ACTIVE', datetime('now')),
  ('tenant_demo', 'local-admin', 'ADMIN', 'ACTIVE', datetime('now'));

INSERT OR IGNORE INTO categories (id, tenant_id, name, description, color, status, created_at, updated_at)
VALUES ('cat_demo', 'tenant_demo', '演示分类', '演示租户的独立内容空间', '#7a5af8', 'RUNNING', datetime('now'), datetime('now'));
