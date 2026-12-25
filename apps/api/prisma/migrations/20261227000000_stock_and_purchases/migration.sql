-- Which document line a movement belongs to, so batches can be shown and returned per line.
ALTER TABLE stock_movements ADD COLUMN source_line uuid;
CREATE INDEX stock_movements_item_recent ON stock_movements (company_id, item_id, created_at DESC);

-- Bills made straight from a purchase order.
ALTER TABLE bill_items ADD COLUMN purchase_order_item_id uuid;
ALTER TABLE bill_items ADD CONSTRAINT bill_items_purchase_order_item_fkey FOREIGN KEY (company_id, purchase_order_item_id) REFERENCES purchase_order_items (company_id, id);
CREATE INDEX bill_items_purchase_order_item ON bill_items (company_id, purchase_order_item_id);

-- A supplier's invoice number may be entered again after its bill was voided or deleted.
ALTER TABLE bills DROP CONSTRAINT bills_company_id_supplier_id_supplier_invoice_number_key;
CREATE UNIQUE INDEX bills_supplier_invoice ON bills ((company_id::text), supplier_id, lower(supplier_invoice_number)) WHERE status <> 'void' AND deleted_at IS NULL;

-- Signatures and delivery photos are kept with the company's data, behind the same row-level security.
ALTER TABLE attachments ADD COLUMN content bytea;
ALTER TABLE attachments ADD CONSTRAINT attachments_content_size CHECK (content IS NULL OR octet_length(content) = size_bytes);
CREATE INDEX attachments_entity ON attachments (company_id, entity_type, entity_id);
