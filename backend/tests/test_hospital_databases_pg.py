"""Database-per-hospital: provisioning, physical isolation, routing, moving an existing hospital, deletion.

Needs TEST_DATABASE_URL (runtime role) and MIGRATION_DATABASE_URL (owner role, able to CREATE DATABASE) on a
database whose name contains "test", plus HOSPITAL_DB_PREFIX set to something test-only (e.g. "ttest_").

    TEST_DATABASE_URL=... MIGRATION_DATABASE_URL=... HOSPITAL_DB_PREFIX=ttest_ \\
        python -m unittest discover -s tests -p "test_hospital_databases_pg.py" -v
"""
import os
import sys
import unittest
import uuid
from http.cookies import SimpleCookie
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
from test_session_timeout_pg import SKIP_REASON, call, PASSWORD  # noqa: E402

PREFIX_OK = (os.environ.get("HOSPITAL_DB_PREFIX") or "").startswith("t")
if not SKIP_REASON and not PREFIX_OK:
    SKIP_REASON = "set HOSPITAL_DB_PREFIX to a test-only prefix (e.g. ttest_)"

if not SKIP_REASON:
    from sqlalchemy import text

    import database
    import platform_service as ps
    import schema_setup
    import security
    import tenancy
    import tenant_provision

PLATFORM_PASSWORD = "Platform-pass-123"


def cookie_value(cookies, name):
    c = SimpleCookie()
    c.load(cookies[0])
    return c[name].value


def with_cookie(method, path, name, token, body=None, headers=None):
    all_headers = dict(headers or {})
    if token:
        all_headers["Cookie"] = f"{name}={token}"
    return call(method, path, headers=all_headers, body=body)


