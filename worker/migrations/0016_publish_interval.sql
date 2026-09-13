-- Keep the earliest article per title, then enforce one content row per title.
DELETE FROM ai_thumbnails WHERE article_id IN (
  SELECT id FROM (
    SELECT a.id AS id FROM ai_articles a
    INNER JOIN ai_articles b ON b.title_id = a.title_id AND (b.created_at < a.created_at OR (b.created_at = a.created_at AND b.id < a.id))
  )
);
DELETE FROM ai_articles WHERE id IN (
  SELECT id FROM (
    SELECT a.id AS id FROM ai_articles a
    INNER JOIN ai_articles b ON b.title_id = a.title_id AND (b.created_at < a.created_at OR (b.created_at = a.created_at AND b.id < a.id))
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_articles_title_id ON ai_articles (title_id);

ALTER TABLE categories ADD COLUMN publish_interval_hours INTEGER NOT NULL DEFAULT 0;
