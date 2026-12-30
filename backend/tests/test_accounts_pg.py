"""One login / many hospitals, independent hospital administration, role-escalation and
cross-hospital isolation, against a real PostgreSQL database through the real FastAPI app.

Skipped unless TEST_DATABASE_URL is set; refuses to run unless the database name contains "test".

    TEST_DATABASE_URL=postgresql://user:pass@host:5432/hospai_test \\
        python -m unittest discover -s tests -p "test_accounts_pg.py" -v
"""
import os
import sys
import threading
import unittest
import uuid
from http.cookies import SimpleCookie

sys.path.insert(0, os.path.dirname(__file__))
from test_session_timeout_pg import SKIP_REASON, call, PASSWORD  # noqa: E402

if not SKIP_REASON:
    from sqlalchemy import text

    import accounts
    import database
    import schema_setup
    import security


def session_token(cookies):
    cookie = SimpleCookie()
    cookie.load(cookies[0])
    return cookie[security.SESSION_COOKIE_NAME].value


@unittest.skipIf(SKIP_REASON, SKIP_REASON or "")
class AccountsAndHospitalAdminTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # One-person-many-hospitals sign-in is off unless an installation opts in; these tests exercise it.
        cls.saved_shared_accounts = os.environ.get("SHARED_ACCOUNTS")
        os.environ["SHARED_ACCOUNTS"] = "true"
        schema_setup.ensure_schema()
        cls.tag = uuid.uuid4().hex[:8]
        cls.db = database.SessionLocal()
        cls.code_a, cls.code_b, cls.code_c = (f"t{n}-{cls.tag}" for n in "abc")
        cls.hid = {}
        for key, code in (("a", cls.code_a), ("b", cls.code_b), ("c", cls.code_c)):
            cls.hid[key], _ = security.create_hospital(cls.db, code, f"Hospital {key.upper()}")
        # Hospital A: one Super Admin, one Admin, one normal clerk. Hospital B: one Super Admin.
        cls.make(cls, "a", "sa_a", "super_admin")
        cls.make(cls, "a", "adm_a", "admin")
        cls.make(cls, "a", "clerk_a", "normal", ["dashboard", "patients"])
        cls.make(cls, "b", "sa_b", "super_admin")
        cls.email = f"dr.{cls.tag}@example.com"
        # One person: Super Admin in A, plain user in B (membership rows linked to one account).
        cls.account = accounts.create_account(cls.db, cls.email, PASSWORD, "Dr Multi")
        cls.db.commit()
        cls.make(cls, "a", "multi_a", "super_admin", account_id=cls.account.id)
        cls.db.execute(text("UPDATE users SET access_role = 'owner' WHERE username = :u AND hospital_id = :h"),
                       {"u": f"multi_a_{cls.tag}", "h": cls.hid["a"]})
        cls.db.commit()
        cls.make(cls, "b", "multi_b", "normal", ["dashboard"], account_id=cls.account.id)

    @classmethod
    def tearDownClass(cls):
        if cls.saved_shared_accounts is None:
            os.environ.pop("SHARED_ACCOUNTS", None)
        else:
            os.environ["SHARED_ACCOUNTS"] = cls.saved_shared_accounts
        ids = list(cls.hid.values())
        with database.engine.begin() as conn:
            conn.execute(text("DELETE FROM sessions WHERE hospital_id = ANY(:i)"), {"i": ids})
            conn.execute(text("DELETE FROM admin_audit_log WHERE hospital_id = ANY(:i)"), {"i": ids})
            conn.execute(text("DELETE FROM users WHERE hospital_id = ANY(:i)"), {"i": ids})
            conn.execute(text("DELETE FROM accounts WHERE email LIKE :e"), {"e": f"%{cls.tag}%"})
            conn.execute(text("DELETE FROM hospitals WHERE id = ANY(:i)"), {"i": ids})
        cls.db.close()

    def make(self, hosp, username, user_type, modules=None, account_id=None):
        res = security.signup_employee(self.db, {
            "username": f"{username}_{self.tag}", "password": PASSWORD, "full_name": username,
            "user_type": user_type, "module_access": modules or [], "job_role": "Staff",
        }, allow_admin_creation=True, hospital_id=self.hid[hosp])
        assert res["success"], res
        if account_id:
            self.db.execute(text("UPDATE users SET account_id = :a WHERE employee_id = :e AND hospital_id = :h"),
                            {"a": account_id, "e": res["employee_id"], "h": self.hid[hosp]})
            self.db.commit()
        return res["employee_id"]

    # ------------------------------------------------------------ helpers --

    def login(self, hosp, username):
        status, _h, data, cookies = call("POST", "/api/auth/login", headers={"X-Hospital-Code": getattr(self, f"code_{hosp}")},
                                         body={"username": f"{username}_{self.tag}", "password": PASSWORD})
        self.assertEqual(status, 200, data)
        return session_token(cookies)

    def account_login(self, password=PASSWORD):
        return call("POST", "/api/auth/account-login", body={"email": self.email, "password": password})

    def employee_id(self, hosp, username):
        return self.db.execute(text("SELECT employee_id FROM users WHERE username = :u AND hospital_id = :h"),
                               {"u": f"{username}_{self.tag}", "h": self.hid[hosp]}).scalar()

    def user_row(self, hosp, username):
        self.db.rollback()
        return self.db.execute(text("SELECT user_type, status FROM users WHERE username = :u AND hospital_id = :h"),
                               {"u": f"{username}_{self.tag}", "h": self.hid[hosp]}).first()

    def audit(self, hosp, action, outcome):
        self.db.rollback()
        return self.db.execute(text("SELECT COUNT(*) FROM admin_audit_log WHERE hospital_id = :h AND action = :a AND outcome = :o"),
                               {"h": self.hid[hosp], "a": action, "o": outcome}).scalar()

    # ------------------------------------------- one login, many hospitals --

    def test_multi_hospital_login_requires_selection_and_enforces_that_hospitals_role(self):
        status, _h, data, cookies = self.account_login()
        self.assertEqual(status, 200, data)
        self.assertTrue(data["hospital_selection_required"])
        self.assertFalse(cookies, "no session may exist before a hospital is chosen")
        self.assertEqual({m["hospital_id"] for m in data["memberships"]}, {self.hid["a"], self.hid["b"]})

        # Pick B: the role is the one held in B (normal), never the Super Admin role held in A.
        status, _h, picked, cookies = call("POST", "/api/auth/select-hospital",
                                           body={"selection_token": data["selection_token"], "hospital_id": self.hid["b"]})
        self.assertEqual(status, 200, picked)
        self.assertEqual(picked["user"]["user_type"], "normal")
        self.assertEqual(picked["user"]["hospital_id"], self.hid["b"])
        token_b = session_token(cookies)
        status, *_ = call("GET", "/api/admin/audit-log", token=token_b)
        self.assertEqual(status, 403, "a normal user in B is not Super Admin there")

        # Switch to A: now Super Admin, and the B session is gone.
        status, _h, switched, cookies = call("POST", "/api/auth/switch-hospital", token=token_b, body={"hospital_id": self.hid["a"]})
        self.assertEqual(status, 200, switched)
        self.assertEqual(switched["user"]["user_type"], "super_admin")
        token_a = session_token(cookies)
        self.assertEqual(call("GET", "/api/auth/session", token=token_b)[2]["user"], None)
        status, _h, log, _c = call("GET", "/api/admin/audit-log", token=token_a)
        self.assertEqual(status, 200, log)
        self.assertGreaterEqual(self.audit("a", "auth.switch_hospital", "allowed"), 1)

    def test_account_can_sign_in_with_username_instead_of_email(self):
        name = f"drmulti.{self.tag}"
        _s, _h, data, _c = self.account_login()
        _s, _h, picked, cookies = call("POST", "/api/auth/select-hospital", body={"selection_token": data["selection_token"], "hospital_id": self.hid["a"]})
        token = session_token(cookies)
        self.assertEqual(call("POST", "/api/auth/account/username", token=token, body={"username": "a@b"})[0], 400)
        self.assertEqual(call("POST", "/api/auth/account/username", token=token, body={"username": name})[0], 200)
        status, _h, by_name, _c = call("POST", "/api/auth/account-login", body={"login": name.upper(), "password": PASSWORD})
        self.assertEqual(status, 200, by_name)
        self.assertTrue(by_name["hospital_selection_required"])
        self.assertEqual(call("POST", "/api/auth/account-login", body={"login": name, "password": "wrong-password"})[0], 401)
        # Usernames are unique across accounts.
        other = accounts.create_account(self.db, f"dup.{self.tag}@example.com", PASSWORD)
        self.db.commit()
        self.assertTrue(accounts.username_taken(self.db, name, except_account_id=other.id))

    def test_selection_ticket_is_one_time_and_bound_to_the_account(self):
        _s, _h, data, _c = self.account_login()
        ticket = data["selection_token"]
        status, *_ = call("POST", "/api/auth/select-hospital", body={"selection_token": ticket, "hospital_id": self.hid["a"]})
        self.assertEqual(status, 200)
        status, *_ = call("POST", "/api/auth/select-hospital", body={"selection_token": ticket, "hospital_id": self.hid["a"]})
        self.assertEqual(status, 401, "a used ticket must not work twice")
        status, *_ = call("POST", "/api/auth/select-hospital", body={"selection_token": "forged", "hospital_id": self.hid["a"]})
        self.assertEqual(status, 401)

    def test_cannot_select_or_switch_to_a_hospital_without_membership(self):
        _s, _h, data, _c = self.account_login()
        status, *_ = call("POST", "/api/auth/select-hospital", body={"selection_token": data["selection_token"], "hospital_id": self.hid["c"]})
        self.assertEqual(status, 403)
        _s, _h, data, _c = self.account_login()
        _s, _h, picked, cookies = call("POST", "/api/auth/select-hospital", body={"selection_token": data["selection_token"], "hospital_id": self.hid["a"]})
        token = session_token(cookies)
        for forged in (self.hid["c"], 999999999, "1 OR 1=1", None):
            status, *_ = call("POST", "/api/auth/switch-hospital", token=token, body={"hospital_id": forged})
            self.assertEqual(status, 403, forged)
        self.assertGreaterEqual(self.audit("a", "auth.switch_hospital", "denied"), 1)
        # A legacy hospital-only login (no account) cannot switch at all.
        status, *_ = call("POST", "/api/auth/switch-hospital", token=self.login("b", "sa_b"), body={"hospital_id": self.hid["a"]})
        self.assertEqual(status, 403)

    def test_disabled_hospital_membership_is_not_offered(self):
        security.set_hospital_status(self.db, self.code_b, "inactive")
        try:
            _s, _h, data, cookies = self.account_login()
            self.assertEqual([m["hospital_id"] for m in data["memberships"]], [self.hid["a"]])
            self.assertEqual(data["user"]["hospital_id"], self.hid["a"])
        finally:
            security.set_hospital_status(self.db, self.code_b, "active")

    def test_wrong_password_locks_the_account_after_repeated_failures(self):
        email = f"lock.{self.tag}@example.com"
        acct = accounts.create_account(self.db, email, PASSWORD)
        self.db.commit()
        for _ in range(accounts.MAX_FAILED_ATTEMPTS):
            status, *_ = call("POST", "/api/auth/account-login", body={"email": email, "password": "wrong-password"})
            self.assertEqual(status, 401)
        status, *_ = call("POST", "/api/auth/account-login", body={"email": email, "password": PASSWORD})
        self.assertEqual(status, 403, "correct password is refused while locked")
        status, *_ = call("POST", "/api/auth/account-login", body={"email": f"nobody.{self.tag}@example.com", "password": "x" * 9})
        self.assertEqual(status, 401)

    def test_super_admin_adds_existing_account_with_a_role_chosen_for_that_hospital_only(self):
        sa_c = self.make("c", "sa_c", "super_admin")
        token = self.login("c", "sa_c")
        status, _h, data, _c = call("POST", "/api/admin/memberships", token=token, body={"email": self.email, "user_type": "normal", "job_role": "Visiting"})
        self.assertEqual(status, 200, data)
        memberships = accounts.list_memberships(self.db, self.account.id)
        by_hospital = {m["hospital_id"]: m["user_type"] for m in memberships}
        self.assertEqual(by_hospital[self.hid["c"]], "normal")
        self.assertEqual(by_hospital[self.hid["a"]], "super_admin")
        status, *_ = call("POST", "/api/admin/memberships", token=token, body={"email": self.email, "user_type": "normal"})
        self.assertEqual(status, 409)
        # Only a Super Admin may add members.
        status, *_ = call("POST", "/api/admin/memberships", token=self.login("a", "adm_a"), body={"email": f"x.{self.tag}@example.com", "password": PASSWORD})
        self.assertEqual(status, 403)
        self.db.execute(text("DELETE FROM sessions WHERE hospital_id = :h"), {"h": self.hid["c"]})
        self.db.execute(text("DELETE FROM users WHERE account_id = :a AND hospital_id = :h"), {"a": self.account.id, "h": self.hid["c"]})
        self.db.commit()
        self.assertEqual({m["hospital_id"] for m in accounts.list_memberships(self.db, self.account.id)}, {self.hid["a"], self.hid["b"]})

    # ------------------------------------------------------ role escalation --

    def test_admin_cannot_create_super_admin_by_any_route(self):
        token = self.login("a", "adm_a")
        base = {"username": f"evil_{self.tag}", "password": PASSWORD, "full_name": "Evil"}
        for path, body in (
            ("/api/employees", {**base, "user_type": "super_admin"}),
            ("/api/employees", {**base, "access_role": "owner"}),
            ("/api/admin/users", {**base, "user_type": "super_admin"}),
            ("/api/admin/users", {**base, "user_type": "admin"}),
            ("/api/admin/create-account", base),
        ):
            status, *_ = call("POST", path, token=token, body=body)
            self.assertEqual(status, 403, (path, body))
        self.assertIsNone(self.db.execute(text("SELECT 1 FROM users WHERE username = :u"), {"u": f"evil_{self.tag}"}).first())
        self.assertGreaterEqual(self.audit("a", "user.create", "denied"), 4)

    def test_admin_cannot_self_promote_or_modify_super_admin(self):
        token = self.login("a", "adm_a")
        me, boss = self.employee_id("a", "adm_a"), self.employee_id("a", "sa_a")
        for path, method, body in (
            (f"/api/admin/users/{me}/promote", "POST", {}),
            (f"/api/admin/users/{me}", "PUT", {"user_type": "super_admin"}),
            (f"/api/employees/{me}", "PUT", {"user_type": "super_admin"}),
            (f"/api/employees/{me}", "PUT", {"access_role": "owner"}),
            (f"/api/employees/{boss}", "PUT", {"user_type": "normal"}),
            (f"/api/employees/{boss}/deactivate", "POST", {}),
            (f"/api/employees/{boss}", "DELETE", None),
        ):
            status, *_ = call(method, path, token=token, body=body)
            self.assertEqual(status, 403, (method, path, body))
        self.assertEqual(tuple(self.user_row("a", "adm_a")), ("admin", "active"))
        self.assertEqual(tuple(self.user_row("a", "sa_a")), ("super_admin", "active"))

    def test_admin_can_manage_normal_staff(self):
        token = self.login("a", "adm_a")
        clerk = self.employee_id("a", "clerk_a")
        status, *_ = call("POST", f"/api/employees/{clerk}/deactivate", token=token)
        self.assertEqual(status, 200)
        status, *_ = call("POST", f"/api/employees/{clerk}/activate", token=token)
        self.assertEqual(status, 200)

    # ------------------------------------------------ last Super Admin rules --

    def test_last_super_admin_cannot_be_deactivated_demoted_or_deleted(self):
        hid = security.create_hospital(self.db, f"solo-{self.tag}", "Solo")[0]
        try:
            res = security.signup_hospital_admin(self.db, {"username": f"solo_{self.tag}", "password": PASSWORD}, hospital_id=hid)
            self.assertTrue(res["success"], res)
            status, _h, _d, cookies = call("POST", "/api/auth/login", headers={"X-Hospital-Code": f"solo-{self.tag}"},
                                           body={"username": f"solo_{self.tag}", "password": PASSWORD})
            self.assertEqual(status, 200)
            token, eid = session_token(cookies), res["employee_id"]
            for method, path, body in (
                ("POST", f"/api/employees/{eid}/deactivate", None),
                ("DELETE", f"/api/employees/{eid}", None),
                ("PUT", f"/api/employees/{eid}", {"user_type": "normal"}),
                ("PUT", f"/api/employees/{eid}", {"status": "inactive"}),
                ("PUT", f"/api/admin/users/{eid}", {"user_type": "admin"}),
            ):
                status, *_ = call(method, path, token=token, body=body)
                self.assertEqual(status, 409, (method, path, body))
            self.assertEqual(self.db.execute(text("SELECT user_type, status FROM users WHERE employee_id = :e AND hospital_id = :h"),
                                             {"e": eid, "h": hid}).first(), ("super_admin", "active"))
            # A second Super Admin makes the first removable.
            second = security.signup_employee(self.db, {"username": f"solo2_{self.tag}", "password": PASSWORD, "user_type": "super_admin"},
                                              allow_admin_creation=True, hospital_id=hid)
            status, *_ = call("POST", f"/api/employees/{eid}/deactivate", token=token)
            self.assertEqual(status, 200, "allowed once another active Super Admin exists")
            self.assertTrue(second["success"])
        finally:
            with database.engine.begin() as conn:
                conn.execute(text("DELETE FROM sessions WHERE hospital_id = :h"), {"h": hid})
                conn.execute(text("DELETE FROM admin_audit_log WHERE hospital_id = :h"), {"h": hid})
                conn.execute(text("DELETE FROM users WHERE hospital_id = :h"), {"h": hid})
                conn.execute(text("DELETE FROM hospitals WHERE id = :h"), {"h": hid})

    def test_two_super_admins_cannot_remove_each_other_concurrently(self):
        hid = security.create_hospital(self.db, f"race-{self.tag}", "Race")[0]
        try:
            ids, tokens = [], []
            for n in (1, 2):
                res = security.signup_employee(self.db, {"username": f"race{n}_{self.tag}", "password": PASSWORD, "user_type": "super_admin"},
                                               allow_admin_creation=True, hospital_id=hid)
                ids.append(res["employee_id"])
                _s, _h, _d, cookies = call("POST", "/api/auth/login", headers={"X-Hospital-Code": f"race-{self.tag}"},
                                           body={"username": f"race{n}_{self.tag}", "password": PASSWORD})
                tokens.append(session_token(cookies))
            results, barrier = {}, threading.Barrier(2)

            def attack(i):
                barrier.wait()
                results[i] = call("POST", f"/api/employees/{ids[1 - i]}/deactivate", token=tokens[i])[0]
            threads = [threading.Thread(target=attack, args=(i,)) for i in (0, 1)]
            [t.start() for t in threads]
            [t.join() for t in threads]
            self.assertEqual(sorted(results.values()), [200, 409], results)
            active = self.db.execute(text("SELECT COUNT(*) FROM users WHERE hospital_id = :h AND user_type = 'super_admin' AND status = 'active'"),
                                     {"h": hid}).scalar()
            self.assertGreaterEqual(active, 1)
        finally:
            with database.engine.begin() as conn:
                conn.execute(text("DELETE FROM sessions WHERE hospital_id = :h"), {"h": hid})
                conn.execute(text("DELETE FROM users WHERE hospital_id = :h"), {"h": hid})
                conn.execute(text("DELETE FROM hospitals WHERE id = :h"), {"h": hid})

    # ----------------------------------------------------- cross-hospital --

    def test_hospital_a_super_admin_cannot_administer_hospital_b(self):
        token_a = self.login("a", "sa_a")
        victim = self.employee_id("b", "sa_b")
        # Give B's user a unique employee_id so a hit in A's own table is impossible.
        unique = f"B-ONLY-{self.tag}"
        self.db.execute(text("UPDATE users SET employee_id = :n WHERE employee_id = :e AND hospital_id = :h"),
                        {"n": unique, "e": victim, "h": self.hid["b"]})
        self.db.commit()
        for method, path, body in (
            ("GET", f"/api/employees/{unique}", None),
            ("PUT", f"/api/employees/{unique}", {"status": "inactive"}),
            ("PUT", f"/api/admin/users/{unique}", {"status": "inactive"}),
            ("POST", f"/api/employees/{unique}/deactivate", None),
            ("POST", f"/api/employees/{unique}/activate", None),
            ("POST", f"/api/admin/users/{unique}/promote", None),
            ("DELETE", f"/api/employees/{unique}", None),
        ):
            status, *_ = call(method, path, token=token_a, body=body, headers={"X-Hospital-Code": self.code_b})
            self.assertEqual(status, 404, (method, path))
        self.assertEqual(tuple(self.user_row("b", "sa_b")), ("super_admin", "active"))
        # Listings only ever contain the session's own hospital, whatever header is sent.
        _s, _h, listing, _c = call("GET", "/api/admin/users", token=token_a, headers={"X-Hospital-Code": self.code_b})
        self.assertTrue(all(u["username"].endswith(self.tag) for u in listing["users"]))
        self.assertNotIn(f"sa_b_{self.tag}", {u["username"] for u in listing["users"]})

    def test_audit_log_is_super_admin_only_and_hospital_scoped(self):
        status, *_ = call("GET", "/api/admin/audit-log", token=self.login("a", "adm_a"))
        self.assertEqual(status, 403)
        # Generate an A entry and a B entry, then read each log.
        call("POST", "/api/employees", token=self.login("a", "adm_a"), body={"username": f"x_{self.tag}", "password": PASSWORD, "user_type": "admin"})
        _s, _h, log_b, _c = call("GET", "/api/admin/audit-log", token=self.login("b", "sa_b"))
        _s, _h, log_a, _c = call("GET", "/api/admin/audit-log", token=self.login("a", "sa_a"))
        self.assertTrue(any(e["action"] == "user.create" and e["outcome"] == "denied" for e in log_a["entries"]))
        self.assertFalse(any(e["action"] == "user.create" and e["outcome"] == "denied" for e in log_b["entries"]))

    def test_platform_password_reset_also_resets_the_linked_account(self):
        hid = self.hid["a"]
        security.reset_hospital_admin_password(self.db, hid, f"multi_a_{self.tag}", "Brand-new-pass1")
        try:
            self.assertEqual(self.account_login()[0], 401, "old password must stop working on the e-mail login")
            self.assertEqual(self.account_login("Brand-new-pass1")[0], 200)
        finally:
            accounts.change_account_password(self.db, self.account.id, PASSWORD)


if __name__ == "__main__":
    unittest.main()
