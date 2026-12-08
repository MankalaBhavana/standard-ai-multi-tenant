"""Consultation validity: a doctor's validity (days) decides how long a paid consultation stays valid.

Skipped unless TEST_DATABASE_URL is set (database name must contain "test"); set MIGRATION_DATABASE_URL to the
same database so the schema is upgraded there and nowhere else.
"""
import os
import sys
import unittest
import uuid
from datetime import date, timedelta
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(__file__))
from test_session_timeout_pg import SKIP_REASON  # noqa: E402

if not SKIP_REASON:
    from fastapi import HTTPException

    import database
    import legacy_queries as lq
    import schema_setup
    from routers import clinical, patients
    from security import resolve_hospital_id

REQ = SimpleNamespace(headers={}, client=SimpleNamespace(host="127.0.0.1"))
USER = {"username": "test_reception", "permissions": ["patients.read", "patients.write"]}


@unittest.skipIf(SKIP_REASON, SKIP_REASON or "")
class ConsultationValidityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        schema_setup.ensure_schema()
        cls.db = database.SessionLocal()
        cls.hospital_id = resolve_hospital_id(cls.db)

    @classmethod
    def tearDownClass(cls):
        cls.db.close()

    def setUp(self):
        self.db.rollback()
        self.tag = uuid.uuid4().hex[:6]
        self.doctor = f"Dr Validity {self.tag}"
        lq.create_doctor_schedule(self.db, {"doctor_name": self.doctor, "department": f"Dept {self.tag}",
                                            "consultation_fee": 500, "review_fee": 300, "validity_days": 7})
        out = patients.patients_create(request=REQ, db=self.db, user=USER, hospital_id=self.hospital_id, payload={
            "name": f"Val{self.tag}", "last_name": "Test", "gender": "Female", "age": 30, "address": "12 MG Road", "phone": "9876543210"})
        self.pid = out["patient_id"] if isinstance(out, dict) else out

    def book(self, on, **extra):
        payload = {"patient_id": self.pid, "patient_name": f"Val{self.tag}", "visit_type": "OP", "doctor_name": self.doctor,
                   "department": f"Dept {self.tag}", "appointment_date": on.isoformat(), "payment_mode": "cash", **extra}
        return clinical.appointments_create(request=REQ, payload=payload, db=self.db, user=USER, hospital_id=self.hospital_id)

    def validity(self, on=None):
        return clinical.op_consultation_validity(patient_id=self.pid, doctor_name=self.doctor, date=on.isoformat() if on else None,
                                                 db=self.db, user=USER, hospital_id=self.hospital_id)

    def test_schedule_stores_validity_and_lists_it(self):
        row = dict(lq.list_doctor_schedules(self.db, doctor_name=self.doctor)[0])
        self.assertEqual(row["validity_days"], 7)
        listed = clinical.op_doctors_list(db=self.db, user=USER)["doctors"]
        self.assertEqual(next(d for d in listed if d["doctor_name"] == self.doctor)["validity_days"], 7)

    def test_validity_must_be_a_whole_number_of_days(self):
        for bad in ("abc", "-1", "1000", "2.5"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                lq.create_doctor_schedule(self.db, {"doctor_name": f"Dr Bad {self.tag}{bad}", "department": "X", "validity_days": bad})
            self.db.rollback()

    def test_valid_for_the_number_of_days_after_a_paid_consultation(self):
        today = date.today()
        before = self.validity(today)
        self.assertTrue(before["applies"])
        self.assertFalse(before["valid"], "no consultation yet")
        first = self.book(today)
        lq.update_appointment(self.db, first["appointment_id"], {"status": "completed"})
        now = self.validity(today)
        self.assertTrue(now["valid"])
        self.assertEqual((now["valid_until"], now["days_left"]), ((today + timedelta(days=7)).isoformat(), 7))
        self.assertTrue(self.validity(today + timedelta(days=7))["valid"], "the last day still counts")
        self.assertFalse(self.validity(today + timedelta(days=8))["valid"])

    def test_free_follow_up_only_inside_the_validity_window(self):
        today = date.today()
        first = self.book(today)
        lq.update_appointment(self.db, first["appointment_id"], {"status": "completed"})
        with self.assertRaises(HTTPException) as late:
            self.book(today + timedelta(days=8), fee_kind="free_followup")
        self.assertEqual(late.exception.status_code, 400)
        self.db.rollback()
        second = self.book(today + timedelta(days=3), fee_kind="free_followup")
        self.assertTrue(second["appointment_id"])

    def test_free_follow_up_does_not_renew_the_validity(self):
        today = date.today()
        first = self.book(today)
        lq.update_appointment(self.db, first["appointment_id"], {"status": "completed"})
        second = self.book(today + timedelta(days=5), fee_kind="free_followup")
        lq.update_appointment(self.db, second["appointment_id"], {"status": "completed"})
        self.assertFalse(self.validity(today + timedelta(days=9))["valid"], "valid_until stays tied to the paid consultation")

    def test_doctor_without_validity_does_not_apply(self):
        other = f"Dr NoValidity {self.tag}"
        lq.create_doctor_schedule(self.db, {"doctor_name": other, "department": f"Dept {self.tag}", "consultation_fee": 400})
        out = clinical.op_consultation_validity(patient_id=self.pid, doctor_name=other, date=None, db=self.db, user=USER, hospital_id=self.hospital_id)
        self.assertEqual((out["applies"], out["valid"]), (False, False))


if __name__ == "__main__":
    unittest.main()
