-- Database-per-hospital: the control database keeps the hospital registry; each hospital's own database
-- is named here. NULL means the hospital is still served from the shared database.
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS db_name TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_hospitals_db_name ON hospitals (db_name) WHERE db_name IS NOT NULL;

-- Per-hospital database login (the password is stored ENCRYPTED, never returned by any API), provisioning
-- state, schema/migration tracking and backup status. The registry is the only place these live.
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS db_user TEXT;
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS db_secret TEXT;
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS provision_status TEXT NOT NULL DEFAULT 'ready';
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS schema_version TEXT;
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS migration_status TEXT;
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS migration_error TEXT;
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS migrated_at TIMESTAMPTZ;
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS last_backup_at TIMESTAMPTZ;
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS last_backup_file TEXT;
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS last_backup_bytes BIGINT;