@unittest.skipIf(SKIP_REASON, SKIP_REASON or "")
class HospitalDatabaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        schema_setup.ensure_schema()
        cls.tag = uuid.uuid4().hex[:8]
        cls.db = database.SessionLocal()
        cls.admin = ps.create_admin(cls.db, f"dbroot_{cls.tag}", PLATFORM_PASSWORD, is_root=True)
        cls.codes = []
        _s, _h, _d, cookies = call("POST", "/api/platform/auth/login", body={"username": f"dbroot_{cls.tag}", "password": PLATFORM_PASSWORD})
        cls.platform_token = cookie_value(cookies, ps.PLATFORM_COOKIE_NAME)

    @classmethod
    def tearDownClass(cls):
        for code in cls.codes:
            tenant_provision.drop_database(tenancy.hospital_db_name(code))
            with database.engine.begin() as conn:
                hid = conn.execute(text("SELECT id FROM hospitals WHERE code = :c"), {"c": code}).scalar()
                if hid:
                    for table in ("sessions", "users", "patients", "diag_services", "diag_service_parameters", "diag_service_pricing_history"):
                        try:
                            conn.execute(text(f"DELETE FROM {table} WHERE hospital_id = :h"), {"h": hid})
                        except Exception:
                            pass
                    conn.execute(text("DELETE FROM hospitals WHERE id = :h"), {"h": hid})
        with database.engine.begin() as conn:
            conn.execute(text("DELETE FROM platform_audit_log WHERE admin_username LIKE :t"), {"t": f"%{cls.tag}%"})
            conn.execute(text("DELETE FROM platform_admins WHERE username LIKE :t"), {"t": f"%{cls.tag}"})
        tenancy.invalidate()
        cls.db.close()

    def platform(self, method, path, body=None):
        return with_cookie(method, path, ps.PLATFORM_COOKIE_NAME, self.platform_token, body)

    def new_hospital(self, name="DB Hospital", admin_user=None):
        code = f"db-{uuid.uuid4().hex[:8]}"
        self.codes.append(code)
        body = {"hospital_code": code, "name": name}
        if admin_user:
            body["admin"] = {"username": f"{admin_user}_{self.tag}", "password": PASSWORD}
        status, _h, data, _c = self.platform("POST", "/api/platform/hospitals", body)
        self.assertEqual(status, 200, data)
        return code, data

    def login(self, code, user):
        return call("POST", "/api/auth/login", headers={"X-Hospital-Code": code}, body={"username": f"{user}_{self.tag}", "password": PASSWORD})

    def db_users(self, db_name):
        with tenancy.admin_engine_for(db_name).connect() as conn:
            return {r[0] for r in conn.execute(text("SELECT username FROM users"))}

    # --------------------------------------------------------------- tests --

    def test_new_hospital_gets_its_own_database_with_one_hospital_row(self):
        code, data = self.new_hospital(admin_user="own")
        db_name = tenancy.hospital_db_name(code)
        self.assertTrue(tenant_provision.database_exists(db_name))
        with database.engine.connect() as conn:
            self.assertEqual(conn.execute(text("SELECT db_name FROM hospitals WHERE code = :c"), {"c": code}).scalar(), db_name)
        with tenancy.admin_engine_for(db_name).connect() as conn:
            self.assertEqual([tuple(r) for r in conn.execute(text("SELECT code, status FROM hospitals"))], [(code, "active")])
            self.assertGreater(conn.execute(text("SELECT COUNT(*) FROM diag_services")).scalar(), 100, "own lab catalogue")

    def test_users_are_physically_separate_and_logins_do_not_cross(self):
        a, _ = self.new_hospital(admin_user="alice")
        b, _ = self.new_hospital(admin_user="bob")
        self.assertEqual(self.db_users(tenancy.hospital_db_name(a)), {f"alice_{self.tag}"})
        self.assertEqual(self.db_users(tenancy.hospital_db_name(b)), {f"bob_{self.tag}"})
        self.assertEqual(self.login(a, "alice")[0], 200)
        self.assertEqual(self.login(b, "alice")[0], 401, "alice has no account in hospital B")
        self.assertEqual(self.login("no-such-hospital", "alice")[0], 404)

    def test_session_routes_to_its_own_database_and_cannot_be_used_elsewhere(self):
        a, _ = self.new_hospital(admin_user="sa")
        b, _ = self.new_hospital(admin_user="sb")
        _s, _h, data, cookies = self.login(a, "sa")
        token = cookie_value(cookies, security.SESSION_COOKIE_NAME)
        hid = tenancy.lookup_by_code(a)["id"]
        self.assertTrue(token.startswith(f"h{hid}."), "the token names its hospital")
        self.assertEqual(call("GET", "/api/admin/users", token=token)[2]["users"][0]["username"], f"sa_{self.tag}")
        # Pointing the same token at another hospital's code changes nothing: the token decides the database.
        status, _h, listing, _c = call("GET", "/api/admin/users", token=token, headers={"X-Hospital-Code": b})
        self.assertEqual([u["username"] for u in listing["users"]], [f"sa_{self.tag}"])
        # A token made up with another hospital's id has no session there.
        other = tenancy.lookup_by_code(b)["id"]
        self.assertEqual(call("GET", "/api/auth/session", token=f"h{other}.{token.split('.', 1)[1]}")[2]["user"], None)

    def test_support_session_opens_only_that_hospitals_database(self):
        a, _ = self.new_hospital(admin_user="xa")
        b, _ = self.new_hospital(admin_user="xb")
        status, _h, _d, cookies = self.platform("POST", f"/api/platform/hospitals/{a}/support-session", {"reason": "Checking isolation of databases"})
        self.assertEqual(status, 200)
        token = cookie_value(cookies, security.SESSION_COOKIE_NAME)
        session = call("GET", "/api/auth/session", token=token)[2]["user"]
        self.assertTrue(session["support_session"])
        users = call("GET", "/api/admin/users", token=token)[2]["users"]
        self.assertEqual([u["username"] for u in users], [f"xa_{self.tag}"])
        # ending the platform session ends the support session in the hospital's own database
        self.platform("POST", "/api/platform/auth/logout")
        self.assertIsNone(call("GET", "/api/auth/session", token=token)[2]["user"])
        _s, _h, _d, cookies = call("POST", "/api/platform/auth/login", body={"username": f"dbroot_{self.tag}", "password": PLATFORM_PASSWORD})
        type(self).platform_token = cookie_value(cookies, ps.PLATFORM_COOKIE_NAME)

    def test_disable_and_enable_apply_inside_the_hospitals_database(self):
        code, _ = self.new_hospital(admin_user="dis")
        self.assertEqual(self.platform("POST", f"/api/platform/hospitals/{code}/disable", {"reason": "test"})[0], 200)
        self.assertEqual(self.login(code, "dis")[0], 403)
        self.assertEqual(self.platform("POST", f"/api/platform/hospitals/{code}/enable")[0], 200)
        self.assertEqual(self.login(code, "dis")[0], 200)

    def test_failed_creation_leaves_no_database_and_no_registry_row(self):
        code = f"db-{uuid.uuid4().hex[:8]}"
        self.codes.append(code)
        status, *_ = self.platform("POST", "/api/platform/hospitals", {"hospital_code": code, "admin": {"username": "x", "password": "short"}})
        self.assertEqual(status, 400)
        self.assertFalse(tenant_provision.database_exists(tenancy.hospital_db_name(code)))
        self.assertIsNone(security.get_hospital_by_code(self.db, code))

    def test_delete_drops_the_database(self):
        code, _ = self.new_hospital(admin_user="del")
        db_name = tenancy.hospital_db_name(code)
        self.assertEqual(self.platform("POST", f"/api/platform/hospitals/{code}/delete", {"confirm_code": code})[0], 409, "must be disabled first")
        self.platform("POST", f"/api/platform/hospitals/{code}/disable", {"reason": "cleanup"})
        self.assertEqual(self.platform("POST", f"/api/platform/hospitals/{code}/delete", {"confirm_code": "wrong"})[0], 400)
        self.assertEqual(self.platform("POST", f"/api/platform/hospitals/{code}/delete", {"confirm_code": code})[0], 200)
        self.assertFalse(tenant_provision.database_exists(db_name))
        self.assertEqual(self.login(code, "del")[0], 404)

    def test_moving_an_existing_shared_hospital_copies_its_data_and_switches_it_over(self):
        code = f"db-{uuid.uuid4().hex[:8]}"
        self.codes.append(code)
        hid, _ = security.create_hospital(self.db, code, "Legacy Shared")
        res = security.signup_hospital_admin(self.db, {"username": f"old_{self.tag}", "password": PASSWORD}, hospital_id=hid)
        self.assertTrue(res["success"], res)
        other = security.create_hospital(self.db, f"db-{uuid.uuid4().hex[:8]}", "Neighbour")[0]
        self.codes.append(tenancy.lookup_by_id(other)["code"])
        security.signup_hospital_admin(self.db, {"username": f"nb_{self.tag}", "password": PASSWORD}, hospital_id=other)
        self.db.execute(text("INSERT INTO patients (patient_id, name, last_name, hospital_id) VALUES (:p, 'Moved', 'Patient', :h)"), {"p": f"MV-{self.tag}", "h": hid})
        self.db.commit()
        self.assertEqual(self.login(code, "old")[0], 200, "works from the shared database first")

        result = tenant_provision.migrate_existing_hospital(code)
        db_name = result["db_name"]
        self.assertEqual(db_name, tenancy.hospital_db_name(code))
        self.assertEqual(result["tables_with_rows"]["users"], 1)
        self.assertEqual(result["tables_with_rows"]["patients"], 1)
        with tenancy.admin_engine_for(db_name).connect() as conn:
            self.assertEqual({r[0] for r in conn.execute(text("SELECT username FROM users"))}, {f"old_{self.tag}"}, "only this hospital's users")
            self.assertEqual(conn.execute(text("SELECT COUNT(*) FROM patients WHERE patient_id = :p"), {"p": f"MV-{self.tag}"}).scalar(), 1)
        # non-destructive: the originals are still in the shared database
        self.db.rollback()
        self.assertEqual(self.db.execute(text("SELECT COUNT(*) FROM users WHERE hospital_id = :h"), {"h": hid}).scalar(), 1)
        # and the hospital is now served from its own database
        status, _h, _d, cookies = self.login(code, "old")
        self.assertEqual(status, 200)
        token = cookie_value(cookies, security.SESSION_COOKIE_NAME)
        self.assertEqual([u["username"] for u in call("GET", "/api/admin/users", token=token)[2]["users"]], [f"old_{self.tag}"])
        self.assertEqual(tenant_provision.migrate_existing_hospital(code).get("already"), db_name, "re-running is a no-op")
        # removing the stale shared copy is refused until a backup exists, then removes only this hospital's copy
        with self.assertRaises(RuntimeError):
            tenant_provision.purge_shared_copy(code)
        import tenant_backup
        tenant_backup.backup_hospital(code)
        self.assertEqual(tenant_provision.purge_shared_copy(code)["code"], code)
        self.db.rollback()
        self.assertEqual(self.db.execute(text("SELECT COUNT(*) FROM users WHERE hospital_id = :h"), {"h": hid}).scalar(), 0, "stale copy gone")
        self.assertEqual(self.db.execute(text("SELECT COUNT(*) FROM users WHERE hospital_id = :h"), {"h": other}).scalar(), 1, "other hospital untouched")
        self.assertIsNotNone(security.get_hospital_by_code(self.db, code), "registry row stays")
        self.assertEqual(self.login(code, "old")[0], 200, "the hospital still works from its own database")

    def test_shared_login_routes_are_off_by_default(self):
        with mock.patch.dict(os.environ, {"SHARED_ACCOUNTS": ""}):
            for path in ("/api/auth/account-login", "/api/auth/select-hospital", "/api/auth/switch-hospital"):
                self.assertEqual(call("POST", path, body={})[0], 404, path)
            self.assertEqual(call("GET", "/api/auth/memberships")[0], 404)

    def test_organization_report_reads_each_hospital_from_its_own_database(self):
        a, _ = self.new_hospital(admin_user="oa")
        import org_service
        reports = org_service._hospital_figures({"id": tenancy.lookup_by_code(a)["id"], "code": a, "name": "A"},
                                                __import__("datetime").date(2026, 1, 1), __import__("datetime").date(2026, 12, 31))
        self.assertEqual((reports["patients_total"], reports["invoices"]), (0, 0))


if __name__ == "__main__":
    unittest.main()
