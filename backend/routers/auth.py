import logging
import os
import secrets
from typing import Optional

from fastapi import APIRouter, Body, Cookie, Depends, HTTPException, Query, Request, Response
from sqlalchemy.orm import Session

import accounts
import admin_guard
import security
from database import get_control_db, get_db
from deps import (
    get_current_user, get_current_user_optional, require_permissions, require_hospital_super_admin,
    request_hospital_id, current_hospital_id,
    _request_session_token,
)
from common import row_to_dict, rows_to_dicts, client_ip
from models import Accounts, AdminAuditLog, Users
import legacy_queries as lq

router = APIRouter(prefix="/api", tags=["auth"])


def shared_accounts_enabled() -> bool:
    return (os.getenv("SHARED_ACCOUNTS") or "").strip().lower() in ("1", "true", "on", "yes")


def require_shared_accounts():
    """One login across several hospitals needs accounts that span hospitals. With a database per hospital
    each hospital's users are fully separate, so these routes are off unless SHARED_ACCOUNTS=true (only
    meaningful while hospitals still share one database)."""
    if not shared_accounts_enabled():
        raise HTTPException(status_code=404, detail="Not found")


_SHARED = [Depends(require_shared_accounts)]


def _session_cookie_kwargs(request: Request):
    secure_cookie = request.url.scheme == "https" or (os.getenv("SESSION_COOKIE_SECURE", "").lower() == "true")
    same_site = os.getenv("SESSION_COOKIE_SAMESITE", "Lax")
    if same_site not in ("Lax", "Strict", "None"):
        same_site = "Lax"
    return dict(httponly=True, secure=secure_cookie, samesite=same_site.lower(), path="/")


@router.get("/health")
def health():
    return {"status": "ok"}


@router.get("/payments/razorpay/config")
def razorpay_config():
    from common import is_razorpay_configured, RAZORPAY_KEY_ID
    return {"configured": is_razorpay_configured(), "key_id": RAZORPAY_KEY_ID if is_razorpay_configured() else ""}


@router.get("/languages")
def languages():
    from ocr import LANGUAGE_NAMES
    return {"languages": LANGUAGE_NAMES}


def _save_viewable_password(db: Session, user_id: int, password: str) -> None:
    """Passwords set before the Super Admin view existed are saved at the person's next sign-in."""
    try:
        row = db.query(Users).filter(Users.id == user_id).first()
        if not row or security.recall_password(row) is not None:
            return
        # authenticate() also accepts a caps-lock mistake, so save the spelling that matches the hash.
        for candidate in (password, password.lower()):
            if security.verify_password(candidate, row.password_hash or ""):
                security.remember_password(row, candidate)
                db.commit()
                return
    except Exception:  # never block a sign-in
        db.rollback()
        logging.getLogger(__name__).exception("could not save the viewable password")


@router.post("/auth/login")
def login(request: Request, response: Response, payload: dict = Body(...), db: Session = Depends(get_db)):
    hospital_id = request_hospital_id(request, db)
    user = security.authenticate(db, payload.get("username", ""), payload.get("password", ""), hospital_id=hospital_id)
    if not user:
        raise HTTPException(status_code=401, detail="Invalid credentials")
    if "error" in user:
        raise HTTPException(status_code=403, detail=user)
    _save_viewable_password(db, user["id"], payload.get("password", ""))
    session_token, expires_at = security.create_session(
        db, user_id=user["id"], hospital_id=user["hospital_id"],
        ip_address=request.headers.get("X-Forwarded-For", request.client.host if request.client else None),
        user_agent=request.headers.get("User-Agent"),
    )
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Session-Refreshed"] = "1"
    response.set_cookie(security.SESSION_COOKIE_NAME, session_token, **_session_cookie_kwargs(request))
    user_payload = {k: v for k, v in user.items() if k != "id"}
    user_payload["session_expires_at"] = expires_at.isoformat()
    user_payload["session_ttl_seconds"] = security.SESSION_TTL_SECONDS
    return {"user": user_payload}


def _open_session(request: Request, response: Response, db: Session, user_row, profile: dict) -> dict:
    """Create the hospital-scoped session for one membership and return the login payload."""
    session_token, expires_at = security.create_session(
        db, user_id=user_row.id, hospital_id=user_row.hospital_id,
        ip_address=request.headers.get("X-Forwarded-For", request.client.host if request.client else None),
        user_agent=request.headers.get("User-Agent"),
    )
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Session-Refreshed"] = "1"
    response.set_cookie(security.SESSION_COOKIE_NAME, session_token, **_session_cookie_kwargs(request))
    payload = {k: v for k, v in profile.items() if k != "id"}
    payload["session_expires_at"] = expires_at.isoformat()
    payload["session_ttl_seconds"] = security.SESSION_TTL_SECONDS
    return payload


