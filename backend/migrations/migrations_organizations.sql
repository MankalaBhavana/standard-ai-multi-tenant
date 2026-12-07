-- Organizations (hospital groups) and their administrators. Org admins see CONSOLIDATED, READ-ONLY
-- figures for the hospitals they are explicitly granted; they are not hospital users and cannot change
-- any hospital record.
CREATE TABLE IF NOT EXISTS organizations (
    id          SERIAL PRIMARY KEY,
    code        TEXT NOT NULL,
    name        TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    created_at  TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_organizations_code_lower ON organizations (lower(code));

-- A hospital belongs to at most one organization.
CREATE TABLE IF NOT EXISTS organization_hospitals (
    organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    hospital_id     INTEGER NOT NULL REFERENCES hospitals(id) ON DELETE CASCADE,
    added_at        TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (organization_id, hospital_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_organization_hospitals_hospital ON organization_hospitals (hospital_id);

CREATE TABLE IF NOT EXISTS organization_admins (
    id              SERIAL PRIMARY KEY,
    organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    username        TEXT NOT NULL,
    password_hash   TEXT NOT NULL,
    full_name       TEXT,
    email           TEXT,
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until    TIMESTAMPTZ,
    last_login_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_organization_admins_username_lower ON organization_admins (lower(username));

-- Which of the organization's hospitals an admin may see. No row, no access.
CREATE TABLE IF NOT EXISTS organization_admin_hospitals (
    organization_admin_id INTEGER NOT NULL REFERENCES organization_admins(id) ON DELETE CASCADE,
    hospital_id           INTEGER NOT NULL REFERENCES hospitals(id) ON DELETE CASCADE,
    PRIMARY KEY (organization_admin_id, hospital_id)
);

CREATE TABLE IF NOT EXISTS organization_sessions (
    id                    SERIAL PRIMARY KEY,
    organization_admin_id INTEGER NOT NULL REFERENCES organization_admins(id) ON DELETE CASCADE,
    token_hash            TEXT NOT NULL UNIQUE,
    expires_at            TIMESTAMPTZ NOT NULL,
    last_seen             TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    created_at            TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    ip_address            TEXT,
    user_agent            TEXT
);
