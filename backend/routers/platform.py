"""Platform admin API: log in as a platform admin and manage hospitals. Nothing here reads or returns
hospital clinical, billing or patient data - only hospital records and head-counts."""
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, Response
from sqlalchemy import text
from sqlalchemy.orm import Session

import org_service
import platform_service as ps
import security
import database
import tenancy
import tenant_backup
import tenant_provision
import uhid_format
import whatsapp
from common import client_ip
from database import db_session, get_control_db
from deps import require_platform_admin, require_platform_root, validate_hospital_code
from models import Hospitals, PlatformAdmins, PlatformAuditLog
from input_checks import text_value

router = APIRouter(prefix="/api/platform", tags=["platform"])


def _cookie_kwargs(request: Request) -> dict:
    import os
    secure = request.url.scheme == "https" or (os.getenv("SESSION_COOKIE_SECURE", "").lower() == "true")
    same_site = os.getenv("PLATFORM_COOKIE_SAMESITE", "Strict")
    if same_site not in ("Lax", "Strict", "None"):
        same_site = "Strict"
    return dict(httponly=True, secure=secure, samesite=same_site.lower(), path="/")


PUBLIC_HOSPITAL_COLUMNS = ("id", "code", "name", "status", "disabled_at", "disabled_reason", "created_at", "db_name",
                           "provision_status", "schema_version", "migration_status", "migration_error", "migrated_at",
                           "last_backup_at", "last_backup_bytes", "whatsapp_enabled")


def row_to_dict(hospital) -> Optional[dict]:
    """Hospitals ORM row -> JSON-safe dict. An allowlist: the database login and its encrypted password
    (db_user, db_secret) are never part of any response."""
    if hospital is None:
        return None
    out = {}
    for name in PUBLIC_HOSPITAL_COLUMNS:
        value = getattr(hospital, name, None)
        out[name] = value.isoformat() if hasattr(value, "isoformat") else value
    licensed = security.parse_enabled_modules(getattr(hospital, "enabled_modules", None))
    off = [f"!{page}" for page in security.parse_disabled_pages(getattr(hospital, "enabled_modules", None))]
    out["modules"] = None if licensed is None else [m for m in licensed if m not in security.CORE_MODULES] + off  # None = every module
    return out


def _hospital_or_404(db: Session, code: str) -> Hospitals:
    hospital = security.get_hospital_by_code(db, validate_hospital_code(code))
    if not hospital:
        raise HTTPException(status_code=404, detail="Hospital not found")
    return hospital


# ----------------------------------------------------------------- auth --

@router.post("/auth/login")
def platform_login(request: Request, response: Response, payload: dict = Body(...), db: Session = Depends(get_control_db)):
    ip = client_ip(request)
    username = text_value(payload.get("username"), "username").strip()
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
def platform_logout(request: Request, response: Response, db: Session = Depends(get_control_db)):
    token = request.cookies.get(ps.PLATFORM_COOKIE_NAME)
    ps.delete_session(db, token)
    response.delete_cookie(ps.PLATFORM_COOKIE_NAME, path="/")
    return {"success": True}


@router.get("/auth/me")
def platform_me(response: Response, admin: dict = Depends(require_platform_admin)):
    response.headers["Cache-Control"] = "no-store"
    return {"admin": admin}


@router.post("/auth/change-password")
def platform_change_password(request: Request, payload: dict = Body(...), admin: dict = Depends(require_platform_admin),
                             db: Session = Depends(get_control_db)):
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


_DB_SIZE_CACHE_TTL = 60.0
_db_size_lock = threading.Lock()
_db_size_cache: tuple[float, tuple[str, ...], dict[str, int]] = (0.0, (), {})


def _database_sizes(names: list[str]) -> dict[str, int]:
    if not names:
        return {}
    key = tuple(sorted(names))
    now = time.monotonic()
    with _db_size_lock:
        ts, cached_key, cached = _db_size_cache
        if cached_key == key and now - ts < _DB_SIZE_CACHE_TTL:
            return cached
    with tenant_provision._autocommit(database_admin()) as conn:
        sizes = dict(conn.execute(text("SELECT datname, pg_database_size(datname) FROM pg_database WHERE datname = ANY(:n)"), {"n": names}).fetchall())
    with _db_size_lock:
        globals()["_db_size_cache"] = (time.monotonic(), key, sizes)
    return sizes


