"""One login, many hospital memberships.

An `accounts` row is a global login (e-mail + password). Each hospital the person works at is a
`users` row carrying `account_id`: that row holds the role (`user_type`), modules and profile for
THAT hospital only, so the same person can be Super Admin in hospital A and a normal user in B.

Every membership decision is made here from database rows. A hospital id, role or user id sent by
the browser is only ever a *request* that is checked against `users` / `hospitals` before a session
is issued.
"""
import hashlib
import re
import secrets
from datetime import timedelta
from typing import Optional

from sqlalchemy import text
from sqlalchemy.orm import Session

import security
from models import Accounts, Hospitals, LoginSelections, Sessions, Users

MAX_FAILED_ATTEMPTS = 5
LOCKOUT_MINUTES = 15
SELECTION_TTL_SECONDS = 300
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_USERNAME_RE = re.compile(r"^[A-Za-z0-9._-]{3,64}$")
# Verified against when the e-mail is unknown, so an unknown login costs the same as a wrong password.
_DUMMY_HASH = security.hash_password(secrets.token_urlsafe(16))


def normalize_email(value: Optional[str]) -> str:
    return (value or "").strip().lower()


def is_valid_email(value: Optional[str]) -> bool:
    return bool(_EMAIL_RE.match(normalize_email(value)))


def is_valid_username(value: Optional[str]) -> bool:
    return bool(_USERNAME_RE.match((value or "").strip()))


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def get_account_by_email(db: Session, email: str) -> Optional[Accounts]:
    from sqlalchemy import func
    return db.query(Accounts).filter(func.lower(Accounts.email) == normalize_email(email)).first()


def get_account_by_login(db: Session, login: str) -> Optional[Accounts]:
    """Accounts sign in with their e-mail or their (global) username."""
    from sqlalchemy import func
    value = (login or "").strip()
    if "@" in value:
        return get_account_by_email(db, value)
    return db.query(Accounts).filter(func.lower(Accounts.username) == value.lower()).first() if value else None


def username_taken(db: Session, username: str, except_account_id: Optional[int] = None) -> bool:
    from sqlalchemy import func
    q = db.query(Accounts.id).filter(func.lower(Accounts.username) == (username or "").strip().lower())
    if except_account_id:
        q = q.filter(Accounts.id != except_account_id)
    return q.first() is not None


def create_account(db: Session, email: str, password: str, full_name: Optional[str] = None, username: Optional[str] = None) -> Accounts:
    account = Accounts(email=normalize_email(email), password_hash=security.hash_password(password), full_name=full_name,
                       username=(username or "").strip() or None)
    db.add(account)
    db.flush()
    return account


# --------------------------------------------------------------- login --

def authenticate_account(db: Session, login: str, password: str):
    """Returns the Accounts row, None for bad credentials, or {'error': ...} when locked/inactive."""
    account = get_account_by_login(db, login)
    if not account:
        security.verify_password(password or "", _DUMMY_HASH)
        return None
    locked = db.execute(text("SELECT locked_until IS NOT NULL AND locked_until > now() FROM accounts WHERE id = :i"),
                        {"i": account.id}).scalar()
    if locked:
        return {"error": "Too many failed attempts. Try again later."}
    if not security.verify_password(password or "", account.password_hash or ""):
        db.execute(text("""
            UPDATE accounts SET failed_attempts = failed_attempts + 1,
                   locked_until = CASE WHEN failed_attempts + 1 >= :n THEN now() + make_interval(mins => :m) ELSE locked_until END
            WHERE id = :i"""), {"i": account.id, "n": MAX_FAILED_ATTEMPTS, "m": LOCKOUT_MINUTES})
        db.commit()
        return None
    if account.status != "active":
        return {"error": "Account is inactive. Please contact administrator."}
    db.execute(text("UPDATE accounts SET failed_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = :i"),
               {"i": account.id})
    db.commit()
    return account


