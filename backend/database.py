import os
from contextlib import contextmanager
from datetime import timedelta, timezone

import psycopg2.extensions
from fastapi import Request
from dotenv import load_dotenv
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker, Session

BASE_DIR = os.path.dirname(__file__)
PROJECT_ROOT = os.path.abspath(os.path.join(BASE_DIR, ".."))
# Same .env resolution order as the original Flask app: project root first,
# then backend/.env, neither overriding already-set environment variables.
load_dotenv(os.path.join(PROJECT_ROOT, ".env"), override=False)
load_dotenv(os.path.join(BASE_DIR, ".env"), override=False)

DATABASE_URL = (os.getenv("DATABASE_URL") or "").strip()
if not DATABASE_URL:
    raise RuntimeError(
        "DATABASE_URL is required. Set it in your .env file, e.g. "
        "DATABASE_URL=postgresql://postgres:YOUR_PASSWORD@127.0.0.1:5432/hospai"
    )
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = "postgresql+psycopg2://" + DATABASE_URL[len("postgres://"):]
elif DATABASE_URL.startswith("postgresql://") and not DATABASE_URL.startswith("postgresql+"):
    DATABASE_URL = "postgresql+psycopg2://" + DATABASE_URL[len("postgresql://"):]

# Time storage is universal: timestamptz columns hold UTC whatever the server's own time zone.
# Every connection works in IST so day boundaries (CURRENT_DATE, ::date, to_char) and naive
# datetimes written by the app mean hospital local time, never the host's zone.
APP_TIMEZONE = "Asia/Kolkata"


def _timestamptz_as_ist(value, cur):
    """Hand timestamptz values to the app as naive IST datetimes, exactly as the app has always
    seen them (the frontend reads an offset-less timestamp as IST)."""
    parsed = psycopg2.extensions.PYDATETIMETZ(value, cur)
    if parsed is None:
        return None
    return parsed.astimezone(IST_TIMEZONE).replace(tzinfo=None) if parsed.tzinfo else parsed


psycopg2.extensions.register_type(psycopg2.extensions.new_type(psycopg2.extensions.PYDATETIMETZ.values, "TIMESTAMPTZ_IST", _timestamptz_as_ist))

engine = create_engine(
    DATABASE_URL, pool_pre_ping=True, future=True,
    connect_args={"options": f"-c timezone={APP_TIMEZONE}"},
    pool_size=int(os.getenv("DB_POOL_SIZE") or 10),
    max_overflow=int(os.getenv("DB_MAX_OVERFLOW") or 20),
    pool_timeout=float(os.getenv("DB_POOL_TIMEOUT") or 10),
    pool_recycle=1800,
)


def _normalize_url(url: str) -> str:
    if url.startswith("postgres://"):
        return "postgresql+psycopg2://" + url[len("postgres://"):]
    if url.startswith("postgresql://") and not url.startswith("postgresql+"):
        return "postgresql+psycopg2://" + url[len("postgresql://"):]
    return url


# Schema setup (migrations, tenant isolation) needs a role that OWNS the tables. The app itself should run as
# a plain role (DATABASE_URL), because Postgres never applies row-level security to a superuser or table
# owner. Set MIGRATION_DATABASE_URL to the owner; when unset, one connection serves both (single-role setups).
_MIGRATION_URL = (os.getenv("MIGRATION_DATABASE_URL") or "").strip()
ADMIN_DATABASE_URL = _normalize_url(_MIGRATION_URL) if _MIGRATION_URL else DATABASE_URL
if _MIGRATION_URL:
    admin_engine = create_engine(
        _normalize_url(_MIGRATION_URL), pool_pre_ping=True, future=True,
        connect_args={"options": f"-c timezone={APP_TIMEZONE}"}, pool_size=2, max_overflow=2, pool_recycle=1800,
    )
else:
    admin_engine = engine

SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)

IST_TIMEZONE = timezone(timedelta(hours=5, minutes=30))
DEFAULT_HOSPITAL_CODE = (os.getenv("DEFAULT_HOSPITAL_CODE") or "hosp-default").strip().lower()


# --- tenant binding -------------------------------------------------------------------------
# Row-level security and the hospital_id column default read two per-transaction settings:
#   app.hospital_id  the hospital the current request is bound to (from the VERIFIED session, or from the
#                    X-Hospital-Code header before login), never from a value the client could forge
#   app.bypass_rls   'on' only for trusted internal work (startup seeding, migrations)
# A session learns its hospital from the request it serves (info["request"].state.hospital_id, which
# deps.py sets once the session is verified) or, outside a request, from info["hospital_id"].
REQUEST_KEY = "request"
HOSPITAL_KEY = "hospital_id"
BYPASS_KEY = "bypass_rls"


def _bind_tenant(session, transaction, connection):
    request = session.info.get(REQUEST_KEY)
    hospital_id = getattr(getattr(request, "state", None), "hospital_id", None) if request is not None else None
    if hospital_id is None:
        hospital_id = session.info.get(HOSPITAL_KEY)
    connection.exec_driver_sql(
        "SELECT set_config('app.hospital_id', %s, true), set_config('app.bypass_rls', %s, true)",
        (str(int(hospital_id)) if hospital_id else "", "on" if session.info.get(BYPASS_KEY) else "off"),
    )


event.listen(SessionLocal, "after_begin", _bind_tenant)


def get_db(request: Request):
    """FastAPI dependency: yields a SQLAlchemy Session per-request, connected to the DATABASE of the
    request's hospital (see tenancy.engine_for_request) and bound to that hospital."""
    import tenancy
    db = SessionLocal(bind=tenancy.engine_for_request(request))
    db.info[REQUEST_KEY] = request
    try:
        yield db
    finally:
        db.close()


# Set on a session by get_audited_db(): legacy_sql's conn.commit() then only flushes, and
# common.log_audit_event() commits the action and its audit row in one transaction.
DEFER_COMMIT_KEY = "defer_commit_until_audit"


def get_audited_db(request: Request):
    """FastAPI dependency for routes that log every write to audit_logs. A write whose
    audit row cannot be stored is rolled back instead of being saved unaudited, and a
    request that fails part-way leaves nothing half-committed."""
    import tenancy
    db = SessionLocal(bind=tenancy.engine_for_request(request))
    db.info[DEFER_COMMIT_KEY] = True
    db.info[REQUEST_KEY] = request
    try:
        yield db
    finally:
        db.close()


def get_control_db():
    """Session on the CONTROL database (hospital registry, platform admins, organizations)."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


@contextmanager
def db_session(hospital_id: int | None = None, bypass_rls: bool = False):
    """Context-manager form for use outside request handlers (startup, scripts, background work).

    Pass `hospital_id` to act as one hospital, or `bypass_rls=True` for trusted internal jobs that must
    see every hospital (startup seeding). With neither, tenant tables are invisible (fail closed)."""
    if hospital_id is not None:
        import tenancy
        db = SessionLocal(bind=tenancy.engine_for_hospital(int(hospital_id)))
        db.info[HOSPITAL_KEY] = int(hospital_id)
    else:
        db = SessionLocal()
    if bypass_rls:
        db.info[BYPASS_KEY] = True
    try:
        yield db
    finally:
        db.close()
