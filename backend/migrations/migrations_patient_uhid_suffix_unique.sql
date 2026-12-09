-- The last four digits of a UHID (PAT-YYYYMMDD-NNNN) are unique within a hospital, so staff can find a patient by typing
-- just those digits. Skipped (with a notice) if a hospital database still has two patients sharing a suffix, so a
-- start-up never fails on old data; resolve those and the next start-up applies the rule.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM patients GROUP BY hospital_id, right(patient_id, 4) HAVING count(*) > 1) THEN
        RAISE NOTICE 'uq_patients_h_uhid_suffix skipped: duplicate UHID suffixes exist';
    ELSE
        CREATE UNIQUE INDEX IF NOT EXISTS uq_patients_h_uhid_suffix ON patients (hospital_id, right(patient_id, 4));
    END IF;
END $$;
