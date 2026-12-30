"""Create and remove a hospital's own database, and move an existing hospital's data into one."""
import logging
import time
import re
import tempfile
from typing import Optional

from sqlalchemy import text
from sqlalchemy.exc import ProgrammingError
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


def role_for_db(db_name: str) -> str:
    """The hospital's own database login (matches tenancy.hospital_db_role for the hospital's code)."""
    return db_name[:58] + "_app"


def _random_password() -> str:
    import secrets
    return secrets.token_urlsafe(32)


def create_role(role: str, password: str) -> None:
    """A login that can do nothing except what is granted below (no superuser, no database/role creation,
    no row-level-security bypass). Re-running rotates its password."""
    with _autocommit(database.admin_engine) as conn:
        exists = conn.execute(text("SELECT 1 FROM pg_roles WHERE rolname = :r"), {"r": role}).scalar()
        verb = "ALTER" if exists else "CREATE"
        conn.execute(text(f"{verb} ROLE {_q(role)} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '{password}'"))


def grant_role_on_database(db_name: str, role: str) -> None:
    """Only `role` (and the owner) may connect to this database; the role gets table access in it."""
    shared = make_url(database.DATABASE_URL).username  # the control database's login
    with _autocommit(database.admin_engine) as conn:
        conn.execute(text(f"REVOKE ALL ON DATABASE {_q(db_name)} FROM PUBLIC"))
        if shared and shared != role and shared != make_url(database.ADMIN_DATABASE_URL).username:
            conn.execute(text(f"REVOKE ALL ON DATABASE {_q(db_name)} FROM {_q(shared)}"))  # only the hospital's own login
        conn.execute(text(f"GRANT CONNECT ON DATABASE {_q(db_name)} TO {_q(role)}"))
    with _autocommit(tenancy.admin_engine_for(db_name)) as conn:
        conn.execute(text(f"GRANT USAGE ON SCHEMA public TO {_q(role)}"))
        conn.execute(text(f"GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO {_q(role)}"))
        conn.execute(text(f"GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO {_q(role)}"))
        # tables the owner creates later (schema upgrades) are usable by the role too
        conn.execute(text(f"ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {_q(role)}"))
        conn.execute(text(f"ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO {_q(role)}"))


def create_database(db_name: str) -> None:
    """New empty database owned by the owner role. No other login can connect to it until one is granted."""
    if database_exists(db_name):
        raise RuntimeError(f"Database {db_name} already exists")
    with _autocommit(database.admin_engine) as conn:
        conn.execute(text(f"CREATE DATABASE {_q(db_name)}"))
        conn.execute(text(f"REVOKE ALL ON DATABASE {_q(db_name)} FROM PUBLIC"))


def drop_database(db_name: str, role: Optional[str] = None) -> None:
    """Drop a hospital's database and its own login (`role`, default: the login derived from the name)."""
    tenancy.dispose(db_name)
    with _autocommit(database.admin_engine) as conn:
        for attempt in range(10):
            try:
                conn.execute(text(f"DROP DATABASE IF EXISTS {_q(db_name)} WITH (FORCE)"))
                break
            except ProgrammingError as exc:
                # FORCE cannot disconnect a server process the login has no rights over (such as background
                # cleanup of the database); it leaves by itself shortly.
                if attempt == 9 or "permission denied to terminate" not in str(exc):
                    raise
                time.sleep(1)
        conn.execute(text(f"DROP ROLE IF EXISTS {_q(role or role_for_db(db_name))}"))


def provision(hospital: dict, seed_catalogue: bool = True) -> dict:
    """Build the hospital's database: its own login, schema, its single hospital row and lab catalogue.

    `hospital` is the registry row {id, code, name, status}. Returns {db_name, db_user, password}; the
    caller stores the (encrypted) password in the registry. On any failure the half-built database and
    login are removed again and the error is re-raised, so a failed creation leaves nothing behind."""
    import schema_setup
    db_name = tenancy.hospital_db_name(hospital["code"])
    role, password = role_for_db(db_name), _random_password()
    create_database(db_name)
    try:
        create_role(role, password)
        info = schema_setup.ensure_schema(tenancy.admin_engine_for(db_name),
                                          seed_hospital={k: hospital[k] for k in ("id", "code", "name", "status")}, enforce_rls=False)
        grant_role_on_database(db_name, role)
        if seed_catalogue:
            import seed_lab_catalogue
            seed_lab_catalogue.ensure_seeded(tenancy.app_engine(db_name, role, password), hospital["id"])
    except Exception:
        logger.exception("provisioning %s failed; dropping it", db_name)
        drop_database(db_name)
        raise
    return {"db_name": db_name, "db_user": role, "password": password, "schema": info}