@router.post("/auth/account-login", dependencies=_SHARED)
def account_login(request: Request, response: Response, payload: dict = Body(...), db: Session = Depends(get_control_db)):
    """Sign in once with e-mail or username + password. One hospital: session starts. Several: the client gets the
    list and a one-time ticket, then calls /auth/select-hospital."""
    account = accounts.authenticate_account(db, payload.get("login") or payload.get("email", ""), payload.get("password", ""))
    if not account:
        raise HTTPException(status_code=401, detail="Invalid credentials")
    if isinstance(account, dict):
        raise HTTPException(status_code=403, detail=account)
    memberships = accounts.list_memberships(db, account.id)
    if not memberships:
        raise HTTPException(status_code=403, detail={"error": "No active hospital access for this account."})
    if len(memberships) == 1:
        user_row = accounts.get_membership_user(db, account.id, memberships[0]["hospital_id"])
        profile = accounts.profile_for_membership(db, user_row)
        admin_guard.record(profile, user_row.hospital_id, "auth.account_login", ip=client_ip(request), actor_account_id=account.id, actor_user_id=user_row.id)
        return {"user": _open_session(request, response, db, user_row, profile), "memberships": memberships}
    response.headers["Cache-Control"] = "no-store"
    return {"hospital_selection_required": True, "selection_token": accounts.create_selection(db, account.id),
            "memberships": memberships}


@router.post("/auth/select-hospital", dependencies=_SHARED)
def select_hospital(request: Request, response: Response, payload: dict = Body(...), db: Session = Depends(get_control_db)):
    """Second step of a multi-hospital login. The hospital is only a request: it is accepted when the
    account that proved its password holds an active membership there, and the role comes from that row."""
    account_id = accounts.consume_selection(db, payload.get("selection_token"))
    if not account_id:
        raise HTTPException(status_code=401, detail="Login expired. Please sign in again.")
    user_row = accounts.get_membership_user(db, account_id, payload.get("hospital_id"))
    if not user_row:
        admin_guard.record({}, None, "auth.select_hospital", outcome="denied", actor_account_id=account_id,
                           details={"requested_hospital_id": payload.get("hospital_id")}, ip=client_ip(request))
        raise HTTPException(status_code=403, detail="You do not have access to that hospital.")
    profile = accounts.profile_for_membership(db, user_row)
    admin_guard.record(profile, user_row.hospital_id, "auth.select_hospital", ip=client_ip(request), actor_account_id=account_id, actor_user_id=user_row.id)
    return {"user": _open_session(request, response, db, user_row, profile), "memberships": accounts.list_memberships(db, account_id)}


