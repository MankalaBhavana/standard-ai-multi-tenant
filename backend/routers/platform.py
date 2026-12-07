"""Platform admin API: log in as a platform admin and manage hospitals. Nothing here reads or returns
hospital clinical, billing or patient data - only hospital records and head-counts."""
from typing import Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, Response
from sqlalchemy import text
from sqlalchemy.orm import Session

import org_service
import platform_service as ps
import security
from common import client_ip
from database import get_db
from deps import require_platform_admin, require_platform_root, validate_hospital_code
from models import Hospitals, PlatformAdmins, PlatformAuditLog

router = APIRouter(prefix="/api/platform", tags=["platform"])


def _cookie_kwargs(request: Request) -> dict:
    import os
    secure = request.url.scheme == "https" or (os.getenv("SESSION_COOKIE_SECURE", "").lower() == "true")
    same_site = os.getenv("PLATFORM_COOKIE_SAMESITE", "Strict")
    if same_site not in ("Lax", "Strict", "None"):
        same_site = "Strict"
    return dict(httponly=True, secure=secure, samesite=same_site.lower(), path="/")


def row_to_dict(hospital) -> Optional[dict]:
    """Hospitals ORM row -> JSON-safe dict (the shared row helper expects database rows, not ORM objects)."""
    if hospital is None:
        return None
    return {c.name: (getattr(hospital, c.name).isoformat() if hasattr(getattr(hospital, c.name), "isoformat") else getattr(hospital, c.name))
            for c in hospital.__table__.columns}


def _hospital_or_404(db: Session, code: str) -> Hospitals:
    hospital = security.get_hospital_by_code(db, validate_hospital_code(code))
    if not hospital:
        raise HTTPException(status_code=404, detail="Hospital not found")
    return hospital


# ----------------------------------------------------------------- auth --

@router.post("/auth/login")
def platform_login(request: Request, response: Response, payload: dict = Body(...), db: Session = Depends(get_db)):
    ip = client_ip(request)
    username = (payload.get("username") or "").strip()
    admin = ps.authenticate(db, username, payload.get("password", ""))
    if not admin:
        ps.audit(None, "auth.login", outcome="denied", admin_username=username[:80], ip=ip)
        raise HTTPException(status_code=401, detail="Invalid credentials")
    if isinstance(admin, dict):
        ps.audit(None, "auth.login", outcome="denied", admin_username=username[:80], ip=ip, details=admin)
        raise HTTPException(status_code=403, detail=admin)
    token, _expires = ps.create_session(db, admin.id, ip, request.headers.get("User-Agent"))
    response.headers["Cache-Control"] = "no-store"
    response.set_cookie(ps.PLATFORM_COOKIE_NAME, token, **_cookie_kwargs(request))
    ps.audit(None, "auth.login", admin_id=admin.id, admin_username=admin.username, ip=ip)
    return {"admin": ps.public(admin), "session_ttl_seconds": ps.PLATFORM_SESSION_TTL_SECONDS}


@router.post("/auth/logout")
def platform_logout(request: Request, response: Response, db: Session = Depends(get_db)):
    token = request.cookies.get(ps.PLATFORM_COOKIE_NAME)
    current = ps.get_session_admin(db, token, extend=False)
    if current:  # signing out of the console also closes any hospital the admin opened
        ps.drop_support_sessions(db, current["id"])
        db.commit()
    ps.delete_session(db, token)
    response.delete_cookie(ps.PLATFORM_COOKIE_NAME, path="/")
    return {"success": True}


@router.get("/auth/me")
def platform_me(response: Response, admin: dict = Depends(require_platform_admin)):
    response.headers["Cache-Control"] = "no-store"
    return {"admin": admin}


