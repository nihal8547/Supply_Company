-- A van that sells has its own stock (warehouses.vehicle_id), its own cash account and one salesperson.
ALTER TABLE vehicles ADD COLUMN salesman_id uuid;
ALTER TABLE vehicles ADD CONSTRAINT vehicles_salesman_fkey FOREIGN KEY (company_id, salesman_id) REFERENCES users (company_id, id);
CREATE INDEX vehicles_salesman ON vehicles (company_id, salesman_id);
CREATE UNIQUE INDEX warehouses_one_per_vehicle ON warehouses (company_id, vehicle_id) WHERE vehicle_id IS NOT NULL AND deleted_at IS NULL;
ALTER TABLE bank_accounts ADD COLUMN vehicle_id uuid;
ALTER TABLE bank_accounts ADD CONSTRAINT bank_accounts_vehicle_fkey FOREIGN KEY (company_id, vehicle_id) REFERENCES vehicles (company_id, id);
CREATE UNIQUE INDEX bank_accounts_one_per_vehicle ON bank_accounts (company_id, vehicle_id) WHERE vehicle_id IS NOT NULL AND deleted_at IS NULL;

ALTER TABLE van_loads ADD COLUMN direction text NOT NULL DEFAULT 'load' CHECK (direction IN ('load','unload')), ADD COLUMN notes text, ADD COLUMN void_reason text;
ALTER TABLE van_loads ADD CONSTRAINT van_loads_store_fkey FOREIGN KEY (company_id, store_confirmed_by) REFERENCES users (company_id, id);
CREATE INDEX van_loads_list ON van_loads (company_id, load_date DESC);

ALTER TABLE van_settlements DROP CONSTRAINT van_settlements_status_check;
ALTER TABLE van_settlements ADD CONSTRAINT van_settlements_status_check CHECK (status IN ('draft','pending_approval','approved','rejected','void'));
ALTER TABLE van_settlements ADD COLUMN notes text, ADD COLUMN void_reason text, ADD COLUMN approved_by uuid, ADD COLUMN approved_at timestamptz, ADD COLUMN bank_account_id uuid;
ALTER TABLE van_settlements ADD CONSTRAINT van_settlements_approver_fkey FOREIGN KEY (company_id, approved_by) REFERENCES users (company_id, id);
ALTER TABLE van_settlements ADD CONSTRAINT van_settlements_bank_fkey FOREIGN KEY (company_id, bank_account_id) REFERENCES bank_accounts (company_id, id);
-- One settlement of a van waits at a time.
CREATE UNIQUE INDEX van_settlements_one_open ON van_settlements (company_id, vehicle_id) WHERE status = 'pending_approval' AND deleted_at IS NULL;
CREATE INDEX van_settlements_list ON van_settlements (company_id, settlement_date DESC);

-- What was collected on a van, and the settlement that handed it over.
ALTER TABLE payments_received ADD COLUMN vehicle_id uuid, ADD COLUMN van_settlement_id uuid;
ALTER TABLE payments_received ADD CONSTRAINT payments_received_vehicle_fkey FOREIGN KEY (company_id, vehicle_id) REFERENCES vehicles (company_id, id);
ALTER TABLE payments_received ADD CONSTRAINT payments_received_settlement_fkey FOREIGN KEY (company_id, van_settlement_id) REFERENCES van_settlements (company_id, id);
CREATE INDEX payments_received_vehicle ON payments_received (company_id, vehicle_id, payment_date) WHERE vehicle_id IS NOT NULL;
CREATE INDEX payments_received_settlement ON payments_received (company_id, van_settlement_id) WHERE van_settlement_id IS NOT NULL;
ALTER TABLE cash_handovers ADD COLUMN van_settlement_id uuid;
ALTER TABLE cash_handovers ADD CONSTRAINT cash_handovers_settlement_fkey FOREIGN KEY (company_id, van_settlement_id) REFERENCES van_settlements (company_id, id);
CREATE INDEX cash_handovers_settlement ON cash_handovers (company_id, van_settlement_id) WHERE van_settlement_id IS NOT NULL;

ALTER TABLE vehicle_expenses ADD COLUMN notes text;
CREATE INDEX vehicle_expenses_list ON vehicle_expenses (company_id, spent_on DESC);
-- The phone sends positions with a key that works for one trip and only while it runs.
ALTER TABLE trips ADD COLUMN notes text, ADD COLUMN tracking_key_hash text;
CREATE UNIQUE INDEX trips_tracking_key ON trips (tracking_key_hash) WHERE tracking_key_hash IS NOT NULL;
CREATE INDEX trips_list ON trips (company_id, trip_date DESC);
CREATE UNIQUE INDEX trips_one_running ON trips (company_id, driver_id) WHERE status = 'in_progress' AND deleted_at IS NULL;
ALTER TABLE trip_stops ADD COLUMN done_at timestamptz;
-- A phone that repeats a send does not store a position twice.
CREATE UNIQUE INDEX driver_positions_once ON driver_positions (company_id, trip_id, recorded_at);
CREATE INDEX driver_positions_age ON driver_positions (company_id, recorded_at);
CREATE INDEX route_visits_list ON route_visits (company_id, route_id, visited_at DESC);
CREATE INDEX invoices_van ON invoices (company_id, warehouse_id, doc_date DESC) WHERE is_van_sale;

-- Total credit a phone may give without a connection. 0 = cash only while offline.
ALTER TABLE company_settings ADD COLUMN van_offline_credit_limit numeric(18,4) NOT NULL DEFAULT 0 CHECK (van_offline_credit_limit >= 0);
