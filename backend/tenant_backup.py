"""Per-hospital backup and restore. A backup contains ONE hospital's database only and is encrypted at rest
(Fernet, key from HOSPITAL_SECRET_KEY, see tenant_secrets). Restoring never touches an existing database: it
builds a NEW database next to it, verifies every table's row count against the backup manifest, and only
then can an operator switch the hospital over (`promote`). Restoring hospital A can therefore not alter
hospital B or A's live data.

Format: one zip of `data/<table>.tsv` (PostgreSQL COPY text) + `manifest.json`, encrypted. For very large
databases use pg_dump/pgBackRest at the server level in addition; this is the portable, application-level path.
"""
import io
import json
import os
import tempfile
import zipfile
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import text

import database
import tenancy
import tenant_provision as tp
import tenant_secrets

BACKUP_DIR = os.getenv("BACKUP_DIR") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "backups")
RETENTION = int(os.getenv("BACKUP_RETENTION") or 7)


def _registry(code: str) -> dict:
    with database.engine.connect() as conn:
        row = conn.execute(text("SELECT id, code, name, status, db_name FROM hospitals WHERE lower(code) = :c"), {"c": code.lower()}).first()
    if not row or not row.db_name:
        raise RuntimeError(f"Hospital {code} has no database of its own to back up")
    return dict(row._mapping)


def hospital_dir(code: str) -> str:
    return os.path.join(BACKUP_DIR, code.lower())


def list_backups(code: str) -> list[dict]:
    folder = hospital_dir(code)
    if not os.path.isdir(folder):
        return []
    return [{"file": n, "bytes": os.path.getsize(os.path.join(folder, n)),
             "created_at": datetime.fromtimestamp(os.path.getmtime(os.path.join(folder, n)), timezone.utc).isoformat()}
            for n in sorted(os.listdir(folder), reverse=True) if n.endswith(".hospbak")]


def backup_hospital(code: str, reason: str = "manual") -> dict:
    row = _registry(code)
    engine = tenancy.admin_engine_for(row["db_name"])
    raw = engine.raw_connection()
    manifest = {"hospital": {k: row[k] for k in ("id", "code", "name", "status")}, "db_name": row["db_name"], "reason": reason,
                "created_at": datetime.now(timezone.utc).isoformat(), "tables": {}, "columns": {}}
    try:
        cur = raw.cursor()
        cur.execute("SET default_transaction_read_only = on")
        cur.execute("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename")
        tables = [r[0] for r in cur.fetchall()]
        with tempfile.SpooledTemporaryFile(max_size=64 * 1024 * 1024) as spool:
            with zipfile.ZipFile(spool, "w", zipfile.ZIP_DEFLATED) as archive:
                for table in tables:
                    cur.execute("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = %s ORDER BY ordinal_position", (table,))
                    manifest["columns"][table] = [r[0] for r in cur.fetchall()]
                    buffer = io.BytesIO()
                    cur.copy_expert(f'COPY (SELECT * FROM {tp._q(table)}) TO STDOUT', buffer)
                    archive.writestr(f"data/{table}.tsv", buffer.getvalue())
                    cur.execute(f"SELECT COUNT(*) FROM {tp._q(table)}")
                    manifest["tables"][table] = cur.fetchone()[0]
                manifest["checks"] = {f"{t}|{n}": d for (t, n), d in tp._check_constraints(cur).items()}
                archive.writestr("manifest.json", json.dumps(manifest))
            spool.seek(0)
            encrypted = tenant_secrets.encrypt_bytes(spool.read())
    finally:
        raw.rollback()
        raw.close()
    folder = hospital_dir(code)
    os.makedirs(folder, exist_ok=True)
    name = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ") + ".hospbak"
    path = os.path.join(folder, name)
    with open(path + ".tmp", "wb") as handle:
        handle.write(encrypted)
    os.replace(path + ".tmp", path)  # a half-written file never looks like a backup
    for old in list_backups(code)[RETENTION:]:
        try:
            os.remove(os.path.join(folder, old["file"]))
        except OSError:
            pass
    with database.admin_engine.begin() as conn:
        conn.execute(text("UPDATE hospitals SET last_backup_at = now(), last_backup_file = :f, last_backup_bytes = :b WHERE id = :i"),
                     {"f": name, "b": len(encrypted), "i": row["id"]})
    return {"file": name, "bytes": len(encrypted), "tables": len(manifest["tables"]), "rows": sum(manifest["tables"].values())}


def _read_backup(code: str, file_name: str):
    if os.path.basename(file_name) != file_name or not file_name.endswith(".hospbak"):
        raise RuntimeError("Invalid backup file name")
    path = os.path.join(hospital_dir(code), file_name)  # only THIS hospital's folder is ever read
    with open(path, "rb") as handle:
        data = tenant_secrets.decrypt_bytes(handle.read())
    archive = zipfile.ZipFile(io.BytesIO(data))
    manifest = json.loads(archive.read("manifest.json"))
    if manifest["hospital"]["code"].lower() != code.lower():
        raise RuntimeError("This backup belongs to a different hospital")
    return archive, manifest


