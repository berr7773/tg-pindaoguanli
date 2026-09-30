ALTER TABLE categories ADD COLUMN IF NOT EXISTS ad_interval_hours INTEGER;

UPDATE categories
SET ad_interval_hours = GREATEST(1, COALESCE(ad_interval_days, 7)) * 24
WHERE ad_interval_hours IS NULL;

ALTER TABLE categories ALTER COLUMN ad_interval_hours SET DEFAULT 168;
ALTER TABLE categories ALTER COLUMN ad_interval_hours SET NOT NULL;
