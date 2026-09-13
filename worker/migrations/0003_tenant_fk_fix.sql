-- 0001 was already applied in some local databases before composite tenant
-- indexes were added to the source migration. Recreate the parent uniqueness
-- explicitly so SQLite can validate category_id + tenant_id foreign keys.
CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_id_tenant ON categories (id, tenant_id);
