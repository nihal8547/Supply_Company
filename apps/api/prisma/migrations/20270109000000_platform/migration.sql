-- What platform admins did. It belongs to no company, and like the audit log of a company it can only grow.
CREATE TABLE platform_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users ON DELETE SET NULL,
  user_name text NOT NULL,
  action text NOT NULL,
  subject text,
  summary text NOT NULL,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_logs_recent ON platform_logs (created_at DESC);
-- Links to choose a new password. Only the hash is stored, and each works once.
CREATE TABLE password_resets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX password_resets_user ON password_resets (user_id);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['platform_logs', 'password_resets'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY platform ON %I USING (app_is_platform()) WITH CHECK (app_is_platform())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT ON platform_logs TO supply_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON password_resets TO supply_app;
CREATE INDEX IF NOT EXISTS sessions_company_seen ON sessions (company_id, last_seen_at DESC);
