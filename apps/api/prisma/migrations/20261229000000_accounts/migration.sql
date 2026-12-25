-- Returns point at the line they return, so nothing is credited twice.
ALTER TABLE credit_note_items ADD COLUMN invoice_item_id uuid;
ALTER TABLE credit_note_items ADD CONSTRAINT credit_note_items_invoice_item_fkey FOREIGN KEY (company_id, invoice_item_id) REFERENCES invoice_items (company_id, id);
CREATE INDEX credit_note_items_invoice_item ON credit_note_items (company_id, invoice_item_id);
ALTER TABLE supplier_credit_items ADD COLUMN bill_item_id uuid, ADD COLUMN account_id uuid;
ALTER TABLE supplier_credit_items ADD CONSTRAINT supplier_credit_items_bill_item_fkey FOREIGN KEY (company_id, bill_item_id) REFERENCES bill_items (company_id, id);
ALTER TABLE supplier_credit_items ADD CONSTRAINT supplier_credit_items_account_fkey FOREIGN KEY (company_id, account_id) REFERENCES accounts (company_id, id);
CREATE INDEX supplier_credit_items_bill_item ON supplier_credit_items (company_id, bill_item_id);
CREATE INDEX supplier_credit_items_account ON supplier_credit_items (company_id, account_id);
ALTER TABLE supplier_credits ADD COLUMN goods_returned boolean NOT NULL DEFAULT true;
ALTER TABLE credit_notes ADD COLUMN salesman_id uuid;
ALTER TABLE credit_notes ADD CONSTRAINT credit_notes_salesman_fkey FOREIGN KEY (company_id, salesman_id) REFERENCES users (company_id, id);

ALTER TABLE payments_received ADD COLUMN notes text;
ALTER TABLE payments_made ADD COLUMN notes text;

-- Money given back to a customer, or received back from a supplier, out of an advance or a credit.
CREATE TABLE refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  number text NOT NULL,
  refund_date date NOT NULL,
  method text NOT NULL CHECK (method IN ('cash','bank','card')),
  amount numeric(18,4) NOT NULL CHECK (amount > 0),
  bank_account_id uuid NOT NULL,
  customer_id uuid, supplier_id uuid,
  payment_received_id uuid, credit_note_id uuid, payment_made_id uuid, supplier_credit_id uuid,
  reference text,
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','void')),
  void_reason text,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
  UNIQUE (company_id, id), UNIQUE (company_id, number),
  CHECK (num_nonnulls(customer_id, supplier_id) = 1),
  CHECK (num_nonnulls(payment_received_id, credit_note_id, payment_made_id, supplier_credit_id) = 1),
  FOREIGN KEY (company_id, bank_account_id) REFERENCES bank_accounts (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers (company_id, id),
  FOREIGN KEY (company_id, supplier_id) REFERENCES suppliers (company_id, id),
  FOREIGN KEY (company_id, payment_received_id) REFERENCES payments_received (company_id, id),
  FOREIGN KEY (company_id, credit_note_id) REFERENCES credit_notes (company_id, id),
  FOREIGN KEY (company_id, payment_made_id) REFERENCES payments_made (company_id, id),
  FOREIGN KEY (company_id, supplier_credit_id) REFERENCES supplier_credits (company_id, id)
);
CREATE INDEX refunds_customer ON refunds (company_id, customer_id);
CREATE INDEX refunds_supplier ON refunds (company_id, supplier_id);
CREATE INDEX refunds_bank ON refunds (company_id, bank_account_id);
CREATE INDEX refunds_payment_received ON refunds (company_id, payment_received_id);
CREATE INDEX refunds_credit_note ON refunds (company_id, credit_note_id);
CREATE INDEX refunds_payment_made ON refunds (company_id, payment_made_id);
CREATE INDEX refunds_supplier_credit ON refunds (company_id, supplier_credit_id);
ALTER TABLE refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE refunds FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON refunds USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
CREATE TRIGGER set_updated_at BEFORE UPDATE ON refunds FOR EACH ROW EXECUTE FUNCTION set_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON refunds TO supply_app;

-- One line of a bank statement matches one line of the ledger.
CREATE UNIQUE INDEX bank_transactions_line ON bank_transactions ((company_id::text), journal_line_id) WHERE journal_line_id IS NOT NULL;
CREATE INDEX journal_lines_account_recent ON journal_lines (company_id, account_id, journal_id);
CREATE INDEX cheques_due ON cheques (company_id, due_on) WHERE status IN ('pending','deposited');

-- A locked month locks everything before it. A closed day locks the sales and money of that day and before; bills
-- and journals of an earlier date can still be entered until the month is locked.
CREATE OR REPLACE FUNCTION guard_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE','DELETE') AND OLD.status = 'posted' THEN
    RAISE EXCEPTION 'Posted journals cannot be changed; reverse them instead' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW.status = 'posted' AND EXISTS (SELECT 1 FROM accounting_periods p WHERE p.company_id = NEW.company_id AND p.status = 'locked' AND NEW.journal_date <= p.ends_on) THEN
    RAISE EXCEPTION 'The accounting period for % is locked', NEW.journal_date USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'posted' AND NEW.source_type IN ('invoice','credit_note','payment_received','payment_made','refund','expense','transfer','cheque')
    AND EXISTS (SELECT 1 FROM day_closings d WHERE d.company_id = NEW.company_id AND d.deleted_at IS NULL AND NEW.journal_date <= d.closing_date) THEN
    RAISE EXCEPTION 'The day % is closed', NEW.journal_date USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE day_closings DROP CONSTRAINT day_closings_company_id_branch_id_closing_date_key;
CREATE UNIQUE INDEX day_closings_date ON day_closings ((company_id::text), closing_date) WHERE deleted_at IS NULL;

-- Companies made before this version get the same cash and bank accounts and numbering as new ones.
ALTER TABLE accounts NO FORCE ROW LEVEL SECURITY; ALTER TABLE bank_accounts NO FORCE ROW LEVEL SECURITY; ALTER TABLE number_sequences NO FORCE ROW LEVEL SECURITY; ALTER TABLE companies NO FORCE ROW LEVEL SECURITY;
INSERT INTO bank_accounts (company_id, account_id, name, kind)
  SELECT company_id, id, name, CASE system_key WHEN 'cash' THEN 'cash' WHEN 'petty_cash' THEN 'petty_cash' ELSE 'bank' END FROM accounts WHERE system_key IN ('cash','petty_cash','bank') ON CONFLICT DO NOTHING;
INSERT INTO number_sequences (company_id, document_type, prefix) SELECT id, 'refund', 'RF-' FROM companies ON CONFLICT DO NOTHING;
ALTER TABLE accounts FORCE ROW LEVEL SECURITY; ALTER TABLE bank_accounts FORCE ROW LEVEL SECURITY; ALTER TABLE number_sequences FORCE ROW LEVEL SECURITY; ALTER TABLE companies FORCE ROW LEVEL SECURITY;
