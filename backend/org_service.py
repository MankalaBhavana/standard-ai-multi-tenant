"""Organization (hospital group) administrators: accounts, sessions and read-only consolidated reports.

An organization admin is NOT a hospital user and not a platform admin. They authenticate with their own
cookie, see only the hospitals explicitly granted to them (and only while those still belong to their
organization and are active), and the report queries are read-only aggregates computed per hospital: no
hospital record is merged, copied or changed.
"""
import hashlib
import logging
import os
import secrets
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from typing import Optional

from sqlalchemy import func, text
from sqlalchemy.orm import Session

import security

logger = logging.getLogger(__name__)

ORG_COOKIE_NAME = os.getenv("ORG_SESSION_COOKIE_NAME", "hospai_org_session")
ORG_SESSION_TTL_MINUTES = float(os.getenv("ORG_SESSION_TTL_MINUTES", "30"))
ORG_SESSION_TTL_SECONDS = int(round(ORG_SESSION_TTL_MINUTES * 60))
MIN_PASSWORD_LENGTH = 10
MAX_FAILED_ATTEMPTS = 5
LOCKOUT_MINUTES = 15
MAX_REPORT_DAYS = 366
_DUMMY_HASH = security.hash_password(secrets.token_urlsafe(16))


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def validate_password(password: str) -> Optional[str]:
    if not password or len(password) < MIN_PASSWORD_LENGTH:
        return f"Password must be at least {MIN_PASSWORD_LENGTH} characters long."
    return None


# ------------------------------------------------------------- accounts --

def authenticate(db: Session, username: str, password: str):
    """Row (id, organization_id, username, status) | None for bad credentials | {'error': ...} locked/inactive."""
    row = db.execute(text("""
        SELECT a.id, a.password_hash, a.status, o.status AS org_status,
               a.locked_until IS NOT NULL AND a.locked_until > now() AS locked
        FROM organization_admins a JOIN organizations o ON o.id = a.organization_id
        WHERE lower(a.username) = lower(:u)"""), {"u": (username or "").strip()}).first()
    if not row:
        security.verify_password(password or "", _DUMMY_HASH)
        return None
    admin_id, password_hash, status, org_status, locked = row
    if locked:
        return {"error": "Too many failed attempts. Try again later."}
    if not security.verify_password(password or "", password_hash or ""):
        db.execute(text("""
            UPDATE organization_admins SET failed_attempts = failed_attempts + 1,
                   locked_until = CASE WHEN failed_attempts + 1 >= :n THEN now() + make_interval(mins => :m) ELSE locked_until END
            WHERE id = :i"""), {"i": admin_id, "n": MAX_FAILED_ATTEMPTS, "m": LOCKOUT_MINUTES})
        db.commit()
        return None
    if status != "active" or org_status != "active":
        return {"error": "Account is inactive."}
    db.execute(text("UPDATE organization_admins SET failed_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = :i"),
               {"i": admin_id})
    db.commit()
    return admin_id


def create_admin(db: Session, organization_id: int, username: str, password: str, full_name=None, email=None) -> int:
    admin_id = db.execute(text("""
        INSERT INTO organization_admins (organization_id, username, password_hash, full_name, email)
        VALUES (:o, :u, :p, :f, :e) RETURNING id"""),
        {"o": organization_id, "u": username.strip(), "p": security.hash_password(password), "f": full_name, "e": email}).scalar()
    db.commit()
    return admin_id


def set_password(db: Session, admin_id: int, new_password: str) -> None:
    db.execute(text("UPDATE organization_admins SET password_hash = :p, failed_attempts = 0, locked_until = NULL WHERE id = :i"),
               {"p": security.hash_password(new_password), "i": admin_id})
    db.commit()


# ------------------------------------------------------------- sessions --

def create_session(db: Session, admin_id: int, ip: Optional[str], user_agent: Optional[str]):
    db.execute(text("DELETE FROM organization_sessions WHERE expires_at <= now()"))
    token = secrets.token_urlsafe(32)
    expires_at = security._now_utc() + timedelta(seconds=ORG_SESSION_TTL_SECONDS)
    db.execute(text("INSERT INTO organization_sessions (organization_admin_id, token_hash, expires_at, ip_address, user_agent) VALUES (:a, :h, :e, :ip, :ua)"),
               {"a": admin_id, "h": _hash_token(token), "e": expires_at, "ip": ip, "ua": user_agent})
    db.commit()
    return token, expires_at


