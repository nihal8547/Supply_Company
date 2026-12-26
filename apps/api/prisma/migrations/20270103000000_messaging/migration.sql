-- Messages wait here for approval ('draft'), for their turn ('queued'), or for a person who has to look at them.
ALTER TABLE message_queue DROP CONSTRAINT message_queue_status_check;
ALTER TABLE message_queue ADD CONSTRAINT message_queue_status_check CHECK (status IN ('draft','queued','sending','sent','failed','blocked','cancelled'));
ALTER TABLE message_queue
  ADD COLUMN via text NOT NULL DEFAULT 'whatsapp' CHECK (via IN ('whatsapp','email')),
  ADD COLUMN subject text, ADD COLUMN with_pdf boolean NOT NULL DEFAULT false, ADD COLUMN language text NOT NULL DEFAULT 'en',
  ADD COLUMN supplier_id uuid, ADD COLUMN conversation_id uuid, ADD COLUMN follow_up_id uuid,
  ADD COLUMN party_name text, ADD COLUMN document_number text,
  ADD COLUMN external_id text, ADD COLUMN sending_at timestamptz, ADD COLUMN sent_at timestamptz, ADD COLUMN note text;
ALTER TABLE message_queue ADD CONSTRAINT message_queue_supplier_fkey FOREIGN KEY (company_id, supplier_id) REFERENCES suppliers (company_id, id);
ALTER TABLE message_queue ADD CONSTRAINT message_queue_conversation_fkey FOREIGN KEY (company_id, conversation_id) REFERENCES conversations (company_id, id);
ALTER TABLE message_queue ADD CONSTRAINT message_queue_follow_up_fkey FOREIGN KEY (company_id, follow_up_id) REFERENCES follow_ups (company_id, id);
CREATE INDEX message_queue_list ON message_queue (company_id, created_at DESC);
CREATE INDEX message_queue_document ON message_queue (company_id, document_type, document_id);
CREATE INDEX message_queue_number_day ON message_queue (company_id, number_id, sent_at) WHERE sent_at IS NOT NULL;
CREATE UNIQUE INDEX message_queue_external ON message_queue (company_id, external_id) WHERE external_id IS NOT NULL;

ALTER TABLE messages
  ADD COLUMN attachment_id uuid, ADD COLUMN queue_id uuid, ADD COLUMN status text CHECK (status IN ('sent','delivered','read','failed')),
  ADD COLUMN file_name text, ADD COLUMN mime_type text, ADD COLUMN author_name text;
ALTER TABLE messages ADD CONSTRAINT messages_attachment_fkey FOREIGN KEY (company_id, attachment_id) REFERENCES attachments (company_id, id);
ALTER TABLE messages ADD CONSTRAINT messages_queue_fkey FOREIGN KEY (company_id, queue_id) REFERENCES message_queue (company_id, id);
CREATE INDEX messages_conversation ON messages (company_id, conversation_id, sent_at DESC, id);

ALTER TABLE conversations ADD COLUMN last_body text, ADD COLUMN last_direction text, ADD COLUMN last_inbound_at timestamptz, ADD COLUMN is_archived boolean NOT NULL DEFAULT false;
CREATE INDEX conversations_list ON conversations (company_id, is_archived, last_message_at DESC);
CREATE INDEX conversations_customer ON conversations (company_id, customer_id);

ALTER TABLE whatsapp_numbers ADD COLUMN label text, ADD COLUMN last_error text, ADD COLUMN connected_at timestamptz;
-- A number that was removed can be added again.
ALTER TABLE whatsapp_numbers DROP CONSTRAINT whatsapp_numbers_company_id_phone_key;
CREATE UNIQUE INDEX whatsapp_numbers_phone ON whatsapp_numbers (company_id, phone) WHERE deleted_at IS NULL;
ALTER TABLE sending_rules ADD COLUMN email_backup boolean NOT NULL DEFAULT true;
-- Consent and opt-out are looked up by address for every message.
ALTER TABLE contact_consents ADD COLUMN withdrawn_at timestamptz;

ALTER TABLE follow_ups ADD COLUMN is_auto boolean NOT NULL DEFAULT false;
CREATE INDEX follow_ups_due ON follow_ups (company_id, due_at) WHERE status = 'scheduled' AND is_auto;