def _hospital_stats(hid: int, db_name: Optional[str], provision_status: Optional[str], sizes: dict[str, int]) -> tuple[int, dict]:
    entry = {"database": db_name or "shared", "database_size_bytes": sizes.get(db_name), "database_healthy": None}
    if provision_status != "ready":
        entry.update({"user_count": 0, "active_user_count": 0, "super_admin_count": 0, "last_activity": None, "database_healthy": False})
        return hid, entry
    try:
        with db_session(hospital_id=hid, bypass_rls=True) as hdb:
            total, active, supers, last = hdb.execute(text("""
                SELECT COUNT(*),
                       COUNT(*) FILTER (WHERE COALESCE(status,'active') <> 'inactive'),
                       COUNT(*) FILTER (WHERE user_type = 'super_admin' AND COALESCE(status,'active') <> 'inactive'),
                       (SELECT MAX(last_seen) FROM sessions WHERE hospital_id = :h)
                FROM users WHERE hospital_id = :h"""), {"h": hid}).one()
        entry.update({"user_count": total, "active_user_count": active, "super_admin_count": supers,
                      "last_activity": last.isoformat() if last else None, "database_healthy": True})
    except Exception:
        entry.update({"user_count": 0, "active_user_count": 0, "super_admin_count": 0, "last_activity": None,
                      "database_healthy": False, "database_error": True})
    return hid, entry


def _stats(db: Session) -> dict:
    """Per-hospital dashboard figures, read from each hospital's own database: head-counts (never records),
    connection health and size."""
    rows = db.execute(text("SELECT id, db_name, provision_status FROM hospitals")).fetchall()
    names = [r[1] for r in rows if r[1]]
    sizes = _database_sizes(names)
    if len(rows) <= 1:
        return dict(_hospital_stats(hid, db_name, provision_status, sizes) for hid, db_name, provision_status in rows)
    with ThreadPoolExecutor(max_workers=min(8, len(rows))) as pool:
        return dict(pool.map(lambda r: _hospital_stats(r[0], r[1], r[2], sizes), rows))


def database_admin():
    from database import admin_engine
    return admin_engine


@router.get("/hospitals")
def platform_hospitals_list(db: Session = Depends(get_control_db), admin: dict = Depends(require_platform_admin)):
    stats = _stats(db)
    return {"hospitals": [_hospital_row(h, stats) for h in security.list_hospitals(db)]}


