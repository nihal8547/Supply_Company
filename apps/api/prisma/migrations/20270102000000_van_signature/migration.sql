-- Who signed for a van sale. The signature itself is an attachment of the invoice.
ALTER TABLE invoices ADD COLUMN received_by text;