@router.get("/auth/memberships")
def auth_memberships(request: Request, user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    # The app asks on every page load. With shared accounts off there is simply nothing to switch to; answering
    # 404 only put an error in the browser console.
    if not shared_accounts_enabled():
        return {"memberships": [], "current_hospital_id": user.get("hospital_id")}
    if user.get("org_session"):  # a group admin's session never exposes the borrowed account
        return {"memberships": [], "current_hospital_id": user.get("hospital_id")}
    current = accounts.session_membership(db, _request_session_token(request))
    if not current or not current.account_id:
        return {"memberships": [], "current_hospital_id": user.get("hospital_id")}
    return {"memberships": accounts.list_memberships(db, current.account_id), "current_hospital_id": current.hospital_id}


@router.post("/auth/switch-hospital", dependencies=_SHARED)
def switch_hospital(request: Request, response: Response, payload: dict = Body(...), user: dict = Depends(get_current_user),
                    db: Session = Depends(get_db)):
    """Move the logged-in account to another hospital it belongs to. Works only from a session whose
    login is linked to an account, only to hospitals where that account has an active membership."""
    token = _request_session_token(request)
    if user.get("org_session"):
        raise HTTPException(status_code=403, detail="Not available in a group admin session.")
    current = accounts.session_membership(db, token)
    if not current or not current.account_id:
        raise HTTPException(status_code=403, detail="This login is not linked to a multi-hospital account.")
    target = accounts.get_membership_user(db, current.account_id, payload.get("hospital_id"))
    if not target:
        admin_guard.record(user, current.hospital_id, "auth.switch_hospital", outcome="denied", actor_account_id=current.account_id,
                           actor_user_id=current.id, details={"requested_hospital_id": payload.get("hospital_id")}, ip=client_ip(request))
        raise HTTPException(status_code=403, detail="You do not have access to that hospital.")
    profile = accounts.profile_for_membership(db, target)
    if target.id != current.id:
        security.delete_session(db, token)
    admin_guard.record(profile, target.hospital_id, "auth.switch_hospital", actor_account_id=current.account_id, actor_user_id=target.id,
                       details={"from_hospital_id": current.hospital_id}, ip=client_ip(request))
    return {"user": _open_session(request, response, db, target, profile), "memberships": accounts.list_memberships(db, current.account_id)}


@router.post("/auth/account/username", dependencies=_SHARED)
def account_set_username(request: Request, payload: dict = Body(...), user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    """Choose the username this account can sign in with (works across all its hospitals)."""
    if user.get("org_session"):
        raise HTTPException(status_code=403, detail="Not available in a group admin session.")
    current = accounts.session_membership(db, _request_session_token(request))
    if not current or not current.account_id:
        raise HTTPException(status_code=403, detail="This login is not linked to an account.")
    username = (payload.get("username") or "").strip()
    if not accounts.is_valid_username(username):
        raise HTTPException(status_code=400, detail="Username must be 3-64 letters, numbers, dots, dashes or underscores.")
    if accounts.username_taken(db, username, except_account_id=current.account_id):
        raise HTTPException(status_code=409, detail="That login username is already taken.")
    db.query(Accounts).filter(Accounts.id == current.account_id).update({Accounts.username: username})
    db.commit()
    admin_guard.record(user, current.hospital_id, "account.set_username", actor_account_id=current.account_id, actor_user_id=current.id, ip=client_ip(request))
    return {"success": True, "username": username}


@router.post("/auth/account/change-password", dependencies=_SHARED)
def account_change_password(request: Request, payload: dict = Body(...), user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    if user.get("org_session"):
        raise HTTPException(status_code=403, detail="Not available in a group admin session.")
    current = accounts.session_membership(db, _request_session_token(request))
    if not current or not current.account_id:
        raise HTTPException(status_code=403, detail="This login is not linked to an account.")
    account = db.query(Accounts).filter(Accounts.id == current.account_id).one()
    if not security.verify_password(payload.get("current_password", ""), account.password_hash):
        raise HTTPException(status_code=400, detail="Current password is incorrect.")
    error = security.validate_password(payload.get("new_password", ""))
    if error:
        raise HTTPException(status_code=400, detail=error)
    accounts.change_account_password(db, account.id, payload["new_password"])
    admin_guard.record(user, current.hospital_id, "account.change_password", actor_account_id=account.id, actor_user_id=current.id, ip=client_ip(request))
    return {"success": True}


@router.post("/auth/signup")
def signup(request: Request, payload: dict = Body(...), db: Session = Depends(get_db)):
    result = security.signup_employee(db, payload, allow_admin_creation=False, hospital_id=request_hospital_id(request, db))
    if not result.get("success"):
        raise HTTPException(status_code=400, detail=result)
    return result


@router.get("/auth/check-username")
def check_username(request: Request, username: Optional[str] = None, db: Session = Depends(get_db)):
    if not username:
        raise HTTPException(status_code=400, detail={"available": False, "error": "username required"})
    available = not security.check_username_exists(db, username, hospital_id=request_hospital_id(request, db))
    return {"available": available}


@router.get("/auth/session")
def auth_session(response: Response, user: Optional[dict] = Depends(get_current_user_optional)):
    response.headers["Cache-Control"] = "no-store"
    return {"user": user}


@router.post("/auth/logout")
def auth_logout(request: Request, response: Response, db: Session = Depends(get_db)):
    from deps import _request_session_token
    token = _request_session_token(request)
    security.delete_session(db, token)
    response.headers["Cache-Control"] = "no-store"
    response.delete_cookie(security.SESSION_COOKIE_NAME, path="/")
    return {"success": True}


@router.post("/admin/create-account")
def admin_create_account(request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                          hospital_id: int = Depends(current_hospital_id), user: dict = Depends(require_permissions("admin.users.create"))):
    admin_guard.enforce(user, hospital_id, "user.create", new_user_type="super_admin", ip=client_ip(request))
    forced_payload = {**payload, "user_type": "super_admin", "module_access": list(security.ASSIGNABLE_MODULES)}
    result = security.signup_employee(db, forced_payload, allow_admin_creation=True, hospital_id=hospital_id)
    if not result.get("success"):
        raise HTTPException(status_code=400, detail=result)
    admin_guard.record(user, hospital_id, "user.create", target=result.get("employee_id"), details={"user_type": "super_admin"}, ip=client_ip(request))
    return result


@router.get("/admin/users")
def admin_users_list(db: Session = Depends(get_db), _gate=Depends(require_permissions("admin.users.read")),
                     hospital_id: int = Depends(current_hospital_id)):
    users = rows_to_dicts(lq.get_all_employees(db, hospital_id=hospital_id))
    for user in users:
        user["module_access"] = security.normalize_module_access(
            user.get("module_access"), user.get("user_type"), user.get("access_role"), user.get("role"),
        )
    return {"users": users}


@router.post("/admin/users")
def admin_users_create(request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                        hospital_id: int = Depends(current_hospital_id), user: dict = Depends(require_permissions("admin.users.create"))):
    requested_type = str(payload.get("user_type", "normal")).strip().lower()
    user_type = "super_admin" if requested_type == "super_admin" else ("admin" if requested_type == "admin" else "normal")
    # signup_employee also treats access_role=owner as Super Admin, so judge the role it will really assign.
    effective_type = security.normalize_user_type(user_type if payload.get("user_type") else None, payload.get("access_role"), payload.get("role"))
    admin_guard.enforce(user, hospital_id, "user.create", new_user_type=effective_type, ip=client_ip(request))
    module_access = list(security.ASSIGNABLE_MODULES) if user_type in ("super_admin", "admin") else payload.get("module_access", [])
    admin_guard.enforce_edit_rights(user, hospital_id, "user.create", payload, ip=client_ip(request))
    created_payload = {**payload, "user_type": user_type, "module_access": module_access}
    result = security.signup_employee(db, created_payload, allow_admin_creation=True, hospital_id=hospital_id)
    if not result.get("success"):
        raise HTTPException(status_code=400, detail=result)
    admin_guard.record(user, hospital_id, "user.create", target=result.get("employee_id"), details={"user_type": user_type}, ip=client_ip(request))
    return result


@router.put("/admin/users/{employee_id}")
def admin_users_update(employee_id: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                       hospital_id: int = Depends(current_hospital_id), user: dict = Depends(require_permissions("admin.users.update"))):
    target = lq.get_employee(db, employee_id=employee_id, hospital_id=hospital_id)
    if not target:
        raise HTTPException(status_code=404, detail="Employee not found")
    target = row_to_dict(target)
    requested_type = str(payload.get("user_type", target.get("user_type") or "normal")).strip().lower()
    user_type = "super_admin" if requested_type == "super_admin" else ("admin" if requested_type == "admin" else "normal")
    module_access = (
        list(security.ASSIGNABLE_MODULES) if user_type in ("super_admin", "admin")
        else security.normalize_module_access(payload.get("module_access", []), "normal")
    )
    admin_guard.enforce(user, hospital_id, "user.update", target=target, ip=client_ip(request), new_user_type=user_type,
                        new_access_role=payload.get("access_role") if "access_role" in payload else None,
                        module_access_changed="module_access" in payload, new_status=payload.get("status"))
    phones, phone_error = security.normalize_user_phones(payload, partial=True)
    if phone_error:
        raise HTTPException(status_code=400, detail=phone_error)
    changes = {
        **phones,
        "full_name": payload.get("full_name", target.get("full_name")),
        "email": payload.get("email", target.get("email")),
        "department": payload.get("department", target.get("department")),
        "status": payload.get("status", target.get("status") or "active"),
        "address": payload.get("address", target.get("address")),
        "job_role": payload.get("job_role", target.get("job_role")),
        "doctor_name": payload.get("doctor_name", target.get("doctor_name")),
        "access_role": "owner" if user_type == "super_admin" else payload.get("access_role", target.get("access_role")),
        "user_type": user_type,
        "module_access": module_access,
    }
    try:
        updated = lq.update_employee(db, employee_id, changes, hospital_id=hospital_id)
    except ValueError as exc:
        admin_guard.record(user, hospital_id, "user.update", outcome="denied", target=employee_id, details={"reason": str(exc)}, ip=client_ip(request))
        raise HTTPException(status_code=409, detail=str(exc))
    if not updated:
        raise HTTPException(status_code=404, detail="Employee not found")
    admin_guard.record(user, hospital_id, "user.update", target=employee_id, ip=client_ip(request), details={
        "from_user_type": target.get("user_type"), "to_user_type": user_type,
        "from_status": target.get("status"), "to_status": changes["status"]})
    return {"success": True, "employee_id": employee_id, "module_access": module_access}


@router.post("/admin/users/{employee_id}/promote")
def admin_promote_user(employee_id: str, request: Request, db: Session = Depends(get_db),
                       hospital_id: int = Depends(current_hospital_id), user: dict = Depends(require_permissions("admin.users.roles.manage"))):
    target = lq.get_employee(db, employee_id=employee_id, hospital_id=hospital_id)
    if not target:
        raise HTTPException(status_code=404, detail="Employee not found")
    admin_guard.enforce(user, hospital_id, "user.promote", target=row_to_dict(target), new_user_type="super_admin", ip=client_ip(request))
    promoted = lq.update_employee(db, employee_id, {
        "user_type": "super_admin", "access_role": "owner", "module_access": list(security.ASSIGNABLE_MODULES),
    }, hospital_id=hospital_id)
    if not promoted:
        raise HTTPException(status_code=404, detail="Employee not found")
    admin_guard.record(user, hospital_id, "user.promote", target=employee_id, details={"to_user_type": "super_admin"}, ip=client_ip(request))
    return {"success": True, "employee_id": employee_id, "user_type": "super_admin"}


@router.post("/admin/memberships", dependencies=_SHARED)
def admin_add_membership(request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                         hospital_id: int = Depends(current_hospital_id), user: dict = Depends(require_hospital_super_admin)):
    """Give a person access to THIS hospital with the role chosen here. The e-mail may already belong to
    an account elsewhere (that account then gets a second hospital) or be new (an account is created with
    the password given). The response is identical either way so it does not reveal which accounts exist.
    The role in another hospital is never read or copied."""
    email = accounts.normalize_email(payload.get("email"))
    if not accounts.is_valid_email(email):
        raise HTTPException(status_code=400, detail="A valid e-mail is required.")
    requested_type = security.normalize_user_type(payload.get("user_type"))
    account = accounts.get_account_by_email(db, email)
    if account is None:
        password_error = security.validate_password(payload.get("password", ""))
        if password_error:
            raise HTTPException(status_code=400, detail=password_error)
    already = account is not None and db.query(Users).filter(
        Users.account_id == account.id, Users.hospital_id == hospital_id).first()
    if already:
        raise HTTPException(status_code=409, detail="This person already has access to this hospital.")
    username = (payload.get("username") or email).strip()
    if security.check_username_exists(db, username, hospital_id=hospital_id):
        raise HTTPException(status_code=409, detail="Username already exists in this hospital.")
    account_username = (payload.get("account_username") or "").strip() or None
    if account is None and account_username:
        if not accounts.is_valid_username(account_username):
            raise HTTPException(status_code=400, detail="Username must be 3-64 letters, numbers, dots, dashes or underscores.")
        if accounts.username_taken(db, account_username):
            raise HTTPException(status_code=409, detail="That login username is already taken.")
    if account is None:
        account = accounts.create_account(db, email, payload["password"], payload.get("full_name"), username=account_username)
    # The membership row never receives a usable legacy password: sign-in is through the account.
    result = security.signup_employee(db, {
        **payload, "username": username, "email": email, "user_type": requested_type,
        "module_access": list(security.ASSIGNABLE_MODULES) if requested_type in ("super_admin", "admin") else payload.get("module_access", []),
        "password": payload.get("password") or (secrets.token_urlsafe(24) + "Aa1!"),
    }, allow_admin_creation=True, hospital_id=hospital_id)
    if not result.get("success"):
        db.rollback()
        raise HTTPException(status_code=400, detail=result)
    member = db.query(Users).filter(Users.employee_id == result["employee_id"], Users.hospital_id == hospital_id).one()
    member.account_id = account.id
    member.password_hash = security.hash_password(secrets.token_urlsafe(32))
    db.commit()
    admin_guard.record(user, hospital_id, "membership.add", target=result["employee_id"], details={"user_type": requested_type}, ip=client_ip(request))
    return {"success": True, "employee_id": result["employee_id"], "message": "Access granted."}


@router.get("/admin/audit-log")
def admin_audit_log(limit: int = Query(100, ge=1, le=500), before_id: Optional[int] = None, db: Session = Depends(get_db),
                    hospital_id: int = Depends(current_hospital_id), user: dict = Depends(require_hospital_super_admin)):
    """This hospital's administrative audit trail (Super Admin only; never another hospital's rows)."""
    query = db.query(AdminAuditLog).filter(AdminAuditLog.hospital_id == hospital_id)
    if before_id:
        query = query.filter(AdminAuditLog.id < before_id)
    rows = query.order_by(AdminAuditLog.id.desc()).limit(limit).all()
    return {"entries": [{
        "id": r.id, "action": r.action, "outcome": r.outcome, "actor": r.actor_username, "target": r.target,
        "details": r.details, "ip_address": r.ip_address, "created_at": r.created_at.isoformat() if r.created_at else None,
    } for r in rows]}
