CREATE TABLE IF NOT EXISTS ai_task_log_hidden (
  tenant_id TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('TITLE', 'ARTICLE', 'THUMBNAIL')),
  task_id TEXT NOT NULL,
  hidden_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, stage, task_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ai_task_log_hidden_tenant
  ON ai_task_log_hidden (tenant_id, hidden_at DESC);
