-- What each salesperson should sell in a month, without tax.
CREATE TABLE sales_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  user_id uuid NOT NULL,
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  amount numeric(18,4) NOT NULL CHECK (amount > 0),
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id), UNIQUE (company_id, user_id, month),
  FOREIGN KEY (company_id, user_id) REFERENCES users (company_id, id)
);
CREATE INDEX sales_targets_month ON sales_targets (company_id, month);
ALTER TABLE sales_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_targets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON sales_targets USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
CREATE TRIGGER set_updated_at BEFORE UPDATE ON sales_targets FOR EACH ROW EXECUTE FUNCTION set_updated_at();
GRANT SELECT, INSERT, UPDATE, DELETE ON sales_targets TO supply_app;

-- The salesperson a payment counts for. Who took the money stays in collected_by.
ALTER TABLE payments_received ADD COLUMN salesman_id uuid;
ALTER TABLE payments_received ADD CONSTRAINT payments_received_salesman_fkey FOREIGN KEY (company_id, salesman_id) REFERENCES users (company_id, id);
CREATE INDEX payments_received_salesman ON payments_received (company_id, salesman_id, payment_date);
CREATE INDEX credit_notes_salesman ON credit_notes (company_id, salesman_id, doc_date);
