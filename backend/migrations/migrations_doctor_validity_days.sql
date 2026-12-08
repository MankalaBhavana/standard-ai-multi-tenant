-- Consultation validity: the number of days a paid consultation with this doctor stays valid.
-- NULL / 0 = no validity set, so existing doctors behave exactly as before.
-- Additive only (one nullable column). Rollback: ALTER TABLE doctor_schedules DROP COLUMN IF EXISTS validity_days;
ALTER TABLE doctor_schedules ADD COLUMN IF NOT EXISTS validity_days INTEGER;
