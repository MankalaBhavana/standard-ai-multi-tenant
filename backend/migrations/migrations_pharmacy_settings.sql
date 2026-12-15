-- Pharmacy Settings (dosage forms, store locations, ...) is one key/value row per hospital. The table used to be
-- created lazily by the first request, which fails for the least-privilege application login, so it is created here
-- (migrations run as the database owner at start-up).
CREATE TABLE IF NOT EXISTS pharmacy_settings (
    hospital_id INTEGER NOT NULL DEFAULT 1,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_by TEXT,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (hospital_id, key)
);
