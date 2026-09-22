ALTER TABLE ai_thumbnails ADD COLUMN provider_base_url TEXT;
ALTER TABLE ai_thumbnails ADD COLUMN provider_model TEXT;

DELETE FROM ai_api_keys
WHERE id LIKE 'legacy_%' AND tenant_id <> 'default';

UPDATE ai_provider_settings
SET api_key = ''
WHERE id = 'default';
