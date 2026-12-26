-- Orders that salespeople take at the customer, and how the store prepares them.

-- Made on the phone, once for each order. The same number a second time is the same order.
ALTER TABLE sales_orders ADD client_ref text;
CREATE UNIQUE INDEX sales_orders_client_ref ON sales_orders (company_id, client_ref);
-- An order at the normal price and within the credit limit goes to the store without asking a manager.
ALTER TABLE company_settings ADD field_orders_direct boolean NOT NULL DEFAULT true;

-- One round of taking an order's goods from the shelves. What was short then is another round later.
CREATE TABLE order_picks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  sales_order_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'picking' CHECK (status IN ('picking','done','cancelled')),
  delivery_note_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, sales_order_id) REFERENCES sales_orders(company_id, id),
  FOREIGN KEY (company_id, delivery_note_id) REFERENCES delivery_notes(company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES users(company_id, id)
);
-- Two people cannot prepare the same order at once.
CREATE UNIQUE INDEX order_picks_open ON order_picks (company_id, sales_order_id) WHERE status = 'picking';
CREATE INDEX order_picks_order ON order_picks (company_id, sales_order_id);
CREATE TABLE order_pick_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  pick_id uuid NOT NULL,
  sales_order_item_id uuid NOT NULL,
  -- Empty until someone looked for it. 0 = not found.
  quantity numeric(18,4) CHECK (quantity >= 0),
  UNIQUE (company_id, pick_id, sales_order_item_id),
  FOREIGN KEY (company_id, pick_id) REFERENCES order_picks(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, sales_order_item_id) REFERENCES sales_order_items(company_id, id) ON DELETE CASCADE
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['order_picks','order_pick_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO supply_app', t);
  END LOOP;
END $$;

-- A plan with a list of pages gets the new ones where it already has the pages they belong to. A plan without a list has everything.
UPDATE plans SET module_keys = module_keys || 'take_orders'::text WHERE 'sales_orders' = ANY (module_keys);
UPDATE plans SET module_keys = module_keys || 'store_orders'::text WHERE module_keys @> ARRAY['sales_orders','delivery_notes'];
