ALTER TABLE categories ADD COLUMN ad_pool_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE categories ADD COLUMN ad_interval_days INTEGER NOT NULL DEFAULT 7;
ALTER TABLE categories ADD COLUMN ad_last_published_at TEXT;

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
