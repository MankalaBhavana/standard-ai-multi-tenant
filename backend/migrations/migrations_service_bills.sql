-- Patient Registration > Service Billing: the Master Setup services billed to a patient. The bill itself is a normal
-- invoice (module OP); these rows are its service lines.
CREATE TABLE IF NOT EXISTS service_bill_items (
    id SERIAL PRIMARY KEY,
    hospital_id INTEGER NOT NULL DEFAULT 1,
    invoice_id INTEGER NOT NULL,
    service_id INTEGER,
    service_name TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    unit_price DOUBLE PRECISION NOT NULL DEFAULT 0,
    amount DOUBLE PRECISION NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_service_bill_items_invoice ON service_bill_items (invoice_id);
ALTER TABLE service_bill_items ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'service';
