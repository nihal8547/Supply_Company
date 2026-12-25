-- Webbea Supply: full schema.
--
-- Tenant tables are created through pg_temp.tenant_table(), so each one gets the same id,
-- company_id and audit columns, a composite (company_id, id) key, and row-level security.
-- Foreign keys between tenant tables are rewritten at the end to include company_id, so a
-- row can never point at another company's row (plain FK checks ignore row-level security).

CREATE EXTENSION IF NOT EXISTS pg_trgm;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supply_app') THEN
    CREATE ROLE supply_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;

-- Request context, set per transaction by the API.
CREATE FUNCTION app_company_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.company_id', true), '')::uuid $$;
CREATE FUNCTION app_is_platform() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.platform', true), '') = 'on' $$;

CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

---------------------------------------------------------------- Platform (no company)
CREATE TABLE currencies (
  code char(3) PRIMARY KEY, name text NOT NULL, symbol text NOT NULL,
  decimals smallint NOT NULL CHECK (decimals BETWEEN 0 AND 4), is_gcc boolean NOT NULL DEFAULT false
);
CREATE TABLE plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE,
  module_keys text[] NOT NULL DEFAULT '{}', -- empty = every module
  max_users int NOT NULL DEFAULT 10 CHECK (max_users > 0),
  max_whatsapp_numbers int NOT NULL DEFAULT 1 CHECK (max_whatsapp_numbers >= 0),
  monthly_ai_budget numeric(12,2) NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE platform_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  product_name text NOT NULL DEFAULT 'Webbea Supply', logo_url text,
  primary_color text NOT NULL DEFAULT '#0f766e' CHECK (primary_color ~ '^#[0-9a-fA-F]{6}$'),
  support_email text, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE modules (
  key text PRIMARY KEY, name text NOT NULL, group_key text NOT NULL,
  is_core boolean NOT NULL DEFAULT false, sort int NOT NULL
);
CREATE TABLE module_dependencies (
  module_key text NOT NULL REFERENCES modules(key) ON DELETE CASCADE,
  depends_on text NOT NULL REFERENCES modules(key) ON DELETE CASCADE,
  PRIMARY KEY (module_key, depends_on), CHECK (module_key <> depends_on)
);
CREATE TABLE permissions (
  module_key text NOT NULL REFERENCES modules(key) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('view','create','edit','delete','approve','send','export')),
  PRIMARY KEY (module_key, action)
);
CREATE TABLE companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, name_ar text,
  sector text NOT NULL DEFAULT 'general', cr_number text, tax_number text,
  country char(2) NOT NULL DEFAULT 'QA', email text, phone text, address text, logo_url text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
-- company_id is null only for platform admins.
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid REFERENCES companies(id),
  email text NOT NULL, name text NOT NULL, phone text, password_hash text NOT NULL,
  is_platform_admin boolean NOT NULL DEFAULT false, is_owner boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked')),
  must_change_password boolean NOT NULL DEFAULT false, language text NOT NULL DEFAULT 'en' CHECK (language IN ('en','ar')),
  failed_logins int NOT NULL DEFAULT 0, locked_until timestamptz, last_login_at timestamptz,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (company_id, id), CHECK (is_platform_admin = (company_id IS NULL)), CHECK (NOT (is_platform_admin AND is_owner))
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));
-- Indexed as text because Prisma would read a partial unique index on the plain column as "one user per company".
CREATE UNIQUE INDEX users_one_owner ON users ((company_id::text)) WHERE is_owner;
CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id uuid REFERENCES companies(id), token_hash text NOT NULL UNIQUE, ip text, user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(), last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL, revoked_at timestamptz
);
CREATE INDEX sessions_user ON sessions (user_id);

