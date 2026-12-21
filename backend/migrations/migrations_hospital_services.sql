-- Master Setup > Add Services: the hospital's own list of billable services and the price of each.
CREATE TABLE IF NOT EXISTS hospital_services (
    id SERIAL PRIMARY KEY,
    hospital_id INTEGER NOT NULL DEFAULT 1,
    service_name TEXT NOT NULL,
    price DOUBLE PRECISION NOT NULL DEFAULT 0,
    created_by TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS hospital_services_name_uq ON hospital_services (hospital_id, lower(service_name));
