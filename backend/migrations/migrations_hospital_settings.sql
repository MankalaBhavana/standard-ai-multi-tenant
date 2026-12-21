-- Small per-hospital settings kept as key / JSON-value rows (for example the patient Title list in Master Setup).
CREATE TABLE IF NOT EXISTS hospital_settings (
    hospital_id INTEGER NOT NULL DEFAULT 1,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_by TEXT,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (hospital_id, key)
);
