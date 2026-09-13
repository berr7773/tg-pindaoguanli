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
