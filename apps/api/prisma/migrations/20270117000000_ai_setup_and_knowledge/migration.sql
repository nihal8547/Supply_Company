-- One AI setup for the whole platform. Keys are encrypted by the API before they come here, and only platform admins reach this table.
CREATE TABLE platform_ai (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  is_on boolean NOT NULL DEFAULT true,
  api_key text,
  api_key_end text,
  ask_model text,
  agent_model text,
  speech_url text,
  speech_key text,
  speech_key_end text,
  speech_model text,
  checked_at timestamptz,
  problem text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE platform_ai ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_ai FORCE ROW LEVEL SECURITY;
CREATE POLICY platform ON platform_ai USING (app_is_platform()) WITH CHECK (app_is_platform());
GRANT SELECT, INSERT, UPDATE ON platform_ai TO supply_app;

-- What a company teaches its AI: its own documents and notes.
CREATE TABLE knowledge (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('note','file')),
  -- staff: everyone who works here. roles: only the chosen roles. customers: staff, and the AI may use it in answers to customers.
  audience text NOT NULL DEFAULT 'staff' CHECK (audience IN ('staff','roles','customers')),
  role_ids uuid[] NOT NULL DEFAULT '{}',
  is_active boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'ready' CHECK (status IN ('reading','ready','failed')),
  problem text,
  file_name text,
  mime_type text,
  size_bytes int NOT NULL DEFAULT 0,
  content bytea,
  characters int NOT NULL DEFAULT 0,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES users(company_id, id)
);
-- The text in pieces of about a paragraph: the AI gets only the few that fit the question.
CREATE TABLE knowledge_parts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  knowledge_id uuid NOT NULL,
  position int NOT NULL,
  page int,
  title text NOT NULL,
  body text NOT NULL,
  -- Codes such as CUP-150 or 12/50 count as their parts, so that every way of writing them is found.
  words tsvector GENERATED ALWAYS AS (setweight(to_tsvector('simple', translate(title, '-/_', '   ')) || to_tsvector('english', translate(title, '-/_', '   ')), 'B') || to_tsvector('simple', translate(body, '-/_', '   ')) || to_tsvector('english', translate(body, '-/_', '   '))) STORED,
  UNIQUE (company_id, knowledge_id, position),
  FOREIGN KEY (company_id, knowledge_id) REFERENCES knowledge(company_id, id) ON DELETE CASCADE
);
CREATE INDEX knowledge_list ON knowledge (company_id, updated_at DESC);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['knowledge','knowledge_parts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO supply_app', t);
  END LOOP;
END $$;

-- Every company gets it: also those whose plan has a list of pages.
UPDATE plans SET module_keys = module_keys || 'knowledge'::text WHERE cardinality(module_keys) > 0 AND NOT 'knowledge' = ANY (module_keys);
