-- WhatsApp Business (Meta Cloud API) settings per hospital, set by the platform admin. See whatsapp.py.
-- whatsapp_token is encrypted (tenant_secrets) and never returned by an API.
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS whatsapp_number TEXT;
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS whatsapp_phone_number_id TEXT;
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS whatsapp_business_account_id TEXT;
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS whatsapp_token TEXT;
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS whatsapp_enabled BOOLEAN NOT NULL DEFAULT FALSE;
