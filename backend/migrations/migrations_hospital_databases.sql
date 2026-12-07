-- Database-per-hospital: the control database keeps the hospital registry; each hospital's own database
-- is named here. NULL means the hospital is still served from the shared database.
ALTER TABLE hospitals ADD COLUMN IF NOT EXISTS db_name TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_hospitals_db_name ON hospitals (db_name) WHERE db_name IS NOT NULL;
