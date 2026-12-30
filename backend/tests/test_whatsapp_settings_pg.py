"""WhatsApp settings in the platform console. Meta is never called: the one function that would is replaced.

Skipped unless TEST_DATABASE_URL is set to a database whose name contains "test".
"""
import json
import os
import sys
import unittest
import uuid
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
from test_session_timeout_pg import SKIP_REASON, call  # noqa: E402

if not SKIP_REASON:
    from http.cookies import SimpleCookie

    from sqlalchemy import text

    import database
    import platform_service as ps
    import schema_setup
    import security
    import whatsapp

PASSWORD = "Platform-pass-123"
TOKEN = "EAAG-test-token-0123456789abcdef"


@unittest.skipIf(SKIP_REASON, SKIP_REASON or "")
class WhatsAppSettingsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        schema_setup.ensure_schema()
        cls.tag = uuid.uuid4().hex[:8]
        cls.code = f"wa-{cls.tag}"
        with database.db_session() as db:
            security.create_hospital(db, cls.code, "WhatsApp Test Hospital")
            ps.create_admin(db, f"wa_{cls.tag}", PASSWORD)
            db.commit()
        status, _, data, cookies = call("POST", "/api/platform/auth/login", body={"username": f"wa_{cls.tag}", "password": PASSWORD})
        assert status == 200, data
        cookie = SimpleCookie()
        cookie.load(cookies[0])
        cls.session = f"{ps.PLATFORM_COOKIE_NAME}={cookie[ps.PLATFORM_COOKIE_NAME].value}"

    def setUp(self):
        self.api("DELETE", "")

    def api(self, method, suffix, body=None, expect=200, signed_in=True):
        headers = {"Cookie": self.session} if signed_in else {}
        status, _, data, _ = call(method, f"/api/platform/hospitals/{self.code}/whatsapp{suffix}", headers=headers, body=body)
        self.assertEqual(status, expect, f"{method} {suffix} {body} -> {status} {data}")
        return data

    def settings(self, **extra):
        return {"number": "+91 98765-43210", "phone_number_id": "123456789012345",
                "business_account_id": "998877665544332", "access_token": TOKEN, "enabled": True, **extra}

    def test_only_a_platform_admin_can_read_or_change_them(self):
        self.api("GET", "", expect=401, signed_in=False)
        self.api("PUT", "", self.settings(), expect=401, signed_in=False)
        self.api("POST", "/check", expect=401, signed_in=False)

    def test_token_is_stored_encrypted_and_never_returned(self):
        saved = self.api("PUT", "", self.settings())
        self.assertEqual(saved["whatsapp"], {"number": "+919876543210", "phone_number_id": "123456789012345",
                                             "business_account_id": "998877665544332", "token_saved": True, "enabled": True})
        with database.engine.connect() as conn:
            stored = conn.execute(text("SELECT whatsapp_token FROM hospitals WHERE code = :c"), {"c": self.code}).scalar()
            audit = " ".join(str(r[0]) for r in conn.execute(text(
                "SELECT details FROM platform_audit_log WHERE hospital_code = :c"), {"c": self.code}))
        self.assertNotIn(TOKEN, stored)
        self.assertNotIn(TOKEN, audit)
        status, _, listing, _ = call("GET", "/api/platform/hospitals", headers={"Cookie": self.session})
        self.assertEqual(status, 200)
        for response in (saved, self.api("GET", ""), listing):
            self.assertNotIn(TOKEN, json.dumps(response))
            self.assertNotIn(stored, json.dumps(response))

    def test_saving_without_a_token_keeps_the_saved_one(self):
        self.api("PUT", "", self.settings())
        kept = self.api("PUT", "", self.settings(access_token="", number="+91 90000 00000"))
        self.assertEqual((kept["whatsapp"]["token_saved"], kept["whatsapp"]["number"]), (True, "+919000000000"))

    def test_invalid_or_incomplete_settings_are_refused(self):
        self.api("PUT", "", self.settings(number="+971 501234567"))  # UAE numbers are 9 digits
        self.api("DELETE", "")
        for bad in ({"number": "9876543210"}, {"number": "+91abc"}, {"number": "+91 98765 4321"}, {"number": "+971 5012345678"}, {"phone_number_id": "12/../me"},
                    {"access_token": "short"}, {"access_token": ""}, {"business_account_id": ""}):
            self.api("PUT", "", self.settings(**bad), expect=400)
        self.assertFalse(self.api("GET", "")["whatsapp"]["token_saved"])

    def test_check_and_test_message_use_the_saved_credentials(self):
        self.api("POST", "/check", expect=400)  # nothing saved yet
        self.api("PUT", "", self.settings())
        with mock.patch.object(whatsapp, "_graph", return_value={"display_phone_number": "+91 98765 43210", "verified_name": "City"}) as graph:
            self.assertTrue(self.api("POST", "/check")["number_matches"])
            self.assertEqual(graph.call_args.args[0], "GET")
            self.assertEqual(graph.call_args.args[2], TOKEN)
        with mock.patch.object(whatsapp, "_graph", return_value={"messages": [{"id": "wamid.1"}]}) as graph:
            sent = self.api("POST", "/test", {"to": "+91 91234 56789", "template": "hello_world", "language": "en_US"})
            self.assertEqual(sent["message_id"], "wamid.1")
            self.assertEqual(graph.call_args.args[3]["to"], "919123456789")
            self.api("POST", "/test", {"to": "12345", "template": "hello_world", "language": "en_US"}, expect=400)
            self.api("POST", "/test", {"to": "+91 91234 56789", "template": "Bad Name", "language": "en_US"}, expect=400)
            self.assertEqual(graph.call_count, 1)

    def test_a_refusal_from_whatsapp_is_reported(self):
        self.api("PUT", "", self.settings())
        with mock.patch.object(whatsapp, "_graph", side_effect=whatsapp.WhatsAppError("WhatsApp refused the request: bad token")):
            self.assertIn("bad token", json.dumps(self.api("POST", "/check", expect=502)))


if __name__ == "__main__":
    unittest.main()
