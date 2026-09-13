PRAGMA foreign_keys = ON;

ALTER TABLE button_templates ADD COLUMN silent INTEGER NOT NULL DEFAULT 0;
