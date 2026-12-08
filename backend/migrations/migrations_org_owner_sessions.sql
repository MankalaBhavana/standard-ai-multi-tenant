-- A hospital-group (organization) admin can open the hospitals granted to them and work in them.
-- The session lives in the hospital's own database, so it records WHICH group admin opened it.
-- Additive only: a nullable column and an index; no existing row or column is changed.
-- Rollback: DROP INDEX IF EXISTS idx_sessions_org_admin; ALTER TABLE sessions DROP COLUMN IF EXISTS org_admin_id;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS org_admin_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_sessions_org_admin ON sessions (org_admin_id) WHERE org_admin_id IS NOT NULL;
