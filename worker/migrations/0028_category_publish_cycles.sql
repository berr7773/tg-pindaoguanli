ALTER TABLE categories ADD COLUMN post_last_cycle_at TEXT;

UPDATE categories
SET post_last_cycle_at = (
  SELECT MAX(article.published_at)
  FROM ai_articles article
  WHERE article.category_id = categories.id
    AND article.tenant_id = categories.tenant_id
)
WHERE parent_id IS NOT NULL;
