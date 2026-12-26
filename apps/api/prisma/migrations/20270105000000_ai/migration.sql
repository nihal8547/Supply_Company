-- Questions to the assistant. A chat belongs to the person who asked, and nobody else can open it.
CREATE TABLE ai_chats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  user_id uuid NOT NULL,
  title text NOT NULL,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, user_id) REFERENCES users (company_id, id)
);
CREATE INDEX ai_chats_user ON ai_chats (company_id, user_id, updated_at DESC);

ALTER TABLE agent_runs ADD COLUMN model text, ADD COLUMN cached_tokens int NOT NULL DEFAULT 0, ADD COLUMN summary text;
CREATE INDEX agent_runs_list ON agent_runs (company_id, created_at DESC);
CREATE INDEX agent_runs_trigger ON agent_runs (company_id, trigger_id);
CREATE INDEX agent_runs_person ON agent_runs (company_id, created_by, created_at);

-- proposed: written down for a person to accept. The rest says how it ended.
ALTER TABLE agent_actions ADD COLUMN agent_key text, ADD COLUMN action_key text, ADD COLUMN title text, ADD COLUMN link text, ADD COLUMN decided_by uuid, ADD COLUMN decided_at timestamptz;
ALTER TABLE agent_actions DROP CONSTRAINT agent_actions_status_check, ADD CONSTRAINT agent_actions_status_check CHECK (status IN ('done','failed','proposed','working','dismissed'));
ALTER TABLE agent_actions ADD CONSTRAINT agent_actions_decided_fkey FOREIGN KEY (company_id, decided_by) REFERENCES users (company_id, id);
CREATE INDEX agent_actions_open ON agent_actions (company_id, created_at DESC) WHERE status = 'proposed';

CREATE TABLE ai_turns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  chat_id uuid NOT NULL,
  run_id uuid,
  question text NOT NULL,
  files text[] NOT NULL DEFAULT '{}',
  answer text,
  error text,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, chat_id) REFERENCES ai_chats (company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, run_id) REFERENCES agent_runs (company_id, id)
);
CREATE INDEX ai_turns_chat ON ai_turns (company_id, chat_id, created_at);

-- agent_due_at: when an agent should read the chat. It waits a little, because people send several messages in a row.
ALTER TABLE conversations ADD COLUMN agent_due_at timestamptz, ADD COLUMN agent_busy_at timestamptz, ADD COLUMN agent_read_at timestamptz;
CREATE INDEX conversations_agent ON conversations (agent_due_at) WHERE agent_due_at IS NOT NULL;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['ai_chats','ai_turns'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id())', t);
    EXECUTE format('CREATE TRIGGER set_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO supply_app', t);
  END LOOP;
END $$;

CREATE POLICY worker_read ON conversations FOR SELECT USING (current_setting('app.worker', true) = 'on');
CREATE OR REPLACE FUNCTION companies_with_work() RETURNS SETOF uuid LANGUAGE sql STABLE SET app.worker = 'on' AS $$
  SELECT company_id FROM outbox_events WHERE processed_at IS NULL AND attempts < 8
  UNION SELECT company_id FROM message_queue WHERE status = 'queued' AND send_after <= now()
  UNION SELECT company_id FROM conversations WHERE agent_due_at <= now()
$$;

-- A plan without an amount had no AI. Now that there is something to use, it starts with a small one.
ALTER TABLE plans ALTER COLUMN monthly_ai_budget SET DEFAULT 20;
UPDATE plans SET monthly_ai_budget = 20 WHERE monthly_ai_budget = 0;

-- Everyone may ask the assistant, because it only knows what the role allows. The two who look after money and sales see what the agents did.
INSERT INTO role_permissions (company_id, role_id, module_key, action)
  SELECT r.company_id, r.id, p.module_key, p.action FROM roles r JOIN permissions p ON p.action = 'view' AND (p.module_key = 'ask' OR (p.module_key = 'agent_activity' AND r.system_key IN ('sales_manager','accountant')))
  WHERE r.system_key IS NOT NULL AND r.deleted_at IS NULL ON CONFLICT DO NOTHING;
