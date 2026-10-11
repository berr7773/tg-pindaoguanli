ALTER TABLE ai_api_keys ADD COLUMN IF NOT EXISTS text_base_url TEXT;
ALTER TABLE ai_api_keys ADD COLUMN IF NOT EXISTS image_base_url TEXT;

UPDATE ai_api_keys
SET text_base_url = COALESCE(NULLIF(text_base_url, ''), base_url, ''),
    image_base_url = COALESCE(NULLIF(image_base_url, ''), base_url, '');

ALTER TABLE ai_api_keys ALTER COLUMN text_base_url SET DEFAULT '';
ALTER TABLE ai_api_keys ALTER COLUMN image_base_url SET DEFAULT '';
ALTER TABLE ai_api_keys ALTER COLUMN text_base_url SET NOT NULL;
ALTER TABLE ai_api_keys ALTER COLUMN image_base_url SET NOT NULL;
