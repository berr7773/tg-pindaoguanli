UPDATE ad_posts AS posts
SET category_id = categories.parent_id
FROM categories
WHERE categories.id = posts.category_id
  AND categories.tenant_id = posts.tenant_id
  AND categories.parent_id IS NOT NULL;

UPDATE categories AS parent
SET
  ad_pool_enabled = 1,
  ad_interval_hours = COALESCE(picked.interval_hours, parent.ad_interval_hours),
  ad_last_published_at = picked.last_published_at,
  ad_rotation_created_at = picked.rotation_created_at,
  ad_rotation_id = picked.rotation_id,
  updated_at = to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
FROM (
  SELECT
    child.parent_id,
    child.tenant_id,
    MIN(child.ad_interval_hours) FILTER (WHERE child.ad_interval_hours > 0) AS interval_hours,
    MAX(child.ad_last_published_at) AS last_published_at,
    (ARRAY_AGG(child.ad_rotation_created_at ORDER BY child.ad_last_published_at DESC NULLS LAST))[1] AS rotation_created_at,
    (ARRAY_AGG(child.ad_rotation_id ORDER BY child.ad_last_published_at DESC NULLS LAST))[1] AS rotation_id
  FROM categories child
  WHERE child.parent_id IS NOT NULL AND child.ad_pool_enabled = 1
  GROUP BY child.parent_id, child.tenant_id
) picked
WHERE parent.id = picked.parent_id AND parent.tenant_id = picked.tenant_id;

UPDATE categories
SET ad_pool_enabled = 0,
    updated_at = to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
WHERE parent_id IS NOT NULL AND ad_pool_enabled = 1;