@router.post("/auth/change-password")
def platform_change_password(request: Request, payload: dict = Body(...), admin: dict = Depends(require_platform_admin),
                             db: Session = Depends(get_db)):
    row = db.query(PlatformAdmins).filter(PlatformAdmins.id == admin["id"]).one()
    if not security.verify_password(payload.get("current_password", ""), row.password_hash):
        raise HTTPException(status_code=400, detail="Current password is incorrect.")
    error = ps.validate_password(payload.get("new_password", ""))
    if error:
        raise HTTPException(status_code=400, detail=error)
    ps.set_password(db, row.id, payload["new_password"])
    ps.drop_admin_sessions(db, row.id, keep_token=request.cookies.get(ps.PLATFORM_COOKIE_NAME))
    ps.audit(admin, "auth.change_password", ip=client_ip(request))
    return {"success": True}


# ------------------------------------------------------------ hospitals --

def _hospital_row(h: Hospitals, stats: dict) -> dict:
    data = row_to_dict(h)
    data.update(stats.get(h.id, {"user_count": 0, "active_user_count": 0, "super_admin_count": 0, "last_activity": None}))
    return data


def _stats(db: Session) -> dict:
    rows = db.execute(text("""
        SELECT hospital_id, COUNT(*), COUNT(*) FILTER (WHERE COALESCE(status,'active') <> 'inactive'),
               COUNT(*) FILTER (WHERE user_type = 'super_admin' AND COALESCE(status,'active') <> 'inactive')
        FROM users GROUP BY hospital_id""")).fetchall()
    activity = dict(db.execute(text("SELECT hospital_id, MAX(last_seen) FROM sessions GROUP BY hospital_id")).fetchall())
    out = {}
    for hid, total, active, supers in rows:
        last = activity.get(hid)
        out[hid] = {"user_count": total, "active_user_count": active, "super_admin_count": supers,
                    "last_activity": last.isoformat() if last else None}
    return out


@router.get("/hospitals")
def platform_hospitals_list(db: Session = Depends(get_db), admin: dict = Depends(require_platform_admin)):
    stats = _stats(db)
    return {"hospitals": [_hospital_row(h, stats) for h in security.list_hospitals(db)]}


@router.post("/hospitals")
def platform_hospitals_create(request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                              admin: dict = Depends(require_platform_admin)):
    """Create a hospital. With an `admin` object the hospital's first Super Admin is created in the same
    step; if that fails the new hospital is removed again so no empty, unmanaged hospital is left behind."""
    code = validate_hospital_code(payload.get("hospital_code", ""))
    first_admin = payload.get("admin") if isinstance(payload.get("admin"), dict) else None
    if first_admin:
        error = security.validate_password(first_admin.get("password", ""))
        if error or not (first_admin.get("username") or "").strip():
            raise HTTPException(status_code=400, detail={"success": False, "message": error or "Admin username is required."})
    hospital_id, created = security.create_hospital(db, code, (payload.get("name") or "").strip() or None)
    admin_result = None
    if first_admin:
        admin_result = security.signup_hospital_admin(db, first_admin, hospital_id=hospital_id)
        if not admin_result.get("success"):
            if created:
                db.query(Hospitals).filter(Hospitals.id == hospital_id).delete()
                db.commit()
            raise HTTPException(status_code=400, detail=admin_result)
    if created:
        try:  # each hospital owns its lab catalogue; a failure here must not undo the hospital
            import seed_lab_catalogue
            from database import engine
            seed_lab_catalogue.ensure_seeded(engine, hospital_id)
        except Exception:
            import logging
            logging.getLogger(__name__).exception("catalogue seed failed for new hospital %s", code)
    ps.audit(admin, "hospital.create", hospital_code=code, ip=client_ip(request),
             details={"created": created, "first_admin": (first_admin or {}).get("username")})
    return {"created": created, "hospital_id": hospital_id, "hospital": row_to_dict(security.get_hospital_by_code(db, code)),
            "admin": admin_result}


