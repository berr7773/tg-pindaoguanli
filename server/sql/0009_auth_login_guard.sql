CREATE TABLE IF NOT EXISTS auth_login_guards (
  subject TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  window_started_at TEXT NOT NULL,
  locked_until TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_login_logs (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  source TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('SUCCESS', 'FAILED', 'LOCKED')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_login_logs_created ON auth_login_logs (created_at DESC);
