-- Every date is counted from the first one, so the 31st comes back after a short month.
ALTER TABLE recurring_invoices ADD COLUMN starts_on date;
ALTER TABLE recurring_journals ADD COLUMN starts_on date;
ALTER TABLE recurring_invoices ALTER COLUMN starts_on SET NOT NULL;
ALTER TABLE recurring_journals ALTER COLUMN starts_on SET NOT NULL;
