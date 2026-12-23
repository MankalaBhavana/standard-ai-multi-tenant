-- The symptoms / chief complaint of the visit, kept with its prescription. Idempotent; safe to run on every boot.
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS chief_complaint TEXT;
