-- Suppliers who sell in another currency. Every amount in the books stays in the company's currency; what the document
-- says in its own currency is kept next to it. `exchange_rate` is what one unit of `currency` is worth.
ALTER TABLE purchase_orders ADD foreign_subtotal numeric(18,4), ADD foreign_tax numeric(18,4), ADD foreign_total numeric(18,4);
ALTER TABLE bills ADD foreign_subtotal numeric(18,4), ADD foreign_tax numeric(18,4), ADD foreign_total numeric(18,4), ADD foreign_paid numeric(18,4) NOT NULL DEFAULT 0;
ALTER TABLE supplier_credits ADD foreign_subtotal numeric(18,4), ADD foreign_tax numeric(18,4), ADD foreign_total numeric(18,4);
ALTER TABLE purchase_order_items ADD foreign_price numeric(18,4), ADD foreign_total numeric(18,4), ADD foreign_tax numeric(18,4);
ALTER TABLE bill_items ADD foreign_price numeric(18,4), ADD foreign_total numeric(18,4), ADD foreign_tax numeric(18,4);
ALTER TABLE supplier_credit_items ADD foreign_price numeric(18,4), ADD foreign_total numeric(18,4), ADD foreign_tax numeric(18,4);
ALTER TABLE payments_made ADD foreign_amount numeric(18,4);
ALTER TABLE refunds ADD foreign_amount numeric(18,4), ADD bank_amount numeric(18,4);
-- `amount` is what the bill gets smaller by, `amount + difference` what the payment is used up by.
ALTER TABLE bill_allocations ADD foreign_amount numeric(18,4), ADD difference numeric(18,4) NOT NULL DEFAULT 0;
-- One cent of a small currency can be worth less than the smallest coin of the company's.
ALTER TABLE bill_allocations DROP CONSTRAINT bill_allocations_amount_check, ADD CONSTRAINT bill_allocations_amount_check CHECK (amount >= 0);
