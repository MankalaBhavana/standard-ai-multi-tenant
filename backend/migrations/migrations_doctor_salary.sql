-- Salary the hospital pays a doctor, recorded per month (independent of consultation-fee payouts).
CREATE TABLE IF NOT EXISTS doctor_salary_payments (
    id SERIAL PRIMARY KEY,
    doctor_name TEXT NOT NULL,
    salary_month TEXT NOT NULL, -- 'YYYY-MM'
    amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    payment_mode TEXT NOT NULL,
    reference TEXT,
    paid_date DATE NOT NULL,
    recorded_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_doctor_salary_month ON doctor_salary_payments (salary_month);
