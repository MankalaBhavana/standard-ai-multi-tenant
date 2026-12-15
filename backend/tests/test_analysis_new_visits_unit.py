"""Unit tests for the Analysis New Visits metric and drill-down (no live DB required)."""
import os
import sys
import unittest
from contextlib import contextmanager
from unittest import mock

os.environ.setdefault("DATABASE_URL", "postgresql://unit:unit@127.0.0.1:1/unit_tests")
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from routers import analysis_drilldown  # noqa: E402


class _FakeCursor:
    def __init__(self, handler):
        self._handler = handler
        self._rows = []

    def execute(self, sql, params=()):
        self._rows = self._handler(sql, tuple(params))

    def fetchall(self):
        return list(self._rows)

    def fetchone(self):
        return self._rows[0] if self._rows else None


class _FakeConn:
    def __init__(self, handler):
        self._cursor = _FakeCursor(handler)

    def cursor(self):
        return self._cursor


class AnalysisNewVisitsTests(unittest.TestCase):
    def test_summary_counts_distinct_created_patient_ids_for_chosen_date_range(self):
        patients = [
            {"hospital_id": 1, "patient_id": "PAT-20261215-0001", "created_at": "2026-12-15"},
            {"hospital_id": 1, "patient_id": "PAT-20261215-0002", "created_at": "2026-12-15"},
            {"hospital_id": 1, "patient_id": "", "created_at": "2026-12-15"},
            {"hospital_id": 1, "patient_id": "PAT-20261214-0001", "created_at": "2026-12-14"},
            {"hospital_id": 2, "patient_id": "PAT-20261215-9999", "created_at": "2026-12-15"},
        ]

        def handler(sql, params):
            norm = " ".join(sql.split())
            if "COUNT(DISTINCT patient_id) FROM patients" in norm:
                hid, start, end = params
                by_day = {}
                for p in patients:
                    if p["hospital_id"] == hid and p["patient_id"].strip() and start <= p["created_at"] <= end:
                        by_day.setdefault(p["created_at"], set()).add(p["patient_id"])
                return [(day, len(ids)) for day, ids in sorted(by_day.items())]
            if norm.startswith("SELECT COUNT(*)"):
                return [(0,)]
            return []

        @contextmanager
        def fake_conn(_db):
            yield _FakeConn(handler)

        with (
            mock.patch.object(analysis_drilldown.revenue_details, "collection_entries", return_value=[]),
            mock.patch.object(analysis_drilldown.revenue_details, "due_entries", return_value=[]),
            mock.patch.object(analysis_drilldown.legacy_sql, "get_connection", side_effect=fake_conn),
        ):
            day_15 = analysis_drilldown.analysis_summary("2026-12-15", "2026-12-15", db=mock.MagicMock(), user={}, hospital_id=1)
            day_14 = analysis_drilldown.analysis_summary("2026-12-14", "2026-12-14", db=mock.MagicMock(), user={}, hospital_id=1)
            both = analysis_drilldown.analysis_summary("2026-12-14", "2026-12-15", db=mock.MagicMock(), user={}, hospital_id=1)

        self.assertEqual(day_15["new_visits"], 2)
        self.assertEqual(day_15["registrations"]["total"], 2)
        self.assertEqual(day_14["new_visits"], 1)
        self.assertEqual(both["new_visits"], 3)

    def test_drilldown_new_visits_returns_matching_patient_records(self):
        captured = {}

        def handler(sql, params):
            captured["sql"] = " ".join(sql.split())
            captured["params"] = params
            return [
                ("PAT-20261215-0001", "Asha Rao", 32, "Female", "9876543210", "2026-12-15 09:30"),
            ]

        @contextmanager
        def fake_conn(_db):
            yield _FakeConn(handler)

        with mock.patch.object(analysis_drilldown.legacy_sql, "get_connection", side_effect=fake_conn):
            res = analysis_drilldown.analysis_drilldown(
                kind="new_visits",
                key="2026-12-15|2026-12-15",
                date_from="2026-12-15",
                date_to="2026-12-15",
                db=mock.MagicMock(),
                user={},
                hospital_id=7,
            )

        self.assertEqual(res["title"], "New visits 2026-12-15")
        self.assertEqual(res["columns"], ["UHID", "Patient", "Age", "Gender", "Phone", "Registered"])
        self.assertEqual(res["count"], 1)
        self.assertEqual(captured["params"], (7, "2026-12-15", "2026-12-15"))
        self.assertIn("COALESCE(TRIM(p.patient_id), '') != ''", captured["sql"])


if __name__ == "__main__":
    unittest.main()