def get_session_admin(db: Session, token: Optional[str], extend: bool = True) -> Optional[dict]:
    if not token:
        return None
    row = db.execute(text("""
        SELECT s.id, a.id, a.organization_id, a.username, a.full_name, a.email, a.status, o.status, o.name
        FROM organization_sessions s
        JOIN organization_admins a ON a.id = s.organization_admin_id
        JOIN organizations o ON o.id = a.organization_id
        WHERE s.token_hash = :h AND s.expires_at > now()"""), {"h": _hash_token(token)}).first()
    if not row:
        return None
    session_id, admin_id, org_id, username, full_name, email, status, org_status, org_name = row
    if status != "active" or org_status != "active":
        db.execute(text("DELETE FROM organization_sessions WHERE id = :i"), {"i": session_id})
        db.commit()
        return None
    if extend:
        db.execute(text("UPDATE organization_sessions SET expires_at = :e, last_seen = now() WHERE id = :i AND expires_at > now()"),
                   {"e": security._now_utc() + timedelta(seconds=ORG_SESSION_TTL_SECONDS), "i": session_id})
        db.commit()
    return {"id": admin_id, "organization_id": org_id, "organization_name": org_name, "username": username,
            "full_name": full_name, "email": email, "session_ttl_seconds": ORG_SESSION_TTL_SECONDS}


def delete_session(db: Session, token: Optional[str]) -> None:
    if token:
        db.execute(text("DELETE FROM organization_sessions WHERE token_hash = :h"), {"h": _hash_token(token)})
        db.commit()


def drop_admin_sessions(db: Session, admin_id: int, keep_token: Optional[str] = None) -> None:
    db.execute(text("DELETE FROM organization_sessions WHERE organization_admin_id = :i AND token_hash <> :k"),
               {"i": admin_id, "k": _hash_token(keep_token) if keep_token else ""})
    db.commit()


def drop_org_hospital_sessions(db: Session, admin_id: int) -> None:
    """End every hospital session this group admin opened: in the shared (control) database for hospitals that still
    use it, and in each hospital's own database."""
    import tenancy
    db.execute(text("DELETE FROM sessions WHERE org_admin_id = :i"), {"i": admin_id})
    db.commit()
    for (db_name,) in db.execute(text("SELECT db_name FROM hospitals WHERE db_name IS NOT NULL")).fetchall():
        try:
            with tenancy.admin_engine_for(db_name).begin() as conn:  # owner connection: the shared login cannot open a hospital database
                conn.execute(text("DELETE FROM sessions WHERE org_admin_id = :i"), {"i": admin_id})
        except Exception:
            logger.exception("could not end group sessions in %s", db_name)


# --------------------------------------------------------------- scope --

def authorized_hospitals(db: Session, admin: dict) -> list[dict]:
    """Hospitals this admin may see RIGHT NOW: granted to them, still in their organization, still active."""
    rows = db.execute(text("""
        SELECT h.id, h.code, h.name FROM organization_admin_hospitals g
        JOIN organization_hospitals oh ON oh.hospital_id = g.hospital_id AND oh.organization_id = :o
        JOIN hospitals h ON h.id = g.hospital_id
        WHERE g.organization_admin_id = :a AND h.status = 'active' ORDER BY h.name, h.id"""),
        {"o": admin["organization_id"], "a": admin["id"]}).fetchall()
    return [{"id": r[0], "code": r[1], "name": r[2]} for r in rows]


def set_admin_hospitals(db: Session, admin_id: int, organization_id: int, hospital_ids: list[int]) -> list[int]:
    """Replace an admin's grants. Only hospitals that belong to the admin's organization can be granted."""
    wanted = {int(h) for h in hospital_ids}
    allowed = {r[0] for r in db.execute(text("SELECT hospital_id FROM organization_hospitals WHERE organization_id = :o"),
                                       {"o": organization_id}).fetchall()}
    invalid = wanted - allowed
    if invalid:
        raise ValueError(f"Hospitals not in this organization: {sorted(invalid)}")
    db.execute(text("DELETE FROM organization_admin_hospitals WHERE organization_admin_id = :a"), {"a": admin_id})
    for hid in sorted(wanted):
        db.execute(text("INSERT INTO organization_admin_hospitals (organization_admin_id, hospital_id) VALUES (:a, :h)"), {"a": admin_id, "h": hid})
    db.commit()
    return sorted(wanted)


