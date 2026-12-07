-- Platform (vendor) administrators: separate from hospital users, with their own sessions and audit trail.
CREATE TABLE IF NOT EXISTS platform_admins (
    id              SERIAL PRIMARY KEY,
    username        TEXT NOT NULL,
    password_hash   TEXT NOT NULL,
    full_name       TEXT,
    email           TEXT,
    is_root         BOOLEAN NOT NULL DEFAULT FALSE,
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until    TIMESTAMPTZ,
    last_login_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_platform_admins_username_lower ON platform_admins (lower(username));

CREATE TABLE IF NOT EXISTS platform_sessions (
    id                SERIAL PRIMARY KEY,
    platform_admin_id INTEGER NOT NULL REFERENCES platform_admins(id) ON DELETE CASCADE,
    token_hash        TEXT NOT NULL UNIQUE,
    expires_at        TIMESTAMPTZ NOT NULL,
    last_seen         TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    created_at        TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    ip_address        TEXT,
    user_agent        TEXT
);
CREATE INDEX IF NOT EXISTS idx_platform_sessions_admin ON platform_sessions (platform_admin_id);

CREATE TABLE IF NOT EXISTS platform_audit_log (
    id                SERIAL PRIMARY KEY,
    platform_admin_id INTEGER,
    admin_username    TEXT,
    action            TEXT NOT NULL,
    outcome           TEXT NOT NULL DEFAULT 'allowed',
    hospital_code     TEXT,
    details           TEXT,
    ip_address        TEXT,
    created_at        TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_platform_audit_id ON platform_audit_log (id);

-- A hospital session opened by a platform admin ("support session"). Such sessions are never revoked by
-- the hospital user's own login, and end when the platform admin is deactivated or signs out.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS platform_admin_id INTEGER REFERENCES platform_admins(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_sessions_platform_admin ON sessions (platform_admin_id) WHERE platform_admin_id IS NOT NULL;

