ALTER TABLE categories ADD COLUMN parent_id TEXT;
CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories (tenant_id, parent_id, updated_at DESC);

INSERT INTO categories (id, tenant_id, parent_id, name, description, color, status, created_at, updated_at)
SELECT id || '_content', tenant_id, id, '默认内容', '由原分类内容自动迁移', color, status, created_at, updated_at
FROM categories
WHERE parent_id IS NULL;

UPDATE channels SET category_id = category_id || '_content';
UPDATE ai_titles SET category_id = category_id || '_content';
UPDATE ai_articles SET category_id = category_id || '_content';
UPDATE ai_thumbnails SET category_id = category_id || '_content';
UPDATE generation_logs SET category_id = category_id || '_content';
