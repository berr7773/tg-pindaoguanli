PRAGMA foreign_keys = ON;

-- One login account owns exactly one private data workspace. The existing
-- tenant tables remain the physical partition layer so legacy content does
-- not need to be copied or rewritten.
ALTER TABLE user_accounts ADD COLUMN workspace_id TEXT;

-- Preserve the existing default content for the platform administrator.
UPDATE user_accounts
SET workspace_id = 'default'
WHERE id IN (SELECT user_id FROM platform_admins WHERE status = 'ACTIVE');

-- Existing ordinary accounts receive a private workspace of their own.
INSERT OR IGNORE INTO tenants (id, name, slug, status, created_at)
SELECT 'workspace_' || id, display_name || '的数据空间', 'user-' || lower(replace(id, '_', '-')), 'ACTIVE', created_at
FROM user_accounts
WHERE workspace_id IS NULL;

UPDATE user_accounts
SET workspace_id = 'workspace_' || id
WHERE workspace_id IS NULL;

INSERT OR IGNORE INTO tenant_members (tenant_id, user_id, role, status, created_at)
SELECT workspace_id, id, 'OWNER', 'ACTIVE', created_at
FROM user_accounts;

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_accounts_workspace ON user_accounts (workspace_id);
