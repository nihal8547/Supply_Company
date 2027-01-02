-- A second AI service to choose from. One of them works for the whole platform at a time; the other key waits.
ALTER TABLE platform_ai
  ADD COLUMN provider text NOT NULL DEFAULT 'anthropic' CHECK (provider IN ('anthropic','gemini')),
  ADD COLUMN gemini_key text, ADD COLUMN gemini_key_end text,
  -- What the key may be used for at most. Money in US dollars, days in UTC.
  ADD COLUMN day_limit numeric(12,2) NOT NULL DEFAULT 20 CHECK (day_limit > 0),
  ADD COLUMN month_limit numeric(12,2) NOT NULL DEFAULT 300 CHECK (month_limit > 0),
  ADD COLUMN company_calls int NOT NULL DEFAULT 600 CHECK (company_calls > 0),
  ADD COLUMN person_questions int NOT NULL DEFAULT 100 CHECK (person_questions > 0),
  ADD COLUMN chat_reads int NOT NULL DEFAULT 20 CHECK (chat_reads > 0),
  -- Set when the service refuses the key or does not answer, so that nobody keeps knocking.
  ADD COLUMN paused_until timestamptz;

-- Every call to the AI service is written down here before it is made. A company can read its own line and change nothing.
CREATE TABLE ai_use (
  day date NOT NULL,
  company_id uuid NOT NULL REFERENCES companies(id),
  calls int NOT NULL DEFAULT 0,
  stopped int NOT NULL DEFAULT 0,
  cost numeric(18,6) NOT NULL DEFAULT 0,
  PRIMARY KEY (day, company_id)
);
ALTER TABLE ai_use ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_use FORCE ROW LEVEL SECURITY;
CREATE POLICY platform ON ai_use USING (app_is_platform()) WITH CHECK (app_is_platform());
CREATE POLICY own_read ON ai_use FOR SELECT USING (company_id = app_company_id());
GRANT SELECT, INSERT, UPDATE ON ai_use TO supply_app;

-- What was spent before this table existed counts for the month too.
SELECT set_config('app.platform', 'on', true);
INSERT INTO ai_use (day, company_id, cost) SELECT usage_date, company_id, sum(cost) FROM usage_records WHERE metric = 'ai' GROUP BY 1, 2;
SELECT set_config('app.platform', '', true);