@router.patch("/hospitals/{hospital_code}")
def platform_hospital_update(hospital_code: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                             admin: dict = Depends(require_platform_admin)):
    hospital = _hospital_or_404(db, hospital_code)
    name = (payload.get("name") or "").strip()
    if not name or len(name) > 200:
        raise HTTPException(status_code=400, detail="Hospital name is required (max 200 characters).")
    before = hospital.name
    hospital.name = name
    db.commit()
    ps.audit(admin, "hospital.update", hospital_code=hospital.code, ip=client_ip(request), details={"name_from": before, "name_to": name})
    return {"hospital": row_to_dict(hospital)}


@router.post("/hospitals/{hospital_code}/support-session")
def platform_open_hospital(hospital_code: str, request: Request, response: Response, payload: dict = Body(...),
                           db: Session = Depends(get_db), admin: dict = Depends(require_platform_root)):
    """Open a hospital to view and manage ALL of its modules and records as its Super Admin.

    Root platform admins only. A written reason is required and is stored in the audit trail; the
    session is short-lived, every request in it is logged under the platform admin's name, and it
    cannot reach account-level settings (see the checks in routers/auth.py)."""
    hospital = _hospital_or_404(db, hospital_code)
    reason = (payload.get("reason") or "").strip()
    if len(reason) < 10:
        raise HTTPException(status_code=400, detail="Give a reason of at least 10 characters (it is kept in the audit log).")
    if hospital.status != "active":
        raise HTTPException(status_code=409, detail="This hospital is disabled. Enable it first.")
    target = ps.support_target_user(db, hospital.id)
    if not target:
        raise HTTPException(status_code=409, detail="This hospital has no active Super Admin yet. Add one first.")
    token, expires_at = security.create_support_session(
        db, target.id, hospital.id, admin["id"], client_ip(request), request.headers.get("User-Agent"))
    from routers.auth import _session_cookie_kwargs
    response.headers["Cache-Control"] = "no-store"
    response.set_cookie(security.SESSION_COOKIE_NAME, token, **_session_cookie_kwargs(request))
    ps.audit(admin, "support.open", hospital_code=hospital.code, ip=client_ip(request),
             details={"reason": reason, "expires_at": expires_at.isoformat()})
    return {"success": True, "hospital_code": hospital.code, "expires_at": expires_at.isoformat(), "redirect": "/dashboard"}


@router.post("/hospitals/{hospital_code}/disable")
def platform_hospital_disable(hospital_code: str, request: Request, payload: dict = Body(default={}), db: Session = Depends(get_db),
                              admin: dict = Depends(require_platform_admin)):
    code = _hospital_or_404(db, hospital_code).code
    security.set_hospital_status(db, code, "inactive", reason=(payload or {}).get("reason"))
    ps.audit(admin, "hospital.disable", hospital_code=code, ip=client_ip(request), details={"reason": (payload or {}).get("reason")})
    return {"success": True, "hospital": row_to_dict(security.get_hospital_by_code(db, code))}


@router.post("/hospitals/{hospital_code}/delete")
def platform_hospital_delete(hospital_code: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                             admin: dict = Depends(require_platform_root)):
    """PERMANENTLY delete a hospital and all of its data (patients, billing, users, ...). Cannot be undone.

    Root platform admins only. The hospital must already be disabled, and the caller must type the
    hospital's code as confirmation. All-or-nothing: if any table cannot be emptied nothing is deleted."""
    hospital = _hospital_or_404(db, hospital_code)
    code, hospital_id, name = hospital.code, hospital.id, hospital.name
    if (payload.get("confirm_code") or "").strip().lower() != code:
        raise HTTPException(status_code=400, detail="Type the hospital code exactly to confirm the deletion.")
    if hospital.status != "inactive":
        raise HTTPException(status_code=409, detail="Disable the hospital first, then delete it.")
    import tenant_isolation
    from database import db_session
    try:
        with db_session(bypass_rls=True) as purge_db:
            conn = purge_db.connection()
            footprint = tenant_isolation.hospital_footprint(conn, hospital_id)
            result = tenant_isolation.purge_hospital(conn, hospital_id)
            purge_db.commit()
    except Exception as exc:
        ps.audit(admin, "hospital.delete", outcome="denied", hospital_code=code, ip=client_ip(request), details={"reason": str(exc)[:300]})
        raise HTTPException(status_code=409, detail=f"Nothing was deleted. {exc}")
    try:  # uploaded letterhead / footer images
        import shutil
        import branding
        shutil.rmtree(branding._dir(hospital_id), ignore_errors=True)
        branding.invalidate(hospital_id)
    except Exception:
        pass
    ps.audit(admin, "hospital.delete", hospital_code=code, ip=client_ip(request), details={"name": name, "removed": footprint, **result})
    return {"success": True, "deleted": {"code": code, "name": name, **footprint}}


