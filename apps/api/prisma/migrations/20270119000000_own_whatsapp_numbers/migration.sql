-- A number belongs to the company (user_id is null) or to one person, who connected it from their own account.
ALTER TABLE whatsapp_numbers
  ADD COLUMN user_id uuid,
  -- Whose messages come into the program: everyone who writes, or only people who are in the lists already.
  ADD COLUMN take_in text NOT NULL DEFAULT 'everyone' CHECK (take_in IN ('everyone','known')),
  ADD COLUMN ai_on boolean NOT NULL DEFAULT true,
  ADD COLUMN make_enquiries boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT whatsapp_numbers_user_fkey FOREIGN KEY (company_id, user_id) REFERENCES users (company_id, id);
CREATE UNIQUE INDEX whatsapp_numbers_user ON whatsapp_numbers (company_id, user_id) WHERE deleted_at IS NULL AND user_id IS NOT NULL;

-- A customer who writes to the company and to a salesman has two chats, as on the phone.
ALTER TABLE conversations
  ADD COLUMN owner_id uuid,
  ADD COLUMN is_private boolean NOT NULL DEFAULT false,
  ADD COLUMN enquiry_id uuid,
  ADD CONSTRAINT conversations_owner_fkey FOREIGN KEY (company_id, owner_id) REFERENCES users (company_id, id),
  ADD CONSTRAINT conversations_enquiry_fkey FOREIGN KEY (company_id, enquiry_id) REFERENCES enquiries (company_id, id);
ALTER TABLE conversations DROP CONSTRAINT conversations_company_id_channel_id_contact_address_key;
CREATE UNIQUE INDEX conversations_contact ON conversations (company_id, channel_id, contact_address, owner_id) NULLS NOT DISTINCT;
CREATE INDEX conversations_owner ON conversations (company_id, owner_id) WHERE owner_id IS NOT NULL;
CREATE INDEX conversations_enquiry ON conversations (company_id, enquiry_id) WHERE enquiry_id IS NOT NULL;

ALTER TABLE company_settings ADD COLUMN own_whatsapp_numbers boolean NOT NULL DEFAULT true;
