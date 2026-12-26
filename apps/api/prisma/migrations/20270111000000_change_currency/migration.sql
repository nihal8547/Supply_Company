-- Changing the currency of a company that already has transactions. Every amount in the books is worked out again at one
-- rate. Nothing is rounded there, so an entry that balanced still balances and a paid invoice stays paid: that is why these
-- columns lose their fixed number of decimals. Money that is still open is rounded to the new currency, because it is paid in coins.
ALTER TABLE approvals ALTER amount TYPE numeric;
ALTER TABLE bank_transactions ALTER amount TYPE numeric;
ALTER TABLE bill_allocations ALTER amount TYPE numeric, ALTER difference TYPE numeric;
ALTER TABLE bill_items ALTER line_total TYPE numeric, ALTER tax_amount TYPE numeric;
ALTER TABLE bills ALTER subtotal TYPE numeric, ALTER discount_total TYPE numeric, ALTER tax_total TYPE numeric, ALTER total TYPE numeric, ALTER amount_paid TYPE numeric, ALTER exchange_rate TYPE numeric;
ALTER TABLE cash_handovers ALTER amount TYPE numeric;
ALTER TABLE cheques ALTER amount TYPE numeric;
ALTER TABLE credit_note_items ALTER line_total TYPE numeric, ALTER tax_amount TYPE numeric;
ALTER TABLE credit_notes ALTER subtotal TYPE numeric, ALTER discount_total TYPE numeric, ALTER tax_total TYPE numeric, ALTER total TYPE numeric, ALTER amount_applied TYPE numeric, ALTER exchange_rate TYPE numeric;
ALTER TABLE day_closings ALTER expected_cash TYPE numeric, ALTER counted_cash TYPE numeric;
ALTER TABLE expenses ALTER amount TYPE numeric, ALTER tax_amount TYPE numeric;
ALTER TABLE goods_receipts ALTER landed_cost TYPE numeric;
ALTER TABLE invoice_items ALTER line_total TYPE numeric, ALTER tax_amount TYPE numeric;
ALTER TABLE invoices ALTER subtotal TYPE numeric, ALTER discount_total TYPE numeric, ALTER tax_total TYPE numeric, ALTER total TYPE numeric, ALTER amount_paid TYPE numeric, ALTER exchange_rate TYPE numeric;
ALTER TABLE journal_lines ALTER debit TYPE numeric, ALTER credit TYPE numeric;
ALTER TABLE payment_allocations ALTER amount TYPE numeric;
ALTER TABLE payment_claims ALTER amount TYPE numeric;
ALTER TABLE payments_made ALTER amount TYPE numeric, ALTER exchange_rate TYPE numeric;
ALTER TABLE payments_received ALTER amount TYPE numeric, ALTER exchange_rate TYPE numeric;
ALTER TABLE purchase_order_items ALTER line_total TYPE numeric, ALTER tax_amount TYPE numeric;
ALTER TABLE purchase_orders ALTER subtotal TYPE numeric, ALTER discount_total TYPE numeric, ALTER tax_total TYPE numeric, ALTER total TYPE numeric, ALTER exchange_rate TYPE numeric;
ALTER TABLE quotation_items ALTER line_total TYPE numeric, ALTER tax_amount TYPE numeric;
ALTER TABLE quotations ALTER subtotal TYPE numeric, ALTER discount_total TYPE numeric, ALTER tax_total TYPE numeric, ALTER total TYPE numeric, ALTER exchange_rate TYPE numeric;
ALTER TABLE refunds ALTER amount TYPE numeric, ALTER bank_amount TYPE numeric;
ALTER TABLE sales_order_items ALTER line_total TYPE numeric, ALTER tax_amount TYPE numeric;
ALTER TABLE sales_orders ALTER subtotal TYPE numeric, ALTER discount_total TYPE numeric, ALTER tax_total TYPE numeric, ALTER total TYPE numeric, ALTER exchange_rate TYPE numeric;
ALTER TABLE supplier_credit_items ALTER line_total TYPE numeric, ALTER tax_amount TYPE numeric;
ALTER TABLE supplier_credits ALTER subtotal TYPE numeric, ALTER discount_total TYPE numeric, ALTER tax_total TYPE numeric, ALTER total TYPE numeric, ALTER amount_applied TYPE numeric, ALTER exchange_rate TYPE numeric;
ALTER TABLE van_settlements ALTER stock_difference_value TYPE numeric, ALTER cheque_total TYPE numeric, ALTER counted_cash TYPE numeric, ALTER expected_cash TYPE numeric;
ALTER TABLE vehicle_expenses ALTER amount TYPE numeric;

