ALTER TABLE channels ADD COLUMN IF NOT EXISTS replace_previous_push INTEGER NOT NULL DEFAULT 0 CHECK (replace_previous_push IN (0, 1));
ALTER TABLE channels ADD COLUMN IF NOT EXISTS push_ttl_minutes INTEGER CHECK (push_ttl_minutes IS NULL OR (push_ttl_minutes BETWEEN 1 AND 1440));
ALTER TABLE outbound_channel_messages ADD COLUMN IF NOT EXISTS delete_at TEXT;
CREATE INDEX IF NOT EXISTS idx_outbound_channel_messages_delete_at ON outbound_channel_messages (delete_at);
