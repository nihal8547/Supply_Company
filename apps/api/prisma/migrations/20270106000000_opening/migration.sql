-- What customers and suppliers already owed when a company starts here. Such a document counts as money to
-- collect or to pay, but never as a sale or a purchase: its other side is Opening Balance Equity.
ALTER TABLE invoices ADD COLUMN is_opening boolean NOT NULL DEFAULT false;
ALTER TABLE bills ADD COLUMN is_opening boolean NOT NULL DEFAULT false;