@router.post("/hospitals")
def platform_hospitals_create(request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
                              admin: dict = Depends(require_platform_admin)):
    """Create a hospital WITH ITS OWN DATABASE and its own database login.

    The registry row is created as `provisioning`; the hospital becomes `ready` (and usable) only after the
    database, schema, catalogue and (optionally) first Super Admin all succeed. Any failure removes the
    database, login and registry row again. A repeated request for an existing ready hospital changes
    nothing; for one stuck in provisioning it cleans up and retries. Creation of one code is serialized, so
    two simultaneous requests cannot build two databases."""
    code = validate_hospital_code(payload.get("hospital_code", ""))
    name = (payload.get("name") or "").strip() or code.replace("-", " ").title()
    try:
        uhid_fmt = uhid_format.validate(payload.get("uhid_format"))  # blank = the default PAT-YYYYMMDD-0001
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"success": False, "message": str(exc)})
    first_admin = payload.get("admin") if isinstance(payload.get("admin"), dict) else None
    if first_admin:
        error = security.validate_password(first_admin.get("password", ""))
        if error or not (first_admin.get("username") or "").strip():
            raise HTTPException(status_code=400, detail={"success": False, "message": error or "Admin username is required."})
    with database.engine.connect() as lock_conn:  # one creation per code at a time
        lock_conn.execute(text("SELECT pg_advisory_lock(hashtext(:c))"), {"c": "create-hospital:" + code})
        try:
            db.rollback()
            existing = security.get_hospital_by_code(db, code)
            if existing and existing.provision_status == "ready":
                return {"created": False, "hospital_id": existing.id, "hospital": row_to_dict(existing), "admin": None}
            if existing:  # an earlier attempt died half-way: clean it up and retry
                if existing.db_name or tenant_provision.database_exists(tenancy.hospital_db_name(code)):
                    tenant_provision.drop_database(existing.db_name or tenancy.hospital_db_name(code), existing.db_user)
                hospital_id = existing.id
                db.execute(text("UPDATE hospitals SET name = :n, status = 'active', db_name = NULL, db_user = NULL, db_secret = NULL, provision_status = 'provisioning' WHERE id = :i"),
                           {"n": name, "i": hospital_id})
                db.commit()
            else:
                hospital_id, _created = security.create_hospital(db, code, name)
                db.execute(text("UPDATE hospitals SET provision_status = 'provisioning' WHERE id = :i"), {"i": hospital_id})
                db.commit()
            tenancy.invalidate()
            hospital = {"id": hospital_id, "code": code, "name": name, "status": "active"}
            built = None
            try:
                built = tenant_provision.provision(hospital)
                with database.engine.begin() as conn:
                    tenant_provision.store_credentials(conn, hospital_id, built["db_name"], built["db_user"], built["password"])
                tenancy.invalidate()
                if isinstance(payload.get("modules"), list):  # modules chosen while creating the hospital
                    stored_modules = security.enabled_modules_to_storage(payload["modules"])
                    db.execute(text("UPDATE hospitals SET enabled_modules = :m WHERE id = :i"), {"m": stored_modules, "i": hospital_id})
                    db.commit()
                    _sync_tenant_row(hospital_id, "UPDATE hospitals SET enabled_modules = :m WHERE id = :i", {"m": stored_modules, "i": hospital_id})
                if uhid_fmt:
                    db.execute(text("UPDATE hospitals SET uhid_format = :f WHERE id = :i"), {"f": uhid_fmt, "i": hospital_id})
                    db.commit()
                    _sync_tenant_row(hospital_id, "UPDATE hospitals SET uhid_format = :f WHERE id = :i", {"f": uhid_fmt, "i": hospital_id})
                admin_result = None
                if first_admin:
                    with db_session(hospital_id=hospital_id) as hdb:
                        admin_result = security.signup_hospital_admin(hdb, first_admin, hospital_id=hospital_id)
                    if not admin_result.get("success"):
                        raise ValueError(admin_result)
            except Exception as exc:
                db.rollback()
                if built:
                    try:
                        tenant_provision.drop_database(built["db_name"], built["db_user"])
                    except Exception:
                        pass
                db.execute(text("DELETE FROM hospitals WHERE id = :i"), {"i": hospital_id})
                db.commit()
                tenancy.invalidate()
                ps.audit(admin, "hospital.create", outcome="denied", hospital_code=code, ip=client_ip(request), details={"reason": str(exc)[:300]})
                if isinstance(exc, ValueError) and exc.args and isinstance(exc.args[0], dict):
                    raise HTTPException(status_code=400, detail=exc.args[0])
                raise HTTPException(status_code=500, detail=f"Could not create the hospital database: {exc}")
        finally:
            lock_conn.execute(text("SELECT pg_advisory_unlock(hashtext(:c))"), {"c": "create-hospital:" + code})
    ps.audit(admin, "hospital.create", hospital_code=code, ip=client_ip(request),
             details={"database": built["db_name"], "first_admin": (first_admin or {}).get("username"), "uhid_format": uhid_fmt or "default"})
    return {"created": True, "hospital_id": hospital_id, "hospital": row_to_dict(security.get_hospital_by_code(db, code)), "admin": admin_result}


@router.patch("/hospitals/{hospital_code}")
def platform_hospital_update(hospital_code: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
                             admin: dict = Depends(require_platform_admin)):
    hospital = _hospital_or_404(db, hospital_code)
    name = (payload.get("name") or "").strip()
    if not name or len(name) > 200:
        raise HTTPException(status_code=400, detail="Hospital name is required (max 200 characters).")
    before = hospital.name
    hospital.name = name
    db.commit()
    _sync_tenant_row(hospital.id, "UPDATE hospitals SET name = :n WHERE id = :i", {"n": name, "i": hospital.id})
    ps.audit(admin, "hospital.update", hospital_code=hospital.code, ip=client_ip(request), details={"name_from": before, "name_to": name})
    return {"hospital": row_to_dict(hospital)}


# ------------------------------------------------------------- whatsapp --

