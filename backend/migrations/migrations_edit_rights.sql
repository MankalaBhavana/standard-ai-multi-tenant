-- Per-employee rights to edit bills and to change a patient's registration date and time.
-- Super Admins always hold both; everyone else only when ticked in Employee Management. Idempotent.
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_edit_bills BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_edit_registration_date BOOLEAN NOT NULL DEFAULT FALSE;
