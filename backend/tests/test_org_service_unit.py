"""Organization admin scope and report rules that need no database.

Run from backend/:  python -m unittest discover -s tests -p "test_org_service_unit.py" -v
"""
import os
import sys
import unittest
from datetime import date
from unittest import mock

os.environ.setdefault("DATABASE_URL", "postgresql://unit:unit@127.0.0.1:1/unit_tests")
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import org_service  # noqa: E402

ADMIN = {"id": 1, "organization_id": 10, "username": "grp"}
GRANTED = [{"id": 1, "code": "a", "name": "A"}, {"id": 2, "code": "b", "name": "B"}]


class ReportScope(unittest.TestCase):
    def scope(self, requested):
        with mock.patch.object(org_service, "authorized_hospitals", return_value=GRANTED):
            return org_service.resolve_report_scope(mock.MagicMock(), ADMIN, requested)

    def test_no_request_means_all_granted_hospitals(self):
        self.assertEqual([h["id"] for h in self.scope([])], [1, 2])

    def test_subset_of_granted_is_allowed(self):
        self.assertEqual([h["id"] for h in self.scope([2])], [2])

    def test_ungranted_or_forged_ids_are_refused_not_dropped(self):
        for bad in ([3], [1, 3], [999999], ["x"], [None]):
            with self.assertRaises(PermissionError):
                self.scope(bad)

    def test_no_grants_means_no_hospitals(self):
        with mock.patch.object(org_service, "authorized_hospitals", return_value=[]):
            self.assertEqual(org_service.resolve_report_scope(mock.MagicMock(), ADMIN, []), [])


class ReportBasics(unittest.TestCase):
    def test_date_range_defaults_and_limits(self):
        start, end = org_service.parse_range("2026-01-01", "2026-01-31")
        self.assertEqual((start, end), (date(2026, 1, 1), date(2026, 1, 31)))
        with self.assertRaises(ValueError):
            org_service.parse_range("2026-02-01", "2026-01-01")
        with self.assertRaises(ValueError):
            org_service.parse_range("2020-01-01", "2026-01-01")
        with self.assertRaises(ValueError):
            org_service.parse_range("not-a-date", None)

    def test_empty_scope_returns_empty_report_without_querying(self):
        with mock.patch.object(org_service, "_hospital_figures") as figures:
            report = org_service.consolidated_report([], date(2026, 1, 1), date(2026, 1, 2))
        self.assertEqual(report["hospitals"], [])
        self.assertEqual(report["totals"]["billed"], 0.0)
        figures.assert_not_called()

    def test_one_unreachable_hospital_does_not_break_the_report(self):
        good = {"hospital_id": 1, "code": "a", "name": "A", "patients_total": 2, "patients_new": 1, "appointments": 0, "admissions": 0,
                "invoices": 1, "billed": 10.0, "collected": 5.0, "outstanding": 5.0, "refunded": 0.0}
        def fake(h, s, e):
            if h["id"] == 2:
                raise RuntimeError("database down")
            return good
        with mock.patch.object(org_service, "_hospital_figures", side_effect=fake):
            report = org_service.consolidated_report([{"id": 1, "code": "a", "name": "A"}, {"id": 2, "code": "b", "name": "B"}],
                                                     date(2026, 1, 1), date(2026, 1, 2))
        self.assertEqual(report["totals"]["billed"], 10.0)
        self.assertTrue(report["hospitals"][1]["unavailable"])

    def test_password_policy(self):
        self.assertIsNotNone(org_service.validate_password("short"))
        self.assertIsNone(org_service.validate_password("long-enough-1"))


if __name__ == "__main__":
    unittest.main()
