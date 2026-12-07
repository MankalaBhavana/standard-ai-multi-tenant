"""Create and remove a hospital's own database, and move an existing hospital's data into one."""
import logging
import re
import tempfile
from typing import Optional

from sqlalchemy import text
from sqlalchemy.engine import make_url

import database
import tenancy

logger = logging.getLogger(__name__)


def _autocommit(engine):
    return engine.connect().execution_options(isolation_level="AUTOCOMMIT")


def _q(identifier: str) -> str:
    return '"' + identifier.replace('"', '""') + '"'


def database_exists(db_name: str) -> bool:
    with _autocommit(database.admin_engine) as conn:
        return bool(conn.execute(text("SELECT 1 FROM pg_database WHERE datname = :n"), {"n": db_name}).scalar())


def create_database(db_name: str) -> None:
    """New empty database owned by the owner role, usable by the (non-owner) app role."""
    if database_exists(db_name):
        raise RuntimeError(f"Database {db_name} already exists")
    with _autocommit(database.admin_engine) as conn:
        conn.execute(text(f"CREATE DATABASE {_q(db_name)}"))
    app_role = make_url(database.DATABASE_URL).username
    with _autocommit(tenancy.admin_engine_for(db_name)) as conn:
        if app_role != make_url(database.ADMIN_DATABASE_URL).username:
            conn.execute(text(f"GRANT CONNECT ON DATABASE {_q(db_name)} TO {_q(app_role)}"))
            conn.execute(text(f"GRANT USAGE ON SCHEMA public TO {_q(app_role)}"))
            # tables the owner creates next (schema setup) are usable by the app role
            conn.execute(text(f"ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {_q(app_role)}"))
            conn.execute(text(f"ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO {_q(app_role)}"))


def drop_database(db_name: str) -> None:
    tenancy.dispose(db_name)
    with _autocommit(database.admin_engine) as conn:
        conn.execute(text(f"DROP DATABASE IF EXISTS {_q(db_name)} WITH (FORCE)"))


def provision(hospital: dict, seed_catalogue: bool = True) -> str:
    """Build the hospital's database (schema + its single hospital row + lab catalogue). Returns its name.

    `hospital` is the registry row {id, code, name, status}. On any failure the half-built database is
    dropped again and the error is re-raised, so a failed creation leaves nothing behind."""
    import schema_setup
    db_name = tenancy.hospital_db_name(hospital["code"])
    create_database(db_name)
    try:
        schema_setup.ensure_schema(tenancy.admin_engine_for(db_name),
                                   seed_hospital={k: hospital[k] for k in ("id", "code", "name", "status")}, enforce_rls=False)
        if seed_catalogue:
            import seed_lab_catalogue
            seed_lab_catalogue.ensure_seeded(tenancy.app_engine(db_name), hospital["id"])
    except Exception:
        logger.exception("provisioning %s failed; dropping it", db_name)
        drop_database(db_name)
        raise
    return db_name


# --------------------------------------------------- move existing data --

