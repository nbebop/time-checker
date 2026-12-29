-- The app encrypts everything personal before storing it, with a key the database never holds (server/vault.ts).
-- SQL cannot do that, so existing rows are only moved into the new columns here, still readable.
-- The app encrypts them on the first visit after this migration (server/encrypt-old-data.ts).

-- email_hash finds an account, and email holds the encrypted address. While both are equal, the user is not encrypted yet.
ALTER TABLE users RENAME COLUMN email TO email_hash;
ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT '';
UPDATE users SET email = email_hash;

-- code_hash only keeps the IDs of one user unique. The ID itself is in data.
ALTER TABLE jobs RENAME COLUMN code TO code_hash;
ALTER TABLE jobs ADD COLUMN data TEXT NOT NULL DEFAULT '';
UPDATE jobs SET data = json_object(
  'code', code_hash,
  'name', name,
  'description', description,
  'rateCents', rate_cents,
  'sessionLength', session_length
);
ALTER TABLE jobs DROP COLUMN name;
ALTER TABLE jobs DROP COLUMN description;
ALTER TABLE jobs DROP COLUMN rate_cents;
ALTER TABLE jobs DROP COLUMN session_length;

ALTER TABLE months ADD COLUMN data TEXT NOT NULL DEFAULT '';
UPDATE months SET data = json_object(
  'hours', hours_hundredths,
  'sessions', sessions_hundredths,
  'sessionLength', session_length,
  'rateCents', rate_cents,
  'deductions', json(deductions)
);
ALTER TABLE months DROP COLUMN session_length;
ALTER TABLE months DROP COLUMN sessions_hundredths;
ALTER TABLE months DROP COLUMN hours_hundredths;
ALTER TABLE months DROP COLUMN rate_cents;
ALTER TABLE months DROP COLUMN deductions;
