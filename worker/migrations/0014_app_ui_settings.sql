CREATE TABLE IF NOT EXISTS app_ui_settings (
  id TEXT PRIMARY KEY CHECK (id = 'default'),
  sidebar_bg TEXT NOT NULL,
  sidebar_text TEXT NOT NULL,
  sidebar_accent TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO app_ui_settings (id, sidebar_bg, sidebar_text, sidebar_accent, updated_at)
VALUES ('default', '#ffffff', '#596579', '#246bfe', datetime('now'));
