"""Routing, naming, secrets and file-namespace rules that need no database.

Run from backend/:  python -m unittest discover -s tests -p "test_tenancy_unit.py" -v
"""
import os
import sys
import unittest
from unittest import mock

os.environ.setdefault("DATABASE_URL", "postgresql://unit:unit@127.0.0.1:1/unit_tests")
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from fastapi import HTTPException  # noqa: E402
from starlette.requests import Request  # noqa: E402

import storage  # noqa: E402
import tenancy  # noqa: E402
import tenant_secrets  # noqa: E402


def request(path="/api/patients", headers=None, cookies=None):
    raw = [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()]
    if cookies:
        raw.append((b"cookie", "; ".join(f"{k}={v}" for k, v in cookies.items()).encode()))
    return Request({"type": "http", "method": "GET", "path": path, "headers": raw, "query_string": b"", "client": ("127.0.0.1", 1)})


class Naming(unittest.TestCase):
    def test_database_and_login_names_are_safe_and_unambiguous(self):
        with mock.patch.dict(os.environ, {"HOSPITAL_DB_PREFIX": "hosp_"}):
            self.assertEqual(tenancy.hospital_db_name("City-General"), "hosp_city_general")
            self.assertEqual(tenancy.hospital_db_role("city-general"), "hosp_city_general_app")
            evil = tenancy.hospital_db_name('x"; DROP DATABASE hospai; --')
            self.assertRegex(evil, r"^[a-z0-9_]+$")
        self.assertLessEqual(len(tenancy.hospital_db_name("a" * 64)), 63)
        self.assertLessEqual(len(tenancy.hospital_db_role("a" * 64)), 63)

    def test_two_codes_never_share_a_database(self):
        codes = ["city-general", "citygeneral", "city-general-2", "metro-care"]
        self.assertEqual(len({tenancy.hospital_db_name(c) for c in codes}), len(codes))


class Routing(unittest.TestCase):
    def test_no_hospital_at_all_never_falls_back_to_a_default(self):
        self.assertIs(tenancy.engine_for_request(request()), tenancy.NO_TENANT_ENGINE)
        with self.assertRaises(HTTPException) as caught:
            tenancy.NO_TENANT_ENGINE.connect()
        self.assertEqual(caught.exception.status_code, 400)

    def test_malformed_and_unknown_codes_are_404(self):
        for bad in ("../etc", "A B", "x" * 80, "ab"):
            with self.assertRaises(HTTPException) as caught:
                tenancy.engine_for_request(request(headers={"X-Hospital-Code": bad}))
            self.assertEqual(caught.exception.status_code, 404, bad)
        with mock.patch.object(tenancy, "lookup_by_code", return_value=None):
            with self.assertRaises(HTTPException) as caught:
                tenancy.engine_for_request(request(headers={"X-Hospital-Code": "nowhere"}))
            self.assertEqual(caught.exception.status_code, 404)

    def test_token_decides_the_database_over_any_header(self):
        rows = {7: {"id": 7, "code": "a-hosp", "db_name": "db_a", "db_user": None, "db_secret": None, "provision_status": "ready"}}
        with mock.patch.object(tenancy, "lookup_by_id", side_effect=lambda i: rows.get(i)), \
             mock.patch.object(tenancy, "lookup_by_code", return_value={"id": 9, "code": "b-hosp", "db_name": "db_b", "db_user": None, "db_secret": None, "provision_status": "ready"}), \
             mock.patch.object(tenancy, "app_engine", side_effect=lambda name, *a: f"engine:{name}"):
            chosen = tenancy.engine_for_request(request(headers={"X-Hospital-Code": "b-hosp"}, cookies={"hospai_session": "h7.secret"}))
        self.assertEqual(chosen, "engine:db_a")

    def test_token_for_a_hospital_that_does_not_exist_is_unauthenticated(self):
        with mock.patch.object(tenancy, "lookup_by_id", return_value=None):
            with self.assertRaises(HTTPException) as caught:
                tenancy.engine_for_request(request(cookies={"hospai_session": "h42.secret"}))
        self.assertEqual(caught.exception.status_code, 401)

    def test_public_share_links_route_by_the_hospital_in_the_token(self):
        row = {"id": 5, "code": "c", "db_name": "db_c", "db_user": None, "db_secret": None, "provision_status": "ready"}
        with mock.patch.object(tenancy, "lookup_by_id", side_effect=lambda i: row if i == 5 else None), \
             mock.patch.object(tenancy, "app_engine", side_effect=lambda name, *a: f"engine:{name}"):
            self.assertEqual(tenancy.engine_for_request(request(path="/api/share/view/h5.abcdef")), "engine:db_c")

    def test_a_hospital_that_is_not_ready_is_unavailable(self):
        row = {"id": 1, "code": "x", "db_name": "db_x", "db_user": None, "db_secret": None, "provision_status": "provisioning"}
        with self.assertRaises(HTTPException) as caught:
            tenancy.engine_for_row(row)
        self.assertEqual(caught.exception.status_code, 503)

    def test_engine_cache_is_bounded(self):
        with mock.patch.object(tenancy, "MAX_ENGINES", 3), mock.patch.object(tenancy, "_new_engine", side_effect=lambda *a, **k: mock.MagicMock()):
            tenancy._app_engines.clear()
            for n in range(6):
                tenancy.app_engine(f"db_{n}")
            self.assertEqual(len(tenancy._app_engines), 3)
            tenancy._app_engines.clear()


