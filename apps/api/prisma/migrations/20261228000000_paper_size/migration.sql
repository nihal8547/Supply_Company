-- The paper every document is made for, downloaded or printed. A4 unless the company chooses another.
ALTER TABLE company_settings ADD COLUMN paper_size text NOT NULL DEFAULT 'A4' CHECK (paper_size IN ('A3','A4','A5','B2','B4','B5'));
