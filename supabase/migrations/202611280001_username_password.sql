ALTER TABLE coinbook_private.users
  ALTER COLUMN email DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS username TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS users_username_key
  ON coinbook_private.users (username);

CREATE TABLE IF NOT EXISTS coinbook_private.password_attempts (
  key BYTEA NOT NULL,
  window_start BIGINT NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts > 0),
  PRIMARY KEY (key, window_start)
);

CREATE INDEX IF NOT EXISTS password_attempts_window
  ON coinbook_private.password_attempts (window_start);

GRANT SELECT, INSERT, UPDATE, DELETE
  ON coinbook_private.password_attempts TO coinbook_app;

INSERT INTO coinbook_private.schema_migrations (version, name, applied_at)
VALUES (6, 'username and password', EXTRACT(EPOCH FROM NOW())::BIGINT)
ON CONFLICT (version) DO NOTHING;