-- "The customer says it is paid": a mark for staff, never a payment by itself.
CREATE TABLE payment_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  customer_id uuid NOT NULL, invoice_id uuid, message_id uuid, payment_id uuid,
  amount numeric(18,4) CHECK (amount > 0),
  paid_on date, method text CHECK (method IN ('cash','cheque','bank','card')), reference text, notes text,
  source text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff','agent')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','confirmed','dismissed')),
  decided_by uuid, decided_at timestamptz, decision_note text,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers (company_id, id),
  FOREIGN KEY (company_id, invoice_id) REFERENCES invoices (company_id, id),
  FOREIGN KEY (company_id, message_id) REFERENCES messages (company_id, id),
  FOREIGN KEY (company_id, payment_id) REFERENCES payments_received (company_id, id),
  FOREIGN KEY (company_id, decided_by) REFERENCES users (company_id, id)
);
CREATE INDEX payment_claims_open ON payment_claims (company_id, customer_id) WHERE status = 'open';
CREATE UNIQUE INDEX payment_claims_message ON payment_claims (company_id, message_id) WHERE message_id IS NOT NULL AND status <> 'dismissed';

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  user_id uuid NOT NULL, kind text NOT NULL, title text NOT NULL, body text, link text, read_at timestamptz,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, user_id) REFERENCES users (company_id, id)
);
CREATE INDEX notifications_user ON notifications (company_id, user_id, created_at DESC);
CREATE INDEX notifications_unread ON notifications (company_id, user_id) WHERE read_at IS NULL;

-- One row per company, job and day: a job runs once even with several servers.
CREATE TABLE job_runs (
  company_id uuid NOT NULL REFERENCES companies(id),
  job text NOT NULL, ran_on date NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, job, ran_on)
);

ALTER TABLE recurring_invoices ADD COLUMN name text, ADD COLUMN auto_submit boolean NOT NULL DEFAULT true, ADD COLUMN last_run_on date, ADD COLUMN last_invoice_id uuid, ADD COLUMN last_error text;
ALTER TABLE recurring_invoices ADD CONSTRAINT recurring_invoices_last_fkey FOREIGN KEY (company_id, last_invoice_id) REFERENCES invoices (company_id, id);
ALTER TABLE recurring_journals ADD COLUMN name text, ADD COLUMN every_n int NOT NULL DEFAULT 1 CHECK (every_n > 0), ADD COLUMN ends_on date, ADD COLUMN auto_submit boolean NOT NULL DEFAULT false, ADD COLUMN last_run_on date, ADD COLUMN last_journal_id uuid, ADD COLUMN last_error text;
ALTER TABLE recurring_journals ADD CONSTRAINT recurring_journals_last_fkey FOREIGN KEY (company_id, last_journal_id) REFERENCES journals (company_id, id);
ALTER TABLE recurring_invoices DROP CONSTRAINT recurring_invoices_period_check;
ALTER TABLE recurring_invoices ADD CONSTRAINT recurring_invoices_period_check CHECK (period IN ('day','week','month','year'));
CREATE INDEX recurring_invoices_due ON recurring_invoices (company_id, next_run_on) WHERE is_active AND deleted_at IS NULL;
CREATE INDEX recurring_journals_due ON recurring_journals (company_id, next_run_on) WHERE is_active AND deleted_at IS NULL;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['payment_claims','notifications','job_runs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO supply_app', t);
  END LOOP;
END $$;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON payment_claims FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- The worker has to know which companies have something to do. It gets their ids and nothing else.
CREATE POLICY worker_read ON outbox_events FOR SELECT USING (current_setting('app.worker', true) = 'on');
CREATE POLICY worker_read ON message_queue FOR SELECT USING (current_setting('app.worker', true) = 'on');
CREATE FUNCTION companies_with_work() RETURNS SETOF uuid LANGUAGE sql STABLE SET app.worker = 'on' AS $$
  SELECT company_id FROM outbox_events WHERE processed_at IS NULL AND attempts < 8
  UNION SELECT company_id FROM message_queue WHERE status = 'queued' AND send_after <= now()
$$;
REVOKE ALL ON FUNCTION companies_with_work() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION companies_with_work() TO supply_app;
