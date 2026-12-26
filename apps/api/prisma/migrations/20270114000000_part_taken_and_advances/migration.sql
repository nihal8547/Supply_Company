-- A customer can take only a part of a delivery. `quantity` is what they took; `sent_quantity` what the van brought, when that was more.
ALTER TABLE delivery_note_items ADD sent_quantity numeric(18,4);
ALTER TABLE delivery_note_items DROP CONSTRAINT delivery_note_items_quantity_check;
ALTER TABLE delivery_note_items ADD CONSTRAINT delivery_note_items_quantity_check CHECK (quantity > 0 OR (quantity = 0 AND sent_quantity > 0));
ALTER TABLE delivery_notes ADD refused_reason text;

-- Money that was paid in advance before the company started here. No bank or cash box took it here.
ALTER TABLE payments_received DROP CONSTRAINT payments_received_method_check;
ALTER TABLE payments_received ADD CONSTRAINT payments_received_method_check CHECK (method IN ('cash', 'cheque', 'bank', 'card', 'opening'));
ALTER TABLE payments_made DROP CONSTRAINT payments_made_method_check;
ALTER TABLE payments_made ADD CONSTRAINT payments_made_method_check CHECK (method IN ('cash', 'cheque', 'bank', 'card', 'opening'));
