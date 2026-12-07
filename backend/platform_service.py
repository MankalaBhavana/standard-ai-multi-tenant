"""Platform (vendor) administrators: accounts, sessions and audit trail.

Platform admins manage hospitals only (create, edit, disable/enable, onboard and reset a hospital's
Super Admin). They are NOT hospital users: they have no `users` row, no hospital session and no route
that returns patient or billing data. Their session cookie is different from a hospital session, so
neither kind of session can be used on the other's routes.
"""
import hashlib
import json
import logging
import os
import secrets
from datetime import timedelta
from typing import Optional

from sqlalchemy import func, text
from sqlalchemy.orm import Session

import security
from database import SessionLocal
from models import PlatformAdmins, PlatformAuditLog, PlatformSessions

logger = logging.getLogger(__name__)

PLATFORM_COOKIE_NAME = os.getenv("PLATFORM_SESSION_COOKIE_NAME", "hospai_platform_session")
PLATFORM_SESSION_TTL_MINUTES = float(os.getenv("PLATFORM_SESSION_TTL_MINUTES", "30"))
PLATFORM_SESSION_TTL_SECONDS = int(round(PLATFORM_SESSION_TTL_MINUTES * 60))
MIN_PASSWORD_LENGTH = 10
MAX_FAILED_ATTEMPTS = 5
LOCKOUT_MINUTES = 15
# Verified against when the username is unknown, so unknown and wrong-password logins cost the same.
_DUMMY_HASH = security.hash_password(secrets.token_urlsafe(16))


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def validate_password(password: str) -> Optional[str]:
    if not password or len(password) < MIN_PASSWORD_LENGTH:
        return f"Password must be at least {MIN_PASSWORD_LENGTH} characters long."
    return None


def public(admin: PlatformAdmins) -> dict:
    return {
        "id": admin.id, "username": admin.username, "full_name": admin.full_name, "email": admin.email,
        "is_root": bool(admin.is_root), "status": admin.status,
        "last_login_at": admin.last_login_at.isoformat() if admin.last_login_at else None,
        "created_at": admin.created_at.isoformat() if admin.created_at else None,
    }


# --------------------------------------------------------------- audit --

def audit(admin: Optional[dict], action: str, *, outcome: str = "allowed", hospital_code: Optional[str] = None,
          details=None, ip: Optional[str] = None, admin_id: Optional[int] = None, admin_username: Optional[str] = None) -> None:
    """Own connection, so a denied attempt is recorded even though the request itself is rejected."""
    payload = None
    if details is not None:
        try:
            payload = json.dumps(details, separators=(",", ":"), default=str)
        except Exception:
            payload = str(details)
    session = SessionLocal()
    try:
        session.add(PlatformAuditLog(
            platform_admin_id=(admin or {}).get("id", admin_id), admin_username=(admin or {}).get("username", admin_username),
            action=action, outcome=outcome, hospital_code=hospital_code, details=payload, ip_address=ip,
        ))
        session.commit()
    except Exception:
        session.rollback()
        logger.exception("platform audit write failed: %s %s", action, outcome)
    finally:
        session.close()


# ------------------------------------------------------------ accounts --

def get_by_username(db: Session, username: str) -> Optional[PlatformAdmins]:
    value = (username or "").strip().lower()
    if not value:
        return None
    return db.query(PlatformAdmins).filter(func.lower(PlatformAdmins.username) == value).first()


def create_admin(db: Session, username: str, password: str, *, full_name: Optional[str] = None,
                 email: Optional[str] = None, is_root: bool = False) -> PlatformAdmins:
    admin = PlatformAdmins(username=username.strip(), password_hash=security.hash_password(password),
                           full_name=full_name, email=email, is_root=is_root)
    db.add(admin)
    db.commit()
    db.refresh(admin)
    return admin


def bootstrap_root(db: Session) -> Optional[PlatformAdmins]:
    """First start only: while no platform admin exists, create the root admin from the legacy
    PLATFORM_ADMIN_USERNAME / PLATFORM_ADMIN_PASSWORD variables. After that the variables are ignored."""
    if db.query(PlatformAdmins.id).first():
        return None
    username = (os.getenv("PLATFORM_ADMIN_USERNAME") or os.getenv("ONBOARDING_ADMIN_USERNAME") or "").strip()
    password = (os.getenv("PLATFORM_ADMIN_PASSWORD") or os.getenv("ONBOARDING_ADMIN_PASSWORD") or "").strip()
    if not username or not password:
        logger.warning("[platform] no platform admin exists and PLATFORM_ADMIN_USERNAME/PASSWORD are not set")
        return None
    admin = create_admin(db, username, password, full_name="Platform Root", is_root=True)
    logger.info("[platform] root platform admin '%s' created from environment", username)
    return admin


