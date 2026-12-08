"""Organization (group) admins: separate login, grants, read-only consolidated reports and isolation.

Skipped unless TEST_DATABASE_URL is set (database name must contain "test").

    TEST_DATABASE_URL=postgresql://user:pass@host:5432/hospai_test \\
        python -m unittest discover -s tests -p "test_organizations_pg.py" -v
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
    import org_service
    import platform_service as ps
    import schema_setup
    import security

ORG_PASSWORD = "Group-admin-pass-1"
PLATFORM_PASSWORD = "Platform-pass-123"


def cookie(cookies, name):
    c = SimpleCookie()
    c.load(cookies[0])
    return c[name].value


def with_cookie(method, path, name, token, body=None):
    return call(method, path, headers={"Cookie": f"{name}={token}"} if token else None, body=body)


@unittest.skipIf(SKIP_REASON, SKIP_REASON or "")
class OrganizationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        schema_setup.ensure_schema()
        cls.tag = uuid.uuid4().hex[:8]
        cls.db = database.SessionLocal()
        cls.h = {}
        for key in ("a", "b", "c"):  # a, b in the organization; c is an unrelated hospital
            cls.h[key], _ = security.create_hospital(cls.db, f"org{key}-{cls.tag}", f"Org Hospital {key.upper()}")
        cls.org_id = cls.db.execute(text("INSERT INTO organizations (code, name) VALUES (:c, 'Group') RETURNING id"), {"c": f"grp-{cls.tag}"}).scalar()
        for key in ("a", "b"):
            cls.db.execute(text("INSERT INTO organization_hospitals (organization_id, hospital_id) VALUES (:o, :h)"), {"o": cls.org_id, "h": cls.h[key]})
        cls.db.commit()
        cls.admin_id = org_service.create_admin(cls.db, cls.org_id, f"grp_{cls.tag}", ORG_PASSWORD, "Group Admin")
        org_service.set_admin_hospitals(cls.db, cls.admin_id, cls.org_id, [cls.h["a"]])
        cls.platform = ps.create_admin(cls.db, f"plat_{cls.tag}", PLATFORM_PASSWORD, is_root=True)

    @classmethod
    def tearDownClass(cls):
        with database.engine.begin() as conn:
            conn.execute(text("DELETE FROM organizations WHERE id = :o"), {"o": cls.org_id})
            conn.execute(text("DELETE FROM sessions WHERE hospital_id = ANY(:i)"), {"i": list(cls.h.values())})
            conn.execute(text("DELETE FROM users WHERE hospital_id = ANY(:i)"), {"i": list(cls.h.values())})
            conn.execute(text("DELETE FROM hospitals WHERE id = ANY(:i)"), {"i": list(cls.h.values())})
            conn.execute(text("DELETE FROM platform_audit_log WHERE admin_username LIKE :t"), {"t": f"%{cls.tag}%"})
            conn.execute(text("DELETE FROM platform_admins WHERE username LIKE :t"), {"t": f"%{cls.tag}"})
        cls.db.close()

    def login(self, password=ORG_PASSWORD):
        status, _h, data, cookies = call("POST", "/api/org/auth/login", body={"username": f"grp_{self.tag}", "password": password})
        return status, data, (cookie(cookies, org_service.ORG_COOKIE_NAME) if cookies else None)

    def org(self, method, path, token, body=None):
        return with_cookie(method, path, org_service.ORG_COOKIE_NAME, token, body)

    def platform_token(self):
        _s, _h, _d, cookies = call("POST", "/api/platform/auth/login", body={"username": f"plat_{self.tag}", "password": PLATFORM_PASSWORD})
        return cookie(cookies, ps.PLATFORM_COOKIE_NAME)

    # --------------------------------------------------------------- tests --

    def test_login_lists_only_granted_hospitals(self):
        status, data, token = self.login()
        self.assertEqual(status, 200, data)
        self.assertEqual([h["id"] for h in data["hospitals"]], [self.h["a"]])
        self.assertEqual(self.login("wrong-password-1")[0], 401)

    def test_report_is_limited_to_grants_and_forged_ids_are_refused(self):
        _s, _d, token = self.login()
        status, _h, report, _c = self.org("GET", "/api/org/reports/summary", token)
        self.assertEqual(status, 200, report)
        self.assertEqual([h["hospital_id"] for h in report["hospitals"]], [self.h["a"]])
        for forbidden in (self.h["b"], self.h["c"], 999999999):  # b is in the org but NOT granted to this admin
            status, *_ = self.org("GET", f"/api/org/reports/summary?hospital_id={forbidden}", token)
            self.assertEqual(status, 403, forbidden)
        status, *_ = self.org("GET", f"/api/org/reports/summary?hospital_id={self.h['a']}&hospital_id={self.h['c']}", token)
        self.assertEqual(status, 403)
        self.assertEqual(self.org("GET", "/api/org/reports/summary?from=2020-01-01&to=2026-01-01", token)[0], 400)

    def test_platform_can_widen_and_withdraw_grants(self):
        _s, _d, token = self.login()
        platform = self.platform_token()
        status, *_ = with_cookie("PUT", f"/api/platform/organizations/{self.org_id}/admins/{self.admin_id}/hospitals", ps.PLATFORM_COOKIE_NAME, platform,
                                 {"hospital_ids": [self.h["a"], self.h["b"]]})
        self.assertEqual(status, 200)
        _s, _h, report, _c = self.org("GET", "/api/org/reports/summary", token)
        self.assertEqual(sorted(h["hospital_id"] for h in report["hospitals"]), sorted([self.h["a"], self.h["b"]]))
        # A hospital outside the organization can never be granted.
        status, *_ = with_cookie("PUT", f"/api/platform/organizations/{self.org_id}/admins/{self.admin_id}/hospitals", ps.PLATFORM_COOKIE_NAME, platform,
                                 {"hospital_ids": [self.h["c"]]})
        self.assertEqual(status, 400)
        # Removing a hospital from the organization withdraws the admin's grant at once.
        code_b = f"orgb-{self.tag}"
        self.assertEqual(with_cookie("DELETE", f"/api/platform/organizations/{self.org_id}/hospitals/{code_b}", ps.PLATFORM_COOKIE_NAME, platform)[0], 200)
        _s, _h, report, _c = self.org("GET", "/api/org/reports/summary", token)
        self.assertEqual([h["hospital_id"] for h in report["hospitals"]], [self.h["a"]])
        with_cookie("POST", f"/api/platform/organizations/{self.org_id}/hospitals", ps.PLATFORM_COOKIE_NAME, platform, {"hospital_code": code_b})
        org_service.set_admin_hospitals(self.db, self.admin_id, self.org_id, [self.h["a"]])

    def test_disabled_hospital_drops_out_of_the_report(self):
        _s, _d, token = self.login()
        security.set_hospital_status(self.db, f"orga-{self.tag}", "inactive")
        try:
            _s, _h, report, _c = self.org("GET", "/api/org/reports/summary", token)
            self.assertEqual(report["hospitals"], [])
        finally:
            security.set_hospital_status(self.db, f"orga-{self.tag}", "active")

    def test_three_kinds_of_session_are_not_interchangeable(self):
        _s, _d, org_token = self.login()
        platform = self.platform_token()
        # org cookie is not a platform session, hospital session or anything else
        self.assertEqual(with_cookie("GET", "/api/platform/hospitals", ps.PLATFORM_COOKIE_NAME, org_token)[0], 401)
        self.assertEqual(call("GET", "/api/admin/users", token=org_token)[0], 401)
        self.assertEqual(call("GET", "/api/patients", token=org_token)[0], 401)
        # platform cookie is not an org session
        self.assertEqual(with_cookie("GET", "/api/org/hospitals", org_service.ORG_COOKIE_NAME, platform)[0], 401)
        # a hospital Super Admin is not an org admin
        res = security.signup_hospital_admin(self.db, {"username": f"sa_{self.tag}", "password": PASSWORD}, hospital_id=self.h["a"])
        self.assertTrue(res["success"], res)
        _s, _h, _d, cookies = call("POST", "/api/auth/login", headers={"X-Hospital-Code": f"orga-{self.tag}"},
                                   body={"username": f"sa_{self.tag}", "password": PASSWORD})
        hospital_token = cookie(cookies, security.SESSION_COOKIE_NAME)
        self.assertEqual(call("GET", "/api/org/hospitals", token=hospital_token)[0], 401)
        self.assertEqual(with_cookie("GET", "/api/org/hospitals", org_service.ORG_COOKIE_NAME, hospital_token)[0], 401)

    def open_hospital(self, token, code):
        status, _h, data, cookies = self.org("POST", f"/api/org/hospitals/{code}/open", token)
        return status, data, (cookie(cookies, security.SESSION_COOKIE_NAME) if cookies else None)

    def test_group_admin_opens_a_granted_hospital_and_works_as_its_super_admin(self):
        res = security.signup_hospital_admin(self.db, {"username": f"boss_{self.tag}", "password": PASSWORD}, hospital_id=self.h["a"])
        self.assertTrue(res["success"], res)
        _s, _d, token = self.login()
        status, data, hospital_token = self.open_hospital(token, f"orga-{self.tag}")
        self.assertEqual(status, 200, data)
        user = call("GET", "/api/auth/session", token=hospital_token)[2]["user"]
        self.assertTrue(user["org_session"])
        self.assertEqual(user["user_type"], "super_admin")
        self.assertEqual(user["hospital_id"], self.h["a"])
        self.assertEqual(user["username"], f"group:grp_{self.tag}")
        self.assertEqual(call("GET", "/api/admin/users", token=hospital_token)[0], 200)
        # account-level features are not available from a borrowed session
        self.assertEqual(call("GET", "/api/auth/memberships", token=hospital_token)[2]["memberships"], [])
        self.assertEqual(call("POST", "/api/auth/switch-hospital", token=hospital_token, body={"hospital_id": self.h["b"]})[0], 403)
        # signing out of the group console closes the hospital session too
        self.assertEqual(self.org("POST", "/api/org/auth/logout", token)[0], 200)
        self.assertIsNone(call("GET", "/api/auth/session", token=hospital_token)[2]["user"])

    def test_group_admin_cannot_open_hospitals_that_are_not_granted(self):
        _s, _d, token = self.login()
        for key in ("b", "c"):  # b is in the organization but not granted to this admin; c is unrelated
            self.assertEqual(self.open_hospital(token, f"org{key}-{self.tag}")[0], 403, key)
        self.assertEqual(self.open_hospital(token, "does-not-exist")[0], 403)
        self.assertEqual(self.open_hospital(None, f"orga-{self.tag}")[0], 401)

    def test_withdrawn_grant_ends_an_open_hospital_session(self):
        res = security.signup_hospital_admin(self.db, {"username": f"boss2_{self.tag}", "password": PASSWORD}, hospital_id=self.h["a"])
        self.assertTrue(res["success"] or "exists" in str(res).lower(), res)
        _s, _d, token = self.login()
        _status, _data, hospital_token = self.open_hospital(token, f"orga-{self.tag}")
        self.assertIsNotNone(call("GET", "/api/auth/session", token=hospital_token)[2]["user"])
        org_service.set_admin_hospitals(self.db, self.admin_id, self.org_id, [])
        try:
            self.assertIsNone(call("GET", "/api/auth/session", token=hospital_token)[2]["user"])
        finally:
            org_service.set_admin_hospitals(self.db, self.admin_id, self.org_id, [self.h["a"]])

    def test_org_admin_has_no_write_routes_and_cannot_use_platform_routes(self):
        _s, _d, token = self.login()
        for method, path in (("POST", "/api/org/reports/summary"), ("PUT", "/api/org/hospitals"), ("DELETE", "/api/org/hospitals")):
            self.assertEqual(self.org(method, path, token)[0], 405, (method, path))
        self.assertEqual(with_cookie("POST", "/api/platform/organizations", ps.PLATFORM_COOKIE_NAME, token, {"code": "x-" + self.tag, "name": "X"})[0], 401)

    def test_deactivated_admin_and_inactive_org_lose_access_immediately(self):
        _s, _d, token = self.login()
        platform = self.platform_token()
        path = f"/api/platform/organizations/{self.org_id}/admins/{self.admin_id}"
        self.assertEqual(with_cookie("POST", f"{path}/deactivate", ps.PLATFORM_COOKIE_NAME, platform)[0], 200)
        self.assertEqual(self.org("GET", "/api/org/hospitals", token)[0], 401)
        self.assertEqual(self.login()[0], 403)
        self.assertEqual(with_cookie("POST", f"{path}/activate", ps.PLATFORM_COOKIE_NAME, platform)[0], 200)
        _s, _d, token = self.login()
        self.db.execute(text("UPDATE organizations SET status = 'inactive' WHERE id = :o"), {"o": self.org_id})
        self.db.commit()
        try:
            self.assertEqual(self.org("GET", "/api/org/hospitals", token)[0], 401)
        finally:
            self.db.execute(text("UPDATE organizations SET status = 'active' WHERE id = :o"), {"o": self.org_id})
            self.db.commit()

    def test_report_access_is_audited(self):
        _s, _d, token = self.login()
        self.org("GET", f"/api/org/reports/summary?hospital_id={self.h['c']}", token)
        self.org("GET", "/api/org/reports/summary", token)
        _s, _h, log, _c = with_cookie("GET", "/api/platform/audit-log?limit=200", ps.PLATFORM_COOKIE_NAME, self.platform_token())
        mine = [e for e in log["entries"] if e["admin"] == f"org:grp_{self.tag}"]
        self.assertTrue(any(e["action"] == "org.report" and e["outcome"] == "denied" for e in mine))
        self.assertTrue(any(e["action"] == "org.report" and e["outcome"] == "allowed" for e in mine))


if __name__ == "__main__":
    unittest.main()
