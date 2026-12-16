-- Bring appointments_status_check in line with the model: queue statuses 'waiting', 'skipped', 'no_show' and
-- 'in-consultation' were rejected, so closing a patient's stale earlier-day entry (-> no_show) failed and blocked new bookings.
-- Idempotent; safe to run on every boot.
ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_status_check;
ALTER TABLE appointments ADD CONSTRAINT appointments_status_check
  CHECK (status = ANY (ARRAY['scheduled'::text, 'checked_in'::text, 'in_consultation'::text, 'in-consultation'::text, 'completed'::text, 'cancelled'::text, 'skipped'::text, 'no_show'::text, 'waiting'::text]));
