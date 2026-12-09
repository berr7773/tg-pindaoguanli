INSERT INTO ad_block_rules (id, tenant_id, category_id, match_type, pattern, enabled, created_at, updated_at)
SELECT
  'rule_m' || md5(grouped.tenant_id || '|' || grouped.parent_id || '|' || grouped.match_type || '|' || grouped.pattern_key),
  grouped.tenant_id,
  grouped.parent_id,
  grouped.match_type,
  grouped.pattern,
  grouped.enabled,
  grouped.created_at,
  grouped.updated_at
FROM (
  SELECT
    rules.tenant_id,
    categories.parent_id,
    rules.match_type,
    lower(btrim(rules.pattern)) AS pattern_key,
    MIN(rules.pattern) AS pattern,
    MAX(rules.enabled) AS enabled,
    MIN(rules.created_at) AS created_at,
    MAX(rules.updated_at) AS updated_at
  FROM ad_block_rules rules
  INNER JOIN categories ON categories.id = rules.category_id AND categories.tenant_id = rules.tenant_id
  WHERE categories.parent_id IS NOT NULL
  GROUP BY rules.tenant_id, categories.parent_id, rules.match_type, lower(btrim(rules.pattern))
) grouped
WHERE NOT EXISTS (
  SELECT 1 FROM ad_block_rules existing
  WHERE existing.tenant_id = grouped.tenant_id
    AND existing.category_id = grouped.parent_id
    AND existing.match_type = grouped.match_type
    AND lower(btrim(existing.pattern)) = grouped.pattern_key
);

DELETE FROM ad_block_rules
USING categories
WHERE categories.id = ad_block_rules.category_id
  AND categories.tenant_id = ad_block_rules.tenant_id
  AND categories.parent_id IS NOT NULL;