def _columns(conn, table: str) -> list[str]:
    return [r[0] for r in conn.execute(text(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = :t ORDER BY ordinal_position"), {"t": table})]


_CHECKS_SQL = """SELECT conrelid::regclass::text, conname, pg_get_constraintdef(oid) FROM pg_constraint
                 WHERE contype = 'c' AND connamespace = 'public'::regnamespace"""


def _check_constraints(cur) -> dict:
    cur.execute(_CHECKS_SQL)
    return {(t.strip('"'), n): d for t, n, d in cur.fetchall()}


def copy_hospital_data(hospital_id: int, db_name: str) -> dict:
    """Copy every row of one hospital from the control database into its own database (COPY, so every
    column type survives exactly). Read-only on the source. Returns {table: rows}; raises if any count
    differs afterwards. Needs the owner role to be a superuser (it switches foreign-key triggers off in
    the NEW database only, because rows arrive in table order, not dependency order)."""
    import tenant_isolation as ti
    source_engine, target_engine = database.admin_engine, tenancy.admin_engine_for(db_name)
    with source_engine.connect() as c:
        tables = ti.tenant_tables(c) + ["users"]
        source_cols = {t: _columns(c, t) for t in tables}
    with target_engine.connect() as c:
        target_cols = {t: _columns(c, t) for t in tables}
    src, dst = source_engine.raw_connection(), target_engine.raw_connection()
    copied = {}
    try:
        dcur, scur = dst.cursor(), src.cursor()
        dcur.execute("SET session_replication_role = replica")  # superuser only: fail loudly otherwise
        scur.execute("SET default_transaction_read_only = on")
        # An older database can allow values the current models forbid (e.g. a user status of 'pending').
        # The copied rows must load exactly as they are, so for this move the new database takes the SOURCE's
        # check constraints: those that differ are dropped now and re-added (as in the source) after the copy.
        src_checks, dst_checks = _check_constraints(scur), _check_constraints(dcur)
        readd = []
        for (tbl, name), definition in dst_checks.items():
            if src_checks.get((tbl, name)) != definition:
                dcur.execute(f"ALTER TABLE {_q(tbl)} DROP CONSTRAINT {_q(name)}")
                if (tbl, name) in src_checks:
                    readd.append((tbl, name, src_checks[(tbl, name)]))
        # The new database already holds a few rows its own migrations seed (default settings, ...). The
        # hospital's real rows replace them, so empty the tables being filled (the new database only).
        fill = [t for t in tables if "hospital_id" in source_cols[t] and "hospital_id" in target_cols.get(t, [])]
        if fill:
            dcur.execute("TRUNCATE " + ", ".join(_q(t) for t in fill + ["sessions"]))  # sessions reference users
        for table in tables:
            cols = [c for c in source_cols[table] if c in target_cols.get(table, [])]
            if not cols or "hospital_id" not in cols:
                continue
            select_cols = ", ".join(("NULL AS account_id" if (table == "users" and c == "account_id") else _q(c)) for c in cols)
            with tempfile.SpooledTemporaryFile(max_size=64 * 1024 * 1024) as buffer:
                scur.copy_expert(f"COPY (SELECT {select_cols} FROM {_q(table)} WHERE hospital_id = {int(hospital_id)}) TO STDOUT", buffer)
                if buffer.tell() == 0:
                    copied[table] = 0
                    continue
                buffer.seek(0)
                dcur.copy_expert(f"COPY {_q(table)} ({', '.join(_q(c) for c in cols)}) FROM STDIN", buffer)
            scur.execute(f"SELECT COUNT(*) FROM {_q(table)} WHERE hospital_id = %s", (int(hospital_id),))
            copied[table] = scur.fetchone()[0]
        # sequences continue after the highest copied id
        dcur.execute("""SELECT c.relname, a.attname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
                        WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
                          AND pg_get_serial_sequence(quote_ident(c.relname), a.attname) IS NOT NULL""")
        for relname, attname in dcur.fetchall():
            dcur.execute(f"SELECT setval(pg_get_serial_sequence(%s, %s), COALESCE(MAX({_q(attname)}), 1), MAX({_q(attname)}) IS NOT NULL) FROM {_q(relname)}", (_q(relname), attname))
        for tbl, name, definition in readd:
            dcur.execute(f"ALTER TABLE {_q(tbl)} ADD CONSTRAINT {_q(name)} {definition}")
        dst.commit()
        # verify: the new database holds exactly what the source held for this hospital
        mismatches = {}
        for table, expected in copied.items():
            dcur.execute(f"SELECT COUNT(*) FROM {_q(table)}")
            got = dcur.fetchone()[0]
            if got != expected:
                mismatches[table] = (expected, got)
        if mismatches:
            raise RuntimeError(f"row counts differ after copy: {mismatches}")
    except Exception:
        dst.rollback()
        raise
    finally:
        src.rollback(); src.close(); dst.close()
    return copied


def migrate_existing_hospital(code: str) -> dict:
    """Give an existing shared-database hospital its own database. Non-destructive: the original rows stay
    in the control database until you remove them; the hospital is switched over only after every count
    matches (set `hospitals.db_name`). Safe to re-run after a failure."""
    with database.engine.connect() as conn:
        row = conn.execute(text("SELECT id, code, name, status, db_name FROM hospitals WHERE lower(code) = :c"), {"c": code.lower()}).first()
    if not row:
        raise RuntimeError(f"No hospital with code {code}")
    hospital = dict(row._mapping)
    if hospital["db_name"]:
        return {"code": code, "already": hospital["db_name"]}
    db_name = tenancy.hospital_db_name(hospital["code"])
    if database_exists(db_name):  # leftover from an earlier failed attempt
        drop_database(db_name)
    db_name = provision(hospital, seed_catalogue=False)
    try:
        copied = copy_hospital_data(hospital["id"], db_name)
        with database.admin_engine.begin() as conn:
            conn.execute(text("UPDATE hospitals SET db_name = :d WHERE id = :i"), {"d": db_name, "i": hospital["id"]})
    except Exception:
        drop_database(db_name)
        raise
    tenancy.invalidate()
    return {"code": hospital["code"], "db_name": db_name, "tables_with_rows": {t: n for t, n in copied.items() if n}}
