"""Patient Portal: central patient identity, hospital memberships, single-use QR activation, sessions, and
read-only prescription access.

Design rules (mirrors org_service / platform_service):
  * Identity lives in the CONTROL database (patient_accounts, patient_hospital_memberships, ...). It holds
    credentials and which hospital records an account may open - never clinical data.
  * Prescriptions and patient records are read from the hospital's OWN database, per request, only after the
    membership is verified server-side. The hospital is taken from the session's verified membership, never
    from a value the client could change; the patient reference always comes from the membership row.
  * A patient is NOT a hospital user: patient sessions use their own table and cookie, so a patient token can
    never satisfy a staff, group or platform dependency (and none of those cookies work here).
  * Tokens (activation / password reset) and session tokens are random; only their SHA-256 is stored.
"""
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import time
from datetime import timedelta
from typing import Optional

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

import security

logger = logging.getLogger(__name__)

PATIENT_COOKIE_NAME = os.getenv("PATIENT_SESSION_COOKIE_NAME", "hospai_patient_session")
PATIENT_SESSION_TTL_MINUTES = float(os.getenv("PATIENT_SESSION_TTL_MINUTES", "30"))
PATIENT_SESSION_TTL_SECONDS = int(round(PATIENT_SESSION_TTL_MINUTES * 60))
ACTIVATION_TTL_MINUTES = int(os.getenv("PATIENT_ACTIVATION_TTL_MINUTES", "15"))
RESET_TTL_MINUTES = int(os.getenv("PATIENT_RESET_TTL_MINUTES", "15"))
MIN_PASSWORD_LENGTH = 10
MAX_PASSWORD_BYTES = 72  # bcrypt ignores (and bcrypt 5 rejects) anything longer
MAX_FAILED_ATTEMPTS = 5
LOCKOUT_MINUTES = 15
# Failed attempts from one address inside this window are refused with 429 (works across processes: it counts audit rows).
THROTTLE_MAX_DENIED = 20
THROTTLE_WINDOW_MINUTES = 10
_LOGIN_ID_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # no 0/O/1/I/L: read aloud and typed by hand
_DUMMY_HASH = security.hash_password(secrets.token_urlsafe(16))
RX_STATUS_LABELS = {"pending": "Issued", "dispensed": "Dispensed", "partially_dispensed": "Partially dispensed", "cancelled": "Cancelled"}


