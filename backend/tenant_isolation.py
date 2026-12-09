"""Database-level tenant isolation.

Every business table carries `hospital_id`. Two mechanisms keep hospitals apart without rewriting the
~850 legacy SQL statements:

1. **Tagging.** `hospital_id` defaults to `current_hospital()`, the hospital the current request is
   bound to (set per transaction by `database.py` from the verified session, never from the client).
   An INSERT that does not name `hospital_id` is therefore stamped with the caller's hospital.
2. **Row-level security.** A policy `hospital_id = current_hospital()` on every tenant table hides other
   hospitals' rows and rejects writes into them, whatever the SQL forgot to filter. It is created for all
   tables at startup but only *switched on* with TENANT_RLS=on, so it can be verified on staging first.
   It is fail-closed: with no hospital bound, no tenant row is visible. Trusted jobs (startup seeding,
   migrations) set the explicit `app.bypass_rls` flag instead.

RLS never applies to a superuser or a role with BYPASSRLS. The application must connect as a normal
role; `status()` reports when it does not.

Unique keys that were global (invoice_no, order_no, patient_id, ...) become per-hospital so two
hospitals can both have INV-0001. Every step is idempotent and runs in its own transaction: a step that
cannot be applied is logged and skipped (the old, stricter constraint stays) rather than blocking startup.
"""
import logging
import os
from typing import Optional

from sqlalchemy import text

logger = logging.getLogger(__name__)

LOCK_ID = 7482915003
# Platform / identity tables: looked up before a hospital is known, or never hospital-owned.
TENANT_EXCLUDED = {
    "hospitals", "users", "sessions", "accounts", "login_selections", "admin_audit_log",
    "platform_admins", "platform_sessions", "platform_audit_log", "alembic_version",
    "organizations", "organization_hospitals", "organization_admins", "organization_admin_hospitals", "organization_sessions",
    "patient_accounts", "patient_hospital_memberships", "patient_activation_tokens", "patient_sessions", "patient_audit_logs",
    "patient_login_tickets", "patient_mobile_attempts",
}
# Tagged with hospital_id but read without a session by design (unguessable share token; branding is
# keyed by hospital and read for the login page).
RLS_EXCLUDED = {"shared_exports", "document_branding"}

# (table, unique key columns) that were globally unique and must be unique per hospital instead.
# shared_exports.share_token stays global: it is a random public link token.
PER_HOSPITAL_UNIQUE = [
    ("admission_consumption", ("bill_number",)),
    ("diag_equipment", ("asset_id",)),
    ("diag_orders", ("order_no",)),
    ("diag_packages", ("code",)),
    ("diag_reagent_lots", ("item_name", "lot_no")),
    ("diag_report_templates", ("code",)),
    ("diag_services", ("code",)),
    ("diag_specimens", ("specimen_no",)),
    ("diag_settings", ("key",)),
    ("goods_receipts", ("grn_no",)),
    ("goods_receipts", ("idempotency_key",)),
    ("hospital_beds", ("ward", "bed_no")),
    ("invoices", ("invoice_no",)),
    ("invoices", ("module", "source_reference")),
    ("lab_categories", ("category_type", "category_name")),
    ("ot_theatres", ("theatre_code",)),
    ("patient_workflows", ("patient_id",)),
    ("pharmacy_dispense_transactions", ("idempotency_key",)),
    ("pharmacy_returns", ("idempotency_key",)),
    ("pharmacy_sales", ("idempotency_key",)),
    ("prescriptions", ("prescription_no",)),
    ("purchase_requests", ("pr_no",)),
    ("ward_indents", ("indent_no",)),
    ("workflow_records", ("patient_id", "record_type", "record_hash")),
]

FUNCTIONS_SQL = """
CREATE OR REPLACE FUNCTION current_hospital() RETURNS integer LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.hospital_id', true), '')::integer $$;
CREATE OR REPLACE FUNCTION app_bypass_rls() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.bypass_rls', true), 'off') = 'on' $$;
"""


