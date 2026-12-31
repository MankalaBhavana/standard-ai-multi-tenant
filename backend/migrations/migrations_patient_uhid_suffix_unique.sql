-- The number at the end of a UHID (PAT-YYYYMMDD-NNNN) is unique within a hospital, so staff can find a patient by typing
-- just those digits. It is the whole number, not the last four, so it can pass 9999 (leading zeros do not count).
-- Skipped (with a notice) if a hospital database still has two patients sharing a number, so a start-up never fails on
-- old data; resolve those and the next start-up applies the rule.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM patients WHERE patient_id ~ '[0-9]$'
               GROUP BY hospital_id, ltrim(substring(patient_id from '[0-9]+$'), '0') HAVING count(*) > 1) THEN
        RAISE NOTICE 'uq_patients_h_uhid_number skipped: duplicate UHID numbers exist';
    ELSE
        CREATE UNIQUE INDEX IF NOT EXISTS uq_patients_h_uhid_number
            ON patients (hospital_id, (ltrim(substring(patient_id from '[0-9]+$'), '0')));
        -- the earlier rule (last four digits unique) stopped a hospital at 10,000 patients
        DROP INDEX IF EXISTS uq_patients_h_uhid_suffix;
    END IF;
END $$;
