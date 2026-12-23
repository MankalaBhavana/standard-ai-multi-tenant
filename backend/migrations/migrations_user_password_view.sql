-- Encrypted copy (tenant_secrets) of a staff password so the hospital's Super Admin can view it.
-- Sign-in still checks password_hash only. Idempotent; safe to run on every boot.
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_encrypted TEXT;