def authenticate(db: Session, username: str, password: str):
    """PlatformAdmins row, None for bad credentials, or {'error': ...} when locked/inactive."""
    admin = get_by_username(db, username)
    if not admin:
        security.verify_password(password or "", _DUMMY_HASH)
        return None
    locked = db.execute(text("SELECT locked_until IS NOT NULL AND locked_until > now() FROM platform_admins WHERE id = :i"),
                        {"i": admin.id}).scalar()
    if locked:
        return {"error": "Too many failed attempts. Try again later."}
    if not security.verify_password(password or "", admin.password_hash or ""):
        db.execute(text("""
            UPDATE platform_admins SET failed_attempts = failed_attempts + 1,
                   locked_until = CASE WHEN failed_attempts + 1 >= :n THEN now() + make_interval(mins => :m) ELSE locked_until END
            WHERE id = :i"""), {"i": admin.id, "n": MAX_FAILED_ATTEMPTS, "m": LOCKOUT_MINUTES})
        db.commit()
        return None
    if admin.status != "active":
        return {"error": "Account is inactive."}
    db.execute(text("UPDATE platform_admins SET failed_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = :i"),
               {"i": admin.id})
    db.commit()
    return admin


def set_password(db: Session, admin_id: int, new_password: str) -> None:
    admin = db.query(PlatformAdmins).filter(PlatformAdmins.id == admin_id).one()
    admin.password_hash = security.hash_password(new_password)
    admin.failed_attempts = 0
    admin.locked_until = None
    db.commit()


# ------------------------------------------------------------ sessions --

def create_session(db: Session, admin_id: int, ip: Optional[str], user_agent: Optional[str]):
    db.execute(text("DELETE FROM platform_sessions WHERE expires_at <= now()"))
    token = secrets.token_urlsafe(32)
    expires_at = security._now_utc() + timedelta(seconds=PLATFORM_SESSION_TTL_SECONDS)
    db.add(PlatformSessions(platform_admin_id=admin_id, token_hash=_hash_token(token), expires_at=expires_at,
                            ip_address=ip, user_agent=user_agent))
    db.commit()
    return token, expires_at


def get_session_admin(db: Session, token: Optional[str], extend: bool = True) -> Optional[dict]:
    """Resolve the platform cookie to an active admin; slide the idle expiry on real use."""
    if not token:
        return None
    row = db.execute(text("""
        SELECT s.id, a.id, a.username, a.full_name, a.email, a.is_root, a.status
        FROM platform_sessions s JOIN platform_admins a ON a.id = s.platform_admin_id
        WHERE s.token_hash = :h AND s.expires_at > now()"""), {"h": _hash_token(token)}).first()
    if not row:
        return None
    session_id, admin_id, username, full_name, email, is_root, status = row
    if status != "active":
        db.execute(text("DELETE FROM platform_sessions WHERE id = :i"), {"i": session_id})
        db.commit()
        return None
    if extend:
        new_expiry = security._now_utc() + timedelta(seconds=PLATFORM_SESSION_TTL_SECONDS)
        db.execute(text("UPDATE platform_sessions SET expires_at = :e, last_seen = now() WHERE id = :i AND expires_at > now()"),
                   {"e": new_expiry, "i": session_id})
        db.commit()
    return {"id": admin_id, "username": username, "full_name": full_name, "email": email, "is_root": bool(is_root),
            "session_ttl_seconds": PLATFORM_SESSION_TTL_SECONDS}


def delete_session(db: Session, token: Optional[str]) -> None:
    if token:
        db.execute(text("DELETE FROM platform_sessions WHERE token_hash = :h"), {"h": _hash_token(token)})
        db.commit()


def drop_admin_sessions(db: Session, admin_id: int, keep_token: Optional[str] = None) -> None:
    keep = _hash_token(keep_token) if keep_token else ""
    db.execute(text("DELETE FROM platform_sessions WHERE platform_admin_id = :i AND token_hash <> :k"), {"i": admin_id, "k": keep})
    drop_support_sessions(db, admin_id)
    db.commit()


def drop_support_sessions(db: Session, admin_id: int) -> None:
    """End every hospital session this platform admin opened (support sessions), in the shared database and
    in each hospital's own database."""
    import tenancy
    db.execute(text("DELETE FROM sessions WHERE platform_admin_id = :i"), {"i": admin_id})
    for (db_name,) in db.execute(text("SELECT db_name FROM hospitals WHERE db_name IS NOT NULL")).fetchall():
        try:
            with tenancy.admin_engine_for(db_name).begin() as conn:  # owner connection: the shared login cannot open a hospital database
                conn.execute(text("DELETE FROM sessions WHERE platform_admin_id = :i"), {"i": admin_id})
        except Exception:
            logger.exception("could not end support sessions in %s", db_name)


def support_target_user(db: Session, hospital_id: int):
    """The hospital's active Super Admin whose permissions a support session borrows, or None."""
    from models import Users
    return (db.query(Users).filter(Users.hospital_id == hospital_id, Users.user_type == "super_admin", Users.status != "inactive")
            .order_by(Users.id).first())


def other_active_root_exists(db: Session, excluding_id: int) -> bool:
    """Locks the active root rows so two concurrent removals cannot both pass."""
    rows = db.execute(text("SELECT id FROM platform_admins WHERE is_root AND status = 'active' FOR UPDATE")).fetchall()
    return any(r[0] != excluding_id for r in rows)
