-- A save that is sent twice, because the connection broke or a button was pressed twice, happens once.
CREATE TABLE saved_requests (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key text NOT NULL CHECK (length(key) <= 100),
  path text NOT NULL,
  -- Only the id and number of what was made, never the rest of the answer. Empty while the first request is still at work.
  answer jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id, key)
);
CREATE INDEX saved_requests_age ON saved_requests (company_id, created_at);
ALTER TABLE saved_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE saved_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON saved_requests USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON saved_requests TO supply_app;
