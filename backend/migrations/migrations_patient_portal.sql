-- Patient Portal: CENTRAL patient identity (control database). Additive only: no existing table is altered.
-- Holds credentials, hospital memberships, single-use activation/reset tokens, sessions and an audit trail.
-- NO clinical data lives here: prescriptions and patient records stay in each hospital's own database and
-- are read there, per request, only after the membership is verified.
CREATE TABLE IF NOT EXISTS patient_accounts (
    id                   SERIAL PRIMARY KEY,
    patient_login_id     TEXT NOT NULL,
    password_hash        TEXT NOT NULL,
    account_status       TEXT NOT NULL DEFAULT 'active' CHECK (account_status IN ('active', 'disabled')),
    must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
    failed_attempts      INTEGER NOT NULL DEFAULT 0,
    locked_until         TIMESTAMPTZ,
    terms_accepted_at    TIMESTAMPTZ,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_login_at        TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_patient_accounts_login_lower ON patient_accounts (lower(patient_login_id));

-- One row per (account, hospital) and per (hospital, patient record). A revoked row is kept as history and is
-- only reactivated by a fresh activation token that a Hospital Super Admin issued.
CREATE TABLE IF NOT EXISTS patient_hospital_memberships (
    id                  SERIAL PRIMARY KEY,
    patient_account_id  INTEGER NOT NULL REFERENCES patient_accounts(id) ON DELETE CASCADE,
    hospital_id         INTEGER NOT NULL REFERENCES hospitals(id) ON DELETE CASCADE,
    hospital_patient_id TEXT NOT NULL,
    membership_status   TEXT NOT NULL DEFAULT 'active' CHECK (membership_status IN ('active', 'revoked')),
    linked_at           TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    revoked_at          TIMESTAMPTZ,
    revoked_by          TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_patient_membership_account_hospital ON patient_hospital_memberships (patient_account_id, hospital_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_patient_membership_hospital_patient ON patient_hospital_memberships (hospital_id, hospital_patient_id);

-- Only the SHA-256 of a token is stored. Single use (used_at), revocable (revoked_at), short-lived (expires_at).
CREATE TABLE IF NOT EXISTS patient_activation_tokens (
    id                  SERIAL PRIMARY KEY,
    purpose             TEXT NOT NULL DEFAULT 'activation' CHECK (purpose IN ('activation', 'password_reset')),
    token_hash          TEXT NOT NULL UNIQUE,
    hospital_id         INTEGER NOT NULL REFERENCES hospitals(id) ON DELETE CASCADE,
    hospital_patient_id TEXT NOT NULL,
    patient_account_id  INTEGER REFERENCES patient_accounts(id) ON DELETE CASCADE,
    expires_at          TIMESTAMPTZ NOT NULL,
    used_at             TIMESTAMPTZ,
    revoked_at          TIMESTAMPTZ,
    created_by          TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_patient_tokens_patient ON patient_activation_tokens (hospital_id, hospital_patient_id);

CREATE TABLE IF NOT EXISTS patient_sessions (
    id                 SERIAL PRIMARY KEY,
    patient_account_id INTEGER NOT NULL REFERENCES patient_accounts(id) ON DELETE CASCADE,
    token_hash         TEXT NOT NULL UNIQUE,
    active_hospital_id INTEGER,
    expires_at         TIMESTAMPTZ NOT NULL,
    last_seen          TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    created_at         TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    ip_address         TEXT,
    user_agent         TEXT
);
CREATE INDEX IF NOT EXISTS idx_patient_sessions_account ON patient_sessions (patient_account_id);

CREATE TABLE IF NOT EXISTS patient_audit_logs (
    id                 SERIAL PRIMARY KEY,
    patient_account_id INTEGER,
    hospital_id        INTEGER,
    actor              TEXT,
    action             TEXT NOT NULL,
    outcome            TEXT NOT NULL DEFAULT 'allowed',
    details            TEXT,
    ip_address         TEXT,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_patient_audit_account ON patient_audit_logs (patient_account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_patient_audit_ip ON patient_audit_logs (ip_address, created_at DESC);
