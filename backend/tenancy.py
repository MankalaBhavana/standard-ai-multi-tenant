"""Database-per-hospital routing.

The CONTROL database (DATABASE_URL, the one that existed before) keeps the hospital registry
(`hospitals`, including each hospital's `db_name`), platform admins and organizations. Every hospital that
has a `db_name` keeps ALL of its own data (users, patients, billing, every module) in that database, so a
query can only ever see its own hospital. A hospital without a `db_name` is still served from the control
database (the older shared mode) until it is migrated.

Which database serves a request is decided here, before anything is read:
  1. a hospital session token carries its hospital id ("h<ID>.<secret>"): the session lives in that database;
  2. otherwise the X-Hospital-Code header (login, public pages), looked up in the registry;
  3. otherwise the configured default hospital.
An unknown hospital code is a 404, never a fallback to another hospital.
"""
import os
import re
import threading
import time
from typing import Optional

from fastapi import HTTPException, Request
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine, make_url

import database

TOKEN_PREFIX_RE = re.compile(r"^h(\d+)\.")
CODE_RE = re.compile(r"^[a-z0-9-]{3,64}$")
CACHE_TTL_SECONDS = float(os.getenv("TENANCY_CACHE_SECONDS", "15"))
POOL_SIZE = int(os.getenv("TENANT_POOL_SIZE", "4"))

_lock = threading.Lock()
_app_engines: dict[str, Engine] = {}
_admin_engines: dict[str, Engine] = {}
_by_id: dict[int, tuple[float, Optional[dict]]] = {}
_by_code: dict[str, tuple[float, Optional[dict]]] = {}


def hospital_db_name(code: str) -> str:
    """<prefix><code>; codes only contain a-z, 0-9 and '-', so '-' -> '_' is unambiguous. The prefix
    (HOSPITAL_DB_PREFIX, default "hosp_") keeps hospital databases apart from other databases on the server."""
    prefix = re.sub(r"[^a-z0-9_]", "", (os.getenv("HOSPITAL_DB_PREFIX") or "hosp_").lower())[:20] or "hosp_"
    return prefix + re.sub(r"[^a-z0-9]", "_", (code or "").lower())[:55]


def _url_for(base_url: str, db_name: str) -> str:
    return make_url(base_url).set(database=db_name).render_as_string(hide_password=False)


def _new_engine(url: str, pool: int) -> Engine:
    return create_engine(url, pool_pre_ping=True, future=True, connect_args={"options": f"-c timezone={database.APP_TIMEZONE}"},
                         pool_size=pool, max_overflow=pool + 2, pool_timeout=float(os.getenv("DB_POOL_TIMEOUT") or 10), pool_recycle=1800)


def app_engine(db_name: str) -> Engine:
    """Runtime (non-owner) connection to one hospital's database."""
    with _lock:
        if db_name not in _app_engines:
            _app_engines[db_name] = _new_engine(_url_for(database.DATABASE_URL, db_name), POOL_SIZE)
        return _app_engines[db_name]


def admin_engine_for(db_name: str) -> Engine:
    """Owner connection to one hospital's database (schema setup, provisioning, migration)."""
    with _lock:
        if db_name not in _admin_engines:
            _admin_engines[db_name] = _new_engine(_url_for(database.ADMIN_DATABASE_URL, db_name), 1)
        return _admin_engines[db_name]


def dispose(db_name: str) -> None:
    with _lock:
        for pool in (_app_engines, _admin_engines):
            engine = pool.pop(db_name, None)
            if engine is not None:
                engine.dispose()


def invalidate(*_ignored) -> None:
    """Forget cached registry rows (after a hospital is created, migrated, renamed, disabled or deleted)."""
    with _lock:
        _by_id.clear()
        _by_code.clear()


def _fetch(where: str, params: dict) -> Optional[dict]:
    with database.engine.connect() as conn:
        row = conn.execute(text(f"SELECT id, code, name, status, db_name FROM hospitals WHERE {where}"), params).first()
    return dict(row._mapping) if row else None


def lookup_by_id(hospital_id: int) -> Optional[dict]:
    now = time.monotonic()
    hit = _by_id.get(int(hospital_id))
    if hit and now - hit[0] < CACHE_TTL_SECONDS:
        return hit[1]
    row = _fetch("id = :i", {"i": int(hospital_id)})
    _by_id[int(hospital_id)] = (now, row)
    return row


def lookup_by_code(code: str) -> Optional[dict]:
    code = (code or "").strip().lower()
    now = time.monotonic()
    hit = _by_code.get(code)
    if hit and now - hit[0] < CACHE_TTL_SECONDS:
        return hit[1]
    row = _fetch("lower(code) = :c", {"c": code})
    _by_code[code] = (now, row)
    return row


def engine_for_row(row: Optional[dict]) -> Engine:
    if row and row.get("db_name"):
        return app_engine(row["db_name"])
    return database.engine


def engine_for_hospital(hospital_id: int) -> Engine:
    return engine_for_row(lookup_by_id(hospital_id))


def admin_engine_for_hospital(hospital_id: int) -> Engine:
    row = lookup_by_id(hospital_id)
    return admin_engine_for(row["db_name"]) if row and row.get("db_name") else database.admin_engine


def token_hospital_id(token: Optional[str]) -> Optional[int]:
    match = TOKEN_PREFIX_RE.match(token or "")
    return int(match.group(1)) if match else None


def _request_token(request: Request) -> Optional[str]:
    import security
    token = request.cookies.get(security.SESSION_COOKIE_NAME)
    if token:
        return token
    header = request.headers.get("Authorization", "")
    if header.lower().startswith("bearer "):
        return header.split(" ", 1)[1].strip()
    return None


def engine_for_request(request: Request) -> Engine:
    """The database serving this request (see the module docstring for the order of the rules)."""
    hospital_id = token_hospital_id(_request_token(request))
    if hospital_id is not None:
        row = lookup_by_id(hospital_id)
        if row:
            return engine_for_row(row)
    code = (request.headers.get("X-Hospital-Code") or "").strip().lower()
    if code:
        if not CODE_RE.match(code):
            raise HTTPException(status_code=404, detail="Unknown hospital")
        row = lookup_by_code(code)
        if row:
            return engine_for_row(row)
        if code != database.DEFAULT_HOSPITAL_CODE:
            raise HTTPException(status_code=404, detail="Unknown hospital")
    else:
        row = lookup_by_code(database.DEFAULT_HOSPITAL_CODE)
        if row:
            return engine_for_row(row)
    return database.engine