def rls_mode() -> str:
    return "on" if (os.getenv("TENANT_RLS") or "off").strip().lower() in ("on", "true", "1", "enforce") else "off"


def _q(identifier: str) -> str:
    return '"' + identifier.replace('"', '""') + '"'


def _short(name: str) -> str:
    return name[:62]


def tenant_tables(conn) -> list[str]:
    rows = conn.execute(text(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"
    )).fetchall()
    return [r[0] for r in rows if r[0] not in TENANT_EXCLUDED]


def _columns(conn, table: str) -> dict:
    rows = conn.execute(text(
        "SELECT column_name, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = :t"
    ), {"t": table}).fetchall()
    return {r[0]: r[1] for r in rows}


def _default_hospital_id(conn) -> int:
    from database import DEFAULT_HOSPITAL_CODE
    row = conn.execute(text("SELECT id FROM hospitals ORDER BY (code = :c) DESC, id LIMIT 1"), {"c": DEFAULT_HOSPITAL_CODE}).first()
    if row:
        return row[0]
    return conn.execute(text("INSERT INTO hospitals (code, name, status) VALUES (:c, 'Default Hospital', 'active') RETURNING id"),
                        {"c": DEFAULT_HOSPITAL_CODE}).scalar()


# ------------------------------------------------------------- columns --

def _ensure_column(engine, table: str, default_hospital: int) -> None:
    with engine.begin() as conn:
        columns = _columns(conn, table)
        existing_default = columns.get("hospital_id")
        if "hospital_id" not in columns:
            conn.execute(text(f"ALTER TABLE {_q(table)} ADD COLUMN hospital_id INTEGER"))
            # One-time backfill: a row follows its patient's hospital when it names a patient, else it
            # belongs to the default hospital (all pre-existing data came from a single-hospital install).
            if table != "patients" and "patient_id" in columns:
                try:
                    with conn.begin_nested():
                        conn.execute(text(
                            f"UPDATE {_q(table)} t SET hospital_id = p.hospital_id FROM patients p "
                            "WHERE t.hospital_id IS NULL AND t.patient_id::text = p.patient_id::text"))
                except Exception:
                    logger.warning("[tenant] could not derive hospital from patient for %s", table)
            conn.execute(text(f"UPDATE {_q(table)} SET hospital_id = :h WHERE hospital_id IS NULL"), {"h": default_hospital})
        if existing_default is None or "current_hospital" not in str(existing_default):
            constant = str(existing_default).split("::")[0].strip("() ") if existing_default else ""
            fallback = f", {int(constant)}" if constant.isdigit() else ""
            conn.execute(text(f"ALTER TABLE {_q(table)} ALTER COLUMN hospital_id SET DEFAULT coalesce(current_hospital(){fallback})"
                              if fallback else f"ALTER TABLE {_q(table)} ALTER COLUMN hospital_id SET DEFAULT current_hospital()"))
        conn.execute(text(f"CREATE INDEX IF NOT EXISTS {_q(_short('idx_' + table + '_hospital'))} ON {_q(table)} (hospital_id)"))


# ------------------------------------------------------ unique indexes --

_UNIQUE_SQL = """
SELECT i.indexrelid::regclass::text AS idx, c.conname AS con, i.indisprimary AS is_pk, pg_get_expr(i.indpred, i.indrelid) AS pred,
       array(SELECT a.attname FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(attnum, ord)
             JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum ORDER BY k.ord) AS cols
FROM pg_index i LEFT JOIN pg_constraint c ON c.conindid = i.indexrelid AND c.contype IN ('u', 'p')
WHERE i.indrelid = CAST(:t AS regclass) AND i.indisunique
"""


