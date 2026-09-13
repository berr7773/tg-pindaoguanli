PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS template_buttons (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (template_id) REFERENCES button_templates(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id, tenant_id) REFERENCES categories(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_template_buttons_template ON template_buttons (tenant_id, category_id, template_id, sort_order);

-- Convert existing valid JSON arrays into relational button rows.
INSERT OR IGNORE INTO template_buttons (id, template_id, tenant_id, category_id, label, url, sort_order, created_at, updated_at)
SELECT 'tplbtn_' || lower(hex(randomblob(16))), templates.id, templates.tenant_id, templates.category_id,
       json_extract(item.value, '$.label'), json_extract(item.value, '$.url'), CAST(item.key AS INTEGER), templates.created_at, templates.updated_at
FROM button_templates templates, json_each(templates.buttons_json) item
WHERE json_valid(templates.buttons_json)
  AND json_type(item.value, '$.label') = 'text'
  AND json_type(item.value, '$.url') = 'text';
