"""Hospital data isolation in PostgreSQL: tagging, row-level security, per-hospital unique keys.

Skipped unless TEST_DATABASE_URL is set (database name must contain "test"). RLS cases are skipped
when the test role is a superuser / has BYPASSRLS, because Postgres never applies RLS to those.

    TEST_DATABASE_URL=postgresql://user:pass@host:5432/hospai_test \
        python -m unittest discover -s tests -p "test_tenant_isolation_pg.py" -v
"""
import os
import sys
import unittest
import uuid

sys.path.insert(0, os.path.dirname(__file__))
from test_session_timeout_pg import SKIP_REASON  # noqa: E402

if not SKIP_REASON:
    from sqlalchemy import text
    from sqlalchemy.exc import DBAPIError

    import database
    import schema_setup
    import security
    import tenant_isolation

TABLE = "diag_settings"  # (hospital_id, key) primary key, no other required columns


@unittest.skipIf(SKIP_REASON, SKIP_REASON or "")
class TenantIsolationPgTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        schema_setup.ensure_schema()
        cls.tag = uuid.uuid4().hex[:8]
        with database.db_session(bypass_rls=True) as db:
            cls.a, _ = security.create_hospital(db, f"iso-a-{cls.tag}", "Iso A")
            cls.b, _ = security.create_hospital(db, f"iso-b-{cls.tag}", "Iso B")
            cls.bypasses = bool(db.execute(text("SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user")).scalar())
        tenant_isolation._apply_policy(database.admin_engine, TABLE, True)

    @classmethod
    def tearDownClass(cls):
        tenant_isolation._apply_policy(database.admin_engine, TABLE, tenant_isolation.rls_mode() == "on")
        with database.db_session(bypass_rls=True) as db:
            db.execute(text(f"DELETE FROM {TABLE} WHERE key LIKE :k"), {"k": f"iso-{cls.tag}%"})
            db.execute(text("DELETE FROM hospitals WHERE id IN (:a, :b)"), {"a": cls.a, "b": cls.b})
            db.commit()

    def put(self, hospital, key, value="x", **session_opts):
        with database.db_session(hospital_id=hospital, **session_opts) as db:
            db.execute(text(f"INSERT INTO {TABLE} (key, value) VALUES (:k, :v)"), {"k": key, "v": value})
            db.commit()

    def keys(self, hospital=None, **session_opts):
        with database.db_session(hospital_id=hospital, **session_opts) as db:
            return {r[0] for r in db.execute(text(f"SELECT key FROM {TABLE} WHERE key LIKE :k"), {"k": f"iso-{self.tag}%"}).fetchall()}

    def test_every_business_table_has_hospital_id_and_no_global_numbers_remain(self):
        report = tenant_isolation.status(database.engine)
        self.assertEqual(report["tables_without_hospital_id"], [])
        self.assertEqual(report["global_unique_keys"], [])

    def test_insert_without_hospital_is_stamped_with_the_requests_hospital(self):
        self.put(self.a, f"iso-{self.tag}-stamp")
        with database.db_session(bypass_rls=True) as db:
            stamped = db.execute(text(f"SELECT hospital_id FROM {TABLE} WHERE key = :k"), {"k": f"iso-{self.tag}-stamp"}).scalar()
        self.assertEqual(stamped, self.a)

    def test_same_key_can_exist_in_two_hospitals_but_not_twice_in_one(self):
        key = f"iso-{self.tag}-shared"
        self.put(self.a, key)
        self.put(self.b, key)  # per-hospital key: allowed
        with self.assertRaises(DBAPIError):
            self.put(self.a, key)

    def test_rls_hides_other_hospitals_rows_and_fails_closed(self):
        if self.bypasses:
            self.skipTest("test role is a superuser/BYPASSRLS: Postgres does not apply RLS to it")
        self.put(self.a, f"iso-{self.tag}-a-only")
        self.put(self.b, f"iso-{self.tag}-b-only")
        self.assertEqual(self.keys(self.a) & {f"iso-{self.tag}-a-only", f"iso-{self.tag}-b-only"}, {f"iso-{self.tag}-a-only"})
        self.assertEqual(self.keys(self.b) & {f"iso-{self.tag}-a-only", f"iso-{self.tag}-b-only"}, {f"iso-{self.tag}-b-only"})
        self.assertEqual(self.keys(None), set(), "no hospital bound: nothing is visible")
        self.assertGreaterEqual(len(self.keys(None, bypass_rls=True)), 2, "trusted jobs may see everything")

    def test_rls_rejects_writes_into_another_hospital_and_cross_hospital_updates(self):
        if self.bypasses:
            self.skipTest("test role is a superuser/BYPASSRLS")
        self.put(self.b, f"iso-{self.tag}-victim", "original")
        with database.db_session(hospital_id=self.a) as db:
            with self.assertRaises(DBAPIError):
                db.execute(text(f"INSERT INTO {TABLE} (hospital_id, key, value) VALUES (:h, :k, 'forged')"),
                           {"h": self.b, "k": f"iso-{self.tag}-forged"})
            db.rollback()
            changed = db.execute(text(f"UPDATE {TABLE} SET value = 'hacked' WHERE key = :k"), {"k": f"iso-{self.tag}-victim"}).rowcount
            db.commit()
            deleted = db.execute(text(f"DELETE FROM {TABLE} WHERE key = :k"), {"k": f"iso-{self.tag}-victim"}).rowcount
            db.commit()
        self.assertEqual((changed, deleted), (0, 0))
        with database.db_session(hospital_id=self.b) as db:
            self.assertEqual(db.execute(text(f"SELECT value FROM {TABLE} WHERE key = :k"), {"k": f"iso-{self.tag}-victim"}).scalar(), "original")

    def test_binding_survives_commits_within_one_session(self):
        if self.bypasses:
            self.skipTest("test role is a superuser/BYPASSRLS")
        with database.db_session(hospital_id=self.a) as db:
            for n in range(3):  # legacy code commits repeatedly; each new transaction must stay bound
                db.execute(text(f"INSERT INTO {TABLE} (key, value) VALUES (:k, 'x')"), {"k": f"iso-{self.tag}-c{n}"})
                db.commit()
        with database.db_session(hospital_id=self.b) as db:
            self.assertEqual(db.execute(text(f"SELECT COUNT(*) FROM {TABLE} WHERE key LIKE :k"), {"k": f"iso-{self.tag}-c%"}).scalar(), 0)

    def test_each_hospital_gets_its_own_lab_catalogue_copy(self):
        import seed_lab_catalogue
        seed_lab_catalogue.ensure_seeded(database.engine, self.a)
        seed_lab_catalogue.ensure_seeded(database.engine, self.b)
        with database.db_session(bypass_rls=True) as db:
            count = lambda h: db.execute(text("SELECT COUNT(*) FROM diag_services WHERE hospital_id = :h"), {"h": h}).scalar()
            self.assertGreater(count(self.a), 100)
            self.assertEqual(count(self.a), count(self.b))
            db.execute(text("DELETE FROM diag_service_parameters WHERE hospital_id IN (:a, :b)"), {"a": self.a, "b": self.b})
            db.execute(text("DELETE FROM diag_service_pricing_history WHERE hospital_id IN (:a, :b)"), {"a": self.a, "b": self.b})
            db.execute(text("DELETE FROM diag_services WHERE hospital_id IN (:a, :b)"), {"a": self.a, "b": self.b})
            db.commit()


if __name__ == "__main__":
    unittest.main()