@router.post("/hospitals/{hospital_code}/enable")
def platform_hospital_enable(hospital_code: str, request: Request, db: Session = Depends(get_db),
                             admin: dict = Depends(require_platform_admin)):
    code = _hospital_or_404(db, hospital_code).code
    security.set_hospital_status(db, code, "active")
    ps.audit(admin, "hospital.enable", hospital_code=code, ip=client_ip(request))
    return {"success": True, "hospital": row_to_dict(security.get_hospital_by_code(db, code))}


@router.post("/hospitals/{hospital_code}/admin")
def platform_hospital_first_admin(hospital_code: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                                  admin: dict = Depends(require_platform_admin)):
    """First Super Admin for a hospital that has no users yet."""
    hospital = _hospital_or_404(db, hospital_code)
    result = security.signup_hospital_admin(db, payload, hospital_id=hospital.id)
    if not result.get("success"):
        status = 409 if "already configured" in (result.get("message") or "").lower() else 400
        ps.audit(admin, "hospital.first_admin", outcome="denied", hospital_code=hospital.code, ip=client_ip(request), details={"reason": result.get("message")})
        raise HTTPException(status_code=status, detail=result)
    ps.audit(admin, "hospital.first_admin", hospital_code=hospital.code, ip=client_ip(request), details={"username": payload.get("username")})
    return result


@router.post("/hospitals/{hospital_code}/admin/reset-password")
def platform_admin_reset_password(hospital_code: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                                  admin: dict = Depends(require_platform_admin)):
    hospital = _hospital_or_404(db, hospital_code)
    result = security.reset_hospital_admin_password(db, hospital.id, payload.get("username", ""), payload.get("new_password", ""))
    if not result.get("success"):
        ps.audit(admin, "hospital.admin_reset_password", outcome="denied", hospital_code=hospital.code, ip=client_ip(request),
                 details={"username": payload.get("username"), "reason": result.get("message")})
        raise HTTPException(status_code=400, detail=result)
    ps.audit(admin, "hospital.admin_reset_password", hospital_code=hospital.code, ip=client_ip(request), details={"username": payload.get("username")})
    return result


# --------------------------------------------------- platform admin users --

@router.get("/admins")
def platform_admins_list(db: Session = Depends(get_db), admin: dict = Depends(require_platform_root)):
    return {"admins": [ps.public(a) for a in db.query(PlatformAdmins).order_by(PlatformAdmins.id).all()]}


@router.post("/admins")
def platform_admins_create(request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                           admin: dict = Depends(require_platform_root)):
    username = (payload.get("username") or "").strip()
    if len(username) < 3 or len(username) > 64:
        raise HTTPException(status_code=400, detail="Username must be 3-64 characters.")
    error = ps.validate_password(payload.get("password", ""))
    if error:
        raise HTTPException(status_code=400, detail=error)
    if ps.get_by_username(db, username):
        raise HTTPException(status_code=409, detail="Username already exists.")
    created = ps.create_admin(db, username, payload["password"], full_name=payload.get("full_name"),
                              email=payload.get("email"), is_root=bool(payload.get("is_root")))
    ps.audit(admin, "admin.create", ip=client_ip(request), details={"username": created.username, "is_root": created.is_root})
    return {"admin": ps.public(created)}


