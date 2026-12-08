-- Modules a hospital is licensed to use, set by the platform admin. A JSON list of module keys;
-- NULL means "every module" (so existing hospitals keep full access until someone restricts them).
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS enabled_modules TEXT;
