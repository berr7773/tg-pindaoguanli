ALTER TABLE ai_api_keys ADD COLUMN IF NOT EXISTS text_protocol TEXT;
ALTER TABLE ai_api_keys ADD COLUMN IF NOT EXISTS text_model TEXT;
ALTER TABLE ai_api_keys ADD COLUMN IF NOT EXISTS image_protocol TEXT;
ALTER TABLE ai_api_keys ADD COLUMN IF NOT EXISTS image_model TEXT;
ALTER TABLE ai_thumbnails ADD COLUMN IF NOT EXISTS provider_protocol TEXT;

UPDATE ai_api_keys AS key
SET text_protocol = COALESCE(NULLIF(key.text_protocol, ''),
      CASE
        WHEN key.text_api_url ~* 'anthropic\.com' THEN 'ANTHROPIC_MESSAGES'
        WHEN key.text_api_url ~* 'generativelanguage\.googleapis\.com' THEN 'GOOGLE_GEMINI'
        ELSE 'OPENAI_CHAT'
      END),
    text_model = COALESCE(NULLIF(key.text_model, ''), settings.text_model, ''),
    image_protocol = COALESCE(NULLIF(key.image_protocol, ''),
      CASE
        WHEN key.image_api_url ~* '(aliyuncs\.com|dashscope)' OR key.image_api_url LIKE '%/services/aigc/%' THEN 'ALIYUN_DASHSCOPE'
        WHEN key.image_api_url ~* 'generativelanguage\.googleapis\.com' THEN 'GOOGLE_GEMINI'
        ELSE 'OPENAI_IMAGES'
      END),
    image_model = COALESCE(NULLIF(key.image_model, ''), settings.image_model, '')
FROM tenant_ai_settings AS settings
WHERE settings.tenant_id = key.tenant_id;

UPDATE ai_api_keys
SET text_protocol = COALESCE(NULLIF(text_protocol, ''),
      CASE
        WHEN text_api_url ~* 'anthropic\.com' THEN 'ANTHROPIC_MESSAGES'
        WHEN text_api_url ~* 'generativelanguage\.googleapis\.com' THEN 'GOOGLE_GEMINI'
        ELSE 'OPENAI_CHAT'
      END),
    text_model = COALESCE(text_model, ''),
    image_protocol = COALESCE(NULLIF(image_protocol, ''),
      CASE
        WHEN image_api_url ~* '(aliyuncs\.com|dashscope)' OR image_api_url LIKE '%/services/aigc/%' THEN 'ALIYUN_DASHSCOPE'
        WHEN image_api_url ~* 'generativelanguage\.googleapis\.com' THEN 'GOOGLE_GEMINI'
        ELSE 'OPENAI_IMAGES'
      END),
    image_model = COALESCE(image_model, '');

UPDATE ai_thumbnails
SET provider_protocol = 'ALIYUN_DASHSCOPE'
WHERE provider_task_id IS NOT NULL AND (provider_protocol IS NULL OR provider_protocol = '');

ALTER TABLE ai_api_keys ALTER COLUMN text_protocol SET DEFAULT 'OPENAI_CHAT';
ALTER TABLE ai_api_keys ALTER COLUMN text_model SET DEFAULT '';
ALTER TABLE ai_api_keys ALTER COLUMN image_protocol SET DEFAULT 'ALIYUN_DASHSCOPE';
ALTER TABLE ai_api_keys ALTER COLUMN image_model SET DEFAULT '';
ALTER TABLE ai_api_keys ALTER COLUMN text_protocol SET NOT NULL;
ALTER TABLE ai_api_keys ALTER COLUMN text_model SET NOT NULL;
ALTER TABLE ai_api_keys ALTER COLUMN image_protocol SET NOT NULL;
ALTER TABLE ai_api_keys ALTER COLUMN image_model SET NOT NULL;
