CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
) STRICT;

-- Only hashes are stored, so a copy of the database does not let anyone sign in.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE sign_in_codes (
  email_hash TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE rate_limits (
  key_hash TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  code TEXT NOT NULL COLLATE NOCASE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  rate_cents INTEGER NOT NULL CHECK (rate_cents >= 0),
  session_length INTEGER CHECK (session_length > 0),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  UNIQUE (user_id, code)
) STRICT;

CREATE TABLE months (
  job_id INTEGER NOT NULL REFERENCES jobs (id) ON DELETE RESTRICT,
  month TEXT NOT NULL,
  hours_hundredths INTEGER NOT NULL CHECK (hours_hundredths >= 0),
  sessions_hundredths INTEGER CHECK (sessions_hundredths >= 0),
  session_length INTEGER CHECK (session_length > 0 AND (session_length IS NULL) = (sessions_hundredths IS NULL)),
  rate_cents INTEGER NOT NULL CHECK (rate_cents >= 0),
  deductions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(deductions)),
  checked_at TEXT,
  PRIMARY KEY (job_id, month)
) STRICT;
