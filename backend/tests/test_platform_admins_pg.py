"""Platform admin accounts against a real PostgreSQL database through the real FastAPI app.

Skipped unless TEST_DATABASE_URL is set; refuses to run unless the database name contains "test".

    TEST_DATABASE_URL=postgresql://user:pass@host:5432/hospai_test \\
        python -m unittest discover -s tests -p "test_platform_admins_pg.py" -v
"""
import os
import sys
import unittest
import uuid
from http.cookies import SimpleCookie

sys.path.insert(0, os.path.dirname(__file__))
from test_session_timeout_pg import SKIP_REASON, call, PASSWORD  # noqa: E402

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
    cookie = SimpleCookie()
    cookie.load(cookies[0])
    return cookie[name].value


def with_hospital_cookie_platform_call(token):
    """A hospital cookie (even a support one) is not a platform session."""
    return call("POST", "/api/platform/hospitals/x/support-session", token=token, body={"reason": "a" * 12})[0]


def pcall(method, path, token=None, body=None):
    """Request carrying only the platform cookie."""
    return call(method, path, headers={"Cookie": f"{ps.PLATFORM_COOKIE_NAME}={token}"} if token else None, body=body)


@unittest.skipIf(SKIP_REASON, SKIP_REASON or "")
class PlatformAdminTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        schema_setup.ensure_schema()
        cls.tag = uuid.uuid4().hex[:8]
        cls.db = database.SessionLocal()
        cls.root = ps.create_admin(cls.db, f"root_{cls.tag}", PLATFORM_PASSWORD, is_root=True)
        cls.ops = ps.create_admin(cls.db, f"ops_{cls.tag}", PLATFORM_PASSWORD)
        cls.codes = []

    @classmethod
    def tearDownClass(cls):
        with database.engine.begin() as conn:
            conn.execute(text("DELETE FROM sessions WHERE platform_admin_id IN (SELECT id FROM platform_admins WHERE username LIKE :t)"), {"t": f"%{cls.tag}"})
            for code in cls.codes:
                try:  # creating a hospital through the API builds its own database; remove it
                    tenant_provision.drop_database(tenancy.hospital_db_name(code))
                except Exception:
                    pass
                hid = conn.execute(text("SELECT id FROM hospitals WHERE code = :c"), {"c": code}).scalar()
                if hid:
                    conn.execute(text("DELETE FROM sessions WHERE hospital_id = :h"), {"h": hid})
                    conn.execute(text("DELETE FROM users WHERE hospital_id = :h"), {"h": hid})
                    conn.execute(text("DELETE FROM hospitals WHERE id = :h"), {"h": hid})
            conn.execute(text("DELETE FROM platform_audit_log WHERE admin_username LIKE :t OR details LIKE :t"), {"t": f"%{cls.tag}%"})
            conn.execute(text("DELETE FROM platform_admins WHERE username LIKE :t"), {"t": f"%{cls.tag}"})
        cls.db.close()

    def login(self, who="root", password=PLATFORM_PASSWORD):
        status, _h, data, cookies = call("POST", "/api/platform/auth/login", body={"username": f"{who}_{self.tag}", "password": password})
        return status, data, (cookie_value(cookies, ps.PLATFORM_COOKIE_NAME) if cookies else None)

    def new_code(self, prefix="ph"):
        code = f"{prefix}-{uuid.uuid4().hex[:8]}"
        self.codes.append(code)
        return code

    # ------------------------------------------------------------ login --

    def test_login_logout_and_me(self):
        status, data, token = self.login()
        self.assertEqual(status, 200, data)
        self.assertTrue(data["admin"]["is_root"])
        self.assertEqual(pcall("GET", "/api/platform/auth/me", token)[0], 200)
        self.assertEqual(pcall("POST", "/api/platform/auth/logout", token)[0], 200)
        self.assertEqual(pcall("GET", "/api/platform/auth/me", token)[0], 401)

    def test_no_session_no_access_and_old_header_credentials_are_gone(self):
        for method, path in (("GET", "/api/platform/hospitals"), ("GET", "/api/platform/audit-log"), ("GET", "/api/platform/admins")):
            self.assertEqual(call(method, path)[0], 401, path)
        status, *_ = call("GET", "/api/platform/hospitals", headers={
            "X-Platform-Admin-Username": f"root_{self.tag}", "X-Platform-Admin-Password": PLATFORM_PASSWORD})
        self.assertEqual(status, 401)
        self.assertEqual(call("GET", f"/api/platform/hospitals?platform_admin_username=root_{self.tag}&platform_admin_password={PLATFORM_PASSWORD}")[0], 401)

    def test_wrong_password_locks_account(self):
        victim = ps.create_admin(self.db, f"lock_{self.tag}", PLATFORM_PASSWORD)
        for _ in range(ps.MAX_FAILED_ATTEMPTS):
            self.assertEqual(self.login("lock", "wrong-password-1")[0], 401)
        self.assertEqual(self.login("lock")[0], 403)
        self.assertEqual(call("POST", "/api/platform/auth/login", body={"username": f"nobody_{self.tag}", "password": "x" * 12})[0], 401)
        self.assertTrue(victim.id)

    def test_hospital_sessions_cannot_reach_platform_routes_and_reverse(self):
        db = self.db
        code = self.new_code("sep")
        hid, _ = security.create_hospital(db, code, "Sep")
        res = security.signup_hospital_admin(db, {"username": f"sa_{self.tag}", "password": PASSWORD}, hospital_id=hid)
        self.assertTrue(res["success"], res)
        _s, _h, _d, cookies = call("POST", "/api/auth/login", headers={"X-Hospital-Code": code},
                                   body={"username": f"sa_{self.tag}", "password": PASSWORD})
        hospital_token = cookie_value(cookies, security.SESSION_COOKIE_NAME)
        # A hospital Super Admin session (even sent under the platform cookie name) is not a platform session.
        self.assertEqual(call("GET", "/api/platform/hospitals", token=hospital_token)[0], 401)
        self.assertEqual(pcall("GET", "/api/platform/hospitals", hospital_token)[0], 401)
        # A platform session is not a hospital session.
        _s, _d, platform_token = self.login()
        self.assertEqual(call("GET", "/api/admin/users", token=platform_token)[0], 401)
        self.assertEqual(call("GET", "/api/patients", token=platform_token)[0], 401)

    # --------------------------------------------------------- hospitals --

    def test_create_hospital_with_first_super_admin_then_disable_enable(self):
        _s, _d, token = self.login("ops")
        code = self.new_code()
        status, _h, data, _c = pcall("POST", "/api/platform/hospitals", token, {
            "hospital_code": code, "name": "Created By Ops",
            "admin": {"username": f"first_{self.tag}", "password": PASSWORD, "full_name": "First Admin"}})
        self.assertEqual(status, 200, data)
        self.assertTrue(data["created"] and data["admin"]["success"])
        status, _h, _d, _c = call("POST", "/api/auth/login", headers={"X-Hospital-Code": code},
                                  body={"username": f"first_{self.tag}", "password": PASSWORD})
        self.assertEqual(status, 200)
        _s, _h, listing, _c = pcall("GET", "/api/platform/hospitals", token)
        row = next(h for h in listing["hospitals"] if h["code"] == code)
        self.assertEqual((row["user_count"], row["super_admin_count"]), (1, 1))
        self.assertEqual(pcall("PATCH", f"/api/platform/hospitals/{code}", token, {"name": "Renamed"})[0], 200)
        self.assertEqual(pcall("POST", f"/api/platform/hospitals/{code}/disable", token, {"reason": "test"})[0], 200)
        status, *_ = call("POST", "/api/auth/login", headers={"X-Hospital-Code": code},
                          body={"username": f"first_{self.tag}", "password": PASSWORD})
        self.assertEqual(status, 403)
        self.assertEqual(pcall("POST", f"/api/platform/hospitals/{code}/enable", token)[0], 200)

    def test_failed_first_admin_leaves_no_hospital_behind(self):
        _s, _d, token = self.login("ops")
        code = self.new_code("bad")
        status, *_ = pcall("POST", "/api/platform/hospitals", token, {"hospital_code": code, "admin": {"username": "x", "password": "short"}})
        self.assertEqual(status, 400)
        self.assertIsNone(security.get_hospital_by_code(self.db, code))

    def test_unknown_hospital_code_cannot_create_a_hospital_via_login(self):
        code = self.new_code("ghost")
        status, *_ = call("POST", "/api/auth/login", headers={"X-Hospital-Code": code}, body={"username": "a", "password": "b" * 9})
        self.assertEqual(status, 404)
        self.db.rollback()
        self.assertIsNone(security.get_hospital_by_code(self.db, code))
        status, *_ = call("POST", "/api/auth/login", headers={"X-Hospital-Code": "Bad Code!"}, body={"username": "a", "password": "b" * 9})
        self.assertEqual(status, 404)

    # ---------------------------------------------------- admin accounts --

    def test_only_root_manages_platform_admins(self):
        _s, _d, ops_token = self.login("ops")
        self.assertEqual(pcall("GET", "/api/platform/admins", ops_token)[0], 403)
        self.assertEqual(pcall("POST", "/api/platform/admins", ops_token, {"username": f"x_{self.tag}", "password": PLATFORM_PASSWORD})[0], 403)
        _s, _d, root_token = self.login()
        status, _h, data, _c = pcall("POST", "/api/platform/admins", root_token, {"username": f"new_{self.tag}", "password": PLATFORM_PASSWORD})
        self.assertEqual(status, 200, data)
        self.assertEqual(pcall("POST", "/api/platform/admins", root_token, {"username": f"new_{self.tag}", "password": PLATFORM_PASSWORD})[0], 409)
        self.assertEqual(pcall("POST", "/api/platform/admins", root_token, {"username": f"weak_{self.tag}", "password": "short"})[0], 400)

    def test_deactivating_an_admin_ends_their_session(self):
        victim = ps.create_admin(self.db, f"gone_{self.tag}", PLATFORM_PASSWORD)
        _s, _d, victim_token = self.login("gone")
        _s, _d, root_token = self.login()
        self.assertEqual(pcall("POST", f"/api/platform/admins/{victim.id}/deactivate", root_token)[0], 200)
        self.assertEqual(pcall("GET", "/api/platform/auth/me", victim_token)[0], 401)
        self.assertEqual(self.login("gone")[0], 403)

    def test_last_root_cannot_be_deactivated(self):
        only_root = ps.create_admin(self.db, f"onlyroot_{self.tag}", PLATFORM_PASSWORD, is_root=True)
        _s, _d, token = self.login("onlyroot")
        others = [r[0] for r in self.db.execute(text("SELECT id FROM platform_admins WHERE is_root AND status = 'active' AND id <> :i"),
                                                {"i": only_root.id}).fetchall()]
        self.db.execute(text("UPDATE platform_admins SET status = 'inactive' WHERE id = ANY(:ids)"), {"ids": others})
        self.db.commit()
        try:
            status, *_ = pcall("POST", f"/api/platform/admins/{only_root.id}/deactivate", token)
            self.assertEqual(status, 409)
        finally:  # restore exactly the roots this test switched off
            self.db.execute(text("UPDATE platform_admins SET status = 'active' WHERE id = ANY(:ids)"), {"ids": others})
            self.db.commit()

    def test_change_password_revokes_other_sessions(self):
        admin = ps.create_admin(self.db, f"pw_{self.tag}", PLATFORM_PASSWORD)
        _s, _d, first = self.login("pw")
        _s, _d, second = self.login("pw")
        status, *_ = pcall("POST", "/api/platform/auth/change-password", second, {"current_password": "wrong-password-1", "new_password": "Another-pass-456"})
        self.assertEqual(status, 400)
        status, *_ = pcall("POST", "/api/platform/auth/change-password", second, {"current_password": PLATFORM_PASSWORD, "new_password": "Another-pass-456"})
        self.assertEqual(status, 200)
        self.assertEqual(pcall("GET", "/api/platform/auth/me", first)[0], 401)
        self.assertEqual(pcall("GET", "/api/platform/auth/me", second)[0], 200)
        self.assertEqual(self.login("pw", "Another-pass-456")[0], 200)
        self.assertTrue(admin.id)

    # ------------------------------------------------------ support session --

    def hospital_with_admin(self):
        code = self.new_code("sup")
        hid, _ = security.create_hospital(self.db, code, "Support Target")
        res = security.signup_hospital_admin(self.db, {"username": f"boss_{self.tag}", "password": PASSWORD}, hospital_id=hid)
        self.assertTrue(res["success"], res)
        return code, hid

    def open_hospital(self, token, code, reason="Investigating billing ticket 42"):
        status, _h, data, cookies = pcall("POST", f"/api/platform/hospitals/{code}/support-session", token, {"reason": reason})
        return status, data, (cookie_value(cookies, security.SESSION_COOKIE_NAME) if cookies else None)

    def test_root_opens_a_hospital_and_acts_as_its_super_admin_under_its_own_name(self):
        code, hid = self.hospital_with_admin()
        _s, _d, root_token = self.login()
        status, data, hospital_token = self.open_hospital(root_token, code)
        self.assertEqual(status, 200, data)
        _s, _h, session, _c = call("GET", "/api/auth/session", token=hospital_token)
        user = session["user"]
        self.assertTrue(user["support_session"])
        self.assertEqual(user["user_type"], "super_admin")
        self.assertEqual(user["hospital_id"], hid)
        self.assertEqual(user["username"], f"platform:root_{self.tag}")
        self.assertEqual(call("GET", "/api/admin/users", token=hospital_token)[0], 200)
        _s, _h, log, _c = pcall("GET", f"/api/platform/audit-log?hospital_code={code}", root_token)
        actions = [e["action"] for e in log["entries"]]
        self.assertIn("support.open", actions)
        self.assertIn("support.request", actions)
        opened = next(e for e in log["entries"] if e["action"] == "support.open")
        self.assertIn("billing ticket 42", opened["details"])

    def test_support_session_requires_root_a_reason_an_active_hospital_and_a_super_admin(self):
        code, hid = self.hospital_with_admin()
        _s, _d, ops_token = self.login("ops")
        self.assertEqual(self.open_hospital(ops_token, code)[0], 403, "non-root platform admins cannot")
        self.assertEqual(self.open_hospital(None, code)[0], 401)
        _s, _d, root_token = self.login()
        self.assertEqual(self.open_hospital(root_token, code, reason="short")[0], 400)
        empty = self.new_code("empty")
        security.create_hospital(self.db, empty, "No users")
        self.assertEqual(self.open_hospital(root_token, empty)[0], 409)
        security.set_hospital_status(self.db, code, "inactive")
        self.assertEqual(self.open_hospital(root_token, code)[0], 409)
        security.set_hospital_status(self.db, code, "active")

    def test_support_session_cannot_use_account_level_features(self):
        code, _ = self.hospital_with_admin()
        _s, _d, root_token = self.login()
        _status, _data, token = self.open_hospital(root_token, code)
        self.assertEqual(call("GET", "/api/auth/memberships", token=token)[2]["memberships"], [])
        for path, body in (("/api/auth/switch-hospital", {"hospital_id": 1}), ("/api/auth/account/username", {"username": "takeover"}),
                           ("/api/auth/account/change-password", {"current_password": "x", "new_password": "y" * 12})):
            self.assertEqual(call("POST", path, token=token, body=body)[0], 403, path)

    def test_hospital_users_own_login_does_not_end_a_support_session(self):
        code, _ = self.hospital_with_admin()
        _s, _d, root_token = self.login()
        _status, _data, support_token = self.open_hospital(root_token, code)
        status, *_ = call("POST", "/api/auth/login", headers={"X-Hospital-Code": code}, body={"username": f"boss_{self.tag}", "password": PASSWORD})
        self.assertEqual(status, 200)
        self.assertEqual(call("GET", "/api/auth/session", token=support_token)[2]["user"]["support_session"], True)

    def test_support_session_ends_when_the_platform_admin_signs_out_or_is_deactivated(self):
        code, _ = self.hospital_with_admin()
        _s, _d, root_token = self.login()
        _status, _data, token = self.open_hospital(root_token, code)
        self.assertEqual(pcall("POST", "/api/platform/auth/logout", root_token)[0], 200)
        self.assertIsNone(call("GET", "/api/auth/session", token=token)[2]["user"])
        # deactivating the platform admin also ends it
        second = ps.create_admin(self.db, f"gone2_{self.tag}", PLATFORM_PASSWORD, is_root=True)
        _s, _d, second_token = self.login("gone2")
        _status, _data, token2 = self.open_hospital(second_token, code)
        self.assertTrue(call("GET", "/api/auth/session", token=token2)[2]["user"]["support_session"])
        _s, _d, root_token = self.login()
        self.assertEqual(pcall("POST", f"/api/platform/admins/{second.id}/deactivate", root_token)[0], 200)
        self.assertIsNone(call("GET", "/api/auth/session", token=token2)[2]["user"])

    def test_hospital_session_cannot_open_other_hospitals_or_use_platform_routes(self):
        code, _ = self.hospital_with_admin()
        _s, _d, root_token = self.login()
        _status, _data, token = self.open_hospital(root_token, code)
        self.assertEqual(with_hospital_cookie_platform_call(token), 401)

    # -------------------------------------------------------------- audit --

    def test_actions_and_denials_are_audited(self):
        _s, _d, token = self.login("ops")
        code = self.new_code("aud")
        pcall("POST", "/api/platform/hospitals", token, {"hospital_code": code, "name": "Audited"})
        pcall("GET", "/api/platform/admins", token)  # denied for a non-root admin (403, not an audit event)
        self.login("ops", "wrong-password-1")
        _s, _h, log, _c = pcall("GET", f"/api/platform/audit-log?hospital_code={code}", token)
        self.assertTrue(any(e["action"] == "hospital.create" and e["admin"] == f"ops_{self.tag}" for e in log["entries"]))
        _s, _h, full, _c = pcall("GET", "/api/platform/audit-log?limit=200", token)
        self.assertTrue(any(e["action"] == "auth.login" and e["outcome"] == "denied" for e in full["entries"]))

    def test_bootstrap_root_only_when_no_admins_exist(self):
        self.assertIsNone(ps.bootstrap_root(self.db), "must not create another root while admins exist")


if __name__ == "__main__":
    unittest.main()