-- What was agreed and printed before the change, in the currency of that time.
ALTER TABLE quotations ADD original_subtotal numeric, ADD original_tax numeric, ADD original_total numeric;
ALTER TABLE quotation_items ADD original_price numeric, ADD original_total numeric, ADD original_tax numeric;
ALTER TABLE sales_orders ADD original_subtotal numeric, ADD original_tax numeric, ADD original_total numeric;
ALTER TABLE sales_order_items ADD original_price numeric, ADD original_total numeric, ADD original_tax numeric;
ALTER TABLE invoices ADD original_subtotal numeric, ADD original_tax numeric, ADD original_total numeric;
ALTER TABLE invoice_items ADD original_price numeric, ADD original_total numeric, ADD original_tax numeric;
ALTER TABLE credit_notes ADD original_subtotal numeric, ADD original_tax numeric, ADD original_total numeric;
ALTER TABLE credit_note_items ADD original_price numeric, ADD original_total numeric, ADD original_tax numeric;
ALTER TABLE purchase_orders ADD original_subtotal numeric, ADD original_tax numeric, ADD original_total numeric;
ALTER TABLE purchase_order_items ADD original_price numeric, ADD original_total numeric, ADD original_tax numeric;
ALTER TABLE bills ADD original_subtotal numeric, ADD original_tax numeric, ADD original_total numeric;
ALTER TABLE bill_items ADD original_price numeric, ADD original_total numeric, ADD original_tax numeric;
ALTER TABLE supplier_credits ADD original_subtotal numeric, ADD original_tax numeric, ADD original_total numeric;
ALTER TABLE supplier_credit_items ADD original_price numeric, ADD original_total numeric, ADD original_tax numeric;
ALTER TABLE payments_received ADD original_amount numeric;
ALTER TABLE payments_made ADD original_amount numeric;

-- Posted entries cannot be changed, except by change_currency() below: only there the current user is not the one who is signed in.
CREATE OR REPLACE FUNCTION changing_currency() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT current_user <> session_user AND current_setting('app.changing_currency', true) = 'on' $$;
CREATE OR REPLACE FUNCTION guard_journal_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT changing_currency() AND EXISTS (SELECT 1 FROM journals WHERE id = OLD.journal_id AND status = 'posted') THEN
    RAISE EXCEPTION 'Posted journals cannot be changed; reverse them instead' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

