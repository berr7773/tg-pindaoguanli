ALTER TABLE ai_api_keys ADD COLUMN IF NOT EXISTS text_api_url TEXT;
ALTER TABLE ai_api_keys ADD COLUMN IF NOT EXISTS text_api_key TEXT;
ALTER TABLE ai_api_keys ADD COLUMN IF NOT EXISTS text_key_hint TEXT;
ALTER TABLE ai_api_keys ADD COLUMN IF NOT EXISTS image_api_url TEXT;
ALTER TABLE ai_api_keys ADD COLUMN IF NOT EXISTS image_api_key TEXT;
ALTER TABLE ai_api_keys ADD COLUMN IF NOT EXISTS image_key_hint TEXT;

UPDATE ai_api_keys AS key
SET text_api_url = COALESCE(NULLIF(key.text_api_url, ''),
      CASE
        WHEN COALESCE(key.text_base_url, '') = '' THEN ''
        WHEN RTRIM(key.text_base_url, '/') LIKE '%/chat/completions' THEN RTRIM(key.text_base_url, '/')
        ELSE RTRIM(key.text_base_url, '/') || '/chat/completions'
      END),
    text_api_key = COALESCE(NULLIF(key.text_api_key, ''), key.api_key, ''),
    text_key_hint = COALESCE(NULLIF(key.text_key_hint, ''), key.key_hint, ''),
    image_api_url = COALESCE(NULLIF(key.image_api_url, ''),
      CASE
        WHEN COALESCE(key.image_base_url, '') = '' THEN ''
        WHEN key.image_base_url LIKE '%/services/aigc/%' THEN key.image_base_url
        WHEN RTRIM(key.image_base_url, '/') LIKE '%/compatible-mode/v1' THEN
          REGEXP_REPLACE(RTRIM(key.image_base_url, '/'), '/compatible-mode/v1$', '/api/v1') ||
          CASE
            WHEN COALESCE(settings.image_model, '') ~* '^qwen-image-3([.\-]|$)'
              THEN '/services/aigc/image-generation/generation'
            ELSE '/services/aigc/text2image/image-synthesis'
          END
        WHEN RTRIM(key.image_base_url, '/') LIKE '%/api/v1' THEN
          RTRIM(key.image_base_url, '/') ||
          CASE
            WHEN COALESCE(settings.image_model, '') ~* '^qwen-image-3([.\-]|$)'
              THEN '/services/aigc/image-generation/generation'
            ELSE '/services/aigc/text2image/image-synthesis'
          END
        ELSE RTRIM(key.image_base_url, '/') || '/api/v1' ||
          CASE
            WHEN COALESCE(settings.image_model, '') ~* '^qwen-image-3([.\-]|$)'
              THEN '/services/aigc/image-generation/generation'
            ELSE '/services/aigc/text2image/image-synthesis'
          END
      END),
    image_api_key = COALESCE(NULLIF(key.image_api_key, ''), key.api_key, ''),
    image_key_hint = COALESCE(NULLIF(key.image_key_hint, ''), key.key_hint, '')
FROM tenant_ai_settings AS settings
WHERE settings.tenant_id = key.tenant_id;

UPDATE ai_api_keys AS key
SET text_api_url = COALESCE(NULLIF(key.text_api_url, ''),
      CASE
        WHEN COALESCE(key.text_base_url, '') = '' THEN ''
        WHEN RTRIM(key.text_base_url, '/') LIKE '%/chat/completions' THEN RTRIM(key.text_base_url, '/')
        ELSE RTRIM(key.text_base_url, '/') || '/chat/completions'
      END),
    text_api_key = COALESCE(NULLIF(key.text_api_key, ''), key.api_key, ''),
    text_key_hint = COALESCE(NULLIF(key.text_key_hint, ''), key.key_hint, ''),
    image_api_url = COALESCE(NULLIF(key.image_api_url, ''),
      CASE
        WHEN COALESCE(key.image_base_url, '') = '' THEN ''
        WHEN key.image_base_url LIKE '%/services/aigc/%' THEN key.image_base_url
        WHEN RTRIM(key.image_base_url, '/') LIKE '%/compatible-mode/v1' THEN
          REGEXP_REPLACE(RTRIM(key.image_base_url, '/'), '/compatible-mode/v1$', '/api/v1/services/aigc/text2image/image-synthesis')
        WHEN RTRIM(key.image_base_url, '/') LIKE '%/api/v1' THEN
          RTRIM(key.image_base_url, '/') || '/services/aigc/text2image/image-synthesis'
        ELSE RTRIM(key.image_base_url, '/') || '/api/v1/services/aigc/text2image/image-synthesis'
      END),
    image_api_key = COALESCE(NULLIF(key.image_api_key, ''), key.api_key, ''),
    image_key_hint = COALESCE(NULLIF(key.image_key_hint, ''), key.key_hint, '');

UPDATE ai_api_keys
SET text_api_url = COALESCE(text_api_url, ''),
    text_api_key = COALESCE(text_api_key, ''),
    text_key_hint = COALESCE(text_key_hint, ''),
    image_api_url = COALESCE(image_api_url, ''),
    image_api_key = COALESCE(image_api_key, ''),
    image_key_hint = COALESCE(image_key_hint, '');

ALTER TABLE ai_api_keys ALTER COLUMN text_api_url SET DEFAULT '';
ALTER TABLE ai_api_keys ALTER COLUMN text_api_key SET DEFAULT '';
ALTER TABLE ai_api_keys ALTER COLUMN text_key_hint SET DEFAULT '';
ALTER TABLE ai_api_keys ALTER COLUMN image_api_url SET DEFAULT '';
ALTER TABLE ai_api_keys ALTER COLUMN image_api_key SET DEFAULT '';
ALTER TABLE ai_api_keys ALTER COLUMN image_key_hint SET DEFAULT '';
ALTER TABLE ai_api_keys ALTER COLUMN text_api_url SET NOT NULL;
ALTER TABLE ai_api_keys ALTER COLUMN text_api_key SET NOT NULL;
ALTER TABLE ai_api_keys ALTER COLUMN text_key_hint SET NOT NULL;
ALTER TABLE ai_api_keys ALTER COLUMN image_api_url SET NOT NULL;
ALTER TABLE ai_api_keys ALTER COLUMN image_api_key SET NOT NULL;
ALTER TABLE ai_api_keys ALTER COLUMN image_key_hint SET NOT NULL;
