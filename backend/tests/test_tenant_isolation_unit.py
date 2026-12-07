"""Tenant binding and seeding rules that need no database.

Run from backend/:  python -m unittest discover -s tests -p "test_tenant_isolation_unit.py" -v
"""
import os
import sys
import unittest
from types import SimpleNamespace
from unittest import mock

os.environ.setdefault("DATABASE_URL", "postgresql://unit:unit@127.0.0.1:1/unit_tests")
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import database  # noqa: E402
import seed_lab_catalogue  # noqa: E402
import tenant_isolation  # noqa: E402


def bind(info):
    connection = mock.MagicMock()
    database._bind_tenant(SimpleNamespace(info=info), None, connection)
    (sql, params), _ = connection.exec_driver_sql.call_args
    return sql, params


class TenantBinding(unittest.TestCase):
    def test_request_hospital_is_bound(self):
        request = SimpleNamespace(state=SimpleNamespace(hospital_id=7))
        _sql, params = bind({database.REQUEST_KEY: request})
        self.assertEqual(params, ("7", "off"))

    def test_no_hospital_means_fail_closed_empty_setting(self):
        self.assertEqual(bind({})[1], ("", "off"))
        request = SimpleNamespace(state=SimpleNamespace())
        self.assertEqual(bind({database.REQUEST_KEY: request})[1], ("", "off"))

    def test_explicit_hospital_and_bypass_for_trusted_jobs(self):
        self.assertEqual(bind({database.HOSPITAL_KEY: 3})[1], ("3", "off"))
        self.assertEqual(bind({database.BYPASS_KEY: True})[1], ("", "on"))

    def test_request_hospital_wins_and_is_always_an_integer(self):
        request = SimpleNamespace(state=SimpleNamespace(hospital_id="5"))
        self.assertEqual(bind({database.REQUEST_KEY: request, database.HOSPITAL_KEY: 9})[1][0], "5")
        with self.assertRaises(ValueError):  # a forged non-numeric value can never reach SQL
            bind({database.HOSPITAL_KEY: "1; DROP TABLE x"})

    def test_listener_is_registered_on_sessions(self):
        from sqlalchemy import event
        self.assertTrue(event.contains(database.SessionLocal, "after_begin", database._bind_tenant))


class IsolationConfig(unittest.TestCase):
    def test_rls_is_opt_in(self):
        with mock.patch.dict(os.environ, {"TENANT_RLS": ""}):
            self.assertEqual(tenant_isolation.rls_mode(), "off")
        for value in ("on", "ON", "true", "enforce"):
            with mock.patch.dict(os.environ, {"TENANT_RLS": value}):
                self.assertEqual(tenant_isolation.rls_mode(), "on")

    def test_identity_tables_are_not_tenant_tables_and_public_tokens_stay_readable(self):
        for table in ("users", "sessions", "hospitals", "accounts", "platform_admins", "admin_audit_log"):
            self.assertIn(table, tenant_isolation.TENANT_EXCLUDED)
        self.assertIn("shared_exports", tenant_isolation.RLS_EXCLUDED)

    def test_previously_global_business_numbers_become_per_hospital(self):
        keyed = {(t, c) for t, c in tenant_isolation.PER_HOSPITAL_UNIQUE}
        for key in (("invoices", ("invoice_no",)), ("diag_orders", ("order_no",)), ("prescriptions", ("prescription_no",)),
                    ("goods_receipts", ("grn_no",)), ("hospital_beds", ("ward", "bed_no"))):
            self.assertIn(key, keyed)
        self.assertNotIn("shared_exports", {t for t, _ in tenant_isolation.PER_HOSPITAL_UNIQUE})

    def test_catalogue_seed_only_looks_at_its_own_hospital(self):
        sql = seed_lab_catalogue.emit_sql(wrap_transaction=False)
        statements = [s for s in sql.split(";\n") if "FROM diag_services" in s]
        self.assertGreater(len(statements), 100)
        for statement in statements:
            self.assertIn("hospital_id IS NOT DISTINCT FROM current_hospital()", statement, statement[:160])


if __name__ == "__main__":
    unittest.main()
