-- Variants: the same product in another size, colour or thickness. Each one is an item of its own, with its own
-- code, price, barcode and stock. All variants of one product carry the same `variant_group`.
ALTER TABLE items
  ADD COLUMN variant_group uuid,
  ADD COLUMN variant_base text,
  ADD COLUMN variant_options jsonb,
  ADD CONSTRAINT items_variant_whole CHECK ((variant_group IS NULL) = (variant_base IS NULL) AND (variant_group IS NULL) = (variant_options IS NULL));
CREATE UNIQUE INDEX items_variant_once ON items (company_id, variant_group, variant_options) WHERE variant_group IS NOT NULL AND deleted_at IS NULL;
-- The days a statement covers that is sent to a customer.
ALTER TABLE message_queue ADD COLUMN period_from date, ADD COLUMN period_to date;
