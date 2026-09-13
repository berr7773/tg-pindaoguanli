ALTER TABLE ai_articles ADD COLUMN published_at TEXT;
CREATE INDEX IF NOT EXISTS idx_ai_articles_published ON ai_articles (tenant_id, category_id, published_at DESC);