def store_credentials(conn, hospital_id: int, db_name: str, role: str, password: str) -> None:
    import tenant_secrets
    conn.execute(text("""UPDATE hospitals SET db_name = :d, db_user = :u, db_secret = :s, provision_status = 'ready',
                         schema_version = :v, migration_status = 'ok', migration_error = NULL, migrated_at = now() WHERE id = :i"""),
                 {"d": db_name, "u": role, "s": tenant_secrets.encrypt(password), "v": _latest(), "i": hospital_id})


def _latest() -> str:
    import schema_setup
    return schema_setup.MIGRATIONS[-1]


def harden_database_access() -> int:
    """Idempotent, every start: each hospital database is reachable only by its own login (and the owner).
    Re-applies the grants, so a database set up by an older version that still allowed the shared login is
    closed to it."""
    with database.engine.connect() as conn:
        rows = [dict(r._mapping) for r in conn.execute(text("SELECT db_name, db_user FROM hospitals WHERE db_name IS NOT NULL AND db_user IS NOT NULL"))]
    for row in rows:
        grant_role_on_database(row["db_name"], row["db_user"])
    return len(rows)


def secure_existing_hospitals() -> list[str]:
    """Give every hospital database that still uses the shared login its OWN login (idempotent)."""
    done = []
    with database.engine.connect() as conn:
        rows = [dict(r._mapping) for r in conn.execute(text("SELECT id, code, db_name FROM hospitals WHERE db_name IS NOT NULL AND db_user IS NULL"))]
    for row in rows:
        role, password = role_for_db(row["db_name"]), _random_password()
        create_role(role, password)
        grant_role_on_database(row["db_name"], role)
        with database.admin_engine.begin() as conn:
            store_credentials(conn, row["id"], row["db_name"], role, password)
        tenancy.dispose(row["db_name"])  # reconnect as the hospital's own login
        done.append(row["code"])
    if done:
        tenancy.invalidate()
    return done


def upgrade_hospital_database(row: dict) -> dict:
    """Bring one hospital's database to the current schema; record the outcome in the registry. A backup is
    taken first when migrations are pending and the database holds data (BACKUP_BEFORE_MIGRATION, default on)."""
    import os
    import schema_setup

    def backup_first(pending):
        if (os.getenv("BACKUP_BEFORE_MIGRATION") or "true").strip().lower() in ("0", "false", "off", "no"):
            return
        with tenancy.admin_engine_for(row["db_name"]).connect() as c:
            has_data = (c.execute(text("SELECT COUNT(*) FROM users")).scalar() or 0) > 0
        if has_data:
            import tenant_backup
            tenant_backup.backup_hospital(row["code"], reason="before migration")

    try:
        info = schema_setup.ensure_schema(tenancy.admin_engine_for(row["db_name"]), enforce_rls=False, before_migrate=backup_first)
        with database.admin_engine.begin() as conn:
            conn.execute(text("UPDATE hospitals SET schema_version = :v, migration_status = 'ok', migration_error = NULL, migrated_at = now() WHERE id = :i"),
                         {"v": info["latest"], "i": row["id"]})
        return {"code": row["code"], "status": "ok", "applied": len(info["applied"])}
    except Exception as exc:
        logger.exception("[tenant] could not upgrade %s", row["db_name"])
        with database.admin_engine.begin() as conn:
            conn.execute(text("UPDATE hospitals SET migration_status = 'failed', migration_error = :e WHERE id = :i"),
                         {"e": str(exc)[:500], "i": row["id"]})
        return {"code": row["code"], "status": "failed", "error": str(exc)[:200]}


def upgrade_all_hospital_databases() -> list[dict]:
    with database.engine.connect() as conn:
        rows = [dict(r._mapping) for r in conn.execute(text(
            "SELECT id, code, db_name FROM hospitals WHERE db_name IS NOT NULL AND provision_status = 'ready' ORDER BY id"))]
    return [upgrade_hospital_database(r) for r in rows]


def move_shared_hospitals() -> list[dict]:
    """Every hospital still on the shared database gets its own (copy, verify, switch over)."""
    with database.engine.connect() as conn:
        codes = [r[0] for r in conn.execute(text("SELECT code FROM hospitals WHERE db_name IS NULL AND provision_status = 'ready' ORDER BY id"))]
    out = []
    for code in codes:
        try:
            out.append(migrate_existing_hospital(code))
        except Exception as exc:
            logger.exception("[tenant] could not move %s into its own database", code)
            out.append({"code": code, "error": str(exc)[:200]})
    return out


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
    built = provision(hospital, seed_catalogue=False)
    db_name = built["db_name"]
    try:
        copied = copy_hospital_data(hospital["id"], db_name)
        grant_role_on_database(db_name, built["db_user"])  # the copy created nothing new, but keep grants current
        with database.admin_engine.begin() as conn:
            store_credentials(conn, hospital["id"], db_name, built["db_user"], built["password"])
    except Exception:
        drop_database(db_name)
        raise
    tenancy.invalidate()
    return {"code": hospital["code"], "db_name": db_name, "tables_with_rows": {t: n for t, n in copied.items() if n}}


