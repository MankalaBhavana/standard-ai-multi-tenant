"""Organization admin API (/api/org): sign in, see the hospitals granted to you, read consolidated figures.

Read-only by construction: no route here writes to a hospital table, and every figure is an aggregate
computed per hospital from the admin's server-side grants. A hospital id the admin was not granted is
refused (403), never silently widened."""
from typing import Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, Response
from sqlalchemy.orm import Session

import org_service as os_
import platform_service as ps
import admin_guard
import security
from common import client_ip
from database import db_session, get_control_db
from deps import require_org_admin

router = APIRouter(prefix="/api/org", tags=["organization"])


def _cookie_kwargs(request: Request) -> dict:
    import os
    secure = request.url.scheme == "https" or (os.getenv("SESSION_COOKIE_SECURE", "").lower() == "true")
    same_site = os.getenv("ORG_COOKIE_SAMESITE", "Strict")
    if same_site not in ("Lax", "Strict", "None"):
        same_site = "Strict"
    return dict(httponly=True, secure=secure, samesite=same_site.lower(), path="/")


def _audit(admin: Optional[dict], action: str, request: Request, outcome: str = "allowed", details=None, username=None):
    # Organization activity is written to the platform audit trail (the vendor's record of who saw what).
    ps.audit({"id": None, "username": f"org:{(admin or {}).get('username') or username}"}, f"org.{action}", outcome=outcome,
             hospital_code=None, details=details, ip=client_ip(request))


@router.post("/auth/login")
def org_login(request: Request, response: Response, payload: dict = Body(...), db: Session = Depends(get_control_db)):
    username = (payload.get("username") or "").strip()
    result = os_.authenticate(db, username, payload.get("password", ""))
    if result is None:
        _audit(None, "login", request, "denied", username=username[:80])
        raise HTTPException(status_code=401, detail="Invalid credentials")
    if isinstance(result, dict):
        _audit(None, "login", request, "denied", details=result, username=username[:80])
        raise HTTPException(status_code=403, detail=result)
    token, _exp = os_.create_session(db, result, client_ip(request), request.headers.get("User-Agent"))
    response.headers["Cache-Control"] = "no-store"
    response.set_cookie(os_.ORG_COOKIE_NAME, token, **_cookie_kwargs(request))
    admin = os_.get_session_admin(db, token, extend=False)
    _audit(admin, "login", request)
    return {"admin": admin, "hospitals": os_.authorized_hospitals(db, admin)}


@router.post("/auth/logout")
def org_logout(request: Request, response: Response, db: Session = Depends(get_control_db)):
    token = request.cookies.get(os_.ORG_COOKIE_NAME)
    current = os_.get_session_admin(db, token, extend=False)
    if current:  # signing out of the group console also closes every hospital this admin opened
        os_.drop_org_hospital_sessions(db, current["id"])
    os_.delete_session(db, token)
    response.delete_cookie(os_.ORG_COOKIE_NAME, path="/")
    return {"success": True}


@router.get("/auth/me")
def org_me(response: Response, admin: dict = Depends(require_org_admin), db: Session = Depends(get_control_db)):
    response.headers["Cache-Control"] = "no-store"
    return {"admin": admin, "hospitals": os_.authorized_hospitals(db, admin)}


@router.post("/auth/change-password")
def org_change_password(request: Request, payload: dict = Body(...), admin: dict = Depends(require_org_admin), db: Session = Depends(get_control_db)):
    from sqlalchemy import text
    current = db.execute(text("SELECT password_hash FROM organization_admins WHERE id = :i"), {"i": admin["id"]}).scalar()
    if not security.verify_password(payload.get("current_password", ""), current or ""):
        raise HTTPException(status_code=400, detail="Current password is incorrect.")
    error = os_.validate_password(payload.get("new_password", ""))
    if error:
        raise HTTPException(status_code=400, detail=error)
    os_.set_password(db, admin["id"], payload["new_password"])
    os_.drop_admin_sessions(db, admin["id"], keep_token=request.cookies.get(os_.ORG_COOKIE_NAME))
    _audit(admin, "change_password", request)
    return {"success": True}


@router.get("/hospitals")
def org_hospitals(admin: dict = Depends(require_org_admin), db: Session = Depends(get_control_db)):
    return {"hospitals": os_.authorized_hospitals(db, admin)}


@router.post("/hospitals/{hospital_code}/open")
def org_open_hospital(hospital_code: str, request: Request, response: Response, admin: dict = Depends(require_org_admin),
                      db: Session = Depends(get_control_db)):
    """Open one of the hospitals granted to this group admin and work in it with the hospital's Super Admin
    permissions (every module the hospital is licensed for). The hospital is only a request: it is accepted when
    it is in the admin's server-side grants right now. The session is created in the hospital's own database and
    every request in it is attributed to the group admin."""
    code = (hospital_code or "").strip().lower()
    granted = next((h for h in os_.authorized_hospitals(db, admin) if h["code"] == code), None)
    if not granted:
        _audit(admin, "open_hospital", request, "denied", details={"hospital_code": code})
        raise HTTPException(status_code=403, detail="You do not have access to that hospital.")
    with db_session(hospital_id=granted["id"]) as hdb:
        target = security.owner_target_user(hdb, granted["id"])
        if not target:
            raise HTTPException(status_code=409, detail="This hospital has no active Super Admin yet. Ask the platform team to add one.")
        token, expires_at = security.create_org_session(
            hdb, target.id, granted["id"], admin["id"], client_ip(request), request.headers.get("User-Agent"))
    from routers.auth import _session_cookie_kwargs
    response.headers["Cache-Control"] = "no-store"
    response.set_cookie(security.SESSION_COOKIE_NAME, token, **_session_cookie_kwargs(request))
    _audit(admin, "open_hospital", request, details={"hospital_code": code})
    admin_guard.record({"username": f"group:{admin['username']}"}, granted["id"], "org.open_hospital",
                       details={"organization": admin.get("organization_name")}, ip=client_ip(request))
    return {"success": True, "hospital_code": code, "expires_at": expires_at.isoformat(), "redirect": "/dashboard"}


@router.get("/reports/summary")
def org_report_summary(request: Request, hospital_id: list[int] = Query(default=[]), date_from: Optional[str] = Query(None, alias="from"),
                       date_to: Optional[str] = Query(None, alias="to"), admin: dict = Depends(require_org_admin),
                       db: Session = Depends(get_control_db)):
    """Consolidated, read-only summary across the admin's granted hospitals (or a chosen subset of them)."""
    try:
        scope = os_.resolve_report_scope(db, admin, hospital_id)
    except PermissionError as exc:
        _audit(admin, "report", request, "denied", details={"requested": hospital_id, "reason": str(exc)})
        raise HTTPException(status_code=403, detail=str(exc))
    try:
        start, end = os_.parse_range(date_from, date_to)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    db.close()
    report = os_.consolidated_report(scope, start, end)  # each hospital is read from its own database
    _audit(admin, "report", request, details={"hospitals": [h["id"] for h in scope], "from": start.isoformat(), "to": end.isoformat()})
    return report