@router.post("/admins/{admin_id}/deactivate")
def platform_admins_deactivate(admin_id: int, request: Request, db: Session = Depends(get_db), admin: dict = Depends(require_platform_root)):
    target = db.query(PlatformAdmins).filter(PlatformAdmins.id == admin_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="Platform admin not found")
    if target.is_root and target.status == "active" and not ps.other_active_root_exists(db, target.id):
        db.rollback()
        ps.audit(admin, "admin.deactivate", outcome="denied", ip=client_ip(request), details={"target": target.username, "reason": "last root"})
        raise HTTPException(status_code=409, detail="This is the last active root platform admin.")
    target.status = "inactive"
    db.commit()
    ps.drop_admin_sessions(db, target.id)
    ps.audit(admin, "admin.deactivate", ip=client_ip(request), details={"target": target.username})
    return {"admin": ps.public(target)}


@router.post("/admins/{admin_id}/activate")
def platform_admins_activate(admin_id: int, request: Request, db: Session = Depends(get_db), admin: dict = Depends(require_platform_root)):
    target = db.query(PlatformAdmins).filter(PlatformAdmins.id == admin_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="Platform admin not found")
    target.status = "active"
    db.commit()
    ps.audit(admin, "admin.activate", ip=client_ip(request), details={"target": target.username})
    return {"admin": ps.public(target)}


@router.post("/admins/{admin_id}/reset-password")
def platform_admins_reset_password(admin_id: int, request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                                   admin: dict = Depends(require_platform_root)):
    target = db.query(PlatformAdmins).filter(PlatformAdmins.id == admin_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="Platform admin not found")
    error = ps.validate_password(payload.get("new_password", ""))
    if error:
        raise HTTPException(status_code=400, detail=error)
    ps.set_password(db, target.id, payload["new_password"])
    ps.drop_admin_sessions(db, target.id)
    ps.audit(admin, "admin.reset_password", ip=client_ip(request), details={"target": target.username})
    return {"success": True}


# ---------------------------------------------------------------- audit --

@router.get("/audit-log")
def platform_audit_log(limit: int = Query(100, ge=1, le=500), before_id: Optional[int] = None, hospital_code: Optional[str] = None,
                       db: Session = Depends(get_db), admin: dict = Depends(require_platform_admin)):
    query = db.query(PlatformAuditLog)
    if before_id:
        query = query.filter(PlatformAuditLog.id < before_id)
    if hospital_code:
        query = query.filter(PlatformAuditLog.hospital_code == hospital_code.strip().lower())
    rows = query.order_by(PlatformAuditLog.id.desc()).limit(limit).all()
    return {"entries": [{
        "id": r.id, "admin": r.admin_username, "action": r.action, "outcome": r.outcome, "hospital_code": r.hospital_code,
        "details": r.details, "ip_address": r.ip_address, "created_at": r.created_at.isoformat() if r.created_at else None,
    } for r in rows]}


# -------------------------------------------------------- organizations --

def _org_or_404(db: Session, org_id: int) -> dict:
    row = db.execute(text("SELECT id, code, name, status FROM organizations WHERE id = :i"), {"i": org_id}).first()
    if not row:
        raise HTTPException(status_code=404, detail="Organization not found")
    return {"id": row[0], "code": row[1], "name": row[2], "status": row[3]}