# ------------------------------------------------------------- files --

_LEGACY_PATH_SQL = r"file_path IS NOT NULL AND file_path <> '' AND file_path NOT LIKE 's3://%' AND file_path !~ '(^|[/\\])h[0-9]+[/\\]'"


def namespace_files(hospital_id: int, db_name: str) -> dict:
    """Move a hospital's pre-namespace local files into its own folder (uploads/h<ID>/...) and update the rows
    that point at them. Files are COPIED (the originals stay until you remove them). S3 objects are reported,
    not moved. Idempotent."""
    import os
    import shutil
    import storage
    base = os.path.join(storage.BACKEND_DIR, "uploads")
    moved = skipped = remote = 0
    engine = tenancy.admin_engine_for(db_name)
    with engine.begin() as conn:
        tables = [r[0] for r in conn.execute(text("SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'file_path'"))]
        for table in tables:
            remote += conn.execute(text(f"SELECT COUNT(*) FROM {_q(table)} WHERE file_path LIKE 's3://%' AND file_path !~ '/h[0-9]+/'")).scalar() or 0
            for row_id, path in conn.execute(text(f"SELECT id, file_path FROM {_q(table)} WHERE {_LEGACY_PATH_SQL}")).fetchall():
                if not os.path.isfile(path):
                    skipped += 1
                    continue
                target_dir = os.path.join(base, storage.namespace(hospital_id), re.sub(r"[^a-z0-9_]", "", table.lower()) or "files")
                os.makedirs(target_dir, exist_ok=True)
                target = os.path.join(target_dir, os.path.basename(path))
                if not os.path.exists(target):
                    shutil.copy2(path, target)
                conn.execute(text(f"UPDATE {_q(table)} SET file_path = :p WHERE id = :i"), {"p": target, "i": row_id})
                moved += 1
    return {"moved": moved, "missing": skipped, "remote_not_moved": remote}


# ------------------------------------------- remove the old shared copy --

def purge_shared_copy(code: str) -> dict:
    """After a hospital has been moved into its own database, the rows it left behind in the shared (control)
    database are a second, stale copy of its records. This removes them - but only when it is safe:
    the hospital has its own database, a backup exists, and every table's row count in the shared copy
    matches the hospital's own database. The registry row, platform data and every other hospital stay."""
    import tenant_isolation as ti
    with database.engine.connect() as conn:
        row = conn.execute(text("SELECT id, code, db_name, last_backup_at FROM hospitals WHERE lower(code) = :c"), {"c": code.lower()}).first()
    if not row or not row.db_name:
        raise RuntimeError("The hospital has no database of its own; nothing to purge")
    if not row.last_backup_at:
        raise RuntimeError("Take a backup of the hospital first (platform console: Back up now)")
    hospital_id = row.id
    with database.admin_engine.connect() as src, tenancy.admin_engine_for(row.db_name).connect() as dst:
        mismatches = {}
        for table in ti.tenant_tables(src) + ["users"]:
            if "hospital_id" not in _columns(src, table) or table not in {r[0] for r in dst.execute(text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"))}:
                continue
            shared_rows = src.execute(text(f"SELECT COUNT(*) FROM {_q(table)} WHERE hospital_id = :h"), {"h": hospital_id}).scalar()
            own_rows = dst.execute(text(f"SELECT COUNT(*) FROM {_q(table)}")).scalar()
            if shared_rows and shared_rows != own_rows:
                mismatches[table] = (shared_rows, own_rows)
        if mismatches:
            raise RuntimeError(f"The shared copy does not match the hospital's own database, nothing was deleted: {mismatches}")
    from database import db_session
    with db_session(bypass_rls=True) as purge_db:
        result = ti.purge_hospital(purge_db.connection(), hospital_id, keep_registry=True)
        purge_db.commit()
    return {"code": row.code, **result}


if __name__ == "__main__":
    import json
    import sys
    usage = "usage: python tenant_provision.py move | purge-shared-copy <hospital-code>"
    if len(sys.argv) < 2:
        raise SystemExit(usage)
    if sys.argv[1] == "move":
        print(json.dumps(move_shared_hospitals(), indent=2, default=str))
    elif sys.argv[1] == "purge-shared-copy" and len(sys.argv) == 3:
        print(json.dumps(purge_shared_copy(sys.argv[2]), indent=2, default=str))
    else:
        raise SystemExit(usage)

