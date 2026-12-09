ALTER TABLE ai_api_keys ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'TEXT';
ALTER TABLE ai_api_keys DROP CONSTRAINT IF EXISTS ai_api_keys_kind_check;
ALTER TABLE ai_api_keys ADD CONSTRAINT ai_api_keys_kind_check CHECK (kind IN ('TEXT', 'IMAGE'));

UPDATE ai_api_keys
SET kind = 'IMAGE'
WHERE status <> 'DELETED'
  AND kind = 'TEXT'
  AND image_api_key <> ''
  AND image_api_url <> ''
  AND image_model <> ''
  AND (text_api_key = '' OR text_api_url = '' OR text_model = '');

INSERT INTO ai_api_keys (
  id, tenant_id, base_url, text_base_url, image_base_url, api_key, key_hint,
  text_protocol, text_model, text_api_url, text_api_key, text_key_hint,
  image_protocol, image_model, image_api_url, image_api_key, image_key_hint,
  max_concurrency, running_count, status, last_assigned_at, created_at, updated_at, kind
)
SELECT
  id || '_image', tenant_id, image_api_url, '', image_api_url, image_api_key, image_key_hint,
  'OPENAI_CHAT', '', '', '', '',
  image_protocol, image_model, image_api_url, image_api_key, image_key_hint,
  max_concurrency, 0, status, NULL, created_at, updated_at, 'IMAGE'
FROM ai_api_keys source
WHERE source.status <> 'DELETED'
  AND source.kind = 'TEXT'
  AND source.image_api_key <> ''
  AND source.image_api_url <> ''
  AND source.image_model <> ''
  AND NOT EXISTS (
    SELECT 1 FROM ai_api_keys existing
    WHERE existing.id = source.id || '_image'
       OR (
         existing.tenant_id = source.tenant_id
         AND existing.kind = 'IMAGE'
         AND existing.status <> 'DELETED'
         AND existing.image_api_key = source.image_api_key
       )
  );
