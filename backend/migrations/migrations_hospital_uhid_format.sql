-- Optional per-hospital Patient UHID format, set by the platform admin when the hospital is created, e.g.
-- 'CGH-{YY}{MM}-{#####}'. NULL means the built-in default, PAT-YYYYMMDD-0001. See uhid_format.py for the syntax.
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS uhid_format TEXT;
