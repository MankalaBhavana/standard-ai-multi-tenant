"""Two hospitals, two physically separate databases: prove nothing crosses.

Hospital A = city-general, hospital B = metro-care. Each gets its own database and its own database login,
different users, patients, doctors, appointments, invoices, payments, pharmacy stock, documents and shared
files, all created through the real application. The tests then try every way across: reading, changing and
deleting the other hospital's records by id, spoofing headers / query / body, reusing a token elsewhere, the
other hospital's database login, public share links, concurrency, a backend "restart", an inactive hospital
and background-style jobs. A single leak fails the run.

Needs TEST_DATABASE_URL, MIGRATION_DATABASE_URL (owner, able to CREATE DATABASE/ROLE) and HOSPITAL_DB_PREFIX
(test-only, e.g. ttest_) on a database whose name contains "test".
"""
import asyncio
import io
import json
import os
import sys
import threading
import unittest
import uuid
from http.cookies import SimpleCookie

sys.path.insert(0, os.path.dirname(__file__))
from test_session_timeout_pg import SKIP_REASON, call, PASSWORD  # noqa: E402

if not SKIP_REASON and not (os.environ.get("HOSPITAL_DB_PREFIX") or "").startswith("t"):
    SKIP_REASON = "set HOSPITAL_DB_PREFIX to a test-only prefix (e.g. ttest_)"

if not SKIP_REASON:
    from sqlalchemy import create_engine, text
    from sqlalchemy.engine import make_url

    import database
    import platform_service as ps
    import schema_setup
    import security
    import tenancy
    import tenant_provision
    import tenant_secrets
    from main import app

CITY, METRO = "city-general", "metro-care"
PLATFORM_PASSWORD = "Platform-pass-123"


def acall(method, path, token=None, headers=None, raw=None, content_type=None):
    """Like call() but with a raw body (multipart uploads)."""
    h = [(b"host", b"testserver")] + [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()]
    if token:
        h.append((b"cookie", f"{security.SESSION_COOKIE_NAME}={token}".encode()))
    if content_type:
        h.append((b"content-type", content_type.encode()))
    path_only, _, query = path.partition("?")
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "scheme": "http", "path": path_only,
             "raw_path": path_only.encode(), "query_string": query.encode(), "headers": h, "client": ("127.0.0.1", 50000),
             "server": ("testserver", 80), "root_path": ""}
    messages, sent = [], {"done": False}

    async def receive():
        if not sent["done"]:
            sent["done"] = True
            return {"type": "http.request", "body": raw or b"", "more_body": False}
        await asyncio.sleep(3600)

    async def send(message):
        messages.append(message)

    asyncio.run(app(scope, receive, send))
    start = next(m for m in messages if m["type"] == "http.response.start")
    data = b"".join(m.get("body", b"") for m in messages if m["type"] == "http.response.body")
    return start["status"], data


def multipart(fields, file_field, filename, content, mime="application/pdf"):
    boundary = "----tenant" + uuid.uuid4().hex
    body = b""
    for k, v in fields.items():
        body += f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
    body += (f'--{boundary}\r\nContent-Disposition: form-data; name="{file_field}"; filename="{filename}"\r\n'
             f'Content-Type: {mime}\r\n\r\n').encode() + content + f"\r\n--{boundary}--\r\n".encode()
    return body, f"multipart/form-data; boundary={boundary}"


def cookie_value(cookies, name):
    c = SimpleCookie()
    c.load(cookies[0])
    return c[name].value