-- The function runs as a role of its own that nobody can sign in with. It may change posted entries, but unlike the owner of
-- the tables it is held by row-level security, so it can never reach another company.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supply_currency') THEN CREATE ROLE supply_currency NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; -- another database of this server made it at the same moment
END $$;
CREATE FUNCTION change_currency(source char(3), target char(3), r numeric, on_day date) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE d int; t text; i text; least numeric; x record;
BEGIN
  IF (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN RAISE EXCEPTION 'change_currency() must belong to supply_currency'; END IF;
  IF app_company_id() IS NULL OR r <= 0 OR source = target THEN RAISE EXCEPTION 'Nothing to change'; END IF;
  SELECT decimals INTO STRICT d FROM currencies WHERE code = target;
  least := 10::numeric ^ -d;
  PERFORM set_config('app.changing_currency', 'on', true);

  -- 1. What was printed is kept as it was.
  UPDATE quotation_items l SET original_price = unit_price, original_total = line_total, original_tax = tax_amount FROM quotations h WHERE h.id = l.quotation_id AND h.currency = source;
  UPDATE quotations SET original_subtotal = subtotal, original_tax = tax_total, original_total = total WHERE currency = source;
  UPDATE sales_order_items l SET original_price = unit_price, original_total = line_total, original_tax = tax_amount FROM sales_orders h WHERE h.id = l.sales_order_id AND h.currency = source;
  UPDATE sales_orders SET original_subtotal = subtotal, original_tax = tax_total, original_total = total WHERE currency = source;
  UPDATE invoice_items l SET original_price = unit_price, original_total = line_total, original_tax = tax_amount FROM invoices h WHERE h.id = l.invoice_id AND h.currency = source;
  UPDATE invoices SET original_subtotal = subtotal, original_tax = tax_total, original_total = total WHERE currency = source;
  UPDATE credit_note_items l SET original_price = unit_price, original_total = line_total, original_tax = tax_amount FROM credit_notes h WHERE h.id = l.credit_note_id AND h.currency = source;
  UPDATE credit_notes SET original_subtotal = subtotal, original_tax = tax_total, original_total = total WHERE currency = source;
  UPDATE purchase_order_items l SET original_price = unit_price, original_total = line_total, original_tax = tax_amount FROM purchase_orders h WHERE h.id = l.purchase_order_id AND h.currency = source AND l.foreign_total IS NULL;
  UPDATE purchase_orders SET original_subtotal = subtotal, original_tax = tax_total, original_total = total WHERE currency = source;
  UPDATE bill_items l SET original_price = unit_price, original_total = line_total, original_tax = tax_amount FROM bills h WHERE h.id = l.bill_id AND h.currency = source AND l.foreign_total IS NULL;
  UPDATE bills SET original_subtotal = subtotal, original_tax = tax_total, original_total = total WHERE currency = source;
  UPDATE supplier_credit_items l SET original_price = unit_price, original_total = line_total, original_tax = tax_amount FROM supplier_credits h WHERE h.id = l.supplier_credit_id AND h.currency = source AND l.foreign_total IS NULL;
  UPDATE supplier_credits SET original_subtotal = subtotal, original_tax = tax_total, original_total = total WHERE currency = source;
  UPDATE payments_received SET original_amount = amount WHERE currency = source;
  UPDATE payments_made SET original_amount = amount WHERE currency = source;

  -- 2. Everything in the books, exactly.
  UPDATE approvals SET amount = amount * r;
  UPDATE bank_transactions SET amount = amount * r;
  UPDATE bill_allocations SET amount = amount * r, difference = difference * r;
  UPDATE bill_items SET line_total = line_total * r, tax_amount = tax_amount * r;
  UPDATE bills SET subtotal = subtotal * r, discount_total = discount_total * r, tax_total = tax_total * r, total = total * r, amount_paid = amount_paid * r, exchange_rate = exchange_rate * r;
  UPDATE cash_handovers SET amount = amount * r;
  UPDATE cheques SET amount = amount * r;
  UPDATE credit_note_items SET line_total = line_total * r, tax_amount = tax_amount * r;
  UPDATE credit_notes SET subtotal = subtotal * r, discount_total = discount_total * r, tax_total = tax_total * r, total = total * r, amount_applied = amount_applied * r, exchange_rate = exchange_rate * r;
  UPDATE day_closings SET expected_cash = expected_cash * r, counted_cash = counted_cash * r;
  UPDATE expenses SET amount = amount * r, tax_amount = tax_amount * r;
  UPDATE goods_receipts SET landed_cost = landed_cost * r;
  UPDATE invoice_items SET line_total = line_total * r, tax_amount = tax_amount * r;
  UPDATE invoices SET subtotal = subtotal * r, discount_total = discount_total * r, tax_total = tax_total * r, total = total * r, amount_paid = amount_paid * r, exchange_rate = exchange_rate * r;
  UPDATE journal_lines SET debit = debit * r, credit = credit * r;
  UPDATE payment_allocations SET amount = amount * r;
  UPDATE payment_claims SET amount = amount * r;
  UPDATE payments_made SET amount = amount * r, exchange_rate = exchange_rate * r;
  UPDATE payments_received SET amount = amount * r, exchange_rate = exchange_rate * r;
  UPDATE purchase_order_items SET line_total = line_total * r, tax_amount = tax_amount * r;
  UPDATE purchase_orders SET subtotal = subtotal * r, discount_total = discount_total * r, tax_total = tax_total * r, total = total * r, exchange_rate = exchange_rate * r;
  UPDATE quotation_items SET line_total = line_total * r, tax_amount = tax_amount * r;
  UPDATE quotations SET subtotal = subtotal * r, discount_total = discount_total * r, tax_total = tax_total * r, total = total * r, exchange_rate = exchange_rate * r;
  UPDATE refunds SET amount = amount * r, bank_amount = bank_amount * r;
  UPDATE sales_order_items SET line_total = line_total * r, tax_amount = tax_amount * r;
  UPDATE sales_orders SET subtotal = subtotal * r, discount_total = discount_total * r, tax_total = tax_total * r, total = total * r, exchange_rate = exchange_rate * r;
  UPDATE supplier_credit_items SET line_total = line_total * r, tax_amount = tax_amount * r;
  UPDATE supplier_credits SET subtotal = subtotal * r, discount_total = discount_total * r, tax_total = tax_total * r, total = total * r, amount_applied = amount_applied * r, exchange_rate = exchange_rate * r;
  UPDATE van_settlements SET stock_difference_value = stock_difference_value * r, cheque_total = cheque_total * r, counted_cash = counted_cash * r, expected_cash = expected_cash * r;
  UPDATE vehicle_expenses SET amount = amount * r;
  UPDATE credit_note_items SET unit_cost = unit_cost * r;
  UPDATE goods_receipt_items SET unit_cost = unit_cost * r;
  UPDATE invoice_items SET unit_cost = unit_cost * r;
  UPDATE quotation_items SET unit_cost = unit_cost * r;
  UPDATE sales_order_items SET unit_cost = unit_cost * r;
  UPDATE stock_count_items SET unit_cost = unit_cost * r;
  UPDATE stock_movements SET unit_cost = unit_cost * r;
  UPDATE quotation_items SET unit_price = unit_price * r;
  UPDATE sales_order_items SET unit_price = unit_price * r;
  UPDATE invoice_items SET unit_price = unit_price * r;
  UPDATE credit_note_items SET unit_price = unit_price * r;
  UPDATE purchase_order_items SET unit_price = unit_price * r;
  UPDATE bill_items SET unit_price = unit_price * r;
  UPDATE supplier_credit_items SET unit_price = unit_price * r;
  UPDATE day_closings c SET summary = (SELECT jsonb_object_agg(k, CASE
      WHEN k = 'cash' AND jsonb_typeof(v) = 'array' THEN (SELECT coalesce(jsonb_agg(m || jsonb_build_object('expected', ((m->>'expected')::numeric * r)::text, 'counted', ((m->>'counted')::numeric * r)::text, 'difference', ((m->>'difference')::numeric * r)::text)), '[]') FROM jsonb_array_elements(v) m)
      WHEN k NOT IN ('invoices', 'notes') AND v #>> '{}' ~ '^-?[0-9]+(\.[0-9]+)?$' THEN to_jsonb(((v #>> '{}')::numeric * r)::text) ELSE v END) FROM jsonb_each(c.summary) e(k, v)) WHERE jsonb_typeof(c.summary) = 'object' AND c.summary <> '{}';

  -- 3. Suppliers who sell in the new currency: their documents are simply in the company's currency from now on.
  --    What was paid of them keeps its converted value; the rest is owed exactly as agreed. The caller made sure no advance is open.

  UPDATE purchase_orders SET subtotal = foreign_subtotal, tax_total = foreign_tax, total = foreign_total, discount_total = (foreign_subtotal + foreign_tax - foreign_total) WHERE currency = target AND foreign_total IS NOT NULL AND status <> 'void';
  UPDATE purchase_order_items l SET unit_price = l.foreign_price, line_total = l.foreign_total, tax_amount = l.foreign_tax FROM purchase_orders h WHERE h.id = l.purchase_order_id AND h.currency = target AND l.foreign_total IS NOT NULL AND h.status <> 'void';
  UPDATE bills SET subtotal = foreign_subtotal, tax_total = foreign_tax, total = foreign_total, discount_total = (foreign_subtotal + foreign_tax - foreign_total) WHERE currency = target AND foreign_total IS NOT NULL AND status = 'draft';
  UPDATE bill_items l SET unit_price = l.foreign_price, line_total = l.foreign_total, tax_amount = l.foreign_tax FROM bills h WHERE h.id = l.bill_id AND h.currency = target AND l.foreign_total IS NOT NULL AND h.status = 'draft';
  UPDATE supplier_credits SET subtotal = foreign_subtotal, tax_total = foreign_tax, total = foreign_total, discount_total = (foreign_subtotal + foreign_tax - foreign_total) WHERE currency = target AND foreign_total IS NOT NULL AND status = 'draft';
  UPDATE supplier_credit_items l SET unit_price = l.foreign_price, line_total = l.foreign_total, tax_amount = l.foreign_tax FROM supplier_credits h WHERE h.id = l.supplier_credit_id AND h.currency = target AND l.foreign_total IS NOT NULL AND h.status = 'draft';
  UPDATE bill_allocations a SET amount = a.foreign_amount, difference = 0 FROM payments_made p WHERE p.id = a.payment_id AND p.currency = target AND p.status = 'draft' AND a.foreign_amount IS NOT NULL;
  UPDATE payments_made SET amount = foreign_amount WHERE currency = target AND status = 'draft' AND foreign_amount IS NOT NULL;

  -- 4. Prices and limits, rounded. A price above zero stays above zero.
  UPDATE items SET selling_price = greatest(round(selling_price * r, d), least), purchase_price = greatest(round(purchase_price * r, d), least), average_cost = average_cost * r;
  UPDATE item_variants SET selling_price = greatest(round(selling_price * r, d), least), purchase_price = greatest(round(purchase_price * r, d), least);
  UPDATE item_unit_prices SET selling_price = greatest(round(selling_price * r, d), least);
  UPDATE item_price_history SET old_value = old_value * r, new_value = new_value * r;
  UPDATE price_list_items SET price = greatest(round(price * r, d), least);
  UPDATE price_lists SET currency = target;
  UPDATE supplier_items i SET price = greatest(round(i.price * r, d), least) FROM suppliers s WHERE s.id = i.supplier_id AND s.currency IS NULL;
  UPDATE customers SET credit_limit = round(credit_limit * r, d);
  UPDATE roles SET approve_limit = round(approve_limit * r, d);
  UPDATE company_settings SET van_offline_credit_limit = round(van_offline_credit_limit * r, d), currency = target;
  UPDATE sales_targets SET amount = greatest(round(amount * r, d), least);
  UPDATE approval_rule_conditions SET value = CASE jsonb_typeof(value) WHEN 'array' THEN (SELECT jsonb_agg(to_jsonb(round((v #>> '{}')::numeric * r, d)::text) ORDER BY n) FROM jsonb_array_elements(value) WITH ORDINALITY e(v, n)) ELSE to_jsonb(round((value #>> '{}')::numeric * r, d)::text) END WHERE field IN ('amount', 'amount_between');

  -- 5. Rates: what the other currencies are worth now, and the old one with them.
  DELETE FROM exchange_rates WHERE currency IN (source, target);
  UPDATE exchange_rates SET rate = greatest(rate * r, 0.00000001);
  INSERT INTO exchange_rates (company_id, currency, rate_date, rate) VALUES (app_company_id(), source, on_day, r);

  -- 6. Offers, orders and drafts are still to be charged, so their lines are in whole coins and the totals follow the lines.
  UPDATE quotation_items l SET line_total = round(line_total, d), tax_amount = round(tax_amount, d) FROM quotations h WHERE h.id = l.quotation_id AND true;
  UPDATE quotations h SET discount_total = round(h.discount_total, d), tax_total = s.tax, total = s.net + s.tax, subtotal = s.net + round(h.discount_total, d) FROM (SELECT quotation_id AS id, sum(line_total) AS net, sum(tax_amount) AS tax FROM quotation_items GROUP BY 1) s WHERE s.id = h.id AND true;
  UPDATE quotations SET currency = target, exchange_rate = 1 WHERE currency = source AND status IN ('draft', 'pending_approval');
  UPDATE sales_order_items l SET line_total = round(line_total, d), tax_amount = round(tax_amount, d) FROM sales_orders h WHERE h.id = l.sales_order_id AND true;
  UPDATE sales_orders h SET discount_total = round(h.discount_total, d), tax_total = s.tax, total = s.net + s.tax, subtotal = s.net + round(h.discount_total, d) FROM (SELECT sales_order_id AS id, sum(line_total) AS net, sum(tax_amount) AS tax FROM sales_order_items GROUP BY 1) s WHERE s.id = h.id AND true;
  UPDATE sales_orders SET currency = target, exchange_rate = 1 WHERE currency = source AND status IN ('draft', 'pending_approval');
  UPDATE invoice_items l SET line_total = round(line_total, d), tax_amount = round(tax_amount, d) FROM invoices h WHERE h.id = l.invoice_id AND h.status IN ('draft', 'pending_approval');
  UPDATE invoices h SET discount_total = round(h.discount_total, d), tax_total = s.tax, total = s.net + s.tax, subtotal = s.net + round(h.discount_total, d) FROM (SELECT invoice_id AS id, sum(line_total) AS net, sum(tax_amount) AS tax FROM invoice_items GROUP BY 1) s WHERE s.id = h.id AND h.status IN ('draft', 'pending_approval');
  UPDATE invoices SET currency = target, exchange_rate = 1 WHERE currency = source AND status IN ('draft', 'pending_approval');
  UPDATE credit_note_items l SET line_total = round(line_total, d), tax_amount = round(tax_amount, d) FROM credit_notes h WHERE h.id = l.credit_note_id AND h.status IN ('draft', 'pending_approval');
  UPDATE credit_notes h SET discount_total = round(h.discount_total, d), tax_total = s.tax, total = s.net + s.tax, subtotal = s.net + round(h.discount_total, d) FROM (SELECT credit_note_id AS id, sum(line_total) AS net, sum(tax_amount) AS tax FROM credit_note_items GROUP BY 1) s WHERE s.id = h.id AND h.status IN ('draft', 'pending_approval');
  UPDATE credit_notes SET currency = target, exchange_rate = 1 WHERE currency = source AND status IN ('draft', 'pending_approval');
  UPDATE purchase_order_items l SET line_total = round(line_total, d), tax_amount = round(tax_amount, d) FROM purchase_orders h WHERE h.id = l.purchase_order_id AND true;
  UPDATE purchase_orders h SET discount_total = round(h.discount_total, d), tax_total = s.tax, total = s.net + s.tax, subtotal = s.net + round(h.discount_total, d) FROM (SELECT purchase_order_id AS id, sum(line_total) AS net, sum(tax_amount) AS tax FROM purchase_order_items GROUP BY 1) s WHERE s.id = h.id AND true;
  UPDATE purchase_orders SET currency = target, exchange_rate = 1 WHERE currency = source AND status IN ('draft', 'pending_approval');
  UPDATE bill_items l SET line_total = round(line_total, d), tax_amount = round(tax_amount, d) FROM bills h WHERE h.id = l.bill_id AND h.status IN ('draft', 'pending_approval');
  UPDATE bills h SET discount_total = round(h.discount_total, d), tax_total = s.tax, total = s.net + s.tax, subtotal = s.net + round(h.discount_total, d) FROM (SELECT bill_id AS id, sum(line_total) AS net, sum(tax_amount) AS tax FROM bill_items GROUP BY 1) s WHERE s.id = h.id AND h.status IN ('draft', 'pending_approval');
  UPDATE bills SET currency = target, exchange_rate = 1 WHERE currency = source AND status IN ('draft', 'pending_approval');
  UPDATE supplier_credit_items l SET line_total = round(line_total, d), tax_amount = round(tax_amount, d) FROM supplier_credits h WHERE h.id = l.supplier_credit_id AND h.status IN ('draft', 'pending_approval');
  UPDATE supplier_credits h SET discount_total = round(h.discount_total, d), tax_total = s.tax, total = s.net + s.tax, subtotal = s.net + round(h.discount_total, d) FROM (SELECT supplier_credit_id AS id, sum(line_total) AS net, sum(tax_amount) AS tax FROM supplier_credit_items GROUP BY 1) s WHERE s.id = h.id AND h.status IN ('draft', 'pending_approval');
  UPDATE supplier_credits SET currency = target, exchange_rate = 1 WHERE currency = source AND status IN ('draft', 'pending_approval');
  UPDATE payment_allocations a SET amount = least(greatest(round(a.amount, d), least), i.total - i.amount_paid) FROM payments_received p, invoices i WHERE p.id = a.payment_id AND i.id = a.invoice_id AND p.status = 'draft' AND i.total > i.amount_paid;
  UPDATE bill_allocations a SET amount = least(round(a.amount, d), b.total - b.amount_paid) FROM payments_made p, bills b WHERE p.id = a.payment_id AND b.id = a.bill_id AND p.status = 'draft' AND p.foreign_amount IS NULL;
  UPDATE payments_received p SET amount = greatest(round(p.amount, d), least, (SELECT sum(amount) FROM payment_allocations WHERE payment_id = p.id)), currency = target, exchange_rate = 1 WHERE status = 'draft';
  UPDATE payments_made p SET amount = greatest(round(p.amount, d), least, (SELECT sum(amount) FROM bill_allocations WHERE payment_id = p.id)), currency = CASE WHEN currency = source THEN target ELSE currency END, exchange_rate = CASE WHEN currency = source THEN 1 ELSE exchange_rate END WHERE status = 'draft';

  -- 7. What is still open on posted documents is rounded, together with its largest line and its own entry.
  FOR x IN SELECT id, customer_id, is_opening, round(total - amount_paid, d) - (total - amount_paid) AS v FROM invoices WHERE status = 'posted' AND total <> round(total - amount_paid, d) + amount_paid LOOP
    UPDATE invoices SET total = total + x.v, subtotal = subtotal + x.v WHERE id = x.id;
    UPDATE invoice_items SET line_total = line_total + x.v WHERE id = (SELECT i.id FROM invoice_items i WHERE i.invoice_id = x.id ORDER BY EXISTS (SELECT 1 FROM credit_note_items c WHERE c.invoice_item_id = i.id), i.line_total DESC LIMIT 1);
    PERFORM move_entry('invoice', x.id, 'receivable', CASE WHEN x.is_opening THEN 'opening_equity' ELSE 'sales' END, x.v);
  END LOOP;
  FOR x IN SELECT id, round(total - amount_applied, d) - (total - amount_applied) AS v FROM credit_notes WHERE status = 'posted' AND total <> round(total - amount_applied, d) + amount_applied LOOP
    UPDATE credit_notes SET total = total + x.v, subtotal = subtotal + x.v WHERE id = x.id;
    UPDATE credit_note_items SET line_total = line_total + x.v WHERE id = (SELECT id FROM credit_note_items WHERE credit_note_id = x.id ORDER BY line_total DESC LIMIT 1);
    PERFORM move_entry('credit_note', x.id, 'receivable', 'sales_returns', x.v);
  END LOOP;
  FOR x IN SELECT id, coalesce(CASE WHEN currency = target THEN foreign_total - foreign_paid END, round(total - amount_paid, d)) - (total - amount_paid) AS v FROM bills WHERE status = 'posted' AND total <> amount_paid AND (foreign_total IS NULL OR currency = target) LOOP
    CONTINUE WHEN x.v = 0;
    UPDATE bills SET total = total + x.v, subtotal = subtotal + x.v WHERE id = x.id;
    UPDATE bill_items SET line_total = line_total + x.v WHERE id = (SELECT i.id FROM bill_items i WHERE i.bill_id = x.id ORDER BY EXISTS (SELECT 1 FROM supplier_credit_items c WHERE c.bill_item_id = i.id), i.line_total DESC LIMIT 1);
    PERFORM move_entry('bill', x.id, 'payable', 'exchange', x.v);
  END LOOP;
  FOR x IN SELECT id, round(total - amount_applied, d) - (total - amount_applied) AS v FROM supplier_credits WHERE status = 'posted' AND foreign_total IS NULL AND total <> round(total - amount_applied, d) + amount_applied LOOP
    UPDATE supplier_credits SET total = total + x.v, subtotal = subtotal + x.v WHERE id = x.id;
    UPDATE supplier_credit_items SET line_total = line_total + x.v WHERE id = (SELECT id FROM supplier_credit_items WHERE supplier_credit_id = x.id ORDER BY line_total DESC LIMIT 1);
    PERFORM move_entry('supplier_credit', x.id, 'payable', 'exchange', x.v);
  END LOOP;
  -- Money that was received or paid and not used yet. A cheque and its entries are the same money.
  FOR x IN SELECT p.*, round(p.amount - p.used, d) - (p.amount - p.used) AS v FROM (
      SELECT 'payment_received' AS type, id, cheque_id, amount, coalesce((SELECT sum(amount) FROM payment_allocations WHERE payment_id = p.id), 0) + coalesce((SELECT sum(amount) FROM refunds WHERE payment_received_id = p.id AND status = 'posted'), 0) AS used FROM payments_received p WHERE status = 'posted'
      UNION ALL SELECT 'payment_made', id, cheque_id, amount, coalesce((SELECT sum(amount + difference) FROM bill_allocations WHERE payment_id = p.id), 0) + coalesce((SELECT sum(amount) FROM refunds WHERE payment_made_id = p.id AND status = 'posted'), 0) FROM payments_made p WHERE status = 'posted' AND foreign_amount IS NULL) p
    WHERE p.amount <> round(p.amount - p.used, d) + p.used LOOP
    IF x.type = 'payment_received' THEN UPDATE payments_received SET amount = amount + x.v WHERE id = x.id; ELSE UPDATE payments_made SET amount = amount + x.v WHERE id = x.id; END IF;
    UPDATE cheques SET amount = amount + x.v WHERE id = x.cheque_id;
    UPDATE journal_lines l SET debit = CASE WHEN l.debit = x.amount THEN l.debit + x.v ELSE l.debit END, credit = CASE WHEN l.credit = x.amount THEN l.credit + x.v ELSE l.credit END
      FROM journals j WHERE j.id = l.journal_id AND ((j.source_type = x.type AND j.source_id = x.id) OR (j.source_type = 'cheque' AND j.source_id = x.cheque_id)) AND x.amount IN (l.debit, l.credit);
  END LOOP;
  UPDATE bank_transactions b SET amount = l.debit - l.credit FROM journal_lines l WHERE l.id = b.journal_line_id AND b.amount <> l.debit - l.credit AND l.debit <> l.credit;

  -- 8. Those suppliers are now ordinary ones.
  UPDATE bill_allocations a SET foreign_amount = NULL FROM bills b WHERE b.id = a.bill_id AND b.currency = target;
  UPDATE refunds f SET foreign_amount = NULL FROM suppliers s WHERE s.id = f.supplier_id AND s.currency = target;
  UPDATE payments_made SET foreign_amount = NULL, exchange_rate = 1 WHERE currency = target;
  UPDATE purchase_order_items l SET foreign_price = NULL, foreign_total = NULL, foreign_tax = NULL FROM purchase_orders h WHERE h.id = l.purchase_order_id AND h.currency = target;
  UPDATE purchase_orders SET foreign_subtotal = NULL, foreign_tax = NULL, foreign_total = NULL, exchange_rate = 1 WHERE currency = target;
  UPDATE bill_items l SET foreign_price = NULL, foreign_total = NULL, foreign_tax = NULL FROM bills h WHERE h.id = l.bill_id AND h.currency = target;
  UPDATE bills SET foreign_subtotal = NULL, foreign_tax = NULL, foreign_total = NULL, exchange_rate = 1, foreign_paid = 0 WHERE currency = target;
  UPDATE supplier_credit_items l SET foreign_price = NULL, foreign_total = NULL, foreign_tax = NULL FROM supplier_credits h WHERE h.id = l.supplier_credit_id AND h.currency = target;
  UPDATE supplier_credits SET foreign_subtotal = NULL, foreign_tax = NULL, foreign_total = NULL, exchange_rate = 1 WHERE currency = target;
  UPDATE quotations SET exchange_rate = 1 WHERE currency = target;
  UPDATE sales_orders SET exchange_rate = 1 WHERE currency = target;
  UPDATE invoices SET exchange_rate = 1 WHERE currency = target;
  UPDATE credit_notes SET exchange_rate = 1 WHERE currency = target;
  UPDATE payments_received SET exchange_rate = 1 WHERE currency = target;
  UPDATE suppliers SET currency = NULL WHERE currency = target;
  PERFORM set_config('app.changing_currency', 'off', true);
END $fn$;

/* Makes the last entry of a document larger or smaller on both sides. */
CREATE FUNCTION move_entry(type text, source uuid, party text, other text, v numeric) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
DECLARE jid uuid; p record; o record; n numeric;
BEGIN
  SELECT j.id INTO jid FROM journals j WHERE j.source_type = type AND j.source_id = source AND j.status = 'posted' AND j.reverses_id IS NULL AND NOT EXISTS (SELECT 1 FROM journals k WHERE k.reverses_id = j.id)
    AND EXISTS (SELECT 1 FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.journal_id = j.id AND a.system_key = party) ORDER BY j.created_at DESC LIMIT 1;
  SELECT l.* INTO p FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.journal_id = jid AND a.system_key = party ORDER BY l.debit + l.credit DESC LIMIT 1;
  IF p.id IS NULL THEN RAISE EXCEPTION 'No entry for % %', type, source; END IF;
  n := CASE WHEN p.debit > 0 THEN v ELSE -v END;
  UPDATE journal_lines SET debit = CASE WHEN debit > 0 THEN debit + v ELSE 0 END, credit = CASE WHEN credit > 0 THEN credit + v ELSE 0 END WHERE id = p.id;
  SELECT l.id, l.debit - l.credit - n AS net INTO o FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.journal_id = jid AND a.system_key = other ORDER BY l.debit + l.credit DESC LIMIT 1;
  IF o.id IS NULL THEN
    INSERT INTO journal_lines (company_id, journal_id, account_id, debit, credit) SELECT p.company_id, jid, id, greatest(-n, 0), greatest(n, 0) FROM accounts WHERE system_key = other;
  ELSIF o.net = 0 THEN DELETE FROM journal_lines WHERE id = o.id;
  ELSE UPDATE journal_lines SET debit = greatest(o.net, 0), credit = greatest(-o.net, 0) WHERE id = o.id; END IF;
END $fn$;
REVOKE ALL ON FUNCTION change_currency(char, char, numeric, date), move_entry(text, uuid, text, text, numeric) FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO supply_currency;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO supply_currency;
GRANT EXECUTE ON FUNCTION move_entry(text, uuid, text, text, numeric) TO supply_currency;
GRANT EXECUTE ON FUNCTION change_currency(char, char, numeric, date) TO supply_app;
-- Whoever runs the migrations has to be a member, and the new owner needs CREATE on the schema for a moment.
DO $$ BEGIN EXECUTE format('GRANT supply_currency TO %I', current_user); EXCEPTION WHEN OTHERS THEN NULL; END $$;
GRANT CREATE ON SCHEMA public TO supply_currency;
ALTER FUNCTION change_currency(char, char, numeric, date) OWNER TO supply_currency;
REVOKE CREATE ON SCHEMA public FROM supply_currency;
