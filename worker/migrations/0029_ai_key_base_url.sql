ALTER TABLE ai_api_keys ADD COLUMN base_url TEXT NOT NULL DEFAULT '';

UPDATE ai_api_keys
SET base_url = COALESCE((
  SELECT settings.base_url
  FROM tenant_ai_settings settings
  WHERE settings.tenant_id = ai_api_keys.tenant_id
), '')
WHERE base_url = '';