def list_memberships(db: Session, account_id: int) -> list[dict]:
    """Active memberships in active hospitals - the only hospitals this account may enter."""
    rows = (
        db.query(Users, Hospitals)
        .join(Hospitals, Hospitals.id == Users.hospital_id)
        .filter(Users.account_id == account_id, Users.status != "inactive", Hospitals.status == "active")
        .order_by(Hospitals.name, Hospitals.id)
        .all()
    )
    return [{
        "hospital_id": h.id, "hospital_code": h.code, "hospital_name": h.name,
        "user_type": security.normalize_user_type(u.user_type, u.access_role, u.role),
        "job_role": u.job_role, "employee_id": u.employee_id,
    } for u, h in rows]


def get_membership_user(db: Session, account_id: int, hospital_id) -> Optional[Users]:
    """The users row proving `account_id` may act in `hospital_id`, else None."""
    try:
        hid = int(hospital_id)
    except (TypeError, ValueError):
        return None
    user = db.query(Users).filter(Users.account_id == account_id, Users.hospital_id == hid).first()
    if not user or user.status == "inactive":
        return None
    hospital = db.query(Hospitals).filter(Hospitals.id == hid).first()
    if not hospital or hospital.status != "active":
        return None
    return user


def profile_for_membership(db: Session, user: Users) -> dict:
    hospital = db.query(Hospitals).filter(Hospitals.id == user.hospital_id).first()
    profile = security.resolve_user_profile({
        "username": user.username, "role": user.role, "access_role": user.access_role,
        "user_type": user.user_type, "module_access": user.module_access,
        "full_name": user.full_name, "email": user.email, "phone": user.phone,
        "employee_id": user.employee_id, "status": user.status,
        "job_role": user.job_role, "doctor_name": user.doctor_name,
    })
    profile["id"] = user.id
    profile["hospital_id"] = user.hospital_id
    profile["hospital_code"] = hospital.code if hospital else None
    return profile


# ------------------------------------------------- hospital selection --

def create_selection(db: Session, account_id: int) -> str:
    db.query(LoginSelections).filter(LoginSelections.account_id == account_id).delete(synchronize_session=False)
    db.execute(text("DELETE FROM login_selections WHERE expires_at <= now()"))
    token = secrets.token_urlsafe(32)
    db.add(LoginSelections(
        token_hash=_hash_token(token), account_id=account_id,
        expires_at=security._now_utc() + timedelta(seconds=SELECTION_TTL_SECONDS),
    ))
    db.commit()
    return token


def consume_selection(db: Session, token: Optional[str]) -> Optional[int]:
    """One-time use: returns the account id and deletes the ticket, or None if unknown/expired."""
    if not token:
        return None
    row = db.execute(text("DELETE FROM login_selections WHERE token_hash = :h AND expires_at > now() RETURNING account_id"),
                     {"h": _hash_token(token)}).first()
    db.commit()
    return row[0] if row else None


# ----------------------------------------------------- current session --

def session_membership(db: Session, token: Optional[str]) -> Optional[Users]:
    """The users row behind a session token (None if absent)."""
    if not token:
        return None
    return (
        db.query(Users).join(Sessions, Sessions.user_id == Users.id)
        .filter(Sessions.token_hash == security._hash_session_token(token), Sessions.hospital_id == Users.hospital_id)
        .first()
    )


def is_support_session(db: Session, token: Optional[str]) -> bool:
    """True when the session was opened by a platform admin rather than by the hospital user."""
    if not token:
        return False
    return bool(db.query(Sessions.id).filter(Sessions.token_hash == security._hash_session_token(token),
                                             Sessions.platform_admin_id.isnot(None)).first())


def drop_account_sessions(db: Session, account_id: int) -> None:
    ids = [r[0] for r in db.query(Users.id).filter(Users.account_id == account_id).all()]
    if ids:
        db.query(Sessions).filter(Sessions.user_id.in_(ids)).delete(synchronize_session=False)
    db.commit()


def change_account_password(db: Session, account_id: int, new_password: str) -> None:
    account = db.query(Accounts).filter(Accounts.id == account_id).one()
    account.password_hash = security.hash_password(new_password)
    account.failed_attempts = 0
    db.commit()