---------------------------------------------------------------- Helpers for tenant tables
CREATE FUNCTION pg_temp.tenant_table(name text, body text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('CREATE TABLE %I (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid NOT NULL REFERENCES companies(id),
    %s,
    created_by uuid, created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
    UNIQUE (company_id, id))', name, body);
END $$;

-- Columns shared by every sales and purchase document header.
CREATE FUNCTION pg_temp.doc_header(statuses text) RETURNS text LANGUAGE sql AS $$
  SELECT format('number text NOT NULL, branch_id uuid REFERENCES branches, doc_date date NOT NULL DEFAULT current_date,
    status text NOT NULL DEFAULT ''draft'' CHECK (status IN (%s)),
    currency char(3) NOT NULL REFERENCES currencies(code), exchange_rate numeric(18,8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
    subtotal numeric(18,4) NOT NULL DEFAULT 0, discount_total numeric(18,4) NOT NULL DEFAULT 0,
    tax_total numeric(18,4) NOT NULL DEFAULT 0, total numeric(18,4) NOT NULL DEFAULT 0 CHECK (total >= 0),
    notes text, terms text, ai_generated boolean NOT NULL DEFAULT false, void_reason text, voided_at timestamptz,
    UNIQUE (company_id, number)', statuses)
$$;
-- Columns shared by every document line. Name and price are snapshots.
CREATE FUNCTION pg_temp.doc_line(parent_col text, parent text) RETURNS text LANGUAGE sql AS $$
  SELECT format('%I uuid NOT NULL REFERENCES %I ON DELETE CASCADE, line_no int NOT NULL,
    item_id uuid REFERENCES items, variant_id uuid REFERENCES item_variants, description text NOT NULL,
    unit_id uuid REFERENCES units, unit_factor numeric(18,6) NOT NULL DEFAULT 1 CHECK (unit_factor > 0),
    quantity numeric(18,4) NOT NULL CHECK (quantity > 0), unit_price numeric(18,4) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
    discount_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
    tax_rate_id uuid REFERENCES tax_rates, tax_percent numeric(7,4) NOT NULL DEFAULT 0, tax_amount numeric(18,4) NOT NULL DEFAULT 0,
    line_total numeric(18,4) NOT NULL DEFAULT 0, UNIQUE (company_id, %I, line_no)', parent_col, parent, parent_col)
$$;

DO $schema$
DECLARE
  t text; r record; tenant_tables text[];
BEGIN
  ---------------------------------------------------------------- Company, access
  PERFORM pg_temp.tenant_table('branches', $b$name text NOT NULL, code text NOT NULL, address text, phone text,
    is_default boolean NOT NULL DEFAULT false, UNIQUE (company_id, code)$b$);
  PERFORM pg_temp.tenant_table('company_settings', $b$currency char(3) NOT NULL DEFAULT 'QAR' REFERENCES currencies(code),
    timezone text NOT NULL DEFAULT 'Asia/Qatar', fiscal_year_start_month smallint NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
    document_language text NOT NULL DEFAULT 'en' CHECK (document_language IN ('en','ar')),
    auto_approval_quotation boolean NOT NULL DEFAULT false, auto_approval_sales_order boolean NOT NULL DEFAULT false,
    auto_approval_purchase_order boolean NOT NULL DEFAULT false, agents_enabled boolean NOT NULL DEFAULT false,
    location_retention_days int NOT NULL DEFAULT 90 CHECK (location_retention_days BETWEEN 1 AND 365),
    location_interval_seconds int NOT NULL DEFAULT 30 CHECK (location_interval_seconds BETWEEN 10 AND 600),
    evolution_notice_ack_at timestamptz, UNIQUE (company_id)$b$);
  PERFORM pg_temp.tenant_table('subscriptions', $b$plan_id uuid NOT NULL REFERENCES plans(id), starts_on date NOT NULL DEFAULT current_date,
    ends_on date, UNIQUE (company_id)$b$);
  PERFORM pg_temp.tenant_table('usage_records', $b$usage_date date NOT NULL DEFAULT current_date, metric text NOT NULL,
    quantity numeric(18,4) NOT NULL DEFAULT 0, cost numeric(18,6) NOT NULL DEFAULT 0, UNIQUE (company_id, usage_date, metric)$b$);
  PERFORM pg_temp.tenant_table('support_access', $b$granted_by uuid NOT NULL, reason text NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz$b$);
  PERFORM pg_temp.tenant_table('roles', $b$name text NOT NULL, description text, system_key text, own_records_only boolean NOT NULL DEFAULT false,
    can_see_cost boolean NOT NULL DEFAULT false, approve_limit numeric(18,4), -- null = no limit
    branch_ids uuid[] NOT NULL DEFAULT '{}', UNIQUE (company_id, name)$b$);
  PERFORM pg_temp.tenant_table('role_permissions', $b$role_id uuid NOT NULL REFERENCES roles ON DELETE CASCADE, module_key text NOT NULL, action text NOT NULL,
    FOREIGN KEY (module_key, action) REFERENCES permissions(module_key, action) ON DELETE CASCADE, UNIQUE (company_id, role_id, module_key, action)$b$);
  PERFORM pg_temp.tenant_table('user_roles', $b$user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, role_id uuid NOT NULL REFERENCES roles,
    UNIQUE (company_id, user_id, role_id)$b$);
  PERFORM pg_temp.tenant_table('company_modules', $b$module_key text NOT NULL REFERENCES modules(key) ON DELETE CASCADE,
    state text NOT NULL DEFAULT 'enabled' CHECK (state IN ('enabled','hidden','disabled')), sort int, UNIQUE (company_id, module_key)$b$);
  PERFORM pg_temp.tenant_table('sidebar_items', $b$user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, module_key text NOT NULL REFERENCES modules(key) ON DELETE CASCADE,
    is_favourite boolean NOT NULL DEFAULT true, sort int NOT NULL DEFAULT 0, UNIQUE (company_id, user_id, module_key)$b$);
  PERFORM pg_temp.tenant_table('currency_changes', $b$from_currency char(3) NOT NULL REFERENCES currencies(code), to_currency char(3) NOT NULL REFERENCES currencies(code),
    rate numeric(18,8) NOT NULL CHECK (rate > 0), effective_on date NOT NULL$b$);

  ---------------------------------------------------------------- Accounts masters (used by items and documents)
  PERFORM pg_temp.tenant_table('accounts', $b$code text NOT NULL, name text NOT NULL, name_ar text,
    type text NOT NULL CHECK (type IN ('asset','liability','equity','income','expense')), system_key text, parent_id uuid REFERENCES accounts,
    is_active boolean NOT NULL DEFAULT true, UNIQUE (company_id, code), UNIQUE (company_id, system_key)$b$);
  PERFORM pg_temp.tenant_table('tax_rates', $b$name text NOT NULL, percent numeric(7,4) NOT NULL CHECK (percent BETWEEN 0 AND 100),
    is_default boolean NOT NULL DEFAULT false, is_active boolean NOT NULL DEFAULT true, UNIQUE (company_id, name)$b$);
  PERFORM pg_temp.tenant_table('exchange_rates', $b$currency char(3) NOT NULL REFERENCES currencies(code), rate_date date NOT NULL,
    rate numeric(18,8) NOT NULL CHECK (rate > 0), UNIQUE (company_id, currency, rate_date)$b$);

  ---------------------------------------------------------------- Items, stock
  PERFORM pg_temp.tenant_table('categories', $b$name text NOT NULL, parent_id uuid REFERENCES categories, track_expiry_default boolean NOT NULL DEFAULT false, UNIQUE (company_id, name)$b$);
  PERFORM pg_temp.tenant_table('brands', $b$name text NOT NULL, UNIQUE (company_id, name)$b$);
  PERFORM pg_temp.tenant_table('units', $b$name text NOT NULL, symbol text NOT NULL, allow_fraction boolean NOT NULL DEFAULT false, UNIQUE (company_id, name)$b$);
  PERFORM pg_temp.tenant_table('items', $b$sku text NOT NULL, name text NOT NULL, name_ar text, description text,
    category_id uuid NOT NULL REFERENCES categories, brand_id uuid REFERENCES brands, base_unit_id uuid NOT NULL REFERENCES units,
    selling_price numeric(18,4) NOT NULL CHECK (selling_price > 0), purchase_price numeric(18,4) NOT NULL CHECK (purchase_price > 0),
    average_cost numeric(18,6) NOT NULL DEFAULT 0, track_expiry boolean NOT NULL, track_stock boolean NOT NULL DEFAULT true,
    shelf_life_days int CHECK (shelf_life_days > 0), storage text CHECK (storage IN ('dry','chilled','frozen')), origin_country char(2),
    weight_kg numeric(18,4), length_cm numeric(12,2), width_cm numeric(12,2), height_cm numeric(12,2), hs_code text, photo_url text,
    reorder_level numeric(18,4) NOT NULL DEFAULT 0, reorder_quantity numeric(18,4) NOT NULL DEFAULT 0,
    tax_rate_id uuid REFERENCES tax_rates, sales_account_id uuid REFERENCES accounts, purchase_account_id uuid REFERENCES accounts,
    is_active boolean NOT NULL DEFAULT true, import_job_id uuid, UNIQUE (company_id, sku)$b$);
  PERFORM pg_temp.tenant_table('item_variants', $b$item_id uuid NOT NULL REFERENCES items ON DELETE CASCADE, sku text NOT NULL, name text NOT NULL,
    attributes jsonb NOT NULL DEFAULT '{}', selling_price numeric(18,4) CHECK (selling_price > 0), purchase_price numeric(18,4) CHECK (purchase_price > 0),
    is_active boolean NOT NULL DEFAULT true, UNIQUE (company_id, sku)$b$);
  PERFORM pg_temp.tenant_table('unit_conversions', $b$item_id uuid NOT NULL REFERENCES items ON DELETE CASCADE, unit_id uuid NOT NULL REFERENCES units,
    factor numeric(18,6) NOT NULL CHECK (factor > 0), UNIQUE (company_id, item_id, unit_id)$b$);
  PERFORM pg_temp.tenant_table('item_unit_prices', $b$item_id uuid NOT NULL REFERENCES items ON DELETE CASCADE, unit_id uuid NOT NULL REFERENCES units,
    selling_price numeric(18,4) NOT NULL CHECK (selling_price > 0), UNIQUE (company_id, item_id, unit_id)$b$);
  PERFORM pg_temp.tenant_table('item_barcodes', $b$item_id uuid NOT NULL REFERENCES items ON DELETE CASCADE, variant_id uuid REFERENCES item_variants,
    unit_id uuid REFERENCES units, barcode text NOT NULL, UNIQUE (company_id, barcode)$b$);
  PERFORM pg_temp.tenant_table('item_price_history', $b$item_id uuid NOT NULL REFERENCES items ON DELETE CASCADE, field text NOT NULL CHECK (field IN ('selling_price','purchase_price')),
    old_value numeric(18,4), new_value numeric(18,4) NOT NULL$b$);
  PERFORM pg_temp.tenant_table('import_jobs', $b$entity text NOT NULL, file_name text NOT NULL, status text NOT NULL DEFAULT 'validated' CHECK (status IN ('validated','imported','undone','failed')),
    on_existing text NOT NULL DEFAULT 'skip' CHECK (on_existing IN ('skip','update')), total_rows int NOT NULL DEFAULT 0, ok_rows int NOT NULL DEFAULT 0, error_rows int NOT NULL DEFAULT 0$b$);
  PERFORM pg_temp.tenant_table('import_rows', $b$job_id uuid NOT NULL REFERENCES import_jobs ON DELETE CASCADE, row_no int NOT NULL, data jsonb NOT NULL,
    status text NOT NULL CHECK (status IN ('ok','error','existing','imported','skipped')), errors text[] NOT NULL DEFAULT '{}', record_id uuid, UNIQUE (company_id, job_id, row_no)$b$);
  PERFORM pg_temp.tenant_table('price_lists', $b$name text NOT NULL, currency char(3) NOT NULL REFERENCES currencies(code), valid_from date, valid_to date,
    is_active boolean NOT NULL DEFAULT true, CHECK (valid_to >= valid_from), UNIQUE (company_id, name)$b$);
  PERFORM pg_temp.tenant_table('price_list_items', $b$price_list_id uuid NOT NULL REFERENCES price_lists ON DELETE CASCADE, item_id uuid NOT NULL REFERENCES items ON DELETE CASCADE,
    unit_id uuid NOT NULL REFERENCES units, min_quantity numeric(18,4) NOT NULL DEFAULT 1 CHECK (min_quantity > 0), price numeric(18,4) NOT NULL CHECK (price > 0),
    UNIQUE (company_id, price_list_id, item_id, unit_id, min_quantity)$b$);

  ---------------------------------------------------------------- CRM
  PERFORM pg_temp.tenant_table('customer_groups', $b$name text NOT NULL, price_list_id uuid REFERENCES price_lists, UNIQUE (company_id, name)$b$);
  PERFORM pg_temp.tenant_table('customers', $b$code text NOT NULL, name text NOT NULL, name_ar text, group_id uuid REFERENCES customer_groups, price_list_id uuid REFERENCES price_lists,
    email text, phone text, whatsapp text, cr_number text, tax_number text, payment_terms_days int NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0),
    credit_limit numeric(18,4) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0), document_language text CHECK (document_language IN ('en','ar')),
    salesman_id uuid REFERENCES users, branch_id uuid REFERENCES branches, notes text, is_active boolean NOT NULL DEFAULT true, UNIQUE (company_id, code)$b$);
  PERFORM pg_temp.tenant_table('suppliers', $b$code text NOT NULL, name text NOT NULL, email text, phone text, whatsapp text, cr_number text, tax_number text, address text,
    group_name text, currency char(3) REFERENCES currencies(code), payment_terms_days int NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0), lead_time_days int NOT NULL DEFAULT 0,
    notes text, is_active boolean NOT NULL DEFAULT true, UNIQUE (company_id, code)$b$);
  PERFORM pg_temp.tenant_table('contacts', $b$customer_id uuid REFERENCES customers ON DELETE CASCADE, supplier_id uuid REFERENCES suppliers ON DELETE CASCADE,
    name text NOT NULL, designation text, email text, phone text, whatsapp text, is_primary boolean NOT NULL DEFAULT false, CHECK (num_nonnulls(customer_id, supplier_id) = 1)$b$);
  PERFORM pg_temp.tenant_table('addresses', $b$customer_id uuid NOT NULL REFERENCES customers ON DELETE CASCADE, label text NOT NULL, line1 text NOT NULL, city text, country char(2) NOT NULL DEFAULT 'QA',
    latitude numeric(9,6), longitude numeric(9,6), is_default boolean NOT NULL DEFAULT false$b$);
  PERFORM pg_temp.tenant_table('enquiries', $b$number text NOT NULL, customer_id uuid REFERENCES customers, contact_name text, contact_phone text, source text NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual','whatsapp','email','website','phone','walk_in')), status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','in_progress','quoted','won','lost')),
    assigned_to uuid REFERENCES users, subject text NOT NULL, notes text, lost_reason text, ai_generated boolean NOT NULL DEFAULT false, UNIQUE (company_id, number)$b$);
  PERFORM pg_temp.tenant_table('enquiry_items', $b$enquiry_id uuid NOT NULL REFERENCES enquiries ON DELETE CASCADE, line_no int NOT NULL, item_id uuid REFERENCES items, unit_id uuid REFERENCES units,
    description text NOT NULL, quantity numeric(18,4) NOT NULL CHECK (quantity > 0), confidence numeric(4,3), UNIQUE (company_id, enquiry_id, line_no)$b$);
  PERFORM pg_temp.tenant_table('tasks', $b$title text NOT NULL, notes text, due_at timestamptz, assigned_to uuid REFERENCES users, status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','cancelled')),
    entity_type text, entity_id uuid$b$);
  PERFORM pg_temp.tenant_table('activities', $b$entity_type text NOT NULL, entity_id uuid NOT NULL, kind text NOT NULL, body text NOT NULL, data jsonb$b$);

  ---------------------------------------------------------------- Warehouses, fleet masters
  PERFORM pg_temp.tenant_table('vehicles', $b$registration text NOT NULL, name text NOT NULL, kind text NOT NULL DEFAULT 'van', capacity_kg numeric(18,4),
    is_active boolean NOT NULL DEFAULT true, UNIQUE (company_id, registration)$b$);
  PERFORM pg_temp.tenant_table('drivers', $b$user_id uuid REFERENCES users, name text NOT NULL, phone text, licence_number text, licence_expires_on date,
    tracking_consent_at timestamptz, is_active boolean NOT NULL DEFAULT true$b$);
  PERFORM pg_temp.tenant_table('warehouses', $b$name text NOT NULL, code text NOT NULL, branch_id uuid REFERENCES branches, vehicle_id uuid REFERENCES vehicles, -- a van is a warehouse
    is_active boolean NOT NULL DEFAULT true, UNIQUE (company_id, code)$b$);
  PERFORM pg_temp.tenant_table('batches', $b$item_id uuid NOT NULL REFERENCES items, batch_number text NOT NULL, manufactured_on date, expires_on date, CHECK (expires_on >= manufactured_on), UNIQUE (company_id, item_id, batch_number)$b$);
  PERFORM pg_temp.tenant_table('stock_movements', $b$item_id uuid NOT NULL REFERENCES items, variant_id uuid REFERENCES item_variants, warehouse_id uuid NOT NULL REFERENCES warehouses, batch_id uuid REFERENCES batches,
    quantity numeric(18,4) NOT NULL CHECK (quantity <> 0), unit_cost numeric(18,6) NOT NULL DEFAULT 0, reason text NOT NULL, source_type text NOT NULL, source_id uuid NOT NULL,
    moved_at timestamptz NOT NULL DEFAULT now()$b$);
  PERFORM pg_temp.tenant_table('stock_balances', $b$item_id uuid NOT NULL REFERENCES items, variant_id uuid REFERENCES item_variants, warehouse_id uuid NOT NULL REFERENCES warehouses, batch_id uuid REFERENCES batches,
    quantity numeric(18,4) NOT NULL DEFAULT 0 CHECK (quantity >= 0), UNIQUE NULLS NOT DISTINCT (company_id, item_id, variant_id, warehouse_id, batch_id)$b$);
  PERFORM pg_temp.tenant_table('stock_transfers', $b$number text NOT NULL, from_warehouse_id uuid NOT NULL REFERENCES warehouses, to_warehouse_id uuid NOT NULL REFERENCES warehouses,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','completed','void')), transfer_date date NOT NULL DEFAULT current_date, notes text, CHECK (from_warehouse_id <> to_warehouse_id), UNIQUE (company_id, number)$b$);
  PERFORM pg_temp.tenant_table('stock_transfer_items', $b$transfer_id uuid NOT NULL REFERENCES stock_transfers ON DELETE CASCADE, line_no int NOT NULL, item_id uuid NOT NULL REFERENCES items, batch_id uuid REFERENCES batches,
    quantity numeric(18,4) NOT NULL CHECK (quantity > 0), UNIQUE (company_id, transfer_id, line_no)$b$);
  PERFORM pg_temp.tenant_table('stock_counts', $b$number text NOT NULL, kind text NOT NULL DEFAULT 'count' CHECK (kind IN ('count','adjustment','opening')), warehouse_id uuid NOT NULL REFERENCES warehouses, count_date date NOT NULL DEFAULT current_date,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','void')), reason text, UNIQUE (company_id, number)$b$);
  PERFORM pg_temp.tenant_table('stock_count_items', $b$count_id uuid NOT NULL REFERENCES stock_counts ON DELETE CASCADE, line_no int NOT NULL, item_id uuid NOT NULL REFERENCES items, batch_id uuid REFERENCES batches,
    system_quantity numeric(18,4) NOT NULL DEFAULT 0, counted_quantity numeric(18,4) NOT NULL CHECK (counted_quantity >= 0), unit_cost numeric(18,6), UNIQUE (company_id, count_id, line_no)$b$);

  ---------------------------------------------------------------- Sales
  PERFORM pg_temp.tenant_table('quotations', pg_temp.doc_header($s$'draft','pending_approval','approved','sent','accepted','rejected','expired','converted','cancelled'$s$) ||
    ', customer_id uuid NOT NULL REFERENCES customers, enquiry_id uuid REFERENCES enquiries, salesman_id uuid REFERENCES users, valid_until date, version int NOT NULL DEFAULT 1, previous_version_id uuid REFERENCES quotations, margin_percent numeric(9,4)');
  PERFORM pg_temp.tenant_table('quotation_items', pg_temp.doc_line('quotation_id','quotations') || ', unit_cost numeric(18,6) NOT NULL DEFAULT 0');
  PERFORM pg_temp.tenant_table('sales_orders', pg_temp.doc_header($s$'draft','pending_approval','approved','partially_delivered','delivered','invoiced','cancelled'$s$) ||
    ', customer_id uuid NOT NULL REFERENCES customers, quotation_id uuid REFERENCES quotations, salesman_id uuid REFERENCES users, warehouse_id uuid REFERENCES warehouses, customer_reference text, delivery_date date, margin_percent numeric(9,4)');
  PERFORM pg_temp.tenant_table('sales_order_items', pg_temp.doc_line('sales_order_id','sales_orders') || ', delivered_quantity numeric(18,4) NOT NULL DEFAULT 0, invoiced_quantity numeric(18,4) NOT NULL DEFAULT 0, unit_cost numeric(18,6) NOT NULL DEFAULT 0');
  PERFORM pg_temp.tenant_table('stock_reservations', $b$sales_order_item_id uuid NOT NULL REFERENCES sales_order_items ON DELETE CASCADE, item_id uuid NOT NULL REFERENCES items, warehouse_id uuid NOT NULL REFERENCES warehouses,
    quantity numeric(18,4) NOT NULL CHECK (quantity >= 0), UNIQUE (company_id, sales_order_item_id, warehouse_id)$b$);
  PERFORM pg_temp.tenant_table('routes', $b$name text NOT NULL, salesman_id uuid REFERENCES users, weekdays smallint[] NOT NULL DEFAULT '{}', is_active boolean NOT NULL DEFAULT true, UNIQUE (company_id, name)$b$);
  PERFORM pg_temp.tenant_table('route_stops', $b$route_id uuid NOT NULL REFERENCES routes ON DELETE CASCADE, customer_id uuid NOT NULL REFERENCES customers, position int NOT NULL, UNIQUE (company_id, route_id, customer_id)$b$);
  PERFORM pg_temp.tenant_table('route_visits', $b$route_id uuid NOT NULL REFERENCES routes, customer_id uuid NOT NULL REFERENCES customers, visited_at timestamptz NOT NULL DEFAULT now(), outcome text NOT NULL, notes text$b$);
  PERFORM pg_temp.tenant_table('trips', $b$number text NOT NULL, trip_date date NOT NULL DEFAULT current_date, vehicle_id uuid NOT NULL REFERENCES vehicles, driver_id uuid NOT NULL REFERENCES drivers, route_id uuid REFERENCES routes,
    status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_progress','completed','cancelled')), started_at timestamptz, ended_at timestamptz, UNIQUE (company_id, number)$b$);
  PERFORM pg_temp.tenant_table('delivery_notes', $b$number text NOT NULL, customer_id uuid NOT NULL REFERENCES customers, sales_order_id uuid REFERENCES sales_orders, warehouse_id uuid NOT NULL REFERENCES warehouses, driver_id uuid REFERENCES drivers, driver_name text,
    doc_date date NOT NULL DEFAULT current_date, status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','dispatched','delivered','void')), delivered_at timestamptz, received_by text, signature_url text, photo_url text,
    latitude numeric(9,6), longitude numeric(9,6), notes text, void_reason text, UNIQUE (company_id, number)$b$);
  PERFORM pg_temp.tenant_table('delivery_note_items', $b$delivery_note_id uuid NOT NULL REFERENCES delivery_notes ON DELETE CASCADE, line_no int NOT NULL, sales_order_item_id uuid REFERENCES sales_order_items, item_id uuid NOT NULL REFERENCES items,
    unit_id uuid REFERENCES units, unit_factor numeric(18,6) NOT NULL DEFAULT 1, batch_id uuid REFERENCES batches, quantity numeric(18,4) NOT NULL CHECK (quantity > 0), UNIQUE (company_id, delivery_note_id, line_no)$b$);
  PERFORM pg_temp.tenant_table('trip_stops', $b$trip_id uuid NOT NULL REFERENCES trips ON DELETE CASCADE, position int NOT NULL, customer_id uuid NOT NULL REFERENCES customers, delivery_note_id uuid REFERENCES delivery_notes,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','arrived','done','failed')), arrived_at timestamptz, notes text, UNIQUE (company_id, trip_id, position)$b$);
  PERFORM pg_temp.tenant_table('invoices', pg_temp.doc_header($s$'draft','pending_approval','posted','void'$s$) ||
    ', customer_id uuid NOT NULL REFERENCES customers, quotation_id uuid REFERENCES quotations, sales_order_id uuid REFERENCES sales_orders, delivery_note_id uuid REFERENCES delivery_notes, salesman_id uuid REFERENCES users,
     warehouse_id uuid REFERENCES warehouses, trip_id uuid REFERENCES trips, is_van_sale boolean NOT NULL DEFAULT false, client_ref text, due_date date NOT NULL, amount_paid numeric(18,4) NOT NULL DEFAULT 0, posted_at timestamptz, is_disputed boolean NOT NULL DEFAULT false,
     e_invoice_status text, e_invoice_uuid text, e_invoice_qr text, CHECK (amount_paid BETWEEN 0 AND total), UNIQUE (company_id, client_ref)');
  PERFORM pg_temp.tenant_table('invoice_items', pg_temp.doc_line('invoice_id','invoices') || ', sales_order_item_id uuid REFERENCES sales_order_items, batch_id uuid REFERENCES batches, unit_cost numeric(18,6) NOT NULL DEFAULT 0');
  PERFORM pg_temp.tenant_table('recurring_invoices', $b$template_invoice_id uuid NOT NULL REFERENCES invoices, every_n int NOT NULL DEFAULT 1 CHECK (every_n > 0), period text NOT NULL CHECK (period IN ('day','week','month')), next_run_on date NOT NULL, ends_on date, is_active boolean NOT NULL DEFAULT true$b$);
  PERFORM pg_temp.tenant_table('credit_notes', pg_temp.doc_header($s$'draft','posted','void'$s$) || ', customer_id uuid NOT NULL REFERENCES customers, invoice_id uuid REFERENCES invoices, warehouse_id uuid REFERENCES warehouses, reason text NOT NULL, restock boolean NOT NULL DEFAULT true, amount_applied numeric(18,4) NOT NULL DEFAULT 0');
  PERFORM pg_temp.tenant_table('credit_note_items', pg_temp.doc_line('credit_note_id','credit_notes') || ', batch_id uuid REFERENCES batches, unit_cost numeric(18,6) NOT NULL DEFAULT 0');

  ---------------------------------------------------------------- Accounts
  PERFORM pg_temp.tenant_table('accounting_periods', $b$starts_on date NOT NULL, ends_on date NOT NULL, status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','locked')), locked_by uuid, locked_at timestamptz, CHECK (ends_on >= starts_on), UNIQUE (company_id, starts_on)$b$);
  PERFORM pg_temp.tenant_table('journals', $b$number text NOT NULL, journal_date date NOT NULL, memo text NOT NULL, source_type text NOT NULL DEFAULT 'manual', source_id uuid,
    status text NOT NULL DEFAULT 'posted' CHECK (status IN ('draft','posted')), reverses_id uuid REFERENCES journals, UNIQUE (company_id, number)$b$);
  PERFORM pg_temp.tenant_table('journal_lines', $b$journal_id uuid NOT NULL REFERENCES journals ON DELETE CASCADE, account_id uuid NOT NULL REFERENCES accounts, customer_id uuid REFERENCES customers, supplier_id uuid REFERENCES suppliers,
    description text, debit numeric(18,4) NOT NULL DEFAULT 0 CHECK (debit >= 0), credit numeric(18,4) NOT NULL DEFAULT 0 CHECK (credit >= 0), CHECK ((debit = 0) <> (credit = 0))$b$);
  PERFORM pg_temp.tenant_table('recurring_journals', $b$template_journal_id uuid NOT NULL REFERENCES journals, period text NOT NULL CHECK (period IN ('week','month','year')), next_run_on date NOT NULL, is_active boolean NOT NULL DEFAULT true$b$);
  PERFORM pg_temp.tenant_table('bank_accounts', $b$account_id uuid NOT NULL REFERENCES accounts, name text NOT NULL, kind text NOT NULL CHECK (kind IN ('bank','cash','petty_cash','van_cash')), bank_name text, iban text, is_active boolean NOT NULL DEFAULT true, UNIQUE (company_id, name)$b$);
  PERFORM pg_temp.tenant_table('bank_transactions', $b$bank_account_id uuid NOT NULL REFERENCES bank_accounts, transaction_date date NOT NULL, description text NOT NULL, reference text, amount numeric(18,4) NOT NULL CHECK (amount <> 0),
    journal_line_id uuid REFERENCES journal_lines, reconciled_at timestamptz$b$);
  PERFORM pg_temp.tenant_table('cheques', $b$direction text NOT NULL CHECK (direction IN ('received','issued')), cheque_number text NOT NULL, bank_name text NOT NULL, amount numeric(18,4) NOT NULL CHECK (amount > 0), due_on date NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','deposited','cleared','bounced','cancelled')), customer_id uuid REFERENCES customers, supplier_id uuid REFERENCES suppliers, bank_account_id uuid REFERENCES bank_accounts, cleared_on date$b$);
  PERFORM pg_temp.tenant_table('payments_received', $b$number text NOT NULL, customer_id uuid NOT NULL REFERENCES customers, payment_date date NOT NULL DEFAULT current_date, method text NOT NULL CHECK (method IN ('cash','cheque','bank','card')),
    amount numeric(18,4) NOT NULL CHECK (amount > 0), currency char(3) NOT NULL REFERENCES currencies(code), exchange_rate numeric(18,8) NOT NULL DEFAULT 1, bank_account_id uuid REFERENCES bank_accounts, cheque_id uuid REFERENCES cheques, trip_id uuid REFERENCES trips,
    collected_by uuid REFERENCES users, reference text, client_ref text, status text NOT NULL DEFAULT 'posted' CHECK (status IN ('draft','posted','void')), void_reason text, UNIQUE (company_id, number), UNIQUE (company_id, client_ref)$b$);
  PERFORM pg_temp.tenant_table('payment_allocations', $b$payment_id uuid REFERENCES payments_received ON DELETE CASCADE, credit_note_id uuid REFERENCES credit_notes ON DELETE CASCADE, invoice_id uuid NOT NULL REFERENCES invoices,
    amount numeric(18,4) NOT NULL CHECK (amount > 0), CHECK (num_nonnulls(payment_id, credit_note_id) = 1)$b$);

  ---------------------------------------------------------------- Purchases
  PERFORM pg_temp.tenant_table('supplier_items', $b$supplier_id uuid NOT NULL REFERENCES suppliers ON DELETE CASCADE, item_id uuid NOT NULL REFERENCES items ON DELETE CASCADE, supplier_code text, price numeric(18,4) CHECK (price > 0), min_quantity numeric(18,4) NOT NULL DEFAULT 1,
    is_preferred boolean NOT NULL DEFAULT false, UNIQUE (company_id, supplier_id, item_id)$b$);
  PERFORM pg_temp.tenant_table('purchase_orders', pg_temp.doc_header($s$'draft','pending_approval','approved','sent','partially_received','received','billed','cancelled'$s$) || ', supplier_id uuid NOT NULL REFERENCES suppliers, sales_order_id uuid REFERENCES sales_orders, warehouse_id uuid REFERENCES warehouses, expected_on date');
  PERFORM pg_temp.tenant_table('purchase_order_items', pg_temp.doc_line('purchase_order_id','purchase_orders') || ', received_quantity numeric(18,4) NOT NULL DEFAULT 0, billed_quantity numeric(18,4) NOT NULL DEFAULT 0');
  PERFORM pg_temp.tenant_table('goods_receipts', $b$number text NOT NULL, supplier_id uuid NOT NULL REFERENCES suppliers, purchase_order_id uuid REFERENCES purchase_orders, warehouse_id uuid NOT NULL REFERENCES warehouses, doc_date date NOT NULL DEFAULT current_date,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','void')), supplier_reference text, landed_cost numeric(18,4) NOT NULL DEFAULT 0 CHECK (landed_cost >= 0), notes text, void_reason text, UNIQUE (company_id, number)$b$);
  PERFORM pg_temp.tenant_table('goods_receipt_items', $b$goods_receipt_id uuid NOT NULL REFERENCES goods_receipts ON DELETE CASCADE, line_no int NOT NULL, purchase_order_item_id uuid REFERENCES purchase_order_items, item_id uuid NOT NULL REFERENCES items, unit_id uuid REFERENCES units,
    unit_factor numeric(18,6) NOT NULL DEFAULT 1, batch_id uuid REFERENCES batches, quantity numeric(18,4) NOT NULL CHECK (quantity >= 0), damaged_quantity numeric(18,4) NOT NULL DEFAULT 0 CHECK (damaged_quantity >= 0), unit_cost numeric(18,6) NOT NULL CHECK (unit_cost >= 0), UNIQUE (company_id, goods_receipt_id, line_no)$b$);
  PERFORM pg_temp.tenant_table('bills', pg_temp.doc_header($s$'draft','posted','void'$s$) || ', supplier_id uuid NOT NULL REFERENCES suppliers, purchase_order_id uuid REFERENCES purchase_orders, goods_receipt_id uuid REFERENCES goods_receipts, supplier_invoice_number text NOT NULL, due_date date NOT NULL,
     amount_paid numeric(18,4) NOT NULL DEFAULT 0, match_status text CHECK (match_status IN (''matched'',''mismatch'')), posted_at timestamptz, CHECK (amount_paid BETWEEN 0 AND total), UNIQUE (company_id, supplier_id, supplier_invoice_number)');
  PERFORM pg_temp.tenant_table('bill_items', pg_temp.doc_line('bill_id','bills') || ', goods_receipt_item_id uuid REFERENCES goods_receipt_items, account_id uuid REFERENCES accounts');
  PERFORM pg_temp.tenant_table('payments_made', $b$number text NOT NULL, supplier_id uuid NOT NULL REFERENCES suppliers, payment_date date NOT NULL DEFAULT current_date, method text NOT NULL CHECK (method IN ('cash','cheque','bank','card')), amount numeric(18,4) NOT NULL CHECK (amount > 0),
    currency char(3) NOT NULL REFERENCES currencies(code), exchange_rate numeric(18,8) NOT NULL DEFAULT 1, bank_account_id uuid REFERENCES bank_accounts, cheque_id uuid REFERENCES cheques, reference text, status text NOT NULL DEFAULT 'posted' CHECK (status IN ('draft','posted','void')), void_reason text, UNIQUE (company_id, number)$b$);
  PERFORM pg_temp.tenant_table('supplier_credits', pg_temp.doc_header($s$'draft','posted','void'$s$) || ', supplier_id uuid NOT NULL REFERENCES suppliers, bill_id uuid REFERENCES bills, warehouse_id uuid REFERENCES warehouses, reason text NOT NULL, amount_applied numeric(18,4) NOT NULL DEFAULT 0');
  PERFORM pg_temp.tenant_table('supplier_credit_items', pg_temp.doc_line('supplier_credit_id','supplier_credits') || ', batch_id uuid REFERENCES batches');
  PERFORM pg_temp.tenant_table('bill_allocations', $b$payment_id uuid REFERENCES payments_made ON DELETE CASCADE, supplier_credit_id uuid REFERENCES supplier_credits ON DELETE CASCADE, bill_id uuid NOT NULL REFERENCES bills, amount numeric(18,4) NOT NULL CHECK (amount > 0), CHECK (num_nonnulls(payment_id, supplier_credit_id) = 1)$b$);
  PERFORM pg_temp.tenant_table('expenses', $b$number text NOT NULL, expense_date date NOT NULL DEFAULT current_date, account_id uuid NOT NULL REFERENCES accounts, bank_account_id uuid REFERENCES bank_accounts, supplier_id uuid REFERENCES suppliers, vehicle_id uuid REFERENCES vehicles,
    amount numeric(18,4) NOT NULL CHECK (amount > 0), tax_amount numeric(18,4) NOT NULL DEFAULT 0, description text NOT NULL, receipt_url text, status text NOT NULL DEFAULT 'posted' CHECK (status IN ('draft','posted','void')), void_reason text, UNIQUE (company_id, number)$b$);
  PERFORM pg_temp.tenant_table('cash_handovers', $b$from_user_id uuid NOT NULL REFERENCES users, to_user_id uuid NOT NULL REFERENCES users, amount numeric(18,4) NOT NULL CHECK (amount > 0), handed_at timestamptz NOT NULL DEFAULT now(), accepted_at timestamptz, notes text$b$);
  PERFORM pg_temp.tenant_table('day_closings', $b$closing_date date NOT NULL, branch_id uuid REFERENCES branches, expected_cash numeric(18,4) NOT NULL, counted_cash numeric(18,4) NOT NULL, difference_reason text, closed_by uuid NOT NULL REFERENCES users, closed_at timestamptz NOT NULL DEFAULT now(),
    summary jsonb NOT NULL DEFAULT '{}', UNIQUE NULLS NOT DISTINCT (company_id, branch_id, closing_date)$b$);

  ---------------------------------------------------------------- Van sales, fleet
  PERFORM pg_temp.tenant_table('van_loads', $b$number text NOT NULL, load_date date NOT NULL DEFAULT current_date, vehicle_id uuid NOT NULL REFERENCES vehicles, salesman_id uuid NOT NULL REFERENCES users, from_warehouse_id uuid NOT NULL REFERENCES warehouses,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','store_confirmed','loaded','void')), store_confirmed_by uuid, salesman_confirmed_at timestamptz, UNIQUE (company_id, number)$b$);
  PERFORM pg_temp.tenant_table('van_load_items', $b$van_load_id uuid NOT NULL REFERENCES van_loads ON DELETE CASCADE, line_no int NOT NULL, item_id uuid NOT NULL REFERENCES items, batch_id uuid REFERENCES batches, quantity numeric(18,4) NOT NULL CHECK (quantity > 0), UNIQUE (company_id, van_load_id, line_no)$b$);
  PERFORM pg_temp.tenant_table('van_settlements', $b$number text NOT NULL, settlement_date date NOT NULL DEFAULT current_date, vehicle_id uuid NOT NULL REFERENCES vehicles, salesman_id uuid NOT NULL REFERENCES users, expected_cash numeric(18,4) NOT NULL, counted_cash numeric(18,4) NOT NULL,
    cheque_total numeric(18,4) NOT NULL DEFAULT 0, stock_difference_value numeric(18,4) NOT NULL DEFAULT 0, difference_reason text, status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','approved','rejected')), UNIQUE (company_id, number)$b$);
  PERFORM pg_temp.tenant_table('van_settlement_items', $b$settlement_id uuid NOT NULL REFERENCES van_settlements ON DELETE CASCADE, item_id uuid NOT NULL REFERENCES items, batch_id uuid REFERENCES batches, expected_quantity numeric(18,4) NOT NULL, counted_quantity numeric(18,4) NOT NULL CHECK (counted_quantity >= 0)$b$);
  PERFORM pg_temp.tenant_table('vehicle_expenses', $b$vehicle_id uuid NOT NULL REFERENCES vehicles, expense_id uuid REFERENCES expenses, kind text NOT NULL CHECK (kind IN ('fuel','service','fine','other')), odometer_km int, litres numeric(12,3), amount numeric(18,4) NOT NULL CHECK (amount > 0), spent_on date NOT NULL DEFAULT current_date$b$);
  PERFORM pg_temp.tenant_table('vehicle_documents', $b$vehicle_id uuid NOT NULL REFERENCES vehicles, kind text NOT NULL CHECK (kind IN ('registration','insurance','permit','other')), reference text, expires_on date NOT NULL$b$);
  PERFORM pg_temp.tenant_table('driver_positions', $b$trip_id uuid NOT NULL REFERENCES trips ON DELETE CASCADE, driver_id uuid NOT NULL REFERENCES drivers, latitude numeric(9,6) NOT NULL CHECK (latitude BETWEEN -90 AND 90), longitude numeric(9,6) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    accuracy_m numeric(10,2), speed_kmh numeric(8,2), battery_percent smallint, recorded_at timestamptz NOT NULL$b$);

  ---------------------------------------------------------------- Messages, WhatsApp rules
  PERFORM pg_temp.tenant_table('channels', $b$kind text NOT NULL CHECK (kind IN ('whatsapp','email')), name text NOT NULL, is_active boolean NOT NULL DEFAULT true, UNIQUE (company_id, name)$b$);
  PERFORM pg_temp.tenant_table('whatsapp_numbers', $b$channel_id uuid NOT NULL REFERENCES channels ON DELETE CASCADE, phone text NOT NULL, instance_name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'disconnected' CHECK (status IN ('disconnected','connecting','connected','restricted','banned')),
    backup_number_id uuid REFERENCES whatsapp_numbers, daily_limit int NOT NULL DEFAULT 100 CHECK (daily_limit BETWEEN 0 AND 100), last_seen_at timestamptz, UNIQUE (company_id, phone)$b$);
  PERFORM pg_temp.tenant_table('number_assignments', $b$number_id uuid NOT NULL REFERENCES whatsapp_numbers ON DELETE CASCADE, job text NOT NULL CHECK (job IN ('sales','accounts','purchase','van')), branch_id uuid REFERENCES branches, UNIQUE NULLS NOT DISTINCT (company_id, job, branch_id)$b$);
  PERFORM pg_temp.tenant_table('number_events', $b$number_id uuid NOT NULL REFERENCES whatsapp_numbers ON DELETE CASCADE, kind text NOT NULL, detail text$b$);
  PERFORM pg_temp.tenant_table('sending_rules', $b$start_hour smallint NOT NULL DEFAULT 8 CHECK (start_hour BETWEEN 0 AND 23), end_hour smallint NOT NULL DEFAULT 20 CHECK (end_hour BETWEEN 1 AND 24), max_quotation_followups smallint NOT NULL DEFAULT 3 CHECK (max_quotation_followups BETWEEN 0 AND 3),
    max_reminders_per_week smallint NOT NULL DEFAULT 2 CHECK (max_reminders_per_week BETWEEN 0 AND 2), automation_paused_at timestamptz, pause_reason text, CHECK (end_hour > start_hour), UNIQUE (company_id)$b$);
  PERFORM pg_temp.tenant_table('conversations', $b$channel_id uuid NOT NULL REFERENCES channels, number_id uuid REFERENCES whatsapp_numbers, customer_id uuid REFERENCES customers, supplier_id uuid REFERENCES suppliers, contact_address text NOT NULL, contact_name text, assigned_to uuid REFERENCES users,
    unread_count int NOT NULL DEFAULT 0, last_message_at timestamptz, UNIQUE (company_id, channel_id, contact_address)$b$);
  PERFORM pg_temp.tenant_table('messages', $b$conversation_id uuid NOT NULL REFERENCES conversations ON DELETE CASCADE, direction text NOT NULL CHECK (direction IN ('in','out')), kind text NOT NULL DEFAULT 'text', body text, media_url text, external_id text, sent_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, external_id)$b$);
  PERFORM pg_temp.tenant_table('message_templates', $b$key text NOT NULL, language text NOT NULL DEFAULT 'en' CHECK (language IN ('en','ar')), body text NOT NULL, UNIQUE (company_id, key, language)$b$);
  PERFORM pg_temp.tenant_table('message_queue', $b$idempotency_key text NOT NULL, channel_id uuid REFERENCES channels, number_id uuid REFERENCES whatsapp_numbers, customer_id uuid REFERENCES customers, recipient text NOT NULL, purpose text NOT NULL, document_type text, document_id uuid, body text NOT NULL, attachment_id uuid,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed','blocked','cancelled')), blocked_reason text, attempts int NOT NULL DEFAULT 0, send_after timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, idempotency_key)$b$);
  PERFORM pg_temp.tenant_table('message_deliveries', $b$queue_id uuid NOT NULL REFERENCES message_queue ON DELETE CASCADE, message_id uuid REFERENCES messages, status text NOT NULL CHECK (status IN ('sent','delivered','read','failed')), error text, occurred_at timestamptz NOT NULL DEFAULT now()$b$);
  PERFORM pg_temp.tenant_table('contact_consents', $b$address text NOT NULL, kind text NOT NULL CHECK (kind IN ('inbound_message','written')), evidence text, consented_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, address)$b$);
  PERFORM pg_temp.tenant_table('opt_outs', $b$address text NOT NULL, reason text, opted_out_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, address)$b$);
  PERFORM pg_temp.tenant_table('follow_ups', $b$quotation_id uuid REFERENCES quotations ON DELETE CASCADE, invoice_id uuid REFERENCES invoices ON DELETE CASCADE, customer_id uuid NOT NULL REFERENCES customers, due_at timestamptz NOT NULL, attempt int NOT NULL DEFAULT 1,
    status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','sent','stopped','done')), promised_on date, notes text$b$);

  ---------------------------------------------------------------- Approvals, AI, system
  PERFORM pg_temp.tenant_table('approval_rules', $b$name text NOT NULL, document_type text NOT NULL CHECK (document_type IN ('quotation','sales_order','purchase_order')), position int NOT NULL, outcome text NOT NULL CHECK (outcome IN ('auto_approve','require_user')),
    approver_id uuid REFERENCES users, is_active boolean NOT NULL DEFAULT true, CHECK ((outcome = 'require_user') = (approver_id IS NOT NULL))$b$);
  PERFORM pg_temp.tenant_table('approval_rule_conditions', $b$rule_id uuid NOT NULL REFERENCES approval_rules ON DELETE CASCADE, field text NOT NULL, operator text NOT NULL, value jsonb NOT NULL$b$);
  PERFORM pg_temp.tenant_table('approvals', $b$document_type text NOT NULL, document_id uuid NOT NULL, requested_by_kind text NOT NULL DEFAULT 'user' CHECK (requested_by_kind IN ('user','agent')), amount numeric(18,4), reason text, status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
    approver_id uuid REFERENCES users, rule_id uuid REFERENCES approval_rules, decided_by uuid REFERENCES users, decided_at timestamptz, decision_note text$b$);
  PERFORM pg_temp.tenant_table('agent_settings', $b$agent_key text NOT NULL, action_key text NOT NULL, mode text NOT NULL DEFAULT 'suggest' CHECK (mode IN ('off','suggest','approve','auto')), limits jsonb NOT NULL DEFAULT '{}', UNIQUE (company_id, agent_key, action_key)$b$);
  PERFORM pg_temp.tenant_table('agent_runs', $b$agent_key text NOT NULL, trigger_type text NOT NULL, trigger_id uuid, status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','succeeded','failed','stopped')), input_tokens int NOT NULL DEFAULT 0, output_tokens int NOT NULL DEFAULT 0, cost numeric(18,6) NOT NULL DEFAULT 0, error text, finished_at timestamptz$b$);
  PERFORM pg_temp.tenant_table('agent_actions', $b$run_id uuid NOT NULL REFERENCES agent_runs ON DELETE CASCADE, tool text NOT NULL, arguments jsonb NOT NULL, reasoning text, result jsonb, status text NOT NULL CHECK (status IN ('suggested','awaiting_approval','done','rejected','failed'))$b$);
  PERFORM pg_temp.tenant_table('document_links', $b$from_type text NOT NULL, from_id uuid NOT NULL, to_type text NOT NULL, to_id uuid NOT NULL, UNIQUE (company_id, from_type, from_id, to_type, to_id)$b$);
  PERFORM pg_temp.tenant_table('attachments', $b$entity_type text NOT NULL, entity_id uuid, file_name text NOT NULL, mime_type text NOT NULL, size_bytes int NOT NULL CHECK (size_bytes > 0), storage_key text NOT NULL UNIQUE$b$);
  PERFORM pg_temp.tenant_table('number_sequences', $b$document_type text NOT NULL, prefix text NOT NULL, next_number int NOT NULL DEFAULT 1 CHECK (next_number > 0), padding smallint NOT NULL DEFAULT 5 CHECK (padding BETWEEN 1 AND 10), UNIQUE (company_id, document_type)$b$);
  PERFORM pg_temp.tenant_table('automation_rules', $b$key text NOT NULL, is_enabled boolean NOT NULL DEFAULT true, config jsonb NOT NULL DEFAULT '{}', UNIQUE (company_id, key)$b$);
  PERFORM pg_temp.tenant_table('outbox_events', $b$event_type text NOT NULL, payload jsonb NOT NULL, idempotency_key text NOT NULL, processed_at timestamptz, attempts int NOT NULL DEFAULT 0, last_error text, UNIQUE (company_id, idempotency_key)$b$);
  PERFORM pg_temp.tenant_table('audit_logs', $b$user_id uuid, user_name text, action text NOT NULL, entity_type text NOT NULL, entity_id uuid, summary text, before jsonb, after jsonb, ip text$b$);

  ---------------------------------------------------------------- Applied to every table with company_id
  SELECT array_agg(c.table_name::text) INTO tenant_tables FROM information_schema.columns c
    WHERE c.table_schema = 'public' AND c.column_name = 'company_id' AND c.table_name NOT IN ('users', 'sessions');

  -- (company_id, x_id) -> (company_id, id) for every FK between two tenant tables (users included).
  FOR r IN SELECT con.conname, con.conrelid::regclass::text AS tbl, con.confrelid::regclass::text AS ref, a.attname AS col, con.confdeltype AS del
    FROM pg_constraint con JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
    WHERE con.contype = 'f' AND cardinality(con.conkey) = 1 AND con.conrelid::regclass::text = ANY (tenant_tables)
      AND con.confrelid::regclass::text = ANY (tenant_tables || 'users'::text)
  LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I, ADD CONSTRAINT %I FOREIGN KEY (company_id, %I) REFERENCES %I (company_id, id) %s',
      r.tbl, r.conname, r.conname, r.col, r.ref, CASE r.del WHEN 'c' THEN 'ON DELETE CASCADE' ELSE '' END);
    EXECUTE format('CREATE INDEX ON %I (company_id, %I)', r.tbl, r.col);
  END LOOP;

  FOREACH t IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id())', t);
    EXECUTE format('CREATE TRIGGER set_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t);
  END LOOP;
END $schema$;

---------------------------------------------------------------- Row-level security: special cases
ALTER TABLE companies ENABLE ROW LEVEL SECURITY; ALTER TABLE companies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON companies USING (id = app_company_id() OR app_is_platform()) WITH CHECK (id = app_company_id() OR app_is_platform());
ALTER TABLE users ENABLE ROW LEVEL SECURITY; ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON users USING (company_id = app_company_id() OR app_is_platform()) WITH CHECK (company_id = app_company_id() OR app_is_platform());
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY; ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON sessions USING (company_id = app_company_id() OR app_is_platform()) WITH CHECK (company_id = app_company_id() OR app_is_platform());
-- The platform admin sees billing data across companies, never business data.
CREATE POLICY platform_read ON usage_records FOR SELECT USING (app_is_platform());
CREATE POLICY platform ON subscriptions USING (app_is_platform()) WITH CHECK (app_is_platform());
CREATE POLICY platform_read ON support_access FOR SELECT USING (app_is_platform());

CREATE TRIGGER set_updated_at BEFORE UPDATE ON companies FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON plans FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON platform_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();

---------------------------------------------------------------- Accounting rules
-- A posted journal must balance when the transaction commits.
CREATE FUNCTION check_journal_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE jid uuid; diff numeric; n int; st text;
BEGIN
  IF TG_TABLE_NAME = 'journals' THEN jid := NEW.id; ELSE jid := NEW.journal_id; END IF;
  SELECT status INTO st FROM journals WHERE id = jid;
  IF st IS DISTINCT FROM 'posted' THEN RETURN NULL; END IF;
  SELECT coalesce(sum(debit - credit), 0), count(*) INTO diff, n FROM journal_lines WHERE journal_id = jid;
  IF diff <> 0 OR n < 2 THEN
    RAISE EXCEPTION 'Journal % is not balanced (difference %)', jid, diff USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_balanced AFTER INSERT OR UPDATE ON journals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal_balanced();
CREATE CONSTRAINT TRIGGER journal_balanced AFTER INSERT OR UPDATE ON journal_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal_balanced();

-- Posted journals are permanent, and nothing may be posted into a locked period.
CREATE FUNCTION guard_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE','DELETE') AND OLD.status = 'posted' THEN
    RAISE EXCEPTION 'Posted journals cannot be changed; reverse them instead' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF EXISTS (SELECT 1 FROM accounting_periods p WHERE p.company_id = NEW.company_id AND p.status = 'locked' AND NEW.journal_date BETWEEN p.starts_on AND p.ends_on) THEN
    RAISE EXCEPTION 'The accounting period for % is locked', NEW.journal_date USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_journal BEFORE INSERT OR UPDATE OR DELETE ON journals FOR EACH ROW EXECUTE FUNCTION guard_journal();
CREATE FUNCTION guard_journal_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM journals WHERE id = OLD.journal_id AND status = 'posted') THEN
    RAISE EXCEPTION 'Posted journals cannot be changed; reverse them instead' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_journal_line BEFORE UPDATE OR DELETE ON journal_lines FOR EACH ROW EXECUTE FUNCTION guard_journal_line();

---------------------------------------------------------------- Stock balances follow movements
CREATE FUNCTION apply_stock_movement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE stock_balances SET quantity = quantity + NEW.quantity
    WHERE company_id = NEW.company_id AND item_id = NEW.item_id AND warehouse_id = NEW.warehouse_id
      AND variant_id IS NOT DISTINCT FROM NEW.variant_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id;
  IF NOT FOUND THEN
    INSERT INTO stock_balances (company_id, item_id, variant_id, warehouse_id, batch_id, quantity)
    VALUES (NEW.company_id, NEW.item_id, NEW.variant_id, NEW.warehouse_id, NEW.batch_id, NEW.quantity)
    ON CONFLICT (company_id, item_id, variant_id, warehouse_id, batch_id) DO UPDATE SET quantity = stock_balances.quantity + EXCLUDED.quantity;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER apply_stock_movement AFTER INSERT ON stock_movements FOR EACH ROW EXECUTE FUNCTION apply_stock_movement();

---------------------------------------------------------------- Extra indexes
CREATE INDEX items_name_trgm ON items USING gin (name gin_trgm_ops);
CREATE INDEX customers_name_trgm ON customers USING gin (name gin_trgm_ops);
CREATE INDEX audit_logs_recent ON audit_logs (company_id, created_at DESC);
CREATE INDEX audit_logs_entity ON audit_logs (company_id, entity_type, entity_id);
CREATE INDEX activities_entity ON activities (company_id, entity_type, entity_id);
CREATE INDEX journals_date ON journals (company_id, journal_date);
CREATE INDEX journals_source ON journals (company_id, source_type, source_id);
CREATE INDEX stock_movements_source ON stock_movements (company_id, source_type, source_id);
CREATE INDEX approvals_pending ON approvals (company_id, created_at) WHERE status = 'pending';
CREATE UNIQUE INDEX approvals_one_pending ON approvals (company_id, document_type, (document_id::text)) WHERE status = 'pending';
CREATE INDEX outbox_unprocessed ON outbox_events (created_at) WHERE processed_at IS NULL;
CREATE INDEX message_queue_due ON message_queue (send_after) WHERE status = 'queued';
CREATE INDEX driver_positions_trip ON driver_positions (company_id, trip_id, recorded_at);
CREATE UNIQUE INDEX branches_one_default ON branches ((company_id::text)) WHERE is_default;

---------------------------------------------------------------- Grants for the API role
GRANT USAGE ON SCHEMA public TO supply_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO supply_app;
REVOKE INSERT, UPDATE, DELETE ON currencies, modules, module_dependencies, permissions FROM supply_app;
REVOKE UPDATE, DELETE ON stock_movements, audit_logs, item_price_history, currency_changes FROM supply_app;
REVOKE DELETE ON companies, users FROM supply_app;
REVOKE INSERT, UPDATE, DELETE ON stock_balances FROM supply_app;
ALTER FUNCTION apply_stock_movement() SECURITY DEFINER;
ALTER FUNCTION apply_stock_movement() SET search_path = public;
