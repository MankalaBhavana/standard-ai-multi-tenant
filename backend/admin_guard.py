"""Rules for who may create / change / disable which hospital user, plus the admin audit trail.

Hospital Super Admin  - full control of users, roles and permissions inside their own hospital.
Hospital Admin / any other login holding the admin.users.* permissions - may manage ordinary
(`normal`) users only: they cannot create, promote, edit, deactivate or delete a Super Admin or
another Admin, cannot hand out an elevated role or `access_role`, and cannot change their own
role, permissions or status.

Every decision, allowed or denied, is written to `admin_audit_log` for that hospital. The audit row
is written on its own connection so a denied attempt is kept even though the request is rejected.
"""
import json
from typing import Optional

from fastapi import HTTPException

import security
from database import SessionLocal
from models import AdminAuditLog

ELEVATED_TYPES = ("super_admin", "admin")


def record(actor: Optional[dict], hospital_id: Optional[int], action: str, *, outcome: str = "allowed",
           target: Optional[str] = None, details=None, ip: Optional[str] = None,
           actor_user_id: Optional[int] = None, actor_account_id: Optional[int] = None) -> None:
    payload = None
    if details is not None:
        try:
            payload = json.dumps(details, separators=(",", ":"), default=str)
        except Exception:
            payload = str(details)
    import tenancy
    # The audit row belongs to the hospital's own database (or the control database when no hospital applies).
    session = SessionLocal(bind=tenancy.engine_for_hospital(hospital_id)) if hospital_id else SessionLocal()
    try:
        session.add(AdminAuditLog(
            hospital_id=hospital_id, actor_user_id=actor_user_id, actor_account_id=actor_account_id,
            actor_username=(actor or {}).get("username"), action=action, outcome=outcome,
            target=target, details=payload, ip_address=ip,
        ))
        session.commit()
    except Exception:  # an unwritable audit row must never mask the real response, but never be silent
        session.rollback()
        import logging
        logging.getLogger(__name__).exception("admin audit write failed: %s %s", action, outcome)
    finally:
        session.close()


def _type(value) -> str:
    return str(value or "").strip().lower()


def _same_person(actor: dict, target) -> bool:
    return bool(target) and _type(actor.get("username")) == _type(_get(target, "username"))


def _get(row, key):
    if row is None:
        return None
    try:
        return row[key]
    except Exception:
        return getattr(row, key, None)


def enforce(actor: dict, hospital_id: int, action: str, *, target=None, ip: Optional[str] = None,
            new_user_type: Optional[str] = None, new_access_role: Optional[str] = None,
            module_access_changed: bool = False, new_status: Optional[str] = None) -> None:
    """Raise 403 (and audit the attempt) if `actor` may not perform this change in `hospital_id`.

    `target` is the existing user row (None when creating). `new_*` are the values the request asks
    for (None = not being changed).
    """
    if _type(actor.get("user_type")) == "super_admin":
        return

    target_type = _type(_get(target, "user_type")) or "normal"
    reason = None
    if target is not None and target_type in ELEVATED_TYPES:
        reason = "Only a Super Admin can manage Super Admin and Admin accounts."
    elif new_user_type is not None and _type(new_user_type) != "normal" and _type(new_user_type) != target_type:
        reason = "Only a Super Admin can assign the Admin or Super Admin role."
    elif new_access_role is not None and _type(new_access_role) != _type(_get(target, "access_role")):
        reason = "Only a Super Admin can change an account's access role."
    elif _same_person(actor, target) and (
        (new_user_type is not None and _type(new_user_type) != target_type)
        or module_access_changed
        or (new_status is not None and _type(new_status) != _type(_get(target, "status")))
    ):
        reason = "You cannot change your own role, permissions or status."

    if reason:
        record(actor, hospital_id, action, outcome="denied",
               target=str(_get(target, "employee_id") or ""), details={"reason": reason,
               "requested_user_type": new_user_type, "requested_access_role": new_access_role}, ip=ip)
        raise HTTPException(status_code=403, detail={"error": "Forbidden", "message": reason})


def enforce_edit_rights(actor: dict, hospital_id: int, action: str, payload: dict, *, target=None,
                        ip: Optional[str] = None) -> None:
    """Only an Admin or Super Admin may tick or untick the edit rights, and an Admin not on their own login."""
    changed = [column for column in security.EDIT_RIGHTS
               if column in payload and bool(payload[column]) != bool(_get(target, column))]
    if not changed or _type(actor.get("user_type")) == "super_admin":
        return
    reason = None
    if _type(actor.get("user_type")) != "admin":
        reason = "Only an Admin or Super Admin can grant permission to edit bills or registration dates."
    elif _same_person(actor, target):
        reason = "You cannot change your own role, permissions or status."
    if reason:
        record(actor, hospital_id, action, outcome="denied", target=str(_get(target, "employee_id") or ""),
               details={"reason": reason, "rights": changed}, ip=ip)
        raise HTTPException(status_code=403, detail={"error": "Forbidden", "message": reason})


def requested_user_type(payload: dict) -> Optional[str]:
    """Role named in a request body, normalised; None when the request does not name one."""
    raw = payload.get("user_type")
    if raw in (None, ""):
        return None
    return security.normalize_user_type(raw)
