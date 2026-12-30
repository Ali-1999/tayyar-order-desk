ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'manager';
-- Background queue. The unique key also stops the same WhatsApp message being handled twice.
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT UNIQUE,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'wait' CHECK(state IN ('wait','run','done','dead')),
  tries INTEGER NOT NULL DEFAULT 0,
  run_at TEXT NOT NULL,
  error TEXT,
  at TEXT NOT NULL
);
CREATE INDEX idx_jobs_due ON jobs(state, run_at);
CREATE TABLE idempotency (key TEXT PRIMARY KEY, status INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL DEFAULT '', at TEXT NOT NULL);
CREATE TABLE circuits (name TEXT PRIMARY KEY, fails INTEGER NOT NULL, open_until TEXT NOT NULL DEFAULT '');
CREATE INDEX idx_sessions_recent ON sessions(tenant_id, last_in_at);
