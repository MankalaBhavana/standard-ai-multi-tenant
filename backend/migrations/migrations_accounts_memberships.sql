-- One login (accounts) -> many hospital memberships (users rows with account_id).
-- Idempotent; safe to run at every startup.

CREATE TABLE IF NOT EXISTS accounts (
    id              SERIAL PRIMARY KEY,
    email           TEXT NOT NULL,
    password_hash   TEXT NOT NULL,
    full_name       TEXT,
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until    TIMESTAMPTZ,
    last_login_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounts_email_lower ON accounts (lower(email));

CREATE TABLE IF NOT EXISTS login_selections (
    id          SERIAL PRIMARY KEY,
    token_hash  TEXT NOT NULL UNIQUE,
    account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at  TIMESTAMPTZ NOT NULL,
    created_at  TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_audit_log (
    id                SERIAL PRIMARY KEY,
    hospital_id       INTEGER,
    actor_user_id     INTEGER,
    actor_account_id  INTEGER,
    actor_username    TEXT,
    action            TEXT NOT NULL,
    outcome           TEXT NOT NULL DEFAULT 'allowed',
    target            TEXT,
    details           TEXT,
    ip_address        TEXT,
    created_at        TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_hospital ON admin_audit_log (hospital_id, id);

ALTER TABLE users ADD COLUMN IF NOT EXISTS account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_users_account ON users (account_id);
-- A membership is one users row per (account, hospital).
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_account_hospital ON users (account_id, hospital_id) WHERE account_id IS NOT NULL;

-- Usernames were globally unique; they are now unique per hospital (case-insensitive), so the same
-- person can hold a membership in several hospitals. If existing data has case-variant duplicates
-- inside one hospital the unique index is skipped (the old per-hospital checks in code still apply).
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_username_key;
DO $$
BEGIN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_users_hospital_username_lower ON users (hospital_id, lower(username));
EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE 'uq_users_hospital_username_lower skipped: duplicate usernames within a hospital';
END $$;

-- One-time backfill (only while accounts is empty): give every user whose e-mail is valid and
-- unique across the whole platform an account that reuses their current password hash. E-mails
-- that appear on several rows are NOT linked automatically - nothing proves they are one person.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM accounts) THEN
        INSERT INTO accounts (email, password_hash, full_name)
        SELECT lower(btrim(u.email)), u.password_hash, u.full_name
        FROM users u
        WHERE u.email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
          AND lower(btrim(u.email)) IN (
              SELECT lower(btrim(email)) FROM users WHERE email IS NOT NULL GROUP BY 1 HAVING COUNT(*) = 1)
        ON CONFLICT DO NOTHING;

        UPDATE users u SET account_id = a.id
        FROM accounts a
        WHERE u.account_id IS NULL AND lower(btrim(u.email)) = lower(a.email);
    END IF;
END $$;

-- Optional global username: an account may sign in with it instead of the e-mail.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS username TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounts_username_lower ON accounts (lower(username)) WHERE username IS NOT NULL;
-- Backfilled accounts inherit the linked user's username when it is unique across the platform.
UPDATE accounts a SET username = u.username
FROM users u
WHERE u.account_id = a.id AND a.username IS NULL AND u.username !~ '@'
  AND (SELECT COUNT(*) FROM users x WHERE lower(x.username) = lower(u.username)) = 1
  AND NOT EXISTS (SELECT 1 FROM accounts b WHERE lower(b.username) = lower(u.username));