@router.get("/organizations")
def platform_orgs_list(db: Session = Depends(get_db), admin: dict = Depends(require_platform_admin)):
    orgs = []
    for r in db.execute(text("SELECT id, code, name, status FROM organizations ORDER BY name, id")).fetchall():
        hospitals = db.execute(text("""SELECT h.id, h.code, h.name FROM organization_hospitals oh JOIN hospitals h ON h.id = oh.hospital_id
                                       WHERE oh.organization_id = :o ORDER BY h.name"""), {"o": r[0]}).fetchall()
        admins = db.execute(text("""SELECT a.id, a.username, a.full_name, a.email, a.status,
                                           COALESCE((SELECT array_agg(g.hospital_id ORDER BY g.hospital_id) FROM organization_admin_hospitals g
                                                     WHERE g.organization_admin_id = a.id), '{}')
                                    FROM organization_admins a WHERE a.organization_id = :o ORDER BY a.username"""), {"o": r[0]}).fetchall()
        orgs.append({"id": r[0], "code": r[1], "name": r[2], "status": r[3],
                     "hospitals": [{"id": h[0], "code": h[1], "name": h[2]} for h in hospitals],
                     "admins": [{"id": a[0], "username": a[1], "full_name": a[2], "email": a[3], "status": a[4], "hospital_ids": list(a[5])} for a in admins]})
    return {"organizations": orgs}


@router.post("/organizations")
def platform_orgs_create(request: Request, payload: dict = Body(...), db: Session = Depends(get_db), admin: dict = Depends(require_platform_admin)):
    code = validate_hospital_code(payload.get("code", ""))
    name = (payload.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Organization name is required.")
    if db.execute(text("SELECT 1 FROM organizations WHERE lower(code) = :c"), {"c": code}).first():
        raise HTTPException(status_code=409, detail="Organization code already exists.")
    org_id = db.execute(text("INSERT INTO organizations (code, name) VALUES (:c, :n) RETURNING id"), {"c": code, "n": name}).scalar()
    db.commit()
    ps.audit(admin, "organization.create", ip=client_ip(request), details={"code": code})
    return {"organization": _org_or_404(db, org_id)}


@router.post("/organizations/{org_id}/hospitals")
def platform_orgs_add_hospital(org_id: int, request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                               admin: dict = Depends(require_platform_admin)):
    org = _org_or_404(db, org_id)
    hospital = _hospital_or_404(db, payload.get("hospital_code", ""))
    owner = db.execute(text("SELECT organization_id FROM organization_hospitals WHERE hospital_id = :h"), {"h": hospital.id}).scalar()
    if owner and owner != org_id:
        raise HTTPException(status_code=409, detail="That hospital already belongs to another organization.")
    db.execute(text("INSERT INTO organization_hospitals (organization_id, hospital_id) VALUES (:o, :h) ON CONFLICT DO NOTHING"),
               {"o": org_id, "h": hospital.id})
    db.commit()
    ps.audit(admin, "organization.add_hospital", hospital_code=hospital.code, ip=client_ip(request), details={"organization": org["code"]})
    return {"success": True}


@router.delete("/organizations/{org_id}/hospitals/{hospital_code}")
def platform_orgs_remove_hospital(org_id: int, hospital_code: str, request: Request, db: Session = Depends(get_db),
                                  admin: dict = Depends(require_platform_admin)):
    org = _org_or_404(db, org_id)
    hospital = _hospital_or_404(db, hospital_code)
    # Removing a hospital also withdraws every organization admin's grant to it.
    db.execute(text("DELETE FROM organization_admin_hospitals WHERE hospital_id = :h AND organization_admin_id IN "
                    "(SELECT id FROM organization_admins WHERE organization_id = :o)"), {"h": hospital.id, "o": org_id})
    db.execute(text("DELETE FROM organization_hospitals WHERE organization_id = :o AND hospital_id = :h"), {"o": org_id, "h": hospital.id})
    db.commit()
    ps.audit(admin, "organization.remove_hospital", hospital_code=hospital.code, ip=client_ip(request), details={"organization": org["code"]})
    return {"success": True}


@router.post("/organizations/{org_id}/admins")
def platform_orgs_create_admin(org_id: int, request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                               admin: dict = Depends(require_platform_admin)):
    org = _org_or_404(db, org_id)
    username = (payload.get("username") or "").strip()
    if len(username) < 3 or len(username) > 64:
        raise HTTPException(status_code=400, detail="Username must be 3-64 characters.")
    error = org_service.validate_password(payload.get("password", ""))
    if error:
        raise HTTPException(status_code=400, detail=error)
    if db.execute(text("SELECT 1 FROM organization_admins WHERE lower(username) = lower(:u)"), {"u": username}).first():
        raise HTTPException(status_code=409, detail="Username already exists.")
    try:
        admin_id = org_service.create_admin(db, org_id, username, payload["password"], payload.get("full_name"), payload.get("email"))
        granted = org_service.set_admin_hospitals(db, admin_id, org_id, payload.get("hospital_ids") or [])
    except ValueError as exc:
        db.rollback()
        db.execute(text("DELETE FROM organization_admins WHERE lower(username) = lower(:u) AND organization_id = :o"), {"u": username, "o": org_id})
        db.commit()
        raise HTTPException(status_code=400, detail=str(exc))
    ps.audit(admin, "organization.create_admin", ip=client_ip(request), details={"organization": org["code"], "username": username, "hospital_ids": granted})
    return {"admin_id": admin_id, "hospital_ids": granted}


@router.put("/organizations/{org_id}/admins/{admin_id}/hospitals")
def platform_orgs_set_admin_hospitals(org_id: int, admin_id: int, request: Request, payload: dict = Body(...), db: Session = Depends(get_db),
                                      admin: dict = Depends(require_platform_admin)):
    org = _org_or_404(db, org_id)
    if not db.execute(text("SELECT 1 FROM organization_admins WHERE id = :a AND organization_id = :o"), {"a": admin_id, "o": org_id}).first():
        raise HTTPException(status_code=404, detail="Organization admin not found")
    try:
        granted = org_service.set_admin_hospitals(db, admin_id, org_id, payload.get("hospital_ids") or [])
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(exc))
    ps.audit(admin, "organization.set_admin_hospitals", ip=client_ip(request), details={"organization": org["code"], "admin_id": admin_id, "hospital_ids": granted})
    return {"hospital_ids": granted}


