-- Default texts printed on documents (Settings > Templates).
ALTER TABLE company_settings
  ADD COLUMN quotation_terms text,
  ADD COLUMN invoice_terms text,
  ADD COLUMN document_footer text,
  ADD COLUMN quotation_valid_days int NOT NULL DEFAULT 15 CHECK (quotation_valid_days BETWEEN 1 AND 365);