def _make_unique_per_hospital(engine, table: str, cols: tuple) -> Optional[str]:
    """Replace the global unique key on `cols` with one on (hospital_id, *cols). Returns a note or None.

    The per-hospital index is created and committed FIRST, so code that names it (ON CONFLICT
    (hospital_id, ...)) keeps working even if dropping the old global key must be skipped."""
    with engine.begin() as conn:
        if "hospital_id" not in _columns(conn, table):
            return f"{table}: no hospital_id"
        rows = [dict(r._mapping) for r in conn.execute(text(_UNIQUE_SQL), {"t": f'public."{table}"'}).fetchall()]
        old = [r for r in rows if list(r["cols"]) == list(cols)]
        if not old:
            return None
        name = _short("uq_" + table + "_h_" + "_".join(cols))
        for r in old:
            where = f" WHERE {r['pred']}" if r["pred"] else ""
            conn.execute(text(f"CREATE UNIQUE INDEX IF NOT EXISTS {_q(name)} ON {_q(table)} (hospital_id, {', '.join(_q(c) for c in cols)}){where}"))
    with engine.begin() as conn:
        for r in old:
            if r["is_pk"]:  # a key column that was the primary key: the primary key becomes (hospital_id, key)
                conn.execute(text(f"UPDATE {_q(table)} SET hospital_id = :h WHERE hospital_id IS NULL"), {"h": _default_hospital_id(conn)})
                conn.execute(text(f"ALTER TABLE {_q(table)} ALTER COLUMN hospital_id SET NOT NULL"))
                conn.execute(text(f"ALTER TABLE {_q(table)} DROP CONSTRAINT {_q(r['con'])}"))
                conn.execute(text(f"ALTER TABLE {_q(table)} ADD CONSTRAINT {_q(_short(table + '_pkey'))} PRIMARY KEY USING INDEX {_q(name)}"))
            elif r["con"]:
                conn.execute(text(f"ALTER TABLE {_q(table)} DROP CONSTRAINT {_q(r['con'])}"))
            else:
                conn.execute(text(f"DROP INDEX {r['idx']}"))
    return None


def _make_patients_per_hospital(engine) -> Optional[str]:
    """patients.patient_id is referenced by foreign keys; they move to (hospital_id, patient_id) together."""
    with engine.begin() as conn:
        cols = _columns(conn, "patients")
        if "hospital_id" not in cols:
            return "patients: no hospital_id"
        rows = [dict(r._mapping) for r in conn.execute(text(_UNIQUE_SQL), {"t": 'public."patients"'}).fetchall()]
        old = [r for r in rows if list(r["cols"]) == ["patient_id"]]
        if not old:
            return None
        conn.execute(text("UPDATE patients SET hospital_id = :h WHERE hospital_id IS NULL"), {"h": _default_hospital_id(conn)})
        fks = [dict(r._mapping) for r in conn.execute(text("""
            SELECT c.conrelid::regclass::text AS tbl, c.conname, a.attname AS col
            FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
            WHERE c.contype = 'f' AND c.confrelid = 'public.patients'::regclass AND array_length(c.conkey, 1) = 1
              AND (SELECT attname FROM pg_attribute WHERE attrelid = c.confrelid AND attnum = c.confkey[1]) = 'patient_id'
        """)).fetchall()]
        for fk in fks:
            if "hospital_id" not in _columns(conn, fk["tbl"].strip('"').split(".")[-1].strip('"')):
                return f"patients: referencing table {fk['tbl']} has no hospital_id"
        conn.execute(text(f"CREATE UNIQUE INDEX IF NOT EXISTS uq_patients_h_patient_id ON patients (hospital_id, patient_id)"))
        for fk in fks:
            conn.execute(text(f"ALTER TABLE {fk['tbl']} DROP CONSTRAINT {_q(fk['conname'])}"))
        for r in old:
            if r["con"]:
                conn.execute(text(f"ALTER TABLE patients DROP CONSTRAINT {_q(r['con'])}"))
            else:
                conn.execute(text(f"DROP INDEX {r['idx']}"))
        for fk in fks:
            conn.execute(text(f"ALTER TABLE {fk['tbl']} ADD CONSTRAINT {_q(fk['conname'])} FOREIGN KEY (hospital_id, {_q(fk['col'])}) "
                              f"REFERENCES patients (hospital_id, patient_id)"))
    return None