def restore_hospital(code: str, file_name: str) -> dict:
    """Rebuild a backup into a NEW database (hospital's own login granted on it), verified against the
    manifest. The live database is not touched. Returns {restored_db, tables, rows}."""
    import schema_setup
    row = _registry(code)
    archive, manifest = _read_backup(code, file_name)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    restored_db = (row["db_name"][:46] + "_r" + stamp)[:63]
    tp.create_database(restored_db)
    try:
        schema_setup.ensure_schema(tenancy.admin_engine_for(restored_db), seed_hospital=manifest["hospital"], enforce_rls=False)
        raw = tenancy.admin_engine_for(restored_db).raw_connection()
        try:
            cur = raw.cursor()
            cur.execute("SET session_replication_role = replica")
            # The data may be older than today's models (e.g. a user status the new schema forbids). It must
            # load exactly as it was, so the restored database takes the check constraints the hospital's database
            # had when backed up (older backups: the live database's), re-added after the load.
            wanted = {tuple(k.split("|", 1)): d for k, d in manifest["checks"].items()} if manifest.get("checks") else None
            if wanted is None:
                live = tenancy.admin_engine_for(row["db_name"]).raw_connection()
                try:
                    lcur = live.cursor()
                    wanted = tp._check_constraints(lcur)
                finally:
                    live.rollback(); live.close()
            readd = []
            for (tbl, name), definition in tp._check_constraints(cur).items():
                if wanted.get((tbl, name)) != definition:
                    cur.execute(f"ALTER TABLE {tp._q(tbl)} DROP CONSTRAINT {tp._q(name)}")
                    if (tbl, name) in wanted:
                        readd.append((tbl, name, wanted[(tbl, name)]))
            cur.execute("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'")
            existing = {r[0] for r in cur.fetchall()}
            load = [t for t in manifest["tables"] if t in existing]
            cur.execute("TRUNCATE " + ", ".join(tp._q(t) for t in load))
            for table in load:
                cols = [c for c in manifest["columns"][table]]
                cur.execute("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = %s", (table,))
                present = {r[0] for r in cur.fetchall()}
                if not set(cols) <= present:
                    raise RuntimeError(f"table {table} no longer has columns {sorted(set(cols) - present)}")
                payload = archive.read(f"data/{table}.tsv")
                if payload:
                    cur.copy_expert(f"COPY {tp._q(table)} ({', '.join(tp._q(c) for c in cols)}) FROM STDIN", io.BytesIO(payload))
            for relname, attname in _serials(cur):
                cur.execute(f"SELECT setval(pg_get_serial_sequence(%s, %s), COALESCE(MAX({tp._q(attname)}), 1), MAX({tp._q(attname)}) IS NOT NULL) FROM {tp._q(relname)}", (tp._q(relname), attname))
            for tbl, name, definition in readd:
                cur.execute(f"ALTER TABLE {tp._q(tbl)} ADD CONSTRAINT {tp._q(name)} {definition}")
            raw.commit()
            mismatches = {}
            for table in load:
                cur.execute(f"SELECT COUNT(*) FROM {tp._q(table)}")
                got = cur.fetchone()[0]
                if got != manifest["tables"][table]:
                    mismatches[table] = (manifest["tables"][table], got)
            if mismatches:
                raise RuntimeError(f"restored row counts differ from the backup: {mismatches}")
        finally:
            raw.close()
        role = tp.role_for_db(row["db_name"])
        tp.grant_role_on_database(restored_db, role)
    except Exception:
        tp.drop_database(restored_db)
        raise
    return {"restored_db": restored_db, "tables": len(manifest["tables"]), "rows": sum(manifest["tables"].values()), "backup": file_name}


def _serials(cur):
    cur.execute("""SELECT c.relname, a.attname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
                   WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
                     AND pg_get_serial_sequence(quote_ident(c.relname), a.attname) IS NOT NULL""")
    return cur.fetchall()


def promote_restore(code: str, restored_db: str) -> dict:
    """Make a verified restored database the hospital's live one. The hospital must be disabled. The previous
    database is kept (renamed in the registry response) for the operator to drop when satisfied."""
    row = _registry(code)
    if row["status"] != "inactive":
        raise RuntimeError("Disable the hospital before switching it to a restored database")
    if not restored_db.startswith(row["db_name"][:46] + "_r") or not tp.database_exists(restored_db):
        raise RuntimeError("That is not a restored database of this hospital")
    previous = row["db_name"]
    with database.admin_engine.begin() as conn:
        conn.execute(text("UPDATE hospitals SET db_name = :d WHERE id = :i"), {"d": restored_db, "i": row["id"]})
    tenancy.dispose(previous)
    tenancy.invalidate()
    return {"previous_db": previous, "live_db": restored_db}


if __name__ == "__main__":
    # python tenant_backup.py --all     back up every hospital that has its own database (run it from cron / a scheduler)
    import sys
    if "--all" not in sys.argv:
        raise SystemExit("usage: python tenant_backup.py --all")
    with database.engine.connect() as _conn:
        _codes = [r[0] for r in _conn.execute(text("SELECT code FROM hospitals WHERE db_name IS NOT NULL AND provision_status = 'ready' ORDER BY id"))]
    for _code in _codes:
        try:
            print(_code, backup_hospital(_code, reason="scheduled"))
        except Exception as exc:  # one failing hospital must not stop the others
            print(_code, "FAILED:", exc)

