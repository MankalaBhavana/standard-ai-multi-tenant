import os
from typing import Optional

from fastapi import Cookie, Depends, Header, HTTPException, Request
from sqlalchemy.orm import Session

import security
from database import get_control_db, get_db


def _request_session_token(request: Request) -> Optional[str]:
    token = request.cookies.get(security.SESSION_COOKIE_NAME)
    if token:
        return token
    auth_header = request.headers.get("Authorization", "")
    if auth_header.lower().startswith("bearer "):
        return auth_header.split(" ", 1)[1].strip()
    return None


def get_current_user_optional(request: Request, db: Session = Depends(get_db)) -> Optional[dict]:
    token = _request_session_token(request)
    # Automatic polling (marked by the frontend) must not keep an idle
    # session alive; only real user-driven requests slide the expiry.
    extend = request.headers.get("X-Background-Refresh") != "1"
    user = security.get_session_user(db, token, extend=extend)
    if user:
        # Every later transaction of this request is bound to the hospital of the VERIFIED session
        # (see database._bind_tenant); nothing the client sends can change it.
        request.state.hospital_id = user.get("hospital_id")
    db.close()  # release the pooled connection now; the route may open its own session
    if user and user.get("support_session") and extend:
        # A platform admin acting inside a hospital: record every real request (method + path, never the
        # body) so there is a complete trail of what was viewed or changed.
        import platform_service
        platform_service.audit(None, "support.request", hospital_code=user.get("hospital_code"), admin_id=user.get("platform_admin_id"),
                               admin_username=user["username"].split(":", 1)[-1],
                               details={"method": request.method, "path": request.url.path},
                               ip=request.headers.get("X-Forwarded-For") or (request.client.host if request.client else None))
    if user and extend:
        # main.py turns this into the X-Session-Refreshed response header, which
        # tells the frontend the server-side idle timer was just reset.
        request.state.session_refreshed = True
    return user


def get_current_user(user: Optional[dict] = Depends(get_current_user_optional)) -> dict:
    """Equivalent of the original @require_session decorator."""
    if not user:
        raise HTTPException(status_code=401, detail="Authentication required")
    return user


class require_permissions:
    """FastAPI dependency factory equivalent of @require_permissions(...)."""

    def __init__(self, *required_permissions: str):
        self.required_permissions = required_permissions

    def __call__(self, user: dict = Depends(get_current_user)) -> dict:
        user_permissions = security.resolve_user_permissions(user)
        if not all(p in user_permissions for p in self.required_permissions):
            raise HTTPException(
                status_code=403,
                detail={"error": "Forbidden", "required_permissions": list(self.required_permissions)},
            )
        return user


HOSPITAL_OVERVIEW_USER_TYPES = ("admin", "super_admin")


def can_view_hospital_overview(user: Optional[dict]) -> bool:
    """Hospital-wide executive figures (all revenue, collections, beds, every patient's activity).

    Admin and Super Admin always can. A normal employee can only when an admin has
    explicitly granted the Analysis module ("analytics") to that login. No other module
    unlocks it: the "reports" module covers the billing Reports & Day Close workflow only,
    and a job title never grants anything.
    """
    if not user:
        return False
    if user.get("user_type") in HOSPITAL_OVERVIEW_USER_TYPES:
        return True
    modules = security.normalize_module_access(
        user.get("module_access"), user.get("user_type"), user.get("access_role"), user.get("role"),
    )
    return "analytics" in modules


class require_hospital_overview:
    """Dependency for executive-dashboard data: the given permissions plus hospital-overview access."""

    def __init__(self, *required_permissions: str):
        self.base = require_permissions(*required_permissions)

    def __call__(self, user: dict = Depends(get_current_user)) -> dict:
        user = self.base(user)
        if not can_view_hospital_overview(user):
            raise HTTPException(
                status_code=403,
                detail={"error": "Forbidden", "message": "Hospital-wide dashboard data is limited to "
                                                          "Admin and Super Admin logins, or employees granted Analysis access."},
            )
        return user


def require_hospital_super_admin(user: dict = Depends(get_current_user)) -> dict:
    """Hospital Super Admin of the hospital the session is bound to (never another hospital's)."""
    if (user.get("user_type") or "").strip().lower() != "super_admin":
        raise HTTPException(status_code=403, detail={"error": "Forbidden", "message": "Hospital Super Admin access required."})
    return user


def validate_hospital_code(value: str) -> str:
    import re
    code = (value or "").strip().lower()
    if not code:
        raise HTTPException(status_code=400, detail="hospital_code is required")
    if not re.fullmatch(r"[a-z0-9-]{3,64}", code):
        raise HTTPException(status_code=400, detail="hospital_code must contain only lowercase letters, numbers, and '-'")
    return code


def request_hospital_id(request: Request, db: Session = Depends(get_db)) -> int:
    """Hospital named by the X-Hospital-Code header (only used before a session exists, e.g. login).
    Unknown or malformed codes are rejected; only a platform admin can create a hospital. The
    configured default hospital is the one exception, so a fresh install still works."""
    requested_code = (request.headers.get("X-Hospital-Code") or "").strip()
    if not requested_code:
        request.state.hospital_id = security.resolve_hospital_id(db, None)
        return request.state.hospital_id
    code = validate_hospital_code_or_none(requested_code)
    hospital = security.get_hospital_by_code(db, code) if code else None
    if hospital:
        request.state.hospital_id = hospital.id
        return hospital.id
    if code and code == security.normalize_hospital_code(None):
        request.state.hospital_id = security.resolve_hospital_id(db, code)
        return request.state.hospital_id
    raise HTTPException(status_code=404, detail="Unknown hospital")


def validate_hospital_code_or_none(value: str):
    try:
        return validate_hospital_code(value)
    except HTTPException:
        return None


def current_hospital_id(
    request: Request,
    db: Session = Depends(get_db),
    user: Optional[dict] = Depends(get_current_user_optional),
) -> int:
    if user and user.get("hospital_id"):
        return int(user["hospital_id"])
    return request_hospital_id(request, db)


def current_hospital_id_for(user: dict, request: Request, db: Session) -> int:
    """Non-dependency helper for use inside a route body once `user` is
    already resolved via require_permissions()."""
    if user and user.get("hospital_id"):
        return int(user["hospital_id"])
    return request_hospital_id(request, db)


def require_platform_admin(request: Request, db: Session = Depends(get_control_db)) -> dict:
    """Platform (vendor) admin session. Only the dedicated platform cookie counts: a hospital session,
    however privileged, is never accepted here, and credentials are never read from headers or URLs."""
    import platform_service
    admin = platform_service.get_session_admin(db, request.cookies.get(platform_service.PLATFORM_COOKIE_NAME),
                                               extend=request.headers.get("X-Background-Refresh") != "1")
    db.close()
    if not admin:
        raise HTTPException(status_code=401, detail="Platform authentication required")
    return admin


def require_org_admin(request: Request, db: Session = Depends(get_control_db)) -> dict:
    """Organization (hospital group) admin session: only the dedicated cookie counts."""
    import org_service
    admin = org_service.get_session_admin(db, request.cookies.get(org_service.ORG_COOKIE_NAME),
                                          extend=request.headers.get("X-Background-Refresh") != "1")
    db.close()
    if not admin:
        raise HTTPException(status_code=401, detail="Organization authentication required")
    return admin


def require_platform_root(admin: dict = Depends(require_platform_admin)) -> dict:
    if not admin.get("is_root"):
        raise HTTPException(status_code=403, detail="Root platform admin required")
    return admin