class PortalError(Exception):
    """A refusal that is safe to show the caller."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message, self.status = message, status


def hash_token(token: str) -> str:
    return hashlib.sha256((token or "").encode()).hexdigest()


def new_token() -> str:
    return secrets.token_urlsafe(32)


def generate_login_id() -> str:
    chars = "".join(secrets.choice(_LOGIN_ID_ALPHABET) for _ in range(8))
    return f"PT-{chars[:4]}-{chars[4:]}"


def normalize_login_id(value: Optional[str]) -> str:
    return re.sub(r"\s+", "", (value or "")).upper()


def _normalize_phone(value: Optional[str]) -> str:
    return re.sub(r"\D+", "", value or "")


def _selection_secret() -> bytes:
    raw = os.getenv("PATIENT_PORTAL_SELECTION_SECRET") or os.getenv("JWT_SECRET") or os.getenv("DATABASE_URL") or "hospai-patient-portal-select"
    return hashlib.sha256(raw.encode()).digest()


def create_selection_token(account_ids: list[int], ttl_seconds: int = 300) -> str:
    exp = int(time.time()) + ttl_seconds
    payload = f"{','.join(str(i) for i in account_ids)}:{exp}"
    sig = hmac.new(_selection_secret(), payload.encode(), hashlib.sha256).hexdigest()
    return f"{payload}:{sig}"


def verify_selection_token(token: str, account_id: int) -> bool:
    try:
        ids_part, exp_part, sig = (token or "").split(":", 2)
        exp = int(exp_part)
        if exp < int(time.time()):
            return False
        expected = hmac.new(_selection_secret(), f"{ids_part}:{exp_part}".encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected):
            return False
        allowed = {int(x) for x in ids_part.split(",") if x}
        return account_id in allowed
    except Exception:
        return False


def validate_password(password: str, login_id: Optional[str] = None) -> Optional[str]:
    if not isinstance(password, str) or len(password) < MIN_PASSWORD_LENGTH:
        return f"Password must be at least {MIN_PASSWORD_LENGTH} characters long."
    if len(password.encode()) > MAX_PASSWORD_BYTES:
        return f"Password must be at most {MAX_PASSWORD_BYTES} bytes long."
    if not re.search(r"[A-Za-z]", password) or not re.search(r"\d", password):
        return "Password must contain at least one letter and one number."
    if login_id and normalize_login_id(login_id) in normalize_login_id(password):
        return "Password must not contain your Patient Login ID."
    return None


# ----------------------------------------------------------------- audit --

def audit(action: str, *, outcome: str = "allowed", account_id: Optional[int] = None, hospital_id: Optional[int] = None,
          actor: Optional[str] = None, details=None, ip: Optional[str] = None) -> None:
    """Own connection, so a denied attempt is recorded even though the request itself is rejected.
    `details` must never contain a password or token."""
    from database import SessionLocal
    payload = None
    if details is not None:
        try:
            payload = json.dumps(details, separators=(",", ":"), default=str)
        except Exception:
            payload = str(details)
    session = SessionLocal()
    try:
        session.execute(text("""
            INSERT INTO patient_audit_logs (patient_account_id, hospital_id, actor, action, outcome, details, ip_address)
            VALUES (:a, :h, :actor, :action, :o, :d, :ip)"""),
            {"a": account_id, "h": hospital_id, "actor": actor, "action": action, "o": outcome, "d": payload, "ip": (ip or "")[:100] or None})
        session.commit()
    except Exception:
        session.rollback()
        logger.exception("[patient-portal] audit write failed")
    finally:
        session.close()


def throttled(db: Session, ip: Optional[str]) -> bool:
    if not ip:
        return False
    count = db.execute(text("""
        SELECT count(*) FROM patient_audit_logs
        WHERE ip_address = :ip AND outcome = 'denied' AND created_at > now() - make_interval(mins => :m)"""),
        {"ip": ip[:100], "m": THROTTLE_WINDOW_MINUTES}).scalar()
    return (count or 0) >= THROTTLE_MAX_DENIED


# ------------------------------------------------------------- accounts --

def _find_accounts_by_phone(db: Session, phone: str) -> list[dict]:
    from database import db_session
    digits = _normalize_phone(phone)
    if len(digits) < 7:
        return []
    last10 = digits[-10:] if len(digits) >= 10 else None
    hospitals = db.execute(text("SELECT id, name FROM hospitals WHERE status = 'active' ORDER BY id")).fetchall()
    matches: dict[tuple[int, str], dict] = {}
    for h_id, h_name in hospitals:
        try:
            with db_session(hospital_id=h_id) as hdb:
                rows = _rows(hdb, """
                    SELECT patient_id, name, middle_name, last_name, age, gender
                    FROM patients
                    WHERE regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = :d
                       OR (:d10 IS NOT NULL
                           AND length(regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g')) >= 10
                           AND right(regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g'), 10) = :d10)
                    ORDER BY id""", {"d": digits, "d10": last10})
            for r in rows:
                full_name = " ".join(x for x in (r.get("name"), r.get("middle_name"), r.get("last_name")) if x) or None
                matches[(h_id, r["patient_id"])] = {
                    "hospital_id": h_id,
                    "hospital_name": h_name,
                    "uhid": r["patient_id"],
                    "patient_name": full_name,
                    "age": r.get("age"),
                    "gender": r.get("gender"),
                }
        except Exception:
            continue
    if not matches:
        return []
    acc_rows = db.execute(text("""
        SELECT a.id, a.patient_login_id, a.password_hash, a.account_status,
               a.locked_until IS NOT NULL AND a.locked_until > now() AS locked,
               m.hospital_id, m.hospital_patient_id
        FROM patient_hospital_memberships m
        JOIN patient_accounts a ON a.id = m.patient_account_id
        WHERE m.membership_status = 'active'
        ORDER BY a.id""")).fetchall()
    out: list[dict] = []
    seen_accounts: set[int] = set()
    for a_id, login_id, pw_hash, status, locked, h_id, hp_id in acc_rows:
        info = matches.get((h_id, hp_id))
        if not info or a_id in seen_accounts:
            continue
        seen_accounts.add(a_id)
        out.append({
            "account_id": a_id,
            "patient_login_id": login_id,
            "password_hash": pw_hash,
            "account_status": status,
            "locked": bool(locked),
            **info,
        })
    return out


def authenticate(db: Session, login_id: str, password: str):
    """Account id | None for bad credentials | {'error': ...} | {'choose_patient': True, 'candidates': [...]}."""
    row = db.execute(text("""
        SELECT id, password_hash, account_status, locked_until IS NOT NULL AND locked_until > now() AS locked
        FROM patient_accounts WHERE lower(patient_login_id) = lower(:l)"""), {"l": normalize_login_id(login_id)}).first()
    if not row:
        candidates = _find_accounts_by_phone(db, login_id)
        if not candidates:
            security.verify_password(password or "", _DUMMY_HASH)  # same cost whether or not the ID exists
            return None
        verified: list[dict] = []
        failed_ids: list[int] = []
        block_err: Optional[str] = None
        for cand in candidates:
            if cand["locked"]:
                block_err = "Too many failed attempts. Try again later."
                continue
            if security.verify_password(password or "", cand["password_hash"] or ""):
                if cand["account_status"] != "active":
                    block_err = "This account is not active. Please contact your hospital."
                    continue
                verified.append(cand)
            else:
                failed_ids.append(cand["account_id"])
        if verified:
            if len(verified) == 1:
                aid = verified[0]["account_id"]
                db.execute(text("UPDATE patient_accounts SET failed_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = :i"), {"i": aid})
                db.commit()
                return aid
            return {"choose_patient": True, "candidates": verified}
        if failed_ids:
            for aid in failed_ids:
                db.execute(text("""
                    UPDATE patient_accounts SET failed_attempts = failed_attempts + 1,
                           locked_until = CASE WHEN failed_attempts + 1 >= :n THEN now() + make_interval(mins => :m) ELSE locked_until END
                    WHERE id = :i"""), {"i": aid, "n": MAX_FAILED_ATTEMPTS, "m": LOCKOUT_MINUTES})
            db.commit()
            return None
        return {"error": block_err} if block_err else None
    account_id, password_hash, status, locked = row
    if locked:
        return {"error": "Too many failed attempts. Try again later."}
    if not security.verify_password(password or "", password_hash or ""):
        db.execute(text("""
            UPDATE patient_accounts SET failed_attempts = failed_attempts + 1,
                   locked_until = CASE WHEN failed_attempts + 1 >= :n THEN now() + make_interval(mins => :m) ELSE locked_until END
            WHERE id = :i"""), {"i": account_id, "n": MAX_FAILED_ATTEMPTS, "m": LOCKOUT_MINUTES})
        db.commit()
        return None
    if status != "active":
        return {"error": "This account is not active. Please contact your hospital."}
    db.execute(text("UPDATE patient_accounts SET failed_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = :i"),
               {"i": account_id})
    db.commit()
    return account_id


def _insert_account(db: Session, password: str, preferred_login_id: Optional[str] = None) -> tuple[int, str]:
    password_hash = security.hash_password(password)
    preferred = normalize_login_id(preferred_login_id)
    candidates = ([preferred] if preferred else []) + [generate_login_id() for _ in range(8)]
    for login_id in candidates:
        try:
            with db.begin_nested():
                account_id = db.execute(text("""
                    INSERT INTO patient_accounts (patient_login_id, password_hash, terms_accepted_at)
                    VALUES (:l, :p, now()) RETURNING id"""), {"l": login_id, "p": password_hash}).scalar()
            return account_id, login_id
        except IntegrityError:
            continue
    raise PortalError("Could not create the account. Please try again.", 500)


def set_password(db: Session, account_id: int, new_password: str) -> None:
    db.execute(text("""
        UPDATE patient_accounts SET password_hash = :p, must_change_password = FALSE, failed_attempts = 0,
               locked_until = NULL, updated_at = now() WHERE id = :i"""),
               {"p": security.hash_password(new_password), "i": account_id})


# ---------------------------------------------------------------- tokens --

def membership_row(db: Session, hospital_id: int, hospital_patient_id: str) -> Optional[dict]:
    row = db.execute(text("""
        SELECT m.id, m.patient_account_id, m.membership_status, m.linked_at, m.revoked_at, a.patient_login_id
        FROM patient_hospital_memberships m JOIN patient_accounts a ON a.id = m.patient_account_id
        WHERE m.hospital_id = :h AND m.hospital_patient_id = :p"""), {"h": hospital_id, "p": hospital_patient_id}).first()
    return dict(row._mapping) if row else None


def issue_token(db: Session, *, purpose: str, hospital_id: int, hospital_patient_id: str, created_by: str,
                account_id: Optional[int] = None) -> dict:
    """Create a fresh single-use token; any earlier live token for the same patient and purpose is revoked, so at
    most one is ever valid. Returns the plaintext token ONCE (only its hash is stored)."""
    ttl = ACTIVATION_TTL_MINUTES if purpose == "activation" else RESET_TTL_MINUTES
    db.execute(text("""
        UPDATE patient_activation_tokens SET revoked_at = now()
        WHERE hospital_id = :h AND hospital_patient_id = :p AND purpose = :pu AND used_at IS NULL AND revoked_at IS NULL"""),
               {"h": hospital_id, "p": hospital_patient_id, "pu": purpose})
    token = new_token()
    row = db.execute(text("""
        INSERT INTO patient_activation_tokens (purpose, token_hash, hospital_id, hospital_patient_id, patient_account_id, expires_at, created_by)
        VALUES (:pu, :th, :h, :p, :a, now() + make_interval(mins => :ttl), :by) RETURNING id, expires_at"""),
        {"pu": purpose, "th": hash_token(token), "h": hospital_id, "p": hospital_patient_id, "a": account_id, "ttl": ttl, "by": created_by}).first()
    db.commit()
    return {"token": token, "token_id": row[0], "expires_at": row[1]}


def pending_token(db: Session, hospital_id: int, hospital_patient_id: str) -> Optional[dict]:
    row = db.execute(text("""
        SELECT id, purpose, expires_at FROM patient_activation_tokens
        WHERE hospital_id = :h AND hospital_patient_id = :p AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
        ORDER BY id DESC LIMIT 1"""), {"h": hospital_id, "p": hospital_patient_id}).first()
    return dict(row._mapping) if row else None


def revoke_token(db: Session, hospital_id: int, hospital_patient_id: str, token_id: int) -> bool:
    result = db.execute(text("""
        UPDATE patient_activation_tokens SET revoked_at = now()
        WHERE id = :i AND hospital_id = :h AND hospital_patient_id = :p AND used_at IS NULL AND revoked_at IS NULL"""),
                        {"i": token_id, "h": hospital_id, "p": hospital_patient_id})
    db.commit()
    return result.rowcount > 0


def inspect_token(db: Session, token: str, purpose: Optional[str] = None) -> Optional[dict]:
    """What the activation page may show before the patient proceeds: the hospital and whether the token is live.
    No clinical data, no database ids beyond what the page needs."""
    row = db.execute(text("""
        SELECT t.purpose, h.name AS hospital_name, t.hospital_id, t.hospital_patient_id
        FROM patient_activation_tokens t JOIN hospitals h ON h.id = t.hospital_id
        WHERE t.token_hash = :th AND t.used_at IS NULL AND t.revoked_at IS NULL AND t.expires_at > now()
          AND h.status = 'active' AND (:pu IS NULL OR t.purpose = :pu)"""), {"th": hash_token(token), "pu": purpose}).first()
    return dict(row._mapping) if row else None


def _consume(db: Session, token: str, purpose: str) -> dict:
    """Atomically mark the token used. Two concurrent requests can never both succeed. The caller commits (or rolls
    back, un-using the token) together with the rest of its work."""
    row = db.execute(text("""
        UPDATE patient_activation_tokens SET used_at = now()
        WHERE token_hash = :th AND purpose = :pu AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
          AND EXISTS (SELECT 1 FROM hospitals h WHERE h.id = patient_activation_tokens.hospital_id AND h.status = 'active')
        RETURNING id, hospital_id, hospital_patient_id, patient_account_id, created_by"""), {"th": hash_token(token), "pu": purpose}).first()
    if not row:
        raise PortalError("This activation link is invalid, expired or already used. Ask the hospital for a new QR code.", 400)
    return dict(row._mapping)


def _attach_membership(db: Session, account_id: int, tok: dict) -> str:
    """Link the account to the hospital record. Returns 'linked' or 'relinked'. Refuses to touch an ACTIVE membership
    (a second account for the same hospital record), and never reactivates anything except via this explicit token."""
    existing = membership_row(db, tok["hospital_id"], tok["hospital_patient_id"])
    if existing and existing["membership_status"] == "active":
        raise PortalError("This hospital record is already linked to a patient account.", 409)
    already = db.execute(text("""
        SELECT membership_status FROM patient_hospital_memberships WHERE patient_account_id = :a AND hospital_id = :h"""),
                         {"a": account_id, "h": tok["hospital_id"]}).scalar()
    if already == "active":
        raise PortalError("Your account is already linked to a record at this hospital.", 409)
    if existing:  # revoked history row: reassigned only because a Hospital Super Admin issued this token
        if already and existing["patient_account_id"] != account_id:
            raise PortalError("Your account already has a membership entry at this hospital. Please contact the hospital.", 409)
        db.execute(text("""
            UPDATE patient_hospital_memberships SET patient_account_id = :a, membership_status = 'active', linked_at = now(),
                   revoked_at = NULL, revoked_by = NULL, updated_at = now() WHERE id = :i"""), {"a": account_id, "i": existing["id"]})
        return "relinked"
    if already == "revoked":
        raise PortalError("Your account's previous link at this hospital was revoked. Please contact the hospital.", 409)
    db.execute(text("""
        INSERT INTO patient_hospital_memberships (patient_account_id, hospital_id, hospital_patient_id)
        VALUES (:a, :h, :p)"""), {"a": account_id, "h": tok["hospital_id"], "p": tok["hospital_patient_id"]})
    return "linked"


def activate_new_account(db: Session, token: str, password: str) -> dict:
    try:
        tok = _consume(db, token, "activation")
        account_id, login_id = _insert_account(db, password, preferred_login_id=tok["hospital_patient_id"])
        outcome = _attach_membership(db, account_id, tok)
        db.commit()
    except Exception:
        db.rollback()
        raise
    return {"account_id": account_id, "patient_login_id": login_id, "hospital_id": tok["hospital_id"], "outcome": outcome}


def activate_existing_account(db: Session, token: str, account_id: int) -> dict:
    """Add a hospital to an account the caller has JUST authenticated with its password (never matched by name/DOB/phone)."""
    try:
        tok = _consume(db, token, "activation")
        outcome = _attach_membership(db, account_id, tok)
        db.commit()
    except Exception:
        db.rollback()
        raise
    return {"account_id": account_id, "hospital_id": tok["hospital_id"], "outcome": outcome}


def complete_password_reset(db: Session, token: str, new_password: str) -> int:
    try:
        tok = _consume(db, token, "password_reset")
        account_id = tok["patient_account_id"]
        membership = membership_row(db, tok["hospital_id"], tok["hospital_patient_id"])
        if not account_id or not membership or membership["membership_status"] != "active" or membership["patient_account_id"] != account_id:
            raise PortalError("This reset link is no longer valid.", 400)
        login_id = db.execute(text("SELECT patient_login_id FROM patient_accounts WHERE id = :i"), {"i": account_id}).scalar()
        error = validate_password(new_password, login_id)
        if error:
            raise PortalError(error, 400)
        set_password(db, account_id, new_password)
        db.execute(text("DELETE FROM patient_sessions WHERE patient_account_id = :i"), {"i": account_id})
        db.commit()
    except Exception:
        db.rollback()
        raise
    return account_id


def revoke_membership(db: Session, hospital_id: int, hospital_patient_id: str, revoked_by: str) -> Optional[int]:
    """Immediately closes access. Returns the account id, or None when there was no active membership."""
    row = db.execute(text("""
        UPDATE patient_hospital_memberships SET membership_status = 'revoked', revoked_at = now(), revoked_by = :by, updated_at = now()
        WHERE hospital_id = :h AND hospital_patient_id = :p AND membership_status = 'active' RETURNING patient_account_id"""),
                     {"h": hospital_id, "p": hospital_patient_id, "by": revoked_by}).first()
    if not row:
        db.rollback()
        return None
    db.execute(text("UPDATE patient_sessions SET active_hospital_id = NULL WHERE patient_account_id = :a AND active_hospital_id = :h"),
               {"a": row[0], "h": hospital_id})
    db.execute(text("""
        UPDATE patient_activation_tokens SET revoked_at = now()
        WHERE hospital_id = :h AND hospital_patient_id = :p AND used_at IS NULL AND revoked_at IS NULL"""), {"h": hospital_id, "p": hospital_patient_id})
    db.commit()
    return row[0]


# -------------------------------------------------------------- sessions --

def create_session(db: Session, account_id: int, ip: Optional[str], user_agent: Optional[str]):
    db.execute(text("DELETE FROM patient_sessions WHERE expires_at <= now()"))
    token = secrets.token_urlsafe(32)
    expires_at = security._now_utc() + timedelta(seconds=PATIENT_SESSION_TTL_SECONDS)
    db.execute(text("""
        INSERT INTO patient_sessions (patient_account_id, token_hash, expires_at, ip_address, user_agent)
        VALUES (:a, :h, :e, :ip, :ua)"""), {"a": account_id, "h": hash_token(token), "e": expires_at, "ip": (ip or "")[:100] or None, "ua": (user_agent or "")[:300] or None})
    db.commit()
    return token, expires_at


def list_memberships(db: Session, account_id: int) -> list[dict]:
    """Active memberships in active hospitals - the only hospitals this account may open."""
    rows = db.execute(text("""
        SELECT h.id AS hospital_id, h.code AS hospital_code, h.name AS hospital_name, m.hospital_patient_id, m.linked_at
        FROM patient_hospital_memberships m JOIN hospitals h ON h.id = m.hospital_id
        WHERE m.patient_account_id = :a AND m.membership_status = 'active' AND h.status = 'active'
        ORDER BY h.name, h.id"""), {"a": account_id}).fetchall()
    return [dict(r._mapping) for r in rows]


def get_session(db: Session, token: Optional[str], extend: bool = True) -> Optional[dict]:
    """The signed-in patient with their memberships and ACTIVE hospital, or None. The active hospital is re-validated
    against the live memberships on every call, so a revoked membership stops working at once."""
    if not token:
        return None
    row = db.execute(text("""
        SELECT s.id, s.active_hospital_id, a.id, a.patient_login_id, a.account_status, a.must_change_password
        FROM patient_sessions s JOIN patient_accounts a ON a.id = s.patient_account_id
        WHERE s.token_hash = :h AND s.expires_at > now()"""), {"h": hash_token(token)}).first()
    if not row:
        return None
    session_id, active_hospital_id, account_id, login_id, status, must_change = row
    if status != "active":
        db.execute(text("DELETE FROM patient_sessions WHERE id = :i"), {"i": session_id})
        db.commit()
        return None
    if extend:
        db.execute(text("UPDATE patient_sessions SET expires_at = :e, last_seen = now() WHERE id = :i AND expires_at > now()"),
                   {"e": security._now_utc() + timedelta(seconds=PATIENT_SESSION_TTL_SECONDS), "i": session_id})
        db.commit()
    memberships = list_memberships(db, account_id)
    active = next((m for m in memberships if m["hospital_id"] == active_hospital_id), None) or (memberships[0] if memberships else None)
    return {"id": account_id, "session_id": session_id, "patient_login_id": login_id, "must_change_password": bool(must_change),
            "memberships": memberships, "active": active, "session_ttl_seconds": PATIENT_SESSION_TTL_SECONDS}


def delete_session(db: Session, token: Optional[str]) -> None:
    if token:
        db.execute(text("DELETE FROM patient_sessions WHERE token_hash = :h"), {"h": hash_token(token)})
        db.commit()


def drop_account_sessions(db: Session, account_id: int, keep_token: Optional[str] = None) -> int:
    result = db.execute(text("DELETE FROM patient_sessions WHERE patient_account_id = :i AND token_hash <> :k"),
                        {"i": account_id, "k": hash_token(keep_token) if keep_token else ""})
    db.commit()
    return result.rowcount


def switch_hospital(db: Session, account_id: int, session_id: int, hospital_id: int) -> Optional[dict]:
    membership = next((m for m in list_memberships(db, account_id) if m["hospital_id"] == hospital_id), None)
    if not membership:
        return None
    db.execute(text("UPDATE patient_sessions SET active_hospital_id = :h WHERE id = :i AND patient_account_id = :a"),
               {"h": hospital_id, "i": session_id, "a": account_id})
    db.commit()
    return membership


# ------------------------------------------------------ hospital records --
# Everything below reads the HOSPITAL'S OWN database (database.db_session binds that hospital) and is keyed by the
# verified membership: `hospital_patient_id` always comes from the membership row, never from the request.

def _rows(db: Session, sql: str, params: dict) -> list[dict]:
    return [dict(r._mapping) for r in db.execute(text(sql), params).fetchall()]


def _rx_summary(row: dict) -> dict:
    status = row.get("status") or "pending"
    return {
        "id": row["id"], "prescription_no": row.get("prescription_no"), "date": (row.get("consultation_date") or row.get("created_at")),
        "created_at": row.get("created_at"), "doctor_name": row.get("doctor_name"), "department": row.get("department"),
        "status": status, "status_label": RX_STATUS_LABELS.get(status, status.replace("_", " ").title()),
        "is_current": status != "cancelled", "diagnosis": row.get("diagnosis"),
    }


def list_prescriptions(hospital_id: int, hospital_patient_id: str, limit: int = 100) -> list[dict]:
    from database import db_session
    with db_session(hospital_id=hospital_id) as hdb:
        rows = _rows(hdb, """
            SELECT id, prescription_no, consultation_date, created_at, doctor_name, department, status, diagnosis
            FROM prescriptions WHERE patient_id = :p AND hospital_id = :h
            ORDER BY COALESCE(consultation_date::timestamp, created_at) DESC, id DESC LIMIT :n""",
                    {"p": hospital_patient_id, "h": hospital_id, "n": max(1, min(int(limit), 500))})
    return [_rx_summary(r) for r in rows]


def get_prescription(hospital_id: int, hospital_patient_id: str, prescription_id: int) -> Optional[dict]:
    """One prescription, only if it belongs to this patient at this hospital. Anything else is None (-> 404), so a
    guessed or tampered id reveals nothing about other patients' records."""
    from database import db_session
    with db_session(hospital_id=hospital_id) as hdb:
        rx = _rows(hdb, """
            SELECT id, prescription_no, consultation_date, consultation_time, created_at, doctor_name, department, status,
                   diagnosis, lab_tests, advice, follow_up_date, visit_type, patient_name,
                   lab_fbs, lab_ppbs, lab_hba1c, lab_tchol, lab_ldl, lab_tgl, lab_vitd
            FROM prescriptions WHERE id = :i AND patient_id = :p AND hospital_id = :h""",
                   {"i": int(prescription_id), "p": hospital_patient_id, "h": hospital_id})
        if not rx:
            return None
        rx = rx[0]
        meds = _rows(hdb, """
            SELECT medicine_name, dosage, frequency, duration, instructions FROM prescription_medicines
            WHERE prescription_id = :i ORDER BY id""", {"i": rx["id"]})
        if not meds:  # pharmacy-style prescriptions keep their lines in prescription_items
            meds = _rows(hdb, """
                SELECT medicine_name, COALESCE(NULLIF(dosage, ''), strength) AS dosage,
                       COALESCE(NULLIF(frequency, ''), NULLIF(concat_ws('-', morning, afternoon, night), '')) AS frequency,
                       duration, concat_ws('; ', NULLIF(food_timing, ''), NULLIF(instructions, ''), NULLIF(remarks, '')) AS instructions
                FROM prescription_items WHERE prescription_id = :i ORDER BY id""", {"i": rx["id"]})
        patient = _rows(hdb, """
            SELECT patient_id, name, middle_name, last_name, age, gender, dob FROM patients
            WHERE patient_id = :p AND hospital_id = :h""", {"p": hospital_patient_id, "h": hospital_id})
    patient = patient[0] if patient else {}
    detail = _rx_summary(rx)
    detail.update({
        "consultation_time": rx.get("consultation_time"), "visit_type": rx.get("visit_type"),
        "lab_tests": rx.get("lab_tests"), "advice": rx.get("advice"), "follow_up": rx.get("follow_up_date"),
        "labs": {k: rx.get(f"lab_{k}") for k in ("fbs", "ppbs", "hba1c", "tchol", "ldl", "tgl", "vitd") if rx.get(f"lab_{k}")},
        "medicines": [{"name": m["medicine_name"], "dosage": m.get("dosage"), "frequency": m.get("frequency"),
                       "duration": m.get("duration"), "instructions": m.get("instructions")} for m in meds],
        "patient": {"patient_id": patient.get("patient_id"), "name": " ".join(p for p in (patient.get("name"), patient.get("middle_name"), patient.get("last_name")) if p) or rx.get("patient_name"),
                    "age": patient.get("age"), "gender": patient.get("gender")},
        # The schema holds no doctor qualification or signature image for prescriptions, so these stay empty until it does.
        "doctor_qualification": None, "doctor_signature": None,
    })
    return detail


def patient_name(hospital_id: int, hospital_patient_id: str) -> Optional[str]:
    from database import db_session
    with db_session(hospital_id=hospital_id) as hdb:
        rows = _rows(hdb, "SELECT name, middle_name, last_name FROM patients WHERE patient_id = :p AND hospital_id = :h", {"p": hospital_patient_id, "h": hospital_id})
    if not rows:
        return None
    return " ".join(x for x in (rows[0].get("name"), rows[0].get("middle_name"), rows[0].get("last_name")) if x) or None


def patient_details(hospital_id: int, hospital_patient_id: str) -> Optional[dict]:
    """The patient's own registration details, read-only. Keyed by the verified membership, never by the request."""
    from database import db_session
    with db_session(hospital_id=hospital_id) as hdb:
        rows = _rows(hdb, """
            SELECT patient_id, name, middle_name, last_name, dob, age, gender, blood_group, marital_status, nationality,
                   phone, phone_country_code, email, address, allergies, allergy_status, weight, height,
                   emergency_contact, emergency_relation, emergency_mobile, emergency_country_code
            FROM patients WHERE patient_id = :p AND hospital_id = :h""", {"p": hospital_patient_id, "h": hospital_id})
    if not rows:
        return None
    r = rows[0]
    full = " ".join(x for x in (r.get("name"), r.get("middle_name"), r.get("last_name")) if x)
    return {
        "patient_id": r["patient_id"], "name": full or None, "dob": r.get("dob"), "age": r.get("age"), "gender": r.get("gender"),
        "blood_group": r.get("blood_group"), "marital_status": r.get("marital_status"), "nationality": r.get("nationality"),
        "phone": " ".join(x for x in (r.get("phone_country_code"), r.get("phone")) if x) or None, "email": r.get("email"),
        "address": r.get("address"), "allergies": r.get("allergies"), "weight": r.get("weight"), "height": r.get("height"),
        "emergency_name": r.get("emergency_contact"), "emergency_relation": r.get("emergency_relation"),
        "emergency_phone": " ".join(x for x in (r.get("emergency_country_code"), r.get("emergency_mobile")) if x) or None,
    }


def hospital_branding(hospital_id: int) -> dict:
    """The hospital's letterhead (title, logo as data URI) in the same shape the staff app's /api/branding/public uses,
    so the portal renders the identical prescription sheet."""
    from database import db_session
    import branding
    from routers.branding import _serialize
    with db_session(hospital_id=hospital_id) as hdb:
        return _serialize(branding.fetch_row(hdb, hospital_id), with_data=True)


def hospital_details(db: Session, hospital_id: int) -> dict:
    row = db.execute(text("SELECT id, code, name FROM hospitals WHERE id = :i"), {"i": hospital_id}).first()
    details = {"id": row[0], "code": row[1], "name": row[2]} if row else {"id": hospital_id, "name": None, "code": None}
    try:
        import branding
        brand = branding.get_branding(hospital_id) or {}
        details["title"] = brand.get("hospital_title") or details["name"]
        details["footer"] = brand.get("footer_text")
    except Exception:
        details["title"] = details["name"]
    return details


def prescription_pdf(hospital_id: int, hospital: dict, rx: dict) -> bytes:
    """Reuses the standard hospital-branded document renderer (export_utils.generate_pdf)."""
    from export_utils import generate_pdf

    def line(label, value):
        return f"**{label}:** {value}" if value not in (None, "") else None

    patient = rx.get("patient") or {}
    parts = [
        None if rx.get("is_current") else "**THIS PRESCRIPTION WAS CANCELLED BY THE DOCTOR AND IS NOT VALID.**",
        line("Hospital", hospital.get("title") or hospital.get("name")),
        line("Prescription No", rx.get("prescription_no")),
        line("Date", str(rx.get("date") or "")[:10]),
        line("Status", rx.get("status_label")),
        line("Doctor", rx.get("doctor_name")),
        line("Department", rx.get("department")),
        "",
        "## Patient",
        line("Name", patient.get("name")), line("Patient ID", patient.get("patient_id")),
        line("Age / Gender", " / ".join(str(v) for v in (patient.get("age"), patient.get("gender")) if v)),
        "",
        "## Diagnosis", rx.get("diagnosis") or "-", "",
        "## Medicines",
    ]
    meds = rx.get("medicines") or []
    for m in meds:
        detail = ", ".join(str(v) for v in (m.get("dosage"), m.get("frequency"), m.get("duration")) if v)
        parts.append(f"- **{m['name']}**" + (f" - {detail}" if detail else "") + (f" ({m['instructions']})" if m.get("instructions") else ""))
    if not meds:
        parts.append("-  No medicines recorded")
    if rx.get("lab_tests"):
        parts += ["", "## Tests advised", rx["lab_tests"]]
    if rx.get("advice"):
        parts += ["", "## Advice", rx["advice"]]
    if rx.get("follow_up"):
        parts += ["", "## Follow-up", f"Follow-up on {str(rx['follow_up'])[:10]}"]
    parts += ["", "This is a read-only copy issued through the HospAI Patient Portal. Only your doctor can change a prescription."]
    body = "\n".join(p for p in parts if p is not None)
    return generate_pdf(patient.get("name") or "", "prescription", body, hospital_id=hospital_id)


def recent_activity(db: Session, account_id: int, limit: int = 8) -> list[dict]:
    rows = db.execute(text("""
        SELECT action, outcome, created_at FROM patient_audit_logs
        WHERE patient_account_id = :a AND outcome = 'allowed' AND action IN ('login','logout','prescription.view','prescription.pdf','password.changed','hospital.switch','activation.completed')
        ORDER BY id DESC LIMIT :n"""), {"a": account_id, "n": limit}).fetchall()
    return [dict(r._mapping) for r in rows]



# ------------------------------------------------------------- surveys --
# Feedback surveys the hospital has queued for this patient (Patient Reach AI > Survey Management). The patient answers
# them here and the response is stored exactly like a staff-recorded one, so it shows in Survey Reports (channel
# "Patient portal"). Ownership is always the verified membership's patient id, never anything from the request.

def list_surveys(hospital_id: int, hospital_patient_id: str) -> list[dict]:
    from database import db_session
    with db_session(hospital_id=hospital_id) as hdb:
        return _rows(hdb, """
            SELECT r.id, t.name AS survey_name, t.survey_type, r.status, r.doctor_name, r.department, r.created_at,
                   r.completed_at, resp.overall_rating::float AS overall_rating
            FROM reach_survey_requests r
            JOIN reach_survey_templates t ON t.id = r.template_id
            LEFT JOIN reach_survey_responses resp ON resp.request_id = r.id
            WHERE r.hospital_id = :h AND r.patient_id = :p AND r.delivery_channel = 'PATIENT_PORTAL' AND r.status IN ('NOT_SENT', 'PENDING', 'COMPLETED')
            ORDER BY (r.status = 'COMPLETED'), r.created_at DESC, r.id DESC LIMIT 100""",
                     {"h": hospital_id, "p": hospital_patient_id})


def get_survey(hospital_id: int, hospital_patient_id: str, request_id: int) -> Optional[dict]:
    """A survey that is still open for this patient, with its questions; anything else is None (-> 404)."""
    import patient_reach as pr
    from database import db_session
    with db_session(hospital_id=hospital_id) as hdb:
        req = _rows(hdb, """
            SELECT r.id, r.template_id, r.status, r.doctor_name, r.department, t.name AS survey_name, t.description
            FROM reach_survey_requests r JOIN reach_survey_templates t ON t.id = r.template_id
            WHERE r.id = :i AND r.patient_id = :p AND r.hospital_id = :h AND r.delivery_channel = 'PATIENT_PORTAL'""",
                    {"i": int(request_id), "p": hospital_patient_id, "h": hospital_id})
        if not req:
            return None
        req = req[0]
        req["questions"] = [{"id": q["id"], "question_text": q["question_text"], "question_type": q["question_type"],
                             "options": q["options"], "is_required": q["is_required"]}
                            for q in pr.template_questions(hdb, req["template_id"])]
    return req


def submit_survey(hospital_id: int, hospital_patient_id: str, request_id: int, payload: dict) -> dict:
    import patient_reach as pr
    from database import db_session
    with db_session(hospital_id=hospital_id) as hdb:
        owned = _rows(hdb, "SELECT id, status FROM reach_survey_requests WHERE id = :i AND patient_id = :p AND hospital_id = :h",
                      {"i": int(request_id), "p": hospital_patient_id, "h": hospital_id})
        if not owned:
            raise ValueError("Survey not found.")
        if owned[0]["status"] == "COMPLETED":
            raise ValueError("You have already answered this survey. Thank you!")
        if owned[0]["status"] == "CANCELLED":
            raise ValueError("This survey is no longer available.")
        return pr.create_survey_response(hdb, hospital_id, {
            "request_id": int(request_id), "overall_rating": payload.get("overall_rating"), "comments": payload.get("comments"),
            "answers": payload.get("answers") or [], "channel": "PATIENT_PORTAL",
        }, "patient-portal")


# ------------------------------------------------------------ visibility --
# The hospital decides what its patients see in the portal. Everything is visible until an admin switches it off, and
# a hidden section / field is never sent to the browser at all (not merely hidden by the page).

DEFAULT_VISIBILITY = {
    "sections": {"prescriptions": True, "bills": True, "surveys": True, "details": True,
                 "lab_reports": False, "appointments": False, "vitals": False, "pharmacy": False, "discharge": False},
    "detail_fields": {"age_gender": True, "dob": True, "blood_group": True, "body": True, "phone": True, "email": True,
                      "marital_status": True, "nationality": True, "allergies": True, "emergency": True},
    "bill_options": {"items": True, "payments": True},
}
_DETAIL_FIELD_KEYS = {
    "age_gender": ("age", "gender"), "dob": ("dob",), "blood_group": ("blood_group",), "body": ("weight", "height"),
    "phone": ("phone",), "email": ("email",), "marital_status": ("marital_status",), "nationality": ("nationality",),
    "allergies": ("allergies",), "emergency": ("emergency_name", "emergency_relation", "emergency_phone"),
}


def merge_visibility(stored: Optional[dict]) -> dict:
    out = {group: dict(values) for group, values in DEFAULT_VISIBILITY.items()}
    for group, values in (stored or {}).items():
        if group in out and isinstance(values, dict):
            for key, flag in values.items():
                if key in out[group]:
                    out[group][key] = bool(flag)
    return out


def read_visibility(db: Session, hospital_id: int) -> dict:
    import json
    row = db.execute(text("SELECT value FROM patient_portal_settings WHERE hospital_id = :h AND key = 'visibility'"), {"h": hospital_id}).first()
    try:
        return merge_visibility(json.loads(row[0]) if row else None)
    except (ValueError, TypeError):
        return merge_visibility(None)


def get_visibility(hospital_id: int) -> dict:
    from database import db_session
    with db_session(hospital_id=hospital_id) as hdb:
        return read_visibility(hdb, hospital_id)


def save_visibility(db: Session, hospital_id: int, data: dict, username: Optional[str]) -> dict:
    import json
    merged = merge_visibility(data)
    db.execute(text("""
        INSERT INTO patient_portal_settings (hospital_id, key, value, updated_by, updated_at)
        VALUES (:h, 'visibility', :v, :u, CURRENT_TIMESTAMP)
        ON CONFLICT (hospital_id, key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = CURRENT_TIMESTAMP"""),
               {"h": hospital_id, "v": json.dumps(merged), "u": username})
    db.commit()
    return merged


def filter_details(details: Optional[dict], vis: dict) -> Optional[dict]:
    if not details:
        return details
    if not vis["sections"]["details"]:
        return None
    out = dict(details)
    for field, keys in _DETAIL_FIELD_KEYS.items():
        if not vis["detail_fields"].get(field, True):
            for k in keys:
                out[k] = None
    return out


# Optional record lists a hospital can choose to share with patients (all off until the hospital switches them on).
RECORD_KINDS = {
    "lab_reports": ("Lab & Imaging Reports", ["Date", "Order", "Test", "Department", "Status", "Report"],
        """SELECT o.created_at, o.order_no, oi.service_name, oi.department_type, oi.progress_status,
                  COALESCE((SELECT r.status FROM diag_reports r WHERE r.order_item_id = oi.id ORDER BY r.version DESC LIMIT 1), 'Pending')
           FROM diag_orders o JOIN diag_order_items oi ON oi.order_id = o.id
           WHERE o.patient_id = :p AND oi.cancelled_at IS NULL ORDER BY o.created_at DESC, oi.id LIMIT 300"""),
    "appointments": ("Appointments & Visits", ["Date", "Token", "Visit type", "Department", "Doctor", "Status"],
        """SELECT appointment_date, COALESCE(CAST(token_no AS TEXT), '—'), visit_type, COALESCE(department, '—'), COALESCE(doctor_name, '—'), status
           FROM appointments WHERE patient_id = :p ORDER BY appointment_date DESC LIMIT 300"""),
    "vitals": ("Vitals", ["Recorded at", "BP", "Pulse (bpm)", "Temp (°F)", "SpO2 (%)", "Weight (kg)", "Height (cm)"],
        """SELECT COALESCE(recorded_at, record_time, created_at), COALESCE(bp, '—'), pulse, temperature, spo2, weight, height
           FROM patient_vitals WHERE patient_id = :p ORDER BY COALESCE(recorded_at, record_time, created_at) DESC LIMIT 300"""),
    "pharmacy": ("Pharmacy Purchases", ["Date", "Medicine", "Qty", "Amount", "GST / Tax", "Total"],
        """SELECT ps.sold_at, ps.medicine_name, ps.quantity, ps.amount,
                  ROUND(CAST(CASE WHEN i.subtotal > 0 AND i.tax > 0 THEN (ps.amount / i.subtotal) * i.tax ELSE COALESCE(i.tax, 0) END AS NUMERIC), 2),
                  ROUND(CAST(ps.amount + CASE WHEN i.subtotal > 0 AND i.tax > 0 THEN (ps.amount / i.subtotal) * i.tax ELSE COALESCE(i.tax, 0) END AS NUMERIC), 2)
           FROM pharmacy_sales ps LEFT JOIN invoices i ON i.id = ps.invoice_id
           WHERE ps.patient_id = :p ORDER BY ps.sold_at DESC LIMIT 300"""),
    "discharge": ("Admissions & Discharge", ["Admission", "Admitted", "Discharged", "Ward / Bed", "Doctor"],
        """SELECT 'ADM-' || a.id, a.admission_date, COALESCE(CAST(a.discharge_date AS TEXT), 'Admitted'),
                  COALESCE(ba.ward, '') || CASE WHEN ba.bed_no IS NOT NULL THEN ' / ' || ba.bed_no ELSE '' END, COALESCE(ba.assigned_doctor, '')
           FROM admissions a
           LEFT JOIN LATERAL (SELECT ward, bed_no, assigned_doctor FROM bed_allocations WHERE admission_id = a.id
                              ORDER BY (status = 'active') DESC, allocated_at DESC LIMIT 1) ba ON TRUE
           WHERE a.patient_id = :p AND COALESCE(a.notes, '') != 'Initial registration' ORDER BY a.admission_date DESC LIMIT 300"""),
}


def list_records(hospital_id: int, hospital_patient_id: str, kind: str) -> dict:
    from database import db_session
    title, columns, sql = RECORD_KINDS[kind]
    with db_session(hospital_id=hospital_id) as hdb:
        rows = hdb.execute(text(sql), {"p": hospital_patient_id}).fetchall()

    def fmt(v):
        if v is None:
            return ""
        if hasattr(v, "hour"):
            return v.isoformat(sep=" ", timespec="minutes")
        if hasattr(v, "isoformat"):
            return v.isoformat()
        if isinstance(v, float):
            return round(v, 2)
        if hasattr(v, "as_tuple"):  # Decimal
            return float(v)
        return v
    return {"title": title, "columns": columns, "rows": [[fmt(c) for c in r] for r in rows]}


def list_bills(hospital_id: int, hospital_patient_id: str, vis: dict) -> dict:
    """Every bill of the verified patient with its items and payments, shaped like the staff 'Bills & Payments' bills."""
    import billing_service as bs
    from database import db_session
    with db_session(hospital_id=hospital_id) as hdb:
        data = bs.get_patient_bills_and_history(hdb, hospital_patient_id)
    if (data.get("patient") or {}).get("patient_id") != hospital_patient_id:
        return {"bills": [], "patient": None}
    opts = vis["bill_options"]
    bills = []
    for b in data["bills"]:
        keep = {k: b.get(k) for k in ("id", "invoice_no", "module", "date", "created_at", "total_amount", "paid_amount", "due_amount",
                                      "payment_status", "subtotal", "discount", "tax", "doctor_name", "referral_source", "payment_mode")}
        keep["items"] = b.get("items") if opts["items"] else []
        keep["payments"] = [{k: p.get(k) for k in ("receipt_no", "payment_mode", "reference", "amount", "created_at")} for p in (b.get("payments") or [])] if opts["payments"] else []
        bills.append(keep)
    pat = data["patient"]
    patient = {"patient_id": pat["patient_id"], "name": pat.get("name")}
    if vis["detail_fields"]["age_gender"]:
        patient.update(age=pat.get("age"), gender=pat.get("gender"))
    if vis["detail_fields"]["phone"]:
        patient["phone"] = pat.get("phone")
    return {"bills": bills, "patient": patient}
