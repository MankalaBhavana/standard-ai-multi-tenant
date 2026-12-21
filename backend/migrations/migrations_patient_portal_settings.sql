-- What a hospital lets its patients see in the Patient Portal (sections and detail fields), one JSON row per hospital.
CREATE TABLE IF NOT EXISTS patient_portal_settings (
    hospital_id INTEGER NOT NULL DEFAULT 1,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_by TEXT,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (hospital_id, key)
);