@unittest.skipIf(SKIP_REASON, SKIP_REASON or "")
class TwoHospitalIsolation(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        schema_setup.ensure_schema()
        cls.tag = uuid.uuid4().hex[:8]
        cls.control = database.SessionLocal()
        cls.platform_admin = ps.create_admin(cls.control, f"iso_{cls.tag}", PLATFORM_PASSWORD, is_root=True)
        _s, _h, _d, cookies = call("POST", "/api/platform/auth/login", body={"username": f"iso_{cls.tag}", "password": PLATFORM_PASSWORD})
        cls.platform_token = cookie_value(cookies, ps.PLATFORM_COOKIE_NAME)
        cls._remove_hospitals()  # leftovers of an earlier failed run
        for code, user in ((CITY, "cg_admin"), (METRO, "mc_admin")):
            status, _h, data, _c = cls.platform("POST", "/api/platform/hospitals", {
                "hospital_code": code, "name": code.replace("-", " ").title(), "admin": {"username": user, "password": PASSWORD}})
            assert status == 200, data
        cls.token = {}
        for code, user in ((CITY, "cg_admin"), (METRO, "mc_admin")):
            status, _h, data, cookies = call("POST", "/api/auth/login", headers={"X-Hospital-Code": code}, body={"username": user, "password": PASSWORD})
            assert status == 200, data
            cls.token[code] = cookie_value(cookies, security.SESSION_COOKIE_NAME)
        cls.row = {c: tenancy.lookup_by_code(c) for c in (CITY, METRO)}
        cls.ids = {}
        cls._seed_data()

    @classmethod
    def tearDownClass(cls):
        cls._remove_hospitals()
        with database.engine.begin() as conn:
            conn.execute(text("DELETE FROM platform_audit_log WHERE admin_username LIKE :t"), {"t": f"%{cls.tag}%"})
            conn.execute(text("DELETE FROM platform_admins WHERE username LIKE :t"), {"t": f"%{cls.tag}"})
        cls.control.close()

    @classmethod
    def platform(cls, method, path, body=None):
        return call(method, path, headers={"Cookie": f"{ps.PLATFORM_COOKIE_NAME}={cls.platform_token}"}, body=body)

    @classmethod
    def _remove_hospitals(cls):
        for code in (CITY, METRO):
            row = tenancy.lookup_by_code(code) if True else None
            tenancy.invalidate()
            row = tenancy.lookup_by_code(code)
            if row:
                tenant_provision.drop_database(row["db_name"] or tenancy.hospital_db_name(code), row.get("db_user"))
                with database.engine.begin() as conn:
                    conn.execute(text("DELETE FROM hospitals WHERE id = :i"), {"i": row["id"]})
            elif tenant_provision.database_exists(tenancy.hospital_db_name(code)):
                tenant_provision.drop_database(tenancy.hospital_db_name(code))
        tenancy.invalidate()

    # ------------------------------------------------------------- data --

    @classmethod
    def api(cls, code, method, path, body=None, headers=None):
        return call(method, path, token=cls.token[code], body=body, headers=headers)

    @classmethod
    def _patient(cls, code, first, phone):
        status, _h, data, _c = cls.api(code, "POST", "/api/patients", {"name": first, "last_name": "Test", "phone": phone, "age": "40", "gender": "Female"})
        assert status == 200, data
        return data["patient_id"]

    @classmethod
    def _seed_data(cls):
        # A gets 1 of everything; B gets 3, so B's later ids do not exist in A (a leak could not hide behind equal ids).
        cls.patients = {CITY: [cls._patient(CITY, "CityPatient1", "9000000001")],
                        METRO: [cls._patient(METRO, f"MetroPatient{i}", f"900000010{i}") for i in (1, 2, 3)]}
        cls.invoices = {CITY: [], METRO: []}
        cls.payments = {CITY: [], METRO: []}
        for code, n in ((CITY, 1), (METRO, 3)):
            for i in range(n):
                s, _h, d, _c = cls.api(code, "POST", "/api/billing/invoices", {"module": "OP", "total_amount": 100 * (i + 1), "patient_id": cls.patients[code][i],
                                                                              "invoice_no": f"{code[:2].upper()}-INV-{i + 1}"})
                assert s == 200, d
                cls.invoices[code].append(d["invoice_id"])
                s, _h, d, _c = cls.api(code, "POST", f"/api/billing/invoices/{d['invoice_id']}/payments", {"amount": 50, "payment_mode": "cash"})
                assert s == 200, d
                cls.payments[code].append(d["payment_id"])
        cls.medicines = {}
        for code, name in ((CITY, "CityMed"), (METRO, "MetroMed")):
            s, _h, d, _c = cls.api(code, "POST", "/api/pharmacy/medicines", {"name": name})
            assert s == 200, d
            s, _h, d, _c = cls.api(code, "POST", "/api/pharmacy/stock", {"medicine_name": name, "batch_no": f"B-{code[:2]}", "quantity": 25 if code == CITY else 75,
                                                                       "expiry_date": "2030-01-01", "purchase_price": 1, "selling_price": 2, "stock_source": "CASH"})
            assert s == 200, d
            cls.medicines[code] = name
        for code, doctor in ((CITY, "Dr City"), (METRO, "Dr Metro")):
            s, _h, d, _c = cls.api(code, "POST", "/api/employees", {"username": f"doc_{code[:2]}", "password": PASSWORD, "full_name": doctor,
                                                                   "job_role": "Doctor", "user_type": "normal", "module_access": ["dashboard", "patients"]})
            assert s == 200, d
            with tenancy.admin_engine_for(cls.row[code]["db_name"]).begin() as conn:  # appointments need a fee master; insert directly
                hid = cls.row[code]["id"]
                conn.execute(text("""INSERT INTO appointments (patient_name, visit_type, appointment_date, token_no, status, patient_id, doctor_name, hospital_id)
                                     VALUES (:n, 'OP', CURRENT_DATE, 1, 'scheduled', :p, :d, :h)"""),
                             {"n": f"{code} appointment", "p": cls.patients[code][0], "d": doctor, "h": hid})
        # a document and a shared file in each hospital
        cls.documents, cls.shares = {}, {}
        for code in (CITY, METRO):
            body, ctype = multipart({"doc_type": "report"}, "file", f"{code}.pdf", f"%PDF secret of {code}".encode())
            s, data = acall("POST", f"/api/patients/{cls.patients[code][0]}/documents", token=cls.token[code], raw=body, content_type=ctype)
            assert s == 200, data
            cls.documents[code] = json.loads(data)
            body, ctype = multipart({}, "file", f"export-{code}.pdf", f"%PDF shared export of {code}".encode())
            s, data = acall("POST", "/api/share/upload", token=cls.token[code], raw=body, content_type=ctype)
            assert s == 200, data
            cls.shares[code] = json.loads(data)

    def names(self, code, path, key):
        s, _h, d, _c = self.api(code, "GET", path)
        self.assertEqual(s, 200, d)
        return d[key]

    # ------------------------------------------------ 1-4: separate databases --

    def test_each_hospital_has_its_own_database_and_login(self):
        a, b = self.row[CITY], self.row[METRO]
        self.assertNotEqual(a["db_name"], b["db_name"])
        self.assertNotEqual(a["db_user"], b["db_user"])
        for row in (a, b):
            self.assertTrue(tenant_provision.database_exists(row["db_name"]))
            self.assertTrue(row["db_secret"] and "$" not in row["db_secret"] and PASSWORD not in row["db_secret"], "password is stored encrypted")
        names = lambda code: {r[0] for r in tenancy.admin_engine_for(self.row[code]["db_name"]).connect().execute(text("SELECT name FROM patients"))}
        self.assertEqual(names(CITY), {"CityPatient1"})
        self.assertEqual(names(METRO), {"MetroPatient1", "MetroPatient2", "MetroPatient3"})

    def test_hospital_databases_are_closed_to_public(self):
        with database.engine.connect() as conn:
            for row in self.row.values():
                open_to_public = conn.execute(text(
                    "SELECT count(*) FROM pg_database d, aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a "
                    "WHERE d.datname = :n AND a.grantee = 0 AND a.privilege_type = 'CONNECT'"), {"n": row["db_name"]}).scalar()
                self.assertEqual(open_to_public, 0, row["db_name"])

    def test_the_shared_application_login_cannot_open_any_hospital_database(self):
        with database.engine.connect() as conn:
            privileged = [row["db_user"] for row in self.row.values() if conn.execute(
                text("SELECT pg_has_role(current_user, :r, 'USAGE')"), {"r": row["db_user"]}).scalar()]
        if privileged:
            self.skipTest("this login is a superuser or the owner of the hospital logins; run with a separate runtime login")
        shared = make_url(database.DATABASE_URL)
        for row in self.row.values():
            with self.assertRaises(Exception) as caught:
                create_engine(shared.set(database=row["db_name"]).render_as_string(hide_password=False), connect_args={"connect_timeout": 5}).connect()
            self.assertIn("permission denied", str(caught.exception).lower())

    def test_one_hospitals_database_login_cannot_open_the_other_database(self):
        a = self.row[CITY]
        password = tenant_secrets.decrypt(a["db_secret"])
        engine = create_engine(make_url(database.DATABASE_URL).set(database=self.row[METRO]["db_name"], username=a["db_user"], password=password)
                               .render_as_string(hide_password=False), connect_args={"connect_timeout": 5})
        with self.assertRaises(Exception) as caught:
            engine.connect()
        self.assertIn("permission denied", str(caught.exception).lower(), "the login is refused at the database, not by application code")
        # ...while the same login does work on its own database
        own = create_engine(make_url(database.DATABASE_URL).set(database=a["db_name"], username=a["db_user"], password=password).render_as_string(hide_password=False))
        with own.connect() as conn:
            self.assertEqual(conn.execute(text("SELECT current_database()")).scalar(), a["db_name"])

    # ------------------------------------------------ 5-8: no cross access --

    def test_hospital_cannot_read_the_others_patients_or_records(self):
        self.assertEqual({p["name"] for p in self.names(CITY, "/api/patients", "patients")}, {"CityPatient1"})
        self.assertEqual({p["name"] for p in self.names(METRO, "/api/patients", "patients")}, {"MetroPatient1", "MetroPatient2", "MetroPatient3"})
        b3 = self.patients[METRO][2]
        self.assertEqual(self.api(CITY, "GET", f"/api/patients/{b3}")[0], 404)
        self.assertEqual(self.api(CITY, "GET", f"/api/patients/{b3}/documents")[0], 404)
        inv = {i["invoice_no"] for i in self.names(CITY, "/api/billing/invoices", "invoices")}
        self.assertTrue(all(n.startswith("CI-") for n in inv), inv)
        self.assertEqual({m["medicine_name"] if "medicine_name" in m else m.get("name") for m in self.names(CITY, "/api/pharmacy/stock", "batches")}, {"CityMed"})
        self.assertEqual({m["medicine_name"] if "medicine_name" in m else m.get("name") for m in self.names(METRO, "/api/pharmacy/stock", "batches")}, {"MetroMed"})
        users = {u["username"] for u in self.names(CITY, "/api/admin/users", "users")}
        self.assertEqual(users, {"cg_admin", "doc_ci"})
        self.assertNotIn("mc_admin", users)

    def test_hospital_cannot_modify_or_delete_the_others_records(self):
        b3, b_inv = self.patients[METRO][2], self.invoices[METRO][2]
        self.assertEqual(self.api(CITY, "PUT", f"/api/patients/{b3}", {"name": "Hacked", "phone": "9111111111"})[0], 404)
        self.assertEqual(self.api(CITY, "DELETE", f"/api/patients/{b3}")[0], 404)
        self.assertEqual(self.api(CITY, "PUT", f"/api/billing/invoices/{b_inv}", {"total_amount": 1})[0], 404)
        self.assertEqual(self.api(CITY, "DELETE", f"/api/billing/invoices/{b_inv}")[0], 404)
        self.assertEqual(self.api(CITY, "POST", f"/api/billing/invoices/{b_inv}/payments", {"amount": 5, "payment_mode": "cash"})[0], 404)
        with tenancy.admin_engine_for(self.row[METRO]["db_name"]).connect() as conn:  # B is untouched
            self.assertEqual(conn.execute(text("SELECT name FROM patients WHERE patient_id = :p"), {"p": b3}).scalar(), "MetroPatient3")
            self.assertEqual(conn.execute(text("SELECT total_amount FROM invoices WHERE id = :i"), {"i": b_inv}).scalar(), 300)
            self.assertEqual(conn.execute(text("SELECT COUNT(*) FROM invoice_payments WHERE invoice_id = :i"), {"i": b_inv}).scalar(), 1)

    def test_dashboards_and_reports_show_only_their_own_hospital(self):
        s, _h, a, _c = self.api(CITY, "GET", "/api/dashboard/stats")
        s2, _h, b, _c = self.api(METRO, "GET", "/api/dashboard/stats")
        self.assertEqual((s, s2), (200, 200))
        self.assertNotEqual(json.dumps(a, sort_keys=True), json.dumps(b, sort_keys=True))
        self.assertEqual((a["total"], b["total"]), (1, 3))
        ra = self.api(CITY, "GET", "/api/billing/revenue-summary")[2]
        rb = self.api(METRO, "GET", "/api/billing/revenue-summary")[2]
        self.assertNotEqual(json.dumps(ra, sort_keys=True), json.dumps(rb, sort_keys=True))

    def test_pharmacy_stock_and_payments_are_isolated_in_each_database(self):
        for code, qty in ((CITY, 25), (METRO, 75)):
            with tenancy.admin_engine_for(self.row[code]["db_name"]).connect() as conn:
                self.assertEqual(conn.execute(text("SELECT SUM(quantity) FROM pharmacy_inventory")).scalar(), qty)
                self.assertEqual(conn.execute(text("SELECT COUNT(*) FROM invoice_payments")).scalar(), len(self.payments[code]))
                other = METRO if code == CITY else CITY
                self.assertEqual(conn.execute(text("SELECT COUNT(*) FROM pharmacy_inventory WHERE medicine_name = :m"), {"m": self.medicines[other]}).scalar(), 0)

    # ------------------------------------------------ 14: files and documents --

    def test_documents_and_files_are_isolated(self):
        doc_a, doc_b = self.documents[CITY], self.documents[METRO]
        ns_a, ns_b = f"h{self.row[CITY]['id']}", f"h{self.row[METRO]['id']}"
        self.assertIn(ns_a, doc_a["file_path"].replace("\\", "/").split("/"))
        self.assertIn(ns_b, doc_b["file_path"].replace("\\", "/").split("/"))
        self.assertNotEqual(os.path.dirname(doc_a["file_path"]), os.path.dirname(doc_b["file_path"]))
        # each reads its own file; B's document id is not a document of A
        s, data = acall("GET", f"/api/documents/{doc_a['document_id']}/file", token=self.token[CITY])
        self.assertEqual((s, b"secret of city-general" in data), (200, True))
        s, data = acall("GET", f"/api/documents/{doc_a['document_id']}/file", token=self.token[METRO])
        self.assertTrue(s == 404 or b"city-general" not in data)  # same id may exist in B, but never A's content
        # a path planted into a row of the other hospital's database is refused by the namespace check
        import storage
        self.assertIsNone(storage.ObjectStorage().read(doc_a["file_path"], self.row[METRO]["id"]))
        self.assertEqual(storage.ObjectStorage().read(doc_a["file_path"], self.row[CITY]["id"]), b"%PDF secret of city-general")
        storage.ObjectStorage().delete(doc_a["file_path"], self.row[METRO]["id"])
        self.assertTrue(os.path.isfile(doc_a["file_path"]), "another hospital's file is never deleted")

    def test_public_share_links_resolve_only_to_their_own_hospital(self):
        a, b = self.shares[CITY]["share_token"], self.shares[METRO]["share_token"]
        self.assertTrue(a.startswith(f"h{self.row[CITY]['id']}.") and b.startswith(f"h{self.row[METRO]['id']}."))
        s, data = acall("GET", f"/api/share/view/{a}")  # no session, no header: the token routes it
        self.assertEqual((s, b"shared export of city-general" in data), (200, True))
        s, data = acall("GET", f"/api/share/view/{b}")
        self.assertEqual((s, b"shared export of metro-care" in data), (200, True))
        forged = f"h{self.row[METRO]['id']}." + a.split(".", 1)[1]  # A's secret presented as B's
        self.assertEqual(acall("GET", f"/api/share/view/{forged}")[0], 404)
        self.assertEqual(acall("GET", "/api/share/view/not-a-token")[0], 400)

    # ------------------------------------------------ 16, 18: spoofing --

    def test_spoofed_headers_ids_and_payloads_cannot_cross(self):
        own = {p["name"] for p in self.names(CITY, "/api/patients", "patients")}
        for headers in ({"X-Hospital-Code": METRO}, {"X-Hospital-Code": METRO.upper()}, {"X-Hospital-Id": str(self.row[METRO]["id"])},
                        {"X-Database": self.row[METRO]["db_name"]}):
            s, _h, d, _c = self.api(CITY, "GET", f"/api/patients?hospital_id={self.row[METRO]['id']}&hospital_code={METRO}&db={self.row[METRO]['db_name']}", headers=headers)
            self.assertEqual(s, 200)
            self.assertEqual({p["name"] for p in d["patients"]}, own, headers)
        s, _h, d, _c = self.api(CITY, "POST", "/api/patients", {"name": "Planted", "last_name": "X", "phone": "9222222222", "hospital_id": self.row[METRO]["id"],
                                                               "hospital_code": METRO, "db_name": self.row[METRO]["db_name"]})
        self.assertEqual(s, 200, d)
        with tenancy.admin_engine_for(self.row[METRO]["db_name"]).connect() as conn:
            self.assertEqual(conn.execute(text("SELECT COUNT(*) FROM patients WHERE name = 'Planted'")).scalar(), 0)
        with tenancy.admin_engine_for(self.row[CITY]["db_name"]).begin() as conn:
            self.assertEqual(conn.execute(text("SELECT COUNT(*) FROM patients WHERE name = 'Planted'")).scalar(), 1)
            conn.execute(text("DELETE FROM patients WHERE name = 'Planted'"))  # keep the data set stable for the other tests

    def test_a_token_is_only_valid_in_its_own_hospital(self):
        token = self.token[CITY]
        secret = token.split(".", 1)[1]
        self.assertIsNone(call("GET", "/api/auth/session", token=f"h{self.row[METRO]['id']}.{secret}")[2]["user"])
        self.assertIsNone(call("GET", "/api/auth/session", token=secret)[2]["user"], "prefix-less tokens are never sessions")
        self.assertEqual(call("GET", "/api/admin/users", token="h999999.abc")[0], 401)

    def test_user_of_one_hospital_cannot_log_in_to_another_and_no_hospital_means_no_data(self):
        self.assertEqual(call("POST", "/api/auth/login", headers={"X-Hospital-Code": METRO}, body={"username": "cg_admin", "password": PASSWORD})[0], 401)
        self.assertEqual(call("POST", "/api/auth/login", headers={"X-Hospital-Code": "nowhere"}, body={"username": "a", "password": "b" * 9})[0], 404)
        self.assertEqual(call("POST", "/api/auth/login", body={"username": "cg_admin", "password": PASSWORD})[0], 400, "no default hospital")
        self.assertEqual(call("GET", "/api/patients")[0], 401)

    # ------------------------------------------------ 15: background-style jobs --

    def test_jobs_that_visit_every_hospital_use_each_hospitals_own_database(self):
        def count(db, row):
            return (row["code"], db.execute(text("SELECT current_database()")).scalar(), db.execute(text("SELECT COUNT(*) FROM patients")).scalar())
        results = tenancy.for_each_hospital(count)
        self.assertEqual(results[CITY], (CITY, self.row[CITY]["db_name"], 1))
        self.assertEqual(results[METRO], (METRO, self.row[METRO]["db_name"], 3))

    # ------------------------------------------------ 10: concurrency --

    def test_concurrent_requests_from_both_hospitals_never_mix(self):
        problems, lock = [], threading.Lock()
        expect = {CITY: {"CityPatient1"}, METRO: {"MetroPatient1", "MetroPatient2", "MetroPatient3"}}

        def worker(code, rounds):
            for _ in range(rounds):
                s, _h, d, _c = call("GET", "/api/patients", token=self.token[code])
                got = {p["name"] for p in d.get("patients", [])} if s == 200 else {f"status {s}"}
                if got != expect[code]:
                    with lock:
                        problems.append((code, got))
                engine = tenancy.engine_for_row(tenancy.lookup_by_code(code))
                with engine.connect() as conn:
                    if conn.execute(text("SELECT current_database()")).scalar() != self.row[code]["db_name"]:
                        with lock:
                            problems.append((code, "wrong database"))
        threads = [threading.Thread(target=worker, args=(code, 8)) for code in (CITY, METRO) * 4]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(problems, [])

    # ------------------------------------------------ 20: restart --

    def test_mapping_survives_a_backend_restart(self):
        for row in self.row.values():
            tenancy.dispose(row["db_name"])
        tenancy.invalidate()
        self.assertEqual({p["name"] for p in self.names(CITY, "/api/patients", "patients")}, {"CityPatient1"})
        self.assertEqual(len(self.names(METRO, "/api/patients", "patients")), 3)

    # ------------------------------------------------ 17, 19: status and failures --

    def test_inactive_hospital_cannot_reach_its_database_through_the_app(self):
        s, *_ = self.platform("POST", f"/api/platform/hospitals/{METRO}/disable", {"reason": "test"})
        self.assertEqual(s, 200)
        try:
            self.assertEqual(call("GET", "/api/patients", token=self.token[METRO])[0], 401, "existing sessions end")
            self.assertEqual(call("POST", "/api/auth/login", headers={"X-Hospital-Code": METRO}, body={"username": "mc_admin", "password": PASSWORD})[0], 403)
            self.assertEqual(len(self.names(CITY, "/api/patients", "patients")), 1, "the other hospital is unaffected")
        finally:
            self.platform("POST", f"/api/platform/hospitals/{METRO}/enable")
            s, _h, d, cookies = call("POST", "/api/auth/login", headers={"X-Hospital-Code": METRO}, body={"username": "mc_admin", "password": PASSWORD})
            type(self).token[METRO] = cookie_value(cookies, security.SESSION_COOKIE_NAME)

    def test_repeating_creation_never_builds_a_second_database(self):
        before = tenant_provision.database_exists(self.row[CITY]["db_name"])
        s, _h, d, _c = self.platform("POST", "/api/platform/hospitals", {"hospital_code": CITY, "name": "Changed"})
        self.assertEqual((s, d["created"], before), (200, False, True))
        with database.engine.connect() as conn:
            self.assertEqual(conn.execute(text("SELECT COUNT(*) FROM hospitals WHERE code = :c"), {"c": CITY}).scalar(), 1)

    def test_secrets_are_never_returned_by_the_platform_api(self):
        s, _h, data, _c = self.platform("GET", "/api/platform/hospitals")
        text_out = json.dumps(data)
        for row in self.row.values():
            self.assertNotIn(row["db_user"], text_out)
            self.assertNotIn(row["db_secret"], text_out)
            self.assertNotIn(tenant_secrets.decrypt(row["db_secret"]), text_out)
        entry = next(h for h in data["hospitals"] if h["code"] == CITY)
        for key in ("database", "database_healthy", "database_size_bytes", "provision_status", "schema_version", "migration_status", "last_backup_at", "created_at"):
            self.assertIn(key, entry)
        self.assertTrue(entry["database_healthy"])

    # ------------------------------------------------ 11: backup and restore --

    def test_backup_restores_into_a_new_database_without_touching_the_other_hospital(self):
        s, _h, data, _c = self.platform("POST", f"/api/platform/hospitals/{CITY}/backup")
        self.assertEqual(s, 200, data)
        backup_file = data["file"]
        raw = open(os.path.join(tenant_backup_dir(), CITY, backup_file), "rb").read()
        self.assertNotIn(b"CityPatient1", raw, "backups are encrypted at rest")
        with tenancy.admin_engine_for(self.row[METRO]["db_name"]).connect() as conn:
            metro_before = conn.execute(text("SELECT COUNT(*) FROM patients")).scalar()
        s, _h, restored, _c = self.platform("POST", f"/api/platform/hospitals/{CITY}/restore", {"file": backup_file})
        self.assertEqual(s, 200, restored)
        try:
            self.assertNotEqual(restored["restored_db"], self.row[CITY]["db_name"], "the live database is not overwritten")
            with tenancy.admin_engine_for(restored["restored_db"]).connect() as conn:
                self.assertIn("CityPatient1", {r[0] for r in conn.execute(text("SELECT name FROM patients"))})
            with tenancy.admin_engine_for(self.row[METRO]["db_name"]).connect() as conn:
                self.assertEqual(conn.execute(text("SELECT COUNT(*) FROM patients")).scalar(), metro_before)
            # one hospital's backup cannot be restored as another hospital
            self.assertEqual(self.platform("POST", f"/api/platform/hospitals/{METRO}/restore", {"file": backup_file})[0], 409)
        finally:
            tenant_provision.drop_database(restored["restored_db"])


def tenant_backup_dir():
    import tenant_backup
    return tenant_backup.BACKUP_DIR


if __name__ == "__main__":
    unittest.main()
