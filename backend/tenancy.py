"""Database-per-hospital routing.

The CONTROL database (DATABASE_URL) keeps the hospital registry (`hospitals`, including each hospital's
`db_name`, its own database login and status), platform admins and organizations. Every hospital with a
`db_name` keeps ALL of its own data (users, patients, billing, every module) in that database and connects
to it with a login that can reach ONLY that database, so a request routed to hospital A cannot read hospital
B's database even if application code were wrong. A hospital without a `db_name` is still served from the
control database (the older shared mode) until it is moved.

Which database serves a request is decided here, before anything is read:
  1. a hospital session token carries its hospital id ("h<ID>.<secret>"): the session lives in that database;
  2. a public share link carries it the same way ("/api/share/view/h<ID>.<token>");
  3. otherwise the X-Hospital-Code header (login, public pages), looked up in the registry.
There is NO default hospital: with none of these, any database use fails with 400, and an unknown hospital
code is a 404. A hospital that is not fully provisioned, or whose login cannot be decrypted, is a 503.
"""
import os
import re
import threading
import time
from collections import OrderedDict
from typing import Optional

from fastapi import HTTPException, Request
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine, make_url

import database

TOKEN_PREFIX_RE = re.compile(r"^h(\d+)\.")
SHARE_PATH_RE = re.compile(r"^/api/share/view/h(\d+)\.")
CODE_RE = re.compile(r"^[a-z0-9-]{3,64}$")
CACHE_TTL_SECONDS = float(os.getenv("TENANCY_CACHE_SECONDS", "15"))
POOL_SIZE = int(os.getenv("TENANT_POOL_SIZE", "8"))
MAX_ENGINES = int(os.getenv("TENANT_MAX_ENGINES", "64"))
CONNECT_TIMEOUT = int(os.getenv("TENANT_CONNECT_TIMEOUT", "10"))
STATEMENT_TIMEOUT_MS = int(os.getenv("TENANT_STATEMENT_TIMEOUT_MS", "120000"))

_lock = threading.RLock()
_app_engines: "OrderedDict[str, Engine]" = OrderedDict()   # least recently used first
_admin_engines: dict[str, Engine] = {}
_by_id: dict[int, tuple[float, Optional[dict]]] = {}
_by_code: dict[str, tuple[float, Optional[dict]]] = {}


def _no_tenant_connect(*_args, **_kwargs):
    raise HTTPException(status_code=400, detail="Hospital code is required")


# Used when a request names no hospital at all. Touching the database through it fails with 400, so a request
# can never silently land in some default hospital's data; routes that need no database are unaffected.
NO_TENANT_ENGINE = create_engine("postgresql+psycopg2://", creator=_no_tenant_connect, future=True)


def hospital_db_name(code: str) -> str:
    """<prefix><code>; codes only contain a-z, 0-9 and '-', so '-' -> '_' is unambiguous. The prefix
    (HOSPITAL_DB_PREFIX, default "hosp_") keeps hospital databases apart from other databases on the server."""
    prefix = re.sub(r"[^a-z0-9_]", "", (os.getenv("HOSPITAL_DB_PREFIX") or "hosp_").lower())[:20] or "hosp_"
    return prefix + re.sub(r"[^a-z0-9]", "_", (code or "").lower())[:55]


def hospital_db_role(code: str) -> str:
    """This hospital's own database login: <db name>_app (<= 63 characters)."""
    return (hospital_db_name(code)[:58] + "_app")


def _url(base_url: str, db_name: str, user: Optional[str] = None, password: Optional[str] = None) -> str:
    url = make_url(base_url).set(database=db_name)
    if user:
        url = url.set(username=user, password=password)
    return url.render_as_string(hide_password=False)


def _new_engine(url: str, pool: int) -> Engine:
    options = f"-c timezone={database.APP_TIMEZONE} -c statement_timeout={STATEMENT_TIMEOUT_MS}"
    return create_engine(url, pool_pre_ping=True, future=True, pool_size=pool, max_overflow=pool + 2,
                         pool_timeout=float(os.getenv("DB_POOL_TIMEOUT") or 10), pool_recycle=1800,
                         connect_args={"options": options, "connect_timeout": CONNECT_TIMEOUT})


