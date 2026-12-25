-- Lists and reports go by date, and most pages only ask for what is still open.
CREATE INDEX invoices_by_date ON invoices (company_id, doc_date);
CREATE INDEX invoices_open ON invoices (company_id, due_date) INCLUDE (total, amount_paid) WHERE status = 'posted' AND amount_paid < total;
CREATE INDEX bills_open ON bills (company_id, due_date) INCLUDE (total, amount_paid) WHERE status = 'posted' AND amount_paid < total;
CREATE INDEX payments_received_by_date ON payments_received (company_id, payment_date);
CREATE INDEX payments_made_by_date ON payments_made (company_id, payment_date);
CREATE INDEX credit_notes_by_date ON credit_notes (company_id, doc_date);
-- One account's entries and balance, without reading the lines themselves.
CREATE INDEX journal_lines_account_sums ON journal_lines (company_id, account_id) INCLUDE (journal_id, debit, credit);
DROP INDEX IF EXISTS journal_lines_company_id_account_id_idx;
