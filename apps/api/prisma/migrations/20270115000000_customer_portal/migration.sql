-- A page of their own for customers. Whoever has the link sees what this one customer may see.
CREATE TABLE customer_portals (
  customer_id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  token text NOT NULL,
  last_seen_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, customer_id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id)
);
CREATE INDEX customer_portals_company ON customer_portals (company_id, token);
ALTER TABLE customer_portals ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_portals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON customer_portals USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON customer_portals TO supply_app;

ALTER TABLE company_settings ADD portal_catalogue boolean NOT NULL DEFAULT true, ADD portal_prices boolean NOT NULL DEFAULT true, ADD portal_orders boolean NOT NULL DEFAULT true;
-- Set on an order that the customer placed. The same number a second time is the same order.
ALTER TABLE sales_orders ADD portal_ref uuid;
CREATE UNIQUE INDEX sales_orders_portal_ref ON sales_orders (company_id, portal_ref);
