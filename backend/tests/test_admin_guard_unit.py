"""Hospital admin role rules (no database needed): who may create, promote, edit or disable whom.

Run from backend/:  python -m unittest tests.test_admin_guard_unit -v
"""
import os
import sys
import unittest
from unittest import mock

os.environ.setdefault("DATABASE_URL", "postgresql://unit:unit@127.0.0.1:1/unit_tests")
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from fastapi import HTTPException  # noqa: E402

import accounts  # noqa: E402
import admin_guard  # noqa: E402

SUPER = {"username": "boss", "user_type": "super_admin"}
ADMIN = {"username": "adm", "user_type": "admin"}
CLERK = {"username": "clerk", "user_type": "normal"}


def row(username, user_type="normal", status="active", access_role="receptionist", employee_id="E1"):
    return {"username": username, "user_type": user_type, "status": status, "access_role": access_role, "employee_id": employee_id}


class AdminGuardRules(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.object(admin_guard, "record")
        self.record = patcher.start()
        self.addCleanup(patcher.stop)

    def denied(self, actor, **kw):
        with self.assertRaises(HTTPException) as ctx:
            admin_guard.enforce(actor, 1, "test", **kw)
        self.assertEqual(ctx.exception.status_code, 403)
        self.assertEqual(self.record.call_args.kwargs["outcome"], "denied")

    def allowed(self, actor, **kw):
        admin_guard.enforce(actor, 1, "test", **kw)
        self.record.assert_not_called()

    def test_super_admin_may_do_everything(self):
        self.allowed(SUPER, target=row("x", "super_admin"), new_user_type="normal")
        self.allowed(SUPER, new_user_type="super_admin")
        self.allowed(SUPER, target=row("boss", "super_admin"), module_access_changed=True)

    def test_admin_cannot_create_or_promote_elevated_roles(self):
        self.denied(ADMIN, new_user_type="super_admin")
        self.denied(ADMIN, new_user_type="admin")
        self.denied(ADMIN, target=row("u"), new_user_type="super_admin")
        self.denied(ADMIN, target=row("u"), new_user_type="admin")

    def test_admin_cannot_set_access_role_owner(self):
        self.denied(ADMIN, target=row("u"), new_access_role="owner")

    def test_admin_cannot_promote_self(self):
        self.denied(ADMIN, target=row("adm", "admin"), new_user_type="super_admin")

    def test_admin_cannot_touch_super_admin_or_other_admins(self):
        self.denied(ADMIN, target=row("boss", "super_admin"), new_status="inactive")
        self.denied(ADMIN, target=row("boss", "super_admin"), module_access_changed=True)
        self.denied(ADMIN, target=row("other", "admin"), new_status="inactive")

    def test_admin_cannot_change_own_permissions_or_status(self):
        self.denied(ADMIN, target=row("adm", "admin"), module_access_changed=True)
        self.denied(ADMIN, target=row("adm", "admin"), new_status="inactive")

    def test_admin_manages_normal_staff(self):
        self.allowed(ADMIN, new_user_type="normal")
        self.allowed(ADMIN, target=row("nurse"), new_user_type="normal", module_access_changed=True, new_status="inactive")
        self.allowed(ADMIN, target=row("nurse"), new_access_role="receptionist")

    def test_normal_login_with_user_permission_is_not_an_admin(self):
        self.denied(CLERK, new_user_type="admin")
        self.denied(CLERK, target=row("boss", "super_admin"), new_status="inactive")
        self.denied(CLERK, target=row("clerk"), module_access_changed=True)

    def test_denials_are_audited_with_reason(self):
        self.denied(ADMIN, target=row("u", employee_id="E9"), new_user_type="super_admin")
        kwargs = self.record.call_args.kwargs
        self.assertEqual(kwargs["target"], "E9")
        self.assertIn("Super Admin", kwargs["details"]["reason"])


class AccountHelpers(unittest.TestCase):
    def test_email_validation(self):
        self.assertTrue(accounts.is_valid_email(" Dr.Rao@Example.com "))
        for bad in ("", "nobody", "a@b", "a b@c.com", None):
            self.assertFalse(accounts.is_valid_email(bad))
        self.assertEqual(accounts.normalize_email(" Dr.Rao@Example.com "), "dr.rao@example.com")


class PlatformServiceHelpers(unittest.TestCase):
    def test_password_policy(self):
        import platform_service
        self.assertIsNotNone(platform_service.validate_password("short"))
        self.assertIsNotNone(platform_service.validate_password(""))
        self.assertIsNone(platform_service.validate_password("long-enough-1"))

    def test_bootstrap_without_env_creates_nothing(self):
        import platform_service
        db = mock.MagicMock()
        db.query.return_value.first.return_value = None
        with mock.patch.dict(os.environ, {"PLATFORM_ADMIN_USERNAME": "", "PLATFORM_ADMIN_PASSWORD": "", "ONBOARDING_ADMIN_USERNAME": "", "ONBOARDING_ADMIN_PASSWORD": ""}):
            self.assertIsNone(platform_service.bootstrap_root(db))
        db.add.assert_not_called()

    def test_bootstrap_skipped_when_an_admin_exists(self):
        import platform_service
        db = mock.MagicMock()
        db.query.return_value.first.return_value = (1,)
        with mock.patch.dict(os.environ, {"PLATFORM_ADMIN_USERNAME": "root", "PLATFORM_ADMIN_PASSWORD": "long-enough-1"}):
            self.assertIsNone(platform_service.bootstrap_root(db))


if __name__ == "__main__":
    unittest.main()