# ----------------------------------------------------------- policies --

def _apply_policy(engine, table: str, enforce: bool) -> None:
    with engine.begin() as conn:
        t = _q(table)
        if table in RLS_EXCLUDED:
            conn.execute(text(f"ALTER TABLE {t} NO FORCE ROW LEVEL SECURITY"))
            conn.execute(text(f"ALTER TABLE {t} DISABLE ROW LEVEL SECURITY"))
            conn.execute(text(f"DROP POLICY IF EXISTS tenant_isolation ON {t}"))
            return
        conn.execute(text(f"DROP POLICY IF EXISTS tenant_isolation ON {t}"))
        conn.execute(text(f"CREATE POLICY tenant_isolation ON {t} USING (hospital_id = current_hospital() OR app_bypass_rls()) "
                          f"WITH CHECK (hospital_id = current_hospital() OR app_bypass_rls())"))
        if enforce:
            conn.execute(text(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY"))
            conn.execute(text(f"ALTER TABLE {t} FORCE ROW LEVEL SECURITY"))
        else:
            conn.execute(text(f"ALTER TABLE {t} NO FORCE ROW LEVEL SECURITY"))
            conn.execute(text(f"ALTER TABLE {t} DISABLE ROW LEVEL SECURITY"))


def _role_bypasses_rls(conn) -> bool:
    return bool(conn.execute(text("SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user")).scalar())


# ----------------------------------------------------------------- run --

def apply(engine, enforce: Optional[bool] = None) -> dict:
    """Idempotent. Returns a summary; never raises for a single failed step.

    `enforce` overrides TENANT_RLS (a hospital's own database passes False)."""
    enforce = (rls_mode() == "on") if enforce is None else enforce
    summary = {"tables": 0, "skipped": [], "rls": "on" if enforce else "off"}
    with engine.connect() as lock_conn:
        lock_conn.execute(text("SELECT pg_advisory_lock(:k)"), {"k": LOCK_ID})
        try:
            with engine.begin() as conn:
                conn.execute(text(FUNCTIONS_SQL))
                default_hospital = _default_hospital_id(conn)
                tables = tenant_tables(conn)
            for table in tables:
                try:
                    _ensure_column(engine, table, default_hospital)
                    summary["tables"] += 1
                except Exception as exc:
                    logger.error("[tenant] %s: could not add/tag hospital_id: %s", table, exc)
                    summary["skipped"].append(f"{table}: {exc}")
            note = None
            try:
                note = _make_patients_per_hospital(engine)
            except Exception as exc:
                note = f"patients: {exc}"
            if note:
                logger.warning("[tenant] %s", note)
                summary["skipped"].append(note)
            for table, cols in PER_HOSPITAL_UNIQUE:
                try:
                    note = _make_unique_per_hospital(engine, table, cols)
                except Exception as exc:
                    note = f"{table}{cols}: {exc}"
                if note:
                    logger.warning("[tenant] unique key kept global: %s", note)
                    summary["skipped"].append(note)
            for table in tables:
                try:
                    _apply_policy(engine, table, enforce)
                except Exception as exc:
                    logger.error("[tenant] %s: policy failed: %s", table, exc)
                    summary["skipped"].append(f"{table} policy: {exc}")
            from database import engine as runtime_engine  # the role the APP runs as, not the owner running this setup
            with runtime_engine.connect() as conn:
                if enforce and _role_bypasses_rls(conn):
                    logger.error("[tenant] TENANT_RLS=on but the database role is a superuser or has BYPASSRLS: row-level "
                                 "security is NOT effective. Connect the application as a non-superuser role.")
                    summary["rls_effective"] = False
        finally:
            lock_conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": LOCK_ID})
            lock_conn.commit()
    logger.info("[tenant] isolation applied: %s", summary)
    return summary


def status(engine) -> dict:
    """Read-only report for the platform console."""
    with engine.connect() as conn:
        tables = tenant_tables(conn)
        col_rows = conn.execute(text(
            "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'"
        )).fetchall()
        cols_by_table: dict[str, set[str]] = {}
        for tname, cname in col_rows:
            cols_by_table.setdefault(tname, set()).add(cname)
        without = [t for t in tables if "hospital_id" not in cols_by_table.get(t, ())]
        rls = {r[0] for r in conn.execute(text(
            "SELECT relname FROM pg_class WHERE relkind = 'r' AND relrowsecurity AND relforcerowsecurity "
            "AND relnamespace = 'public'::regnamespace")).fetchall()}
        expected = [t for t in tables if t not in RLS_EXCLUDED]
        global_unique = []
        for table, cols in PER_HOSPITAL_UNIQUE:
            if "hospital_id" in cols_by_table.get(table, ()):
                rows = conn.execute(text(_UNIQUE_SQL), {"t": f'public."{table}"'}).fetchall()
                if any(list(r._mapping["cols"]) == list(cols) for r in rows):
                    global_unique.append(f"{table}({', '.join(cols)})")
        return {
            "rls_mode": rls_mode(), "tables": len(tables), "tables_without_hospital_id": without,
            "rls_enforced_tables": len([t for t in expected if t in rls]), "rls_expected_tables": len(expected),
            "role_bypasses_rls": _role_bypasses_rls(conn), "global_unique_keys": global_unique,
        }


# ------------------------------------------------------------ deletion --

def hospital_footprint(conn, hospital_id: int) -> dict:
    """Head-counts shown before a hospital is deleted."""
    def count(table):
        try:
            return conn.execute(text(f"SELECT COUNT(*) FROM {_q(table)} WHERE hospital_id = :h"), {"h": hospital_id}).scalar() or 0
        except Exception:
            return 0
    return {"users": count("users"), "patients": count("patients"), "invoices": count("invoices"),
            "admissions": count("admissions"), "appointments": count("appointments")}


def purge_hospital(conn, hospital_id: int, keep_registry: bool = False) -> dict:
    """Permanently remove a hospital and ALL of its data inside the caller's transaction.

    Rows are deleted table by table in repeated passes: a table whose rows are still referenced by another
    table's rows (foreign key) is retried after the referencing tables are empty. If any table cannot be
    emptied the whole operation is rolled back by the caller (nothing is half-deleted). The caller must use
    a session with RLS bypassed, and must have disabled the hospital first."""
    tables = [t for t in tenant_tables(conn) if "hospital_id" in _columns(conn, t)]
    deleted_rows = 0
    pending = list(tables)
    for _pass in range(len(tables) + 1):
        if not pending:
            break
        still = []
        for table in pending:
            try:
                with conn.begin_nested():
                    deleted_rows += conn.execute(text(f"DELETE FROM {_q(table)} WHERE hospital_id = :h"), {"h": hospital_id}).rowcount or 0
            except Exception:
                still.append(table)
        if len(still) == len(pending):  # no progress: a real constraint, not an ordering problem
            raise RuntimeError("Could not remove all data; blocked by: " + ", ".join(sorted(still)[:8]))
        pending = still
    account_ids = [r[0] for r in conn.execute(text("SELECT DISTINCT account_id FROM users WHERE hospital_id = :h AND account_id IS NOT NULL"), {"h": hospital_id})]
    conn.execute(text("DELETE FROM sessions WHERE hospital_id = :h"), {"h": hospital_id})
    conn.execute(text("DELETE FROM users WHERE hospital_id = :h"), {"h": hospital_id})
    if keep_registry:  # only the stale copy of the hospital's records goes; its registry row stays
        return {"tables": len(tables), "rows_deleted": deleted_rows}
    if account_ids:  # logins that belonged only to this hospital go with it
        conn.execute(text("DELETE FROM accounts WHERE id = ANY(:ids) AND NOT EXISTS (SELECT 1 FROM users u WHERE u.account_id = accounts.id)"), {"ids": account_ids})
    conn.execute(text("DELETE FROM hospitals WHERE id = :h"), {"h": hospital_id})
    return {"tables": len(tables), "rows_deleted": deleted_rows}

