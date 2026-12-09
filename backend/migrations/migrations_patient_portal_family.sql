-- Patient Portal: sign in with a mobile number, and family accounts (one account linked to several patients).
-- Only touches tables created by migrations_patient_portal.sql (no clinical or pre-existing table).

-- One account may now be linked to several patient records in the same hospital (family members). A hospital
-- patient record still belongs to at most ONE account: uq_patient_membership_hospital_patient is unchanged.
DROP INDEX IF EXISTS uq_patient_membership_account_hospital;
CREATE INDEX IF NOT EXISTS idx_patient_membership_account_hospital ON patient_hospital_memberships (patient_account_id, hospital_id);

-- Keyed hash (HMAC) of the patient's mobile number, never the number itself. Lets a mobile-number sign-in find candidates
-- without searching every hospital database.
ALTER TABLE patient_hospital_memberships ADD COLUMN IF NOT EXISTS phone_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_patient_membership_phone ON patient_hospital_memberships (phone_hash) WHERE phone_hash IS NOT NULL;

-- Which family member (membership) a session is currently viewing.
ALTER TABLE patient_sessions ADD COLUMN IF NOT EXISTS active_membership_id INTEGER;

-- Short-lived, single-use ticket issued AFTER a correct mobile + password, so the patient can pick who to view
-- without sending the password again.
CREATE TABLE IF NOT EXISTS patient_login_tickets (
    id             SERIAL PRIMARY KEY,
    token_hash     TEXT NOT NULL UNIQUE,
    membership_ids INTEGER[] NOT NULL,
    expires_at     TIMESTAMPTZ NOT NULL,
    used_at        TIMESTAMPTZ,
    ip_address     TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Failed mobile-number sign-ins per number. Locking this channel does NOT lock any account, so a stranger who knows
-- someone's number cannot lock them out of signing in with their Patient ID.
CREATE TABLE IF NOT EXISTS patient_mobile_attempts (
    phone_hash      TEXT PRIMARY KEY,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until    TIMESTAMPTZ,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
