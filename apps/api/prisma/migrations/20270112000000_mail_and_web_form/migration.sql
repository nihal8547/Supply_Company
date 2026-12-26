-- Emails that customers send come into the Inbox, and a page of the company takes enquiries from its website.
ALTER TABLE messages ADD subject text;
ALTER TABLE enquiries ADD contact_email text;
-- Null: the page for enquiries is switched off.
ALTER TABLE company_settings ADD web_form_key text;