@router.get("/hospitals/{hospital_code}/whatsapp")
def platform_whatsapp_get(hospital_code: str, db: Session = Depends(get_control_db), admin: dict = Depends(require_platform_admin)):
    return {"whatsapp": whatsapp.settings_view(_hospital_or_404(db, hospital_code))}


@router.put("/hospitals/{hospital_code}/whatsapp")
def platform_whatsapp_save(hospital_code: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
                           admin: dict = Depends(require_platform_admin)):
    hospital = _hospital_or_404(db, hospital_code)
    try:
        whatsapp.apply_settings(hospital, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    db.commit()
    view = whatsapp.settings_view(hospital)
    ps.audit(admin, "hospital.whatsapp_update", hospital_code=hospital.code, ip=client_ip(request),
             details={**view, "token_changed": bool(str(payload.get("access_token") or "").strip())})
    return {"whatsapp": view}


@router.delete("/hospitals/{hospital_code}/whatsapp")
def platform_whatsapp_remove(hospital_code: str, request: Request, db: Session = Depends(get_control_db),
                             admin: dict = Depends(require_platform_admin)):
    hospital = _hospital_or_404(db, hospital_code)
    whatsapp.clear_settings(hospital)
    db.commit()
    ps.audit(admin, "hospital.whatsapp_remove", hospital_code=hospital.code, ip=client_ip(request))
    return {"whatsapp": whatsapp.settings_view(hospital)}


@router.post("/hospitals/{hospital_code}/whatsapp/check")
def platform_whatsapp_check(hospital_code: str, request: Request, db: Session = Depends(get_control_db),
                            admin: dict = Depends(require_platform_admin)):
    hospital = _hospital_or_404(db, hospital_code)
    try:
        return whatsapp.check_connection(hospital)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except whatsapp.WhatsAppError as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.post("/hospitals/{hospital_code}/whatsapp/test")
def platform_whatsapp_test(hospital_code: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
                           admin: dict = Depends(require_platform_admin)):
    hospital = _hospital_or_404(db, hospital_code)
    try:
        message_id = whatsapp.send_test(hospital, payload.get("to"), payload.get("template"), payload.get("language"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except whatsapp.WhatsAppError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    ps.audit(admin, "hospital.whatsapp_test", hospital_code=hospital.code, ip=client_ip(request),
             details={"template": payload.get("template"), "to_last4": str(payload.get("to") or "")[-4:]})
    return {"success": True, "message_id": message_id}


@router.get("/modules")
def platform_modules(admin: dict = Depends(require_platform_admin)):
    """The module catalogue a hospital can be licensed for, grouped for the console."""
    return {"modules": [{"key": k, "label": label, "group": group, "description": desc,
                         "pages": [{"key": p, "label": name} for p, name in security.MODULE_PAGES.get(k, [])]}
                        for k, label, group, desc in security.MODULE_CATALOG],
            "always_on": list(security.CORE_MODULES)}


@router.put("/hospitals/{hospital_code}/modules")
def platform_hospital_modules(hospital_code: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
                              admin: dict = Depends(require_platform_admin)):
    """Choose which modules this hospital may use. Takes effect on the hospital's next request; a module
    that is switched off disappears from every user there, Super Admins included. Data is kept, so switching
    it back on restores everything."""
    hospital = _hospital_or_404(db, hospital_code)
    modules = payload.get("modules")
    if not isinstance(modules, list):
        raise HTTPException(status_code=400, detail="Send the list of modules to enable.")
    unknown = sorted({str(m) for m in modules} - set(security.LICENSABLE_MODULES) - set(security.PAGE_OFF_KEYS))
    if unknown:
        raise HTTPException(status_code=400, detail=f"Unknown module(s): {', '.join(unknown)}")
    before = security.parse_enabled_modules(hospital.enabled_modules)
    off_before = security.parse_disabled_pages(hospital.enabled_modules)
    stored = security.enabled_modules_to_storage(modules)
    hospital.enabled_modules = stored
    db.commit()
    _sync_tenant_row(hospital.id, "UPDATE hospitals SET enabled_modules = :m WHERE id = :i", {"m": stored, "i": hospital.id})
    ps.audit(admin, "hospital.modules", hospital_code=hospital.code, ip=client_ip(request),
             details={"from": "all" if before is None else sorted(before), "to": "all" if stored is None else sorted(security.parse_enabled_modules(stored)),
                      "screens_off_from": off_before, "screens_off_to": security.parse_disabled_pages(stored)})
    return {"success": True, "hospital": row_to_dict(hospital)}


def _sync_tenant_row(hospital_id: int, sql: str, params: dict, drop_sessions: bool = False) -> None:
    """The hospital's own database keeps a copy of its hospital row (name, status) that login and session
    checks read; keep it in step with the registry."""
    tenancy.invalidate()
    row = tenancy.lookup_by_id(hospital_id)
    if not row or not row.get("db_name"):
        return
    with db_session(hospital_id=hospital_id, bypass_rls=True) as hdb:
        hdb.execute(text(sql), params)
        if drop_sessions:
            hdb.execute(text("DELETE FROM sessions WHERE hospital_id = :i"), {"i": hospital_id})
        hdb.commit()


@router.post("/hospitals/{hospital_code}/disable")
def platform_hospital_disable(hospital_code: str, request: Request, payload: dict = Body(default={}), db: Session = Depends(get_control_db),
                              admin: dict = Depends(require_platform_admin)):
    code = _hospital_or_404(db, hospital_code).code
    reason = (payload or {}).get("reason")
    security.set_hospital_status(db, code, "inactive", reason=reason)
    hospital = security.get_hospital_by_code(db, code)
    _sync_tenant_row(hospital.id, "UPDATE hospitals SET status = 'inactive', disabled_at = now(), disabled_reason = :r WHERE id = :i",
                     {"r": reason, "i": hospital.id}, drop_sessions=True)
    ps.audit(admin, "hospital.disable", hospital_code=code, ip=client_ip(request), details={"reason": reason})
    return {"success": True, "hospital": row_to_dict(hospital)}


@router.post("/hospitals/{hospital_code}/enable")
def platform_hospital_enable(hospital_code: str, request: Request, db: Session = Depends(get_control_db),
                             admin: dict = Depends(require_platform_admin)):
    code = _hospital_or_404(db, hospital_code).code
    security.set_hospital_status(db, code, "active")
    hospital = security.get_hospital_by_code(db, code)
    _sync_tenant_row(hospital.id, "UPDATE hospitals SET status = 'active', disabled_at = NULL, disabled_reason = NULL WHERE id = :i", {"i": hospital.id})
    ps.audit(admin, "hospital.enable", hospital_code=code, ip=client_ip(request))
    return {"success": True, "hospital": row_to_dict(hospital)}


@router.post("/hospitals/{hospital_code}/delete")
def platform_hospital_delete(hospital_code: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
                             admin: dict = Depends(require_platform_root)):
    """PERMANENTLY delete a hospital and all of its data. Cannot be undone.

    Root platform admins only. The hospital must already be disabled, and the caller must type the
    hospital's code as confirmation. A hospital with its own database has that database dropped; any
    leftover rows in the shared database are removed all-or-nothing."""
    hospital = _hospital_or_404(db, hospital_code)
    code, hospital_id, name, db_name = hospital.code, hospital.id, hospital.name, hospital.db_name
    if (payload.get("confirm_code") or "").strip().lower() != code:
        raise HTTPException(status_code=400, detail="Type the hospital code exactly to confirm the deletion.")
    if hospital.status != "inactive":
        raise HTTPException(status_code=409, detail="Disable the hospital first, then delete it.")
    import tenant_isolation
    footprint = {}
    try:
        with db_session(hospital_id=hospital_id, bypass_rls=True) as hdb:
            footprint = tenant_isolation.hospital_footprint(hdb.connection(), hospital_id)
        with db_session(bypass_rls=True) as purge_db:  # the shared database: legacy rows, then the registry row
            result = tenant_isolation.purge_hospital(purge_db.connection(), hospital_id)
            purge_db.commit()
        if db_name:
            tenant_provision.drop_database(db_name, hospital.db_user)
    except Exception as exc:
        ps.audit(admin, "hospital.delete", outcome="denied", hospital_code=code, ip=client_ip(request), details={"reason": str(exc)[:300]})
        raise HTTPException(status_code=409, detail=f"Nothing was deleted. {exc}")
    tenancy.invalidate()
    try:  # uploaded letterhead / footer images
        import shutil
        import branding
        shutil.rmtree(branding._dir(hospital_id), ignore_errors=True)
        branding.invalidate(hospital_id)
    except Exception:
        pass
    ps.audit(admin, "hospital.delete", hospital_code=code, ip=client_ip(request),
             details={"name": name, "database": db_name, "removed": footprint, **result})
    return {"success": True, "deleted": {"code": code, "name": name, **footprint}}


@router.post("/hospitals/{hospital_code}/admin")
def platform_hospital_first_admin(hospital_code: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
                                  admin: dict = Depends(require_platform_admin)):
    """First Super Admin for a hospital that has no users yet."""
    hospital = _hospital_or_404(db, hospital_code)
    with db_session(hospital_id=hospital.id) as hdb:
        result = security.signup_hospital_admin(hdb, payload, hospital_id=hospital.id)
    if not result.get("success"):
        status = 409 if "already configured" in (result.get("message") or "").lower() else 400
        ps.audit(admin, "hospital.first_admin", outcome="denied", hospital_code=hospital.code, ip=client_ip(request), details={"reason": result.get("message")})
        raise HTTPException(status_code=status, detail=result)
    ps.audit(admin, "hospital.first_admin", hospital_code=hospital.code, ip=client_ip(request), details={"username": payload.get("username")})
    return result


@router.post("/hospitals/{hospital_code}/admin/reset-password")
def platform_admin_reset_password(hospital_code: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
                                  admin: dict = Depends(require_platform_admin)):
    hospital = _hospital_or_404(db, hospital_code)
    with db_session(hospital_id=hospital.id) as hdb:
        result = security.reset_hospital_admin_password(hdb, hospital.id, payload.get("username", ""), payload.get("new_password", ""))
    if not result.get("success"):
        ps.audit(admin, "hospital.admin_reset_password", outcome="denied", hospital_code=hospital.code, ip=client_ip(request),
                 details={"username": payload.get("username"), "reason": result.get("message")})
        raise HTTPException(status_code=400, detail=result)
    ps.audit(admin, "hospital.admin_reset_password", hospital_code=hospital.code, ip=client_ip(request), details={"username": payload.get("username")})
    return result


# ------------------------------------------------------------- backups --

@router.post("/hospitals/{hospital_code}/backup")
def platform_hospital_backup(hospital_code: str, request: Request, db: Session = Depends(get_control_db), admin: dict = Depends(require_platform_root)):
    """Encrypted backup of this ONE hospital's database."""
    hospital = _hospital_or_404(db, hospital_code)
    try:
        result = tenant_backup.backup_hospital(hospital.code, reason="manual")
    except Exception as exc:
        ps.audit(admin, "hospital.backup", outcome="denied", hospital_code=hospital.code, ip=client_ip(request), details={"reason": str(exc)[:300]})
        raise HTTPException(status_code=409, detail=f"Backup failed: {exc}")
    ps.audit(admin, "hospital.backup", hospital_code=hospital.code, ip=client_ip(request), details=result)
    return result


@router.get("/hospitals/{hospital_code}/backups")
def platform_hospital_backups(hospital_code: str, db: Session = Depends(get_control_db), admin: dict = Depends(require_platform_root)):
    hospital = _hospital_or_404(db, hospital_code)
    return {"backups": tenant_backup.list_backups(hospital.code)}


@router.post("/hospitals/{hospital_code}/restore")
def platform_hospital_restore(hospital_code: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
                              admin: dict = Depends(require_platform_root)):
    """Restore a backup into a NEW database beside the live one, verified against the backup. The live
    hospital is not touched; use promote to switch to the restored database."""
    hospital = _hospital_or_404(db, hospital_code)
    try:
        result = tenant_backup.restore_hospital(hospital.code, payload.get("file", ""))
    except Exception as exc:
        ps.audit(admin, "hospital.restore", outcome="denied", hospital_code=hospital.code, ip=client_ip(request), details={"reason": str(exc)[:300]})
        raise HTTPException(status_code=409, detail=f"Restore failed (nothing was changed): {exc}")
    ps.audit(admin, "hospital.restore", hospital_code=hospital.code, ip=client_ip(request), details=result)
    return result


@router.post("/hospitals/{hospital_code}/restore/promote")
def platform_hospital_promote(hospital_code: str, request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
                              admin: dict = Depends(require_platform_root)):
    hospital = _hospital_or_404(db, hospital_code)
    try:
        result = tenant_backup.promote_restore(hospital.code, payload.get("restored_db", ""))
    except Exception as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    ps.audit(admin, "hospital.restore_promote", hospital_code=hospital.code, ip=client_ip(request), details=result)
    return result


# --------------------------------------------------- platform admin users --

@router.get("/admins")
def platform_admins_list(db: Session = Depends(get_control_db), admin: dict = Depends(require_platform_root)):
    return {"admins": [ps.public(a) for a in db.query(PlatformAdmins).order_by(PlatformAdmins.id).all()]}


@router.post("/admins")
def platform_admins_create(request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
                           admin: dict = Depends(require_platform_root)):
    username = text_value(payload.get("username"), "username").strip()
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
def platform_admins_deactivate(admin_id: int, request: Request, db: Session = Depends(get_control_db), admin: dict = Depends(require_platform_root)):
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
def platform_admins_activate(admin_id: int, request: Request, db: Session = Depends(get_control_db), admin: dict = Depends(require_platform_root)):
    target = db.query(PlatformAdmins).filter(PlatformAdmins.id == admin_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="Platform admin not found")
    target.status = "active"
    db.commit()
    ps.audit(admin, "admin.activate", ip=client_ip(request), details={"target": target.username})
    return {"admin": ps.public(target)}


@router.post("/admins/{admin_id}/reset-password")
def platform_admins_reset_password(admin_id: int, request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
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
                       db: Session = Depends(get_control_db), admin: dict = Depends(require_platform_admin)):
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
def platform_orgs_list(db: Session = Depends(get_control_db), admin: dict = Depends(require_platform_admin)):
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
def platform_orgs_create(request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db), admin: dict = Depends(require_platform_admin)):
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
def platform_orgs_add_hospital(org_id: int, request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
                               admin: dict = Depends(require_platform_admin)):
    org = _org_or_404(db, org_id)
    hospital = _hospital_or_404(db, payload.get("hospital_code", ""))
    owner = db.execute(text("SELECT organization_id FROM organization_hospitals WHERE hospital_id = :h"), {"h": hospital.id}).scalar()
    if owner and owner != org_id:
        raise HTTPException(status_code=409, detail="That hospital already belongs to another organization.")
    db.execute(text("INSERT INTO organization_hospitals (organization_id, hospital_id) VALUES (:o, :h) ON CONFLICT DO NOTHING"),
               {"o": org_id, "h": hospital.id})
    # A hospital added to the group is opened by the group's admins: grant it to the ones that exist now. Access can
    # still be narrowed per admin afterwards ("Set hospitals"); admins created later choose their own hospitals.
    db.execute(text("""INSERT INTO organization_admin_hospitals (organization_admin_id, hospital_id)
                       SELECT a.id, :h FROM organization_admins a WHERE a.organization_id = :o ON CONFLICT DO NOTHING"""),
               {"o": org_id, "h": hospital.id})
    db.commit()
    ps.audit(admin, "organization.add_hospital", hospital_code=hospital.code, ip=client_ip(request), details={"organization": org["code"]})
    return {"success": True}


@router.delete("/organizations/{org_id}/hospitals/{hospital_code}")
def platform_orgs_remove_hospital(org_id: int, hospital_code: str, request: Request, db: Session = Depends(get_control_db),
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
def platform_orgs_create_admin(org_id: int, request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
                               admin: dict = Depends(require_platform_admin)):
    org = _org_or_404(db, org_id)
    username = text_value(payload.get("username"), "username").strip()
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
def platform_orgs_set_admin_hospitals(org_id: int, admin_id: int, request: Request, payload: dict = Body(...), db: Session = Depends(get_control_db),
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
                               db: Session = Depends(get_control_db), admin: dict = Depends(require_platform_admin)):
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
def platform_tenant_isolation(db: Session = Depends(get_control_db), admin: dict = Depends(require_platform_admin)):
    """Read-only health: which hospitals have their own database, plus the shared database's isolation state."""
    import tenant_isolation
    from database import engine
    rows = db.execute(text("SELECT code, db_name FROM hospitals ORDER BY id")).fetchall()
    report = tenant_isolation.status(engine)
    report["hospitals_with_own_database"] = [r[0] for r in rows if r[1]]
    report["hospitals_on_shared_database"] = [r[0] for r in rows if not r[1]]
    return report