class Secrets(unittest.TestCase):
    def test_round_trip_and_tamper_detection(self):
        token = tenant_secrets.encrypt("s3cret-password")
        self.assertNotIn("s3cret", token)
        self.assertEqual(tenant_secrets.decrypt(token), "s3cret-password")
        with self.assertRaises(RuntimeError):
            tenant_secrets.decrypt(token[:-4] + "AAAA")
        data = tenant_secrets.encrypt_bytes(b"patient data")
        self.assertNotIn(b"patient", data)
        self.assertEqual(tenant_secrets.decrypt_bytes(data), b"patient data")


class FileNamespaces(unittest.TestCase):
    def test_paths_belong_to_one_hospital(self):
        self.assertEqual(storage.namespace(12), "h12")
        self.assertTrue(storage._owned_by("uploads/h12/documents/a.pdf", 12))
        self.assertFalse(storage._owned_by("uploads/h12/documents/a.pdf", 13))
        self.assertFalse(storage._owned_by("s3://bucket/prefix/h12/x/a.pdf", 7))
        self.assertFalse(storage._owned_by("C:\\app\\uploads\\h12\\x\\a.pdf", 7))
        self.assertTrue(storage._owned_by("uploads/documents/legacy.pdf", 7), "files from before namespaces stay reachable via their own row")

    def test_store_requires_a_hospital_and_sanitizes_the_document_type(self):
        s = storage.ObjectStorage()
        with self.assertRaises(ValueError):
            s.store(None, "report", "a.pdf", b"x")
        key = s._compose_key(5, "../../etc", "../a.pdf")
        self.assertTrue(key.startswith("h5/"))
        self.assertNotIn("..", key)

    def test_read_and_delete_refuse_another_hospitals_file(self):
        import tempfile
        with tempfile.TemporaryDirectory() as folder:
            os.makedirs(os.path.join(folder, "h5", "documents"))
            path = os.path.join(folder, "h5", "documents", "a.txt")
            open(path, "w").write("secret")
            s = storage.ObjectStorage()
            self.assertIsNone(s.read(path, 6))
            s.delete(path, 6)
            self.assertTrue(os.path.exists(path))
            self.assertEqual(s.read(path, 5), b"secret")


if __name__ == "__main__":
    unittest.main()
