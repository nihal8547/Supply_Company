-- What spare parts and equipment need, and lists that people keep the way they set them.
ALTER TABLE items ADD part_number text, ADD warranty_months integer CHECK (warranty_months BETWEEN 1 AND 600);
ALTER TABLE company_settings ADD quotation_photos boolean NOT NULL DEFAULT false;

-- Items that can be given in place of each other. Every pair is kept once, the smaller id first.
CREATE TABLE item_alternatives (
  company_id uuid NOT NULL REFERENCES companies(id),
  item_id uuid NOT NULL,
  other_id uuid NOT NULL,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, item_id, other_id),
  CHECK (item_id < other_id),
  FOREIGN KEY (company_id, item_id) REFERENCES items(company_id, id),
  FOREIGN KEY (company_id, other_id) REFERENCES items(company_id, id)
);
CREATE INDEX item_alternatives_other ON item_alternatives (company_id, other_id);

CREATE TABLE saved_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  user_id uuid NOT NULL REFERENCES users(id),
  module text NOT NULL,
  name text NOT NULL,
  -- The filters, search and order as the page writes them in its address.
  query text NOT NULL,
  is_shared boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, user_id, module, name)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['item_alternatives', 'saved_views'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO supply_app', t);
  END LOOP;
END $$;