def app_engine(db_name: str, user: Optional[str] = None, password: Optional[str] = None) -> Engine:
    """Runtime connection to one hospital's database, as that hospital's own login when given. Engines are
    cached per database; once more than TENANT_MAX_ENGINES exist the least recently used is closed."""
    key = f"{db_name}|{user or ''}"
    with _lock:
        engine = _app_engines.get(key)
        if engine is None:
            engine = _new_engine(_url(database.DATABASE_URL, db_name, user, password), POOL_SIZE)
            _app_engines[key] = engine
            while len(_app_engines) > MAX_ENGINES:
                _old_key, old = _app_engines.popitem(last=False)
                old.dispose()
        else:
            _app_engines.move_to_end(key)
        return engine


def admin_engine_for(db_name: str) -> Engine:
    """Owner connection to one hospital's database (schema setup, provisioning, backup, migration)."""
    with _lock:
        if db_name not in _admin_engines:
            _admin_engines[db_name] = _new_engine(_url(database.ADMIN_DATABASE_URL, db_name), 1)
        return _admin_engines[db_name]


def dispose(db_name: str) -> None:
    with _lock:
        for key in [k for k in _app_engines if k.split("|", 1)[0] == db_name]:
            _app_engines.pop(key).dispose()
        engine = _admin_engines.pop(db_name, None)
        if engine is not None:
            engine.dispose()


def invalidate(*_ignored) -> None:
    """Forget cached registry rows (after a hospital is created, moved, renamed, disabled or deleted)."""
    with _lock:
        _by_id.clear()
        _by_code.clear()


def _fetch(where: str, params: dict) -> Optional[dict]:
    with database.engine.connect() as conn:
        row = conn.execute(text(
            "SELECT id, code, name, status, db_name, db_user, db_secret, provision_status FROM hospitals WHERE " + where), params).first()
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
    """The engine serving a registry row. Raises 503 for a hospital that is not fully provisioned."""
    if not row:
        return NO_TENANT_ENGINE
    if row.get("provision_status") not in (None, "ready"):
        raise HTTPException(status_code=503, detail="This hospital is not ready yet")
    if not row.get("db_name"):
        return database.engine
    if row.get("db_user") and row.get("db_secret"):
        import tenant_secrets
        try:
            return app_engine(row["db_name"], row["db_user"], tenant_secrets.decrypt(row["db_secret"]))
        except RuntimeError:
            raise HTTPException(status_code=503, detail="Hospital database credentials are unavailable")
    return app_engine(row["db_name"])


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
    if hospital_id is None:
        share = SHARE_PATH_RE.match(request.url.path)
        hospital_id = int(share.group(1)) if share else None
    if hospital_id is not None:
        row = lookup_by_id(hospital_id)
        if row:
            return engine_for_row(row)
        if token_hospital_id(_request_token(request)) is not None:
            raise HTTPException(status_code=401, detail="Authentication required")  # a token naming a hospital that does not exist
    code = (request.headers.get("X-Hospital-Code") or "").strip().lower()
    if not code:
        return NO_TENANT_ENGINE
    if not CODE_RE.match(code):
        raise HTTPException(status_code=404, detail="Unknown hospital")
    row = lookup_by_code(code)
    if not row:
        raise HTTPException(status_code=404, detail="Unknown hospital")
    return engine_for_row(row)


def for_each_hospital(function, only_active: bool = True):
    """Run `function(db_session, hospital_row)` once per hospital, each in ITS OWN database. Use this for any
    scheduled or background job: it is the only supported way to touch every hospital, and it can never run a
    hospital's work against another hospital's database."""
    from database import db_session
    with database.engine.connect() as conn:
        rows = [dict(r._mapping) for r in conn.execute(text(
            "SELECT id, code, name, status, db_name, provision_status FROM hospitals" + (" WHERE status = 'active'" if only_active else "") + " ORDER BY id"))]
    results = {}
    for row in rows:
        if row["provision_status"] != "ready":
            continue
        with db_session(hospital_id=row["id"]) as db:
            results[row["code"]] = function(db, row)
    return results
