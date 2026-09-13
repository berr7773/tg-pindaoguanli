PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS platform_admins (
  user_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  created_at TEXT NOT NULL
);

-- 本地开发身份默认作为总控。生产环境请按部署文档写入真实 Access 邮箱。
INSERT OR IGNORE INTO platform_admins (user_id, status, created_at)
VALUES ('local-admin', 'ACTIVE', datetime('now'));