def resolve_report_scope(db: Session, admin: dict, requested_ids) -> list[dict]:
    """Authorized hospitals narrowed to the requested ones. A requested hospital the admin may not see
    is an error, not silently dropped, so a forged id is visible in the response and in the log."""
    authorized = {h["id"]: h for h in authorized_hospitals(db, admin)}
    if not requested_ids:
        return list(authorized.values())
    chosen = []
    for raw in requested_ids:
        try:
            hid = int(raw)
        except (TypeError, ValueError):
            raise PermissionError("Invalid hospital id")
        if hid not in authorized:
            raise PermissionError("You do not have access to that hospital.")
        chosen.append(authorized[hid])
    return chosen


def parse_range(start: Optional[str], end: Optional[str]) -> tuple[date, date]:
    today = date.today()
    d_end = date.fromisoformat(end) if end else today
    d_start = date.fromisoformat(start) if start else d_end - timedelta(days=29)
    if d_start > d_end:
        raise ValueError("Start date is after end date.")
    if (d_end - d_start).days > MAX_REPORT_DAYS:
        raise ValueError(f"Date range is limited to {MAX_REPORT_DAYS} days.")
    return d_start, d_end


def _hospital_figures(hospital: dict, start: date, end: date) -> dict:
    """Read-only aggregates from ONE hospital's own database."""
    from database import db_session
    params = {"h": hospital["id"], "s": start, "e": end}
    with db_session(hospital_id=hospital["id"]) as db:
        db.execute(text("SET TRANSACTION READ ONLY"))
        total_p, new_p = db.execute(text("""
            SELECT COUNT(*), COUNT(*) FILTER (WHERE created_at::date BETWEEN :s AND :e)
            FROM patients WHERE hospital_id = :h"""), params).one()
        appointments = db.execute(text("SELECT COUNT(*) FROM appointments WHERE hospital_id = :h AND appointment_date::date BETWEEN :s AND :e"), params).scalar()
        admissions = db.execute(text("SELECT COUNT(*) FROM admissions WHERE hospital_id = :h AND admission_date::date BETWEEN :s AND :e"), params).scalar()
        n_inv, billed, paid, due, refunded = db.execute(text("""
            SELECT COUNT(*), COALESCE(SUM(total_amount), 0), COALESCE(SUM(paid_amount), 0),
                   COALESCE(SUM(due_amount), 0), COALESCE(SUM(refunded_amount), 0)
            FROM invoices WHERE hospital_id = :h AND created_at::date BETWEEN :s AND :e
              AND COALESCE(is_master_invoice, 0) = 0"""), params).one()
    return {
        "hospital_id": hospital["id"], "code": hospital["code"], "name": hospital["name"],
        "patients_total": total_p, "patients_new": new_p, "appointments": appointments or 0, "admissions": admissions or 0,
        "invoices": n_inv, "billed": float(billed), "collected": float(paid), "outstanding": float(due), "refunded": float(refunded),
    }


def _safe_hospital_figures(h: dict, start: date, end: date) -> dict:
    try:
        return _hospital_figures(h, start, end)
    except Exception:
        return {**{k: 0 for k in _empty_totals()}, "hospital_id": h["id"], "code": h["code"], "name": h["name"], "unavailable": True}


def consolidated_report(hospitals: list[dict], start: date, end: date) -> dict:
    """Per-hospital figures plus a column total. Each hospital is read from its OWN database, read-only; the
    hospital list is the admin's server-side grants, never a client-supplied list."""
    if len(hospitals) <= 1:
        rows = [_safe_hospital_figures(h, start, end) for h in hospitals]
    else:
        with ThreadPoolExecutor(max_workers=min(8, len(hospitals))) as pool:
            rows = list(pool.map(lambda h: _safe_hospital_figures(h, start, end), hospitals))
    totals = _empty_totals()
    for row in rows:
        for key in totals:
            totals[key] += row[key]
    return {"hospitals": rows, "totals": totals, "from": start.isoformat(), "to": end.isoformat()}


def _empty_totals() -> dict:
    return {"patients_total": 0, "patients_new": 0, "appointments": 0, "admissions": 0, "invoices": 0,
            "billed": 0.0, "collected": 0.0, "outstanding": 0.0, "refunded": 0.0}
