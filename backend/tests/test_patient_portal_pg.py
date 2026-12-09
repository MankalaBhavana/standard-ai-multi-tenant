"""Patient Portal: QR activation, patient login, multi-hospital memberships and read-only prescription access.

Runs two REAL hospitals, each with its own database, through the real FastAPI app. Skipped unless the same
environment as test_hospital_databases_pg.py is set (database name must contain "test"):

    TEST_DATABASE_URL=... MIGRATION_DATABASE_URL=... HOSPITAL_DB_PREFIX=ttest_ HOSPITAL_SECRET_KEY=<fernet key> \\
        python -m unittest discover -s tests -p "test_patient_portal_pg.py" -v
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
    import patient_portal as pp
    import platform_service as ps
    import schema_setup
    import security
    import tenancy
    import tenant_provision

PORTAL_PASSWORD = "Patient-pass-1234"
NEW_PASSWORD = "Another-pass-5678"
PLATFORM_PASSWORD = "Platform-pass-123"
BASE = "/api/patient-portal"


def cookie_value(cookies, name):
    c = SimpleCookie()
    c.load(cookies[0])
    return c[name].value


@unittest.skipIf(SKIP_REASON, SKIP_REASON or "")
class PatientPortalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        schema_setup.ensure_schema()
        cls.tag = uuid.uuid4().hex[:8]
        cls.db = database.SessionLocal()
        ps.create_admin(cls.db, f"pproot_{cls.tag}", PLATFORM_PASSWORD, is_root=True)
        _s, _h, _d, cookies = call("POST", "/api/platform/auth/login", body={"username": f"pproot_{cls.tag}", "password": PLATFORM_PASSWORD})
        cls.platform_token = cookie_value(cookies, ps.PLATFORM_COOKIE_NAME)
        cls.codes = []
        cls.hosp = {}
        for key in ("a", "b", "c"):
            cls.hosp[key] = cls._make_hospital(key)

    @classmethod
    def _make_hospital(cls, key):
        code = f"pp-{key}-{uuid.uuid4().hex[:6]}"
        cls.codes.append(code)
        status, _h, data, _c = call("POST", "/api/platform/hospitals", headers={"Cookie": f"{ps.PLATFORM_COOKIE_NAME}={cls.platform_token}"},
                                    body={"hospital_code": code, "name": f"Portal Hospital {key.upper()}", "admin": {"username": f"root{key}_{cls.tag}", "password": PASSWORD}})
        assert status == 200, data
        hid = tenancy.lookup_by_code(code)["id"]
        h = {"code": code, "id": hid}
        with database.db_session(hospital_id=hid) as hdb:
            for name, modules in ((f"reg{key}_{cls.tag}", ["patient-registration", "patients"]), (f"view{key}_{cls.tag}", ["patients"])):
                security.add_employee(hdb, {"username": name, "password_hash": security.hash_password(PASSWORD), "user_type": "normal",
                                            "module_access": modules, "role": "employee", "access_role": "receptionist",
                                            "employee_id": f"E-{name}"[:20]}, hospital_id=hid)
            for pid, last, rxs in ((f"P-{key}-1", "One", [("RX1", "pending", [("Paracetamol", "500 mg", "1-0-1", "5 days")]), ("RX2", "cancelled", [("Old drug", "1 mg", "OD", "1 day")])]),
                                   (f"P-{key}-2", "Two", [("RX3", "pending", [("Other-patient drug", "9 mg", "OD", "9 days")])])):
                hdb.execute(text("INSERT INTO patients (patient_id, name, last_name, age, gender, hospital_id) VALUES (:p, 'Pat', :l, 30, 'F', :h)"), {"p": pid, "l": last, "h": hid})
                for no, st, meds in rxs:
                    rx_id = hdb.execute(text("""
                        INSERT INTO prescriptions (patient_id, prescription_no, doctor_name, department, status, diagnosis, advice, hospital_id)
                        VALUES (:p, :n, 'Dr Who', 'General', :s, 'Fever', 'Rest', :h) RETURNING id"""),
                                        {"p": pid, "n": f"{key.upper()}-{no}-{cls.tag}", "s": st, "h": hid}).scalar()
                    for m in meds:
                        hdb.execute(text("INSERT INTO prescription_medicines (prescription_id, medicine_name, dosage, frequency, duration) VALUES (:i, :a, :b, :c, :d)"),
                                    {"i": rx_id, "a": m[0], "b": m[1], "c": m[2], "d": m[3]})
            hdb.commit()
        return h

    @classmethod
    def tearDownClass(cls):
        for code in cls.codes:
            tenant_provision.drop_database(tenancy.hospital_db_name(code))
        ids = [h["id"] for h in cls.hosp.values()]
        with database.engine.begin() as conn:
            for table in ("patient_sessions", "patient_activation_tokens", "patient_hospital_memberships"):
                conn.execute(text(f"DELETE FROM {table} WHERE " + ("hospital_id = ANY(:i)" if table != "patient_sessions" else "patient_account_id IN (SELECT patient_account_id FROM patient_hospital_memberships WHERE hospital_id = ANY(:i))")), {"i": ids})
            conn.execute(text("DELETE FROM patient_audit_logs WHERE hospital_id = ANY(:i) OR actor LIKE :t"), {"i": ids, "t": f"%{cls.tag}%"})
            conn.execute(text("DELETE FROM patient_accounts WHERE id NOT IN (SELECT patient_account_id FROM patient_hospital_memberships)"))
            for hid in ids:
                for table in ("sessions", "users", "patients", "diag_services", "diag_service_parameters", "diag_service_pricing_history"):
                    try:
                        conn.execute(text(f"DELETE FROM {table} WHERE hospital_id = :h"), {"h": hid})
                    except Exception:
                        pass
                conn.execute(text("DELETE FROM hospitals WHERE id = :h"), {"h": hid})
            conn.execute(text("DELETE FROM platform_audit_log WHERE admin_username LIKE :t"), {"t": f"%{cls.tag}%"})
            conn.execute(text("DELETE FROM platform_admins WHERE username LIKE :t"), {"t": f"%{cls.tag}"})
        tenancy.invalidate()
        cls.db.close()

    def setUp(self):
        # Every test starts with no portal accounts, tokens or memberships for the test hospitals.
        ids = [h["id"] for h in self.hosp.values()]
        with database.engine.begin() as conn:
            conn.execute(text("DELETE FROM patient_accounts WHERE id IN (SELECT patient_account_id FROM patient_hospital_memberships WHERE hospital_id = ANY(:i))"), {"i": ids})
            conn.execute(text("DELETE FROM patient_activation_tokens WHERE hospital_id = ANY(:i)"), {"i": ids})
        self.ip = f"10.{uuid.uuid4().int % 250}.{uuid.uuid4().int % 250}.{uuid.uuid4().int % 250}"  # isolates the per-IP throttle between tests

    # ------------------------------------------------------------- helpers --
    def staff_login(self, key, who):
        status, _h, data, cookies = call("POST", "/api/auth/login", headers={"X-Hospital-Code": self.hosp[key]["code"]},
                                         body={"username": f"{who}{key}_{self.tag}", "password": PASSWORD})
        self.assertEqual(status, 200, data)
        token = cookie_value(cookies, security.SESSION_COOKIE_NAME)
        self._staff_cache[(key, who)] = token  # a newer login revokes the older session, so the cache always holds the latest
        return token

    def token_for(self, key, who):
        return self._staff_cache.get((key, who)) or self.staff_login(key, who)

    def staff(self, token, method, path, body=None):
        return call(method, path, token=token, body=body)

    def p(self, method, path, token=None, body=None, headers=None):
        h = {"X-Forwarded-For": self.ip, **(headers or {})}
        if token:
            h["Cookie"] = f"{pp.PATIENT_COOKIE_NAME}={token}"
        return call(method, BASE + path, headers=h, body=body)

    def issue(self, key, patient, who="root", path="activation", body=None):
        """Staff request that creates a token; returns (token, response) with the plaintext token captured."""
        captured = []
        real = pp.new_token

        def spy():
            captured.append(real())
            return captured[-1]

        with mock.patch.object(pp, "new_token", side_effect=spy):
            token_staff = self.token_for(key, who)
            resp = self.staff(token_staff, "POST", f"/api/patients/{patient}/portal/{path}", body)
        return (captured[0] if captured else None), resp

    _staff_cache = {}

    def activate(self, key="a", patient=None, password=PORTAL_PASSWORD):
        patient = patient or f"P-{key}-1"
        token, resp = self.issue(key, patient)
        self.assertEqual(resp[0], 200, resp[2])
        status, _h, data, _c = self.p("POST", "/activation/complete", body={"token": token, "password": password, "confirm_password": password, "accept_terms": True})
        self.assertEqual(status, 200, data)
        return data["patient_login_id"]

    def login(self, login_id, password=PORTAL_PASSWORD):
        status, _h, data, cookies = self.p("POST", "/auth/login", body={"login_id": login_id, "password": password})
        return status, data, (cookie_value(cookies, pp.PATIENT_COOKIE_NAME) if cookies else None)

    def signed_in(self, key="a", patient=None):
        login_id = self.activate(key, patient)
        status, data, token = self.login(login_id)
        self.assertEqual(status, 200, data)
        return login_id, token

    def rx_list(self, token):
        status, _h, data, _c = self.p("GET", "/prescriptions", token)
        return status, data

    def rx_numbers(self, token):
        status, data = self.rx_list(token)
        self.assertEqual(status, 200, data)
        return {r["prescription_no"] for r in data["prescriptions"]}

    # ------------------------------------------------------ authentication --
    def test_valid_login_returns_profile_and_sets_httponly_strict_cookie(self):
        login_id = self.activate("a")
        status, _h, data, cookies = self.p("POST", "/auth/login", body={"login_id": login_id, "password": PORTAL_PASSWORD})
        self.assertEqual(status, 200, data)
        self.assertEqual(data["patient_login_id"], login_id)
        self.assertEqual([h["hospital_name"] for h in data["hospitals"]], ["Portal Hospital A"])
        self.assertIn("HttpOnly", cookies[0])
        self.assertIn("SameSite=strict", cookies[0].replace("Strict", "strict"))
        self.assertNotIn("password_hash", str(data).lower())

    def test_unknown_id_and_wrong_password_are_indistinguishable(self):
        login_id = self.activate("a")
        wrong = self.p("POST", "/auth/login", body={"login_id": login_id, "password": "Wrong-pass-123"})
        unknown = self.p("POST", "/auth/login", body={"login_id": "PT-NOPE-NOPE", "password": "Wrong-pass-123"})
        self.assertEqual((wrong[0], wrong[2]), (unknown[0], unknown[2]))
        self.assertEqual(wrong[0], 401)

    def test_deactivated_account_cannot_sign_in(self):
        login_id = self.activate("a")
        with database.engine.begin() as conn:
            conn.execute(text("UPDATE patient_accounts SET account_status = 'disabled' WHERE patient_login_id = :l"), {"l": login_id})
        self.assertEqual(self.login(login_id)[0], 403)

    def test_repeated_failures_lock_the_account_even_for_the_right_password(self):
        login_id = self.activate("a")
        for _ in range(pp.MAX_FAILED_ATTEMPTS):
            self.assertEqual(self.login(login_id, "Wrong-pass-123")[0], 401)
        self.assertEqual(self.login(login_id, PORTAL_PASSWORD)[0], 403)

    def test_ip_throttle_blocks_a_flood_of_failures(self):
        with mock.patch.object(pp, "THROTTLE_MAX_DENIED", 3):
            for _ in range(3):
                self.login("PT-AAAA-AAAA", "Wrong-pass-123")
            self.assertEqual(self.login("PT-AAAA-AAAA", "Wrong-pass-123")[0], 429)

    def test_session_expires_on_the_server(self):
        _id, token = self.signed_in("a")
        self.assertEqual(self.p("GET", "/me", token)[0], 200)
        with database.engine.begin() as conn:
            conn.execute(text("UPDATE patient_sessions SET expires_at = now() - interval '1 minute' WHERE token_hash = :h"), {"h": pp.hash_token(token)})
        self.assertEqual(self.p("GET", "/me", token)[0], 401)

    def test_logout_revokes_the_session(self):
        _id, token = self.signed_in("a")
        self.assertEqual(self.p("POST", "/auth/logout", token)[0], 200)
        self.assertEqual(self.p("GET", "/me", token)[0], 401)

    def test_patient_cookie_is_not_a_staff_session_and_staff_cookie_is_not_a_patient_session(self):
        _id, token = self.signed_in("a")
        for path in ("/api/admin/users", "/api/patients", "/api/platform/auth/me", "/api/org/auth/me"):
            status, *_ = call("GET", path, headers={"Cookie": f"{pp.PATIENT_COOKIE_NAME}={token}", "X-Hospital-Code": self.hosp["a"]["code"]})
            self.assertEqual(status, 401, path)
        self.assertEqual(call("GET", "/api/patient-portal/me", token=self.staff_login("a", "root"))[0], 401)

    def test_foreign_origin_is_refused(self):
        self.assertEqual(self.p("POST", "/auth/login", body={"login_id": "x", "password": "y"}, headers={"Origin": "https://evil.example"})[0], 403)

    # ----------------------------------------------------------- activation --
    def test_qr_activation_creates_account_and_links_the_hospital_record(self):
        token, resp = self.issue("a", "P-a-1")
        self.assertEqual(resp[0], 200, resp[2])
        self.assertTrue(resp[2]["qr_data_uri"].startswith("data:image/svg+xml"))
        info = self.p("POST", "/activation/inspect", body={"token": token})
        self.assertEqual((info[0], info[2]["hospital_name"]), (200, "Portal Hospital A"))
        self.assertNotIn("patient", str(info[2]).lower().replace("patient portal", ""))
        status, _h, data, _c = self.p("POST", "/activation/complete", body={"token": token, "password": PORTAL_PASSWORD, "confirm_password": PORTAL_PASSWORD, "accept_terms": True})
        self.assertEqual(status, 200, data)
        self.assertEqual(data["patient_login_id"], "P-A-1")
        with database.engine.connect() as conn:
            row = conn.execute(text("SELECT hospital_patient_id, membership_status FROM patient_hospital_memberships m JOIN patient_accounts a ON a.id = m.patient_account_id WHERE a.patient_login_id = :l"), {"l": data["patient_login_id"]}).first()
        self.assertEqual(tuple(row), ("P-a-1", "active"))

    def test_qr_holds_only_a_fragment_link_and_only_the_hash_is_stored(self):
        urls = []
        import segno
        real = segno.make
        with mock.patch("routers.patient_portal.segno.make", side_effect=lambda url, **k: urls.append(url) or real(url, **k)):
            token, resp = self.issue("a", "P-a-1")
        self.assertEqual(resp[0], 200)
        self.assertEqual(len(urls), 1)
        self.assertRegex(urls[0], r"/patient/activate#t=[A-Za-z0-9_-]{40,}$")
        for secret in ("P-a-1", "Fever", "Paracetamol", "RX1", "password"):
            self.assertNotIn(secret, urls[0])
        with database.engine.connect() as conn:
            stored = [r[0] for r in conn.execute(text("SELECT token_hash FROM patient_activation_tokens WHERE hospital_id = :h"), {"h": self.hosp["a"]["id"]})]
        self.assertIn(pp.hash_token(token), stored)
        self.assertNotIn(token, stored)

    def test_expired_token_is_rejected(self):
        token, _ = self.issue("a", "P-a-1")
        with database.engine.begin() as conn:
            conn.execute(text("UPDATE patient_activation_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = :h"), {"h": pp.hash_token(token)})
        self.assertEqual(self.p("POST", "/activation/inspect", body={"token": token})[0], 400)
        self.assertEqual(self.p("POST", "/activation/complete", body={"token": token, "password": PORTAL_PASSWORD, "confirm_password": PORTAL_PASSWORD, "accept_terms": True})[0], 400)

    def test_token_is_single_use(self):
        token, _ = self.issue("a", "P-a-1")
        body = {"token": token, "password": PORTAL_PASSWORD, "confirm_password": PORTAL_PASSWORD, "accept_terms": True}
        self.assertEqual(self.p("POST", "/activation/complete", body=body)[0], 200)
        self.assertEqual(self.p("POST", "/activation/complete", body=body)[0], 400)

    def test_revoked_token_is_rejected_and_a_new_one_replaces_the_old(self):
        token, resp = self.issue("a", "P-a-1")
        staff = self.token_for("a", "root")
        self.assertEqual(self.staff(staff, "DELETE", f"/api/patients/P-a-1/portal/activation/{resp[2]['token_id']}")[0], 200)
        self.assertEqual(self.p("POST", "/activation/inspect", body={"token": token})[0], 400)
        first, _ = self.issue("a", "P-a-1")
        second, _ = self.issue("a", "P-a-1")  # issuing again revokes the previous live token
        self.assertEqual(self.p("POST", "/activation/inspect", body={"token": first})[0], 400)
        self.assertEqual(self.p("POST", "/activation/inspect", body={"token": second})[0], 200)

    def test_activation_requires_terms_matching_and_strong_passwords_and_never_echoes_them(self):
        token, _ = self.issue("a", "P-a-1")
        weak = self.p("POST", "/activation/complete", body={"token": token, "password": "short", "confirm_password": "short", "accept_terms": True})
        self.assertEqual(weak[0], 400)
        self.assertNotIn("short", str(weak[2]).replace("Password must", ""))
        self.assertEqual(self.p("POST", "/activation/complete", body={"token": token, "password": PORTAL_PASSWORD, "confirm_password": "different-1234", "accept_terms": True})[0], 400)
        self.assertEqual(self.p("POST", "/activation/complete", body={"token": token, "password": PORTAL_PASSWORD, "confirm_password": PORTAL_PASSWORD, "accept_terms": False})[0], 400)
        # none of those attempts burned the token
        self.assertEqual(self.p("POST", "/activation/inspect", body={"token": token})[0], 200)

    def test_duplicate_account_and_duplicate_active_membership_are_prevented(self):
        self.activate("a", "P-a-2")
        token_staff = self.token_for("a", "root")
        status, _h, data, _c = self.staff(token_staff, "POST", "/api/patients/P-a-2/portal/activation")
        self.assertEqual(status, 409, data)

    def test_staff_without_write_permission_or_session_cannot_activate(self):
        view = self.staff_login("a", "view")
        self.assertEqual(self.staff(view, "POST", "/api/patients/P-a-1/portal/activation")[0], 403)
        self.assertEqual(call("POST", "/api/patients/P-a-1/portal/activation", headers={"X-Hospital-Code": self.hosp["a"]["code"]})[0], 401)
        reg = self.staff_login("a", "reg")
        self.assertEqual(self.staff(reg, "POST", "/api/patients/P-a-1/portal/activation")[0], 200)

    def test_staff_cannot_activate_a_patient_of_another_hospital(self):
        reg_a = self.staff_login("a", "reg")
        self.assertEqual(self.staff(reg_a, "POST", "/api/patients/P-b-1/portal/activation")[0], 404)

    def test_patient_already_registered_elsewhere_adds_hospital_only_by_authenticating(self):
        login_id = self.activate("a")
        token, _ = self.issue("b", "P-b-1")
        wrong = self.p("POST", "/activation/link", body={"token": token, "login_id": login_id, "password": "Wrong-pass-123", "accept_terms": True})
        self.assertEqual(wrong[0], 401)
        self.assertEqual(self.p("POST", "/activation/inspect", body={"token": token})[0], 200, "a failed link does not burn the token")
        ok = self.p("POST", "/activation/link", body={"token": token, "login_id": login_id, "password": PORTAL_PASSWORD, "accept_terms": True})
        self.assertEqual(ok[0], 200, ok[2])
        _s, data, _t = self.login(login_id)
        self.assertEqual(sorted(h["hospital_name"] for h in data["hospitals"]), ["Portal Hospital A", "Portal Hospital B"])

    def test_new_account_at_a_second_hospital_is_not_merged_automatically(self):
        a = self.activate("a")
        b = self.activate("b")  # same person, but chose "new account" -> a separate account, no automatic merge
        self.assertNotEqual(a, b)
        _s, data, _t = self.login(a)
        self.assertEqual([h["hospital_name"] for h in data["hospitals"]], ["Portal Hospital A"])

    # ---------------------------------------------------------- prescriptions --
    def test_patient_sees_only_their_own_prescriptions_read_only(self):
        _id, token = self.signed_in("a", "P-a-1")
        numbers = self.rx_numbers(token)
        self.assertEqual(numbers, {f"A-RX1-{self.tag}", f"A-RX2-{self.tag}"})
        _s, data = self.rx_list(token)
        by_no = {r["prescription_no"]: r for r in data["prescriptions"]}
        self.assertTrue(by_no[f"A-RX1-{self.tag}"]["is_current"])
        self.assertFalse(by_no[f"A-RX2-{self.tag}"]["is_current"], "cancelled prescriptions are kept but marked not current")
        rx_id = by_no[f"A-RX1-{self.tag}"]["id"]
        status, _h, detail, _c = self.p("GET", f"/prescriptions/{rx_id}", token)
        self.assertEqual(status, 200)
        rx = detail["prescription"]
        self.assertEqual((rx["doctor_name"], rx["diagnosis"]), ("Dr Who", "Fever"))
        self.assertEqual(rx["medicines"][0], {"name": "Paracetamol", "dosage": "500 mg", "frequency": "1-0-1", "duration": "5 days", "instructions": None})
        for method in ("POST", "PUT", "PATCH", "DELETE"):
            self.assertIn(self.p(method, f"/prescriptions/{rx_id}", token, body={})[0], (404, 405), method)

    def test_patient_cannot_open_another_patients_prescription_by_id(self):
        _id, token = self.signed_in("a", "P-a-1")
        with database.db_session(hospital_id=self.hosp["a"]["id"]) as hdb:
            other = hdb.execute(text("SELECT id FROM prescriptions WHERE patient_id = 'P-a-2'")).scalar()
        self.assertEqual(self.p("GET", f"/prescriptions/{other}", token)[0], 404)
        self.assertEqual(self.p("GET", f"/prescriptions/{other}/pdf", token)[0], 404)
        self.assertEqual(self.p("GET", "/prescriptions/999999", token)[0], 404)

    def test_patient_cannot_reach_another_hospitals_records_without_membership(self):
        _id, token = self.signed_in("a", "P-a-1")
        self.assertEqual(self.p("POST", "/switch-hospital", token, body={"hospital_id": self.hosp["b"]["id"]})[0], 403)
        self.assertEqual(self.p("POST", "/switch-hospital", token, body={"hospital_id": 0})[0], 403)
        numbers = self.rx_numbers(token)
        self.assertTrue(all(n.startswith("A-") for n in numbers), numbers)
        # a hospital id smuggled into the query string changes nothing
        _s, _h, data, _c = self.p("GET", f"/prescriptions?hospital_id={self.hosp['b']['id']}&patient_id=P-b-1", token)
        self.assertTrue(all(r["prescription_no"].startswith("A-") for r in data["prescriptions"]))

    def test_pdf_download_is_a_pdf_for_own_prescription_and_requires_login(self):
        _id, token = self.signed_in("a", "P-a-1")
        _s, data = self.rx_list(token)
        rx_id = next(r["id"] for r in data["prescriptions"] if r["is_current"])
        status, headers, _body, _c = self.p("GET", f"/prescriptions/{rx_id}/pdf", token)
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-type"], "application/pdf")
        self.assertEqual(self.p("GET", f"/prescriptions/{rx_id}/pdf")[0], 401)

    def test_prescription_pdf_bytes(self):
        _id, token = self.signed_in("a", "P-a-1")
        _s, data = self.rx_list(token)
        rx_id = data["prescriptions"][0]["id"]
        active = {"hospital_id": self.hosp["a"]["id"], "hospital_patient_id": "P-a-1"}
        rx = pp.get_prescription(active["hospital_id"], active["hospital_patient_id"], rx_id)
        with database.SessionLocal() as cdb:
            pdf = pp.prescription_pdf(active["hospital_id"], pp.hospital_details(cdb, active["hospital_id"]), rx)
        self.assertTrue(pdf.startswith(b"%PDF"))

    # --------------------------------------------------- multiple hospitals --
    def test_one_login_two_hospitals_each_switch_shows_only_that_hospital(self):
        login_id = self.activate("a")
        token_b, _ = self.issue("b", "P-b-1")
        self.assertEqual(self.p("POST", "/activation/link", body={"token": token_b, "login_id": login_id, "password": PORTAL_PASSWORD, "accept_terms": True})[0], 200)
        _s, data, token = self.login(login_id)
        a_id, b_id = self.hosp["a"]["id"], self.hosp["b"]["id"]
        self.assertEqual(self.rx_numbers(token), {f"A-RX1-{self.tag}", f"A-RX2-{self.tag}"})
        self.assertEqual(self.p("POST", "/switch-hospital", token, body={"hospital_id": b_id})[0], 200)
        self.assertEqual(self.rx_numbers(token), {f"B-RX1-{self.tag}", f"B-RX2-{self.tag}"})
        self.assertEqual(self.p("POST", "/switch-hospital", token, body={"hospital_id": a_id})[0], 200)
        self.assertEqual(self.rx_numbers(token), {f"A-RX1-{self.tag}", f"A-RX2-{self.tag}"})
        self.assertEqual(self.p("POST", "/switch-hospital", token, body={"hospital_id": self.hosp["c"]["id"]})[0], 403)

    def test_hospital_databases_stay_separate_and_central_db_holds_no_clinical_data(self):
        for key, other in (("a", "b"), ("b", "a")):
            with database.db_session(hospital_id=self.hosp[key]["id"]) as hdb:
                numbers = {r[0] for r in hdb.execute(text("SELECT prescription_no FROM prescriptions"))}
            self.assertTrue(all(n.startswith(key.upper() + "-") for n in numbers), numbers)
        with database.engine.connect() as conn:
            cols = {r[0] for r in conn.execute(text("""
                SELECT column_name FROM information_schema.columns
                WHERE table_name IN ('patient_accounts','patient_hospital_memberships','patient_activation_tokens','patient_sessions','patient_audit_logs')"""))}
        self.assertFalse(cols & {"diagnosis", "medicine_name", "advice", "dosage", "doctor_name", "prescription_no"})

    # ----------------------------------------------------------- revocation --
    def test_revocation_is_immediate_super_admin_only_and_never_reactivates_itself(self):
        login_id, token = self.signed_in("a", "P-a-1")
        self.assertEqual(self.rx_list(token)[0], 200)
        reg = self.staff_login("a", "reg")
        self.assertEqual(self.staff(reg, "POST", "/api/patients/P-a-1/portal/revoke")[0], 403, "ordinary staff cannot revoke")
        root = self.token_for("a", "root")
        self.assertEqual(self.staff(root, "POST", "/api/patients/P-a-1/portal/revoke")[0], 200)
        self.assertEqual(self.rx_list(token)[0], 403, "the SAME session loses access at once")
        _s, data, new_token = self.login(login_id)
        self.assertEqual(data["hospitals"], [])
        self.assertEqual(self.rx_list(new_token)[0], 403, "logging in again does not restore it")
        self.assertEqual(self.p("POST", "/activation/inspect", body={"token": "x"})[0], 400)
        # ordinary staff cannot re-activate a revoked link; a super admin can, deliberately
        self.assertEqual(self.staff(reg, "POST", "/api/patients/P-a-1/portal/activation")[0], 403)
        relink, resp = self.issue("a", "P-a-1", who="root")
        self.assertEqual(resp[0], 200, resp[2])
        self.assertEqual(self.rx_list(new_token)[0], 403, "issuing a code alone restores nothing")
        ok = self.p("POST", "/activation/link", body={"token": relink, "login_id": login_id, "password": PORTAL_PASSWORD, "accept_terms": True})
        self.assertEqual(ok[0], 200, ok[2])
        self.assertEqual(self.rx_list(new_token)[0], 200)

    # --------------------------------------------------------------- recovery --
    def test_password_reset_via_staff_qr_invalidates_sessions_and_old_password(self):
        login_id, token = self.signed_in("a", "P-a-1")
        reg = self.staff_login("a", "reg")
        no_confirm = self.staff(reg, "POST", "/api/patients/P-a-1/portal/password-reset", {"identity_verified": False})
        self.assertEqual(no_confirm[0], 400)
        reset, resp = self.issue("a", "P-a-1", who="reg", path="password-reset", body={"identity_verified": True})
        self.assertEqual(resp[0], 200, resp[2])
        self.assertEqual(self.p("POST", "/reset/inspect", body={"token": reset})[0], 200)
        done = self.p("POST", "/reset/complete", body={"token": reset, "password": NEW_PASSWORD, "confirm_password": NEW_PASSWORD})
        self.assertEqual(done[0], 200, done[2])
        self.assertEqual(self.p("GET", "/me", token)[0], 401, "existing sessions are closed")
        self.assertEqual(self.login(login_id, PORTAL_PASSWORD)[0], 401)
        self.assertEqual(self.login(login_id, NEW_PASSWORD)[0], 200)
        self.assertEqual(self.p("POST", "/reset/complete", body={"token": reset, "password": NEW_PASSWORD, "confirm_password": NEW_PASSWORD})[0], 400, "single use")

    def test_reset_token_cannot_activate_and_activation_token_cannot_reset(self):
        self.activate("a", "P-a-2")
        activation, _ = self.issue("a", "P-a-1")
        self.assertEqual(self.p("POST", "/reset/complete", body={"token": activation, "password": NEW_PASSWORD, "confirm_password": NEW_PASSWORD})[0], 400)
        reset, _ = self.issue("a", "P-a-2", path="password-reset", body={"identity_verified": True})
        self.assertEqual(self.p("POST", "/activation/complete", body={"token": reset, "password": NEW_PASSWORD, "confirm_password": NEW_PASSWORD, "accept_terms": True})[0], 400)

    def test_reset_for_a_patient_without_portal_access_is_refused(self):
        reg = self.staff_login("a", "reg")
        self.assertEqual(self.staff(reg, "POST", "/api/patients/P-a-1/portal/password-reset", {"identity_verified": True})[0], 409)

    def test_change_password_requires_current_password_and_keeps_only_this_session(self):
        login_id, token = self.signed_in("a", "P-a-1")
        _s, _d, other = self.login(login_id)
        self.assertEqual(self.p("POST", "/auth/change-password", token, body={"current_password": "nope-1234567", "new_password": NEW_PASSWORD, "confirm_password": NEW_PASSWORD})[0], 400)
        self.assertEqual(self.p("POST", "/auth/change-password", token, body={"current_password": PORTAL_PASSWORD, "new_password": NEW_PASSWORD, "confirm_password": NEW_PASSWORD})[0], 200)
        self.assertEqual(self.p("GET", "/me", token)[0], 200)
        self.assertEqual(self.p("GET", "/me", other)[0], 401)

    # ------------------------------------------------------------------ audit --
    def test_audit_trail_records_events_without_secrets(self):
        token, _ = self.issue("a", "P-a-1")
        self.p("POST", "/activation/complete", body={"token": token, "password": PORTAL_PASSWORD, "confirm_password": PORTAL_PASSWORD, "accept_terms": True})
        with database.engine.connect() as conn:
            rows = conn.execute(text("SELECT action, coalesce(details, '') FROM patient_audit_logs WHERE hospital_id = :h"), {"h": self.hosp["a"]["id"]}).fetchall()
        actions = {r[0] for r in rows}
        self.assertTrue({"activation.token_issued", "activation.completed"} <= actions)
        blob = " ".join(r[1] for r in rows)
        self.assertNotIn(token, blob)
        self.assertNotIn(PORTAL_PASSWORD, blob)


if __name__ == "__main__":
    unittest.main()