@router.post("/organizations/{org_id}/admins/{admin_id}/{action}")
def platform_orgs_admin_action(org_id: int, admin_id: int, action: str, request: Request, payload: dict = Body(default={}),
                               db: Session = Depends(get_db), admin: dict = Depends(require_platform_admin)):
    org = _org_or_404(db, org_id)
    if action not in ("deactivate", "activate", "reset-password"):
        raise HTTPException(status_code=404, detail="Unknown action")
    if not db.execute(text("SELECT 1 FROM organization_admins WHERE id = :a AND organization_id = :o"), {"a": admin_id, "o": org_id}).first():
        raise HTTPException(status_code=404, detail="Organization admin not found")
    if action == "reset-password":
        error = org_service.validate_password((payload or {}).get("new_password", ""))
        if error:
            raise HTTPException(status_code=400, detail=error)
        org_service.set_password(db, admin_id, payload["new_password"])
        org_service.drop_admin_sessions(db, admin_id)
    else:
        db.execute(text("UPDATE organization_admins SET status = :s WHERE id = :a"), {"s": "inactive" if action == "deactivate" else "active", "a": admin_id})
        db.commit()
        if action == "deactivate":
            org_service.drop_admin_sessions(db, admin_id)
    ps.audit(admin, f"organization.admin_{action.replace('-', '_')}", ip=client_ip(request), details={"organization": org["code"], "admin_id": admin_id})
    return {"success": True}


@router.get("/tenant-isolation")
def platform_tenant_isolation(admin: dict = Depends(require_platform_admin)):
    """Read-only health of the database-level isolation (hospital_id coverage, RLS, per-hospital keys)."""
    import tenant_isolation
    from database import engine
    return tenant_isolation.status(engine)

