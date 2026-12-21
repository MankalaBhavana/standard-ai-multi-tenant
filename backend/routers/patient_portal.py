"""Patient Portal API.

  /api/patient-portal/...                      patients (own cookie, control-database identity; read-only access to their prescriptions)
  /api/patients/{patient_id}/portal/...        hospital staff (normal hospital session): activate, reset, revoke

A patient session is a different cookie and table from every other login, so it can never satisfy a staff, group or
platform dependency, and no staff cookie is read here. Request bodies carry plain strings that are validated by hand
so that a rejected password is never echoed back in an error."""
import io
import os
from typing import Optional
from urllib.parse import urlparse

import segno
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

import patient_portal as pp
from common import client_ip, log_audit_event
from database import get_control_db, get_db
from deps import current_hospital_id, require_hospital_super_admin, require_permissions

router = APIRouter(prefix="/api/patient-portal", tags=["patient-portal"])
staff_router = APIRouter(prefix="/api/patients", tags=["patient-portal-staff"])


# ----------------------------------------------------------- request bodies --

class LoginBody(BaseModel):
    login_id: str = ""
    password: str = ""


class SelectPatientBody(BaseModel):
    selection_token: str = ""
    account_id: int


class TokenBody(BaseModel):
    token: str = ""


class ActivateBody(BaseModel):
    token: str = ""
    password: str = ""
    confirm_password: str = ""
    accept_terms: bool = False


class LinkBody(BaseModel):
    token: str = ""
    login_id: str = ""
    password: str = ""
    accept_terms: bool = False


class ResetBody(BaseModel):
    token: str = ""
    password: str = ""
    confirm_password: str = ""


class ChangePasswordBody(BaseModel):
    current_password: str = ""
    new_password: str = ""
    confirm_password: str = ""


class SwitchBody(BaseModel):
    hospital_id: int = 0


class StaffResetBody(BaseModel):
    identity_verified: bool = False


# ------------------------------------------------------------------ helpers --

def _cookie_kwargs(request: Request) -> dict:
    secure = request.url.scheme == "https" or (os.getenv("SESSION_COOKIE_SECURE", "").lower() == "true")
    same_site = os.getenv("PATIENT_COOKIE_SAMESITE", "Strict")
    if same_site not in ("Lax", "Strict", "None"):
        same_site = "Strict"
    return dict(httponly=True, secure=secure, samesite=same_site.lower(), path="/")


def _allowed_origin(request: Request) -> bool:
    origin = request.headers.get("Origin")
    if not origin:
        return True  # not a browser cross-site request (same-origin GETs and non-browser clients send none)
    netloc = urlparse(origin).netloc.lower()
    hosts = {(request.headers.get("Host") or "").lower(), (request.headers.get("X-Forwarded-Host") or "").lower()}
    extra = {urlparse(o.strip()).netloc.lower() for o in (os.getenv("CORS_ALLOWED_ORIGINS", "") or "").split(",") if o.strip()}
    return netloc in (hosts | extra) - {""}


def _csrf(request: Request) -> None:
    """Defence in depth on top of SameSite=Strict and JSON-only bodies: a state-changing request whose Origin is not
    this site (or an allowed origin) is refused."""
    if request.method not in ("GET", "HEAD", "OPTIONS") and not _allowed_origin(request):
        raise HTTPException(status_code=403, detail="Request origin not allowed.")


def _fail(error: "pp.PortalError"):
    raise HTTPException(status_code=error.status, detail=error.message)


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


def _guard_public(request: Request, db: Session, action: str) -> str:
    _csrf(request)
    ip = client_ip(request) or ""
    if pp.throttled(db, ip):
        pp.audit(action, outcome="denied", ip=ip, details={"reason": "throttled"})
        raise HTTPException(status_code=429, detail="Too many failed attempts. Please wait a few minutes and try again.")
    return ip


def current_patient(request: Request, db: Session = Depends(get_control_db)) -> dict:
    """Signed-in patient (patient cookie only). Closes the DB session so a long PDF build holds no connection."""
    _csrf(request)
    patient = pp.get_session(db, request.cookies.get(pp.PATIENT_COOKIE_NAME), extend=request.headers.get("X-Background-Refresh") != "1")
    db.close()
    if not patient:
        raise HTTPException(status_code=401, detail="Please sign in.")
    return patient


def ready_patient(patient: dict = Depends(current_patient)) -> dict:
    if patient["must_change_password"]:
        raise HTTPException(status_code=403, detail="You must change your password before continuing.")
    return patient


def _active(patient: dict) -> dict:
    active = patient.get("active")
    if not active:
        raise HTTPException(status_code=403, detail="No hospital access. Ask your hospital to activate the patient portal for you.")
    return active


def _profile(patient: dict) -> dict:
    return {
        "patient_login_id": patient["patient_login_id"], "must_change_password": patient["must_change_password"],
        "hospitals": [{"hospital_id": m["hospital_id"], "hospital_name": m["hospital_name"], "hospital_code": m["hospital_code"]} for m in patient["memberships"]],
        "active_hospital_id": (patient.get("active") or {}).get("hospital_id"),
        "session_ttl_seconds": patient["session_ttl_seconds"],
    }


def _portal_base_url(request: Request) -> str:
    configured = (os.getenv("PATIENT_PORTAL_BASE_URL") or "").strip().rstrip("/")
    if configured:
        return configured
    if request.headers.get("Origin") and _allowed_origin(request):
        return request.headers["Origin"].rstrip("/")
    return str(request.base_url).rstrip("/")


def _qr_response(request: Request, token_info: dict, purpose: str) -> dict:
    # The token rides in the URL FRAGMENT: browsers never send it to the server or in Referer headers, so it stays out of
    # access logs. The QR holds only this link: no name, patient id, prescription or password.
    path = "/patient/activate" if purpose == "activation" else "/patient/reset"
    url = f"{_portal_base_url(request)}{path}#t={token_info['token']}"
    qr = segno.make(url, error="m")
    return {"qr_data_uri": qr.svg_data_uri(scale=6, border=2), "expires_at": token_info["expires_at"], "token_id": token_info["token_id"], "purpose": purpose}


# =============================================================== staff side ==

def _staff_patient(db: Session, hospital_id: int, patient_id: str) -> dict:
    row = db.execute(text("SELECT patient_id, name, last_name FROM patients WHERE patient_id = :p AND hospital_id = :h"),
                     {"p": patient_id, "h": hospital_id}).first()
    if not row:
        raise HTTPException(status_code=404, detail="Patient not found.")
    return dict(row._mapping)


@staff_router.get("/{patient_id}/portal")
def staff_portal_status(patient_id: str, db: Session = Depends(get_db), cdb: Session = Depends(get_control_db),
                        user: dict = Depends(require_permissions("patients.read")), hospital_id: int = Depends(current_hospital_id)):
    _staff_patient(db, hospital_id, patient_id)
    membership = pp.membership_row(cdb, hospital_id, patient_id)
    pending = pp.pending_token(cdb, hospital_id, patient_id)
    status = "not_activated"
    if membership:
        status = membership["membership_status"]
    elif pending:
        status = "pending"
    return {
        "status": status, "pending": pending,
        "patient_login_id": membership["patient_login_id"] if membership and membership["membership_status"] == "active" else None,
        "linked_at": membership["linked_at"] if membership else None, "revoked_at": membership["revoked_at"] if membership else None,
        "can_revoke": (user.get("user_type") or "").strip().lower() == "super_admin",
    }


@staff_router.post("/{patient_id}/portal/activation")
def staff_portal_activate(patient_id: str, request: Request, db: Session = Depends(get_db), cdb: Session = Depends(get_control_db),
                          user: dict = Depends(require_permissions("patients.write")), hospital_id: int = Depends(current_hospital_id)):
    """Generate the single-use QR code that lets this patient create (or add this hospital to) their portal login."""
    _staff_patient(db, hospital_id, patient_id)
    membership = pp.membership_row(cdb, hospital_id, patient_id)
    if membership and membership["membership_status"] == "active":
        raise HTTPException(status_code=409, detail="This patient already has portal access. Use password reset if they cannot sign in.")
    if membership and (user.get("user_type") or "").strip().lower() != "super_admin":
        # A revoked link is only restored by a deliberate decision of a Hospital Super Admin.
        raise HTTPException(status_code=403, detail="Portal access for this patient was revoked. A Hospital Super Admin must re-activate it.")
    info = pp.issue_token(cdb, purpose="activation", hospital_id=hospital_id, hospital_patient_id=patient_id, created_by=user["username"])
    pp.audit("activation.token_issued", account_id=membership["patient_account_id"] if membership else None, hospital_id=hospital_id,
             actor=f"staff:{user['username']}", ip=client_ip(request), details={"token_id": info["token_id"], "relink": bool(membership)})
    log_audit_event(db, user, client_ip(request), "portal_activation", "patients", patient_id, {"token_id": info["token_id"]})
    return _qr_response(request, info, "activation")


@staff_router.delete("/{patient_id}/portal/activation/{token_id}")
def staff_portal_revoke_token(patient_id: str, token_id: int, request: Request, db: Session = Depends(get_db), cdb: Session = Depends(get_control_db),
                              user: dict = Depends(require_permissions("patients.write")), hospital_id: int = Depends(current_hospital_id)):
    _staff_patient(db, hospital_id, patient_id)
    if not pp.revoke_token(cdb, hospital_id, patient_id, token_id):
        raise HTTPException(status_code=404, detail="No unused code to revoke.")
    pp.audit("activation.token_revoked", hospital_id=hospital_id, actor=f"staff:{user['username']}", ip=client_ip(request), details={"token_id": token_id})
    return {"success": True}


@staff_router.post("/{patient_id}/portal/password-reset")
def staff_portal_password_reset(patient_id: str, request: Request, payload: StaffResetBody, db: Session = Depends(get_db),
                                cdb: Session = Depends(get_control_db), user: dict = Depends(require_permissions("patients.write")),
                                hospital_id: int = Depends(current_hospital_id)):
    """After verifying the patient's identity in person, issue a single-use reset QR. Staff never see or set a password."""
    if not payload.identity_verified:
        raise HTTPException(status_code=400, detail="Confirm that you have verified the patient's identity first.")
    _staff_patient(db, hospital_id, patient_id)
    membership = pp.membership_row(cdb, hospital_id, patient_id)
    if not membership or membership["membership_status"] != "active":
        raise HTTPException(status_code=409, detail="This patient has no active portal access to reset.")
    info = pp.issue_token(cdb, purpose="password_reset", hospital_id=hospital_id, hospital_patient_id=patient_id,
                          created_by=user["username"], account_id=membership["patient_account_id"])
    pp.audit("password.reset_issued", account_id=membership["patient_account_id"], hospital_id=hospital_id, actor=f"staff:{user['username']}",
             ip=client_ip(request), details={"token_id": info["token_id"]})
    log_audit_event(db, user, client_ip(request), "portal_password_reset", "patients", patient_id, {"token_id": info["token_id"]})
    return _qr_response(request, info, "password_reset")


@staff_router.post("/{patient_id}/portal/revoke")
def staff_portal_revoke(patient_id: str, request: Request, db: Session = Depends(get_db), cdb: Session = Depends(get_control_db),
                        user: dict = Depends(require_hospital_super_admin), hospital_id: int = Depends(current_hospital_id)):
    """Hospital Super Admin only. Access ends immediately; the membership is kept as history and never reactivates by itself."""
    _staff_patient(db, hospital_id, patient_id)
    account_id = pp.revoke_membership(cdb, hospital_id, patient_id, revoked_by=user["username"])
    if account_id is None:
        raise HTTPException(status_code=404, detail="This patient has no active portal access.")
    pp.audit("membership.revoked", account_id=account_id, hospital_id=hospital_id, actor=f"staff:{user['username']}", ip=client_ip(request))
    log_audit_event(db, user, client_ip(request), "portal_revoke", "patients", patient_id, {"revoked": True})
    return {"success": True}


# ============================================================ patient: public ==

@router.post("/activation/inspect")
def activation_inspect(request: Request, payload: TokenBody, response: Response, db: Session = Depends(get_control_db)):
    """Lets the activation page confirm the link is live and show the hospital name. Nothing about the patient."""
    _no_store(response)
    ip = _guard_public(request, db, "activation.inspect")
    info = pp.inspect_token(db, payload.token.strip()) if payload.token else None
    if not info:
        pp.audit("activation.inspect", outcome="denied", ip=ip)
        raise HTTPException(status_code=400, detail="This link is invalid, expired or already used. Ask the hospital for a new QR code.")
    return {"purpose": info["purpose"], "hospital_name": info["hospital_name"]}


@router.post("/activation/complete")
def activation_complete(request: Request, payload: ActivateBody, response: Response, db: Session = Depends(get_control_db)):
    _no_store(response)
    ip = _guard_public(request, db, "activation.complete")
    if not payload.accept_terms:
        raise HTTPException(status_code=400, detail="Please accept the patient portal terms and privacy notice.")
    if payload.password != payload.confirm_password:
        raise HTTPException(status_code=400, detail="The two passwords do not match.")
    error = pp.validate_password(payload.password)
    if error:
        raise HTTPException(status_code=400, detail=error)
    try:
        result = pp.activate_new_account(db, payload.token.strip(), payload.password)
    except pp.PortalError as e:
        pp.audit("activation.complete", outcome="denied", ip=ip, details={"reason": e.message})
        _fail(e)
    pp.audit("activation.completed", account_id=result["account_id"], hospital_id=result["hospital_id"], actor="patient", ip=ip, details={"outcome": result["outcome"]})
    return {"success": True, "patient_login_id": result["patient_login_id"]}


@router.post("/activation/link")
def activation_link(request: Request, payload: LinkBody, response: Response, db: Session = Depends(get_control_db)):
    """Add this hospital to an EXISTING patient account. The patient must prove it with that account's own ID and password;
    accounts are never matched or merged on name, date of birth or phone number."""
    _no_store(response)
    ip = _guard_public(request, db, "activation.link")
    if not payload.accept_terms:
        raise HTTPException(status_code=400, detail="Please accept the patient portal terms and privacy notice.")
    if not payload.token or not pp.inspect_token(db, payload.token.strip(), "activation"):
        pp.audit("activation.link", outcome="denied", ip=ip, details={"reason": "bad token"})
        raise HTTPException(status_code=400, detail="This activation link is invalid, expired or already used. Ask the hospital for a new QR code.")
    account = pp.authenticate(db, payload.login_id, payload.password)
    if account is None or isinstance(account, dict):
        pp.audit("activation.link", outcome="denied", ip=ip, details={"reason": "bad credentials"})
        if isinstance(account, dict):
            raise HTTPException(status_code=403, detail=account["error"])
        raise HTTPException(status_code=401, detail="Invalid Patient ID or password.")
    try:
        result = pp.activate_existing_account(db, payload.token.strip(), account)
    except pp.PortalError as e:
        pp.audit("activation.link", outcome="denied", account_id=account, ip=ip, details={"reason": e.message})
        _fail(e)
    pp.audit("activation.linked", account_id=account, hospital_id=result["hospital_id"], actor="patient", ip=ip, details={"outcome": result["outcome"]})
    return {"success": True}


@router.post("/reset/inspect")
def reset_inspect(request: Request, payload: TokenBody, response: Response, db: Session = Depends(get_control_db)):
    _no_store(response)
    ip = _guard_public(request, db, "reset.inspect")
    info = pp.inspect_token(db, payload.token.strip(), "password_reset") if payload.token else None
    if not info:
        pp.audit("reset.inspect", outcome="denied", ip=ip)
        raise HTTPException(status_code=400, detail="This reset link is invalid, expired or already used. Ask the hospital for a new one.")
    return {"hospital_name": info["hospital_name"]}


@router.post("/reset/complete")
def reset_complete(request: Request, payload: ResetBody, response: Response, db: Session = Depends(get_control_db)):
    _no_store(response)
    ip = _guard_public(request, db, "reset.complete")
    if payload.password != payload.confirm_password:
        raise HTTPException(status_code=400, detail="The two passwords do not match.")
    try:
        account_id = pp.complete_password_reset(db, payload.token.strip(), payload.password)
    except pp.PortalError as e:
        pp.audit("reset.complete", outcome="denied", ip=ip, details={"reason": e.message})
        _fail(e)
    pp.audit("password.reset_completed", account_id=account_id, actor="patient", ip=ip)
    return {"success": True}


@router.post("/auth/login")
def patient_login(request: Request, payload: LoginBody, response: Response, db: Session = Depends(get_control_db)):
    _no_store(response)
    ip = _guard_public(request, db, "login")
    account = pp.authenticate(db, payload.login_id, payload.password)
    if account is None:
        pp.audit("login", outcome="denied", ip=ip, details={"login_id": pp.normalize_login_id(payload.login_id)[:20]})
        raise HTTPException(status_code=401, detail="Invalid Patient ID / mobile number or password.")
    if isinstance(account, dict) and account.get("choose_patient"):
        candidates = account["candidates"]
        return {
            "choose_patient": True,
            "selection_token": pp.create_selection_token([c["account_id"] for c in candidates]),
            "patients": [
                {
                    "account_id": c["account_id"],
                    "patient_login_id": c["patient_login_id"],
                    "patient_name": c["patient_name"],
                    "uhid": c["uhid"],
                    "hospital_name": c["hospital_name"],
                    "age": c["age"],
                    "gender": c["gender"],
                }
                for c in candidates
            ],
        }
    if isinstance(account, dict):
        pp.audit("login", outcome="denied", ip=ip, details={"reason": "locked or inactive"})
        raise HTTPException(status_code=403, detail=account["error"])
    token, _expires = pp.create_session(db, account, ip, request.headers.get("User-Agent"))
    response.set_cookie(pp.PATIENT_COOKIE_NAME, token, **_cookie_kwargs(request))
    patient = pp.get_session(db, token, extend=False)
    pp.audit("login", account_id=account, actor="patient", ip=ip)
    return _profile(patient)


@router.post("/auth/select-patient")
def patient_select(request: Request, payload: SelectPatientBody, response: Response, db: Session = Depends(get_control_db)):
    _no_store(response)
    ip = _guard_public(request, db, "login")
    if not pp.verify_selection_token(payload.selection_token, payload.account_id):
        raise HTTPException(status_code=401, detail="Patient selection expired. Please sign in again.")
    row = db.execute(text("""
        SELECT account_status, locked_until IS NOT NULL AND locked_until > now() AS locked
        FROM patient_accounts WHERE id = :i"""), {"i": payload.account_id}).first()
    if not row or row[0] != "active" or row[1]:
        raise HTTPException(status_code=403, detail="This account is not active. Please contact your hospital.")
    db.execute(text("UPDATE patient_accounts SET failed_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = :i"),
               {"i": payload.account_id})
    db.commit()
    token, _expires = pp.create_session(db, payload.account_id, ip, request.headers.get("User-Agent"))
    response.set_cookie(pp.PATIENT_COOKIE_NAME, token, **_cookie_kwargs(request))
    patient = pp.get_session(db, token, extend=False)
    pp.audit("login", account_id=payload.account_id, actor="patient", ip=ip)
    return _profile(patient)


@router.post("/auth/logout")
def patient_logout(request: Request, response: Response, db: Session = Depends(get_control_db)):
    _csrf(request)
    token = request.cookies.get(pp.PATIENT_COOKIE_NAME)
    current = pp.get_session(db, token, extend=False)
    pp.delete_session(db, token)
    response.delete_cookie(pp.PATIENT_COOKIE_NAME, path="/")
    if current:
        pp.audit("logout", account_id=current["id"], actor="patient", ip=client_ip(request))
    return {"success": True}


# ======================================================= patient: signed in ==

@router.get("/me")
def patient_me(response: Response, patient: dict = Depends(current_patient)):
    _no_store(response)
    return _profile(patient)


@router.get("/hospitals")
def patient_hospitals(response: Response, patient: dict = Depends(current_patient)):
    _no_store(response)
    return {"hospitals": _profile(patient)["hospitals"], "active_hospital_id": (patient.get("active") or {}).get("hospital_id")}


@router.post("/switch-hospital")
def patient_switch_hospital(request: Request, payload: SwitchBody, response: Response, patient: dict = Depends(ready_patient),
                            db: Session = Depends(get_control_db)):
    """Membership is re-checked here and on every later request; the id only selects among hospitals the account is linked to."""
    _no_store(response)
    membership = pp.switch_hospital(db, patient["id"], patient["session_id"], int(payload.hospital_id or 0))
    if not membership:
        pp.audit("hospital.switch", outcome="denied", account_id=patient["id"], actor="patient", ip=client_ip(request), details={"hospital_id": payload.hospital_id})
        raise HTTPException(status_code=403, detail="You do not have access to that hospital.")
    pp.audit("hospital.switch", account_id=patient["id"], hospital_id=membership["hospital_id"], actor="patient", ip=client_ip(request))
    return {"success": True, "active_hospital_id": membership["hospital_id"], "hospital_name": membership["hospital_name"]}


@router.post("/auth/change-password")
def patient_change_password(request: Request, payload: ChangePasswordBody, response: Response, patient: dict = Depends(current_patient),
                            db: Session = Depends(get_control_db)):
    _no_store(response)
    stored = db.execute(text("SELECT password_hash FROM patient_accounts WHERE id = :i"), {"i": patient["id"]}).scalar()
    import security
    if not security.verify_password(payload.current_password, stored or ""):
        pp.audit("password.changed", outcome="denied", account_id=patient["id"], actor="patient", ip=client_ip(request))
        raise HTTPException(status_code=400, detail="Current password is incorrect.")
    if payload.new_password != payload.confirm_password:
        raise HTTPException(status_code=400, detail="The two passwords do not match.")
    error = pp.validate_password(payload.new_password, patient["patient_login_id"])
    if error:
        raise HTTPException(status_code=400, detail=error)
    pp.set_password(db, patient["id"], payload.new_password)
    db.commit()
    pp.drop_account_sessions(db, patient["id"], keep_token=request.cookies.get(pp.PATIENT_COOKIE_NAME))
    pp.audit("password.changed", account_id=patient["id"], actor="patient", ip=client_ip(request))
    return {"success": True}


@router.post("/sessions/revoke-others")
def patient_revoke_other_sessions(request: Request, patient: dict = Depends(current_patient), db: Session = Depends(get_control_db)):
    count = pp.drop_account_sessions(db, patient["id"], keep_token=request.cookies.get(pp.PATIENT_COOKIE_NAME))
    pp.audit("sessions.revoked_others", account_id=patient["id"], actor="patient", ip=client_ip(request), details={"count": count})
    return {"success": True, "revoked": count}


@router.get("/dashboard")
def patient_dashboard(response: Response, patient: dict = Depends(ready_patient), db: Session = Depends(get_control_db)):
    _no_store(response)
    active = _active(patient)
    vis = pp.get_visibility(active["hospital_id"])
    recent = pp.list_prescriptions(active["hospital_id"], active["hospital_patient_id"], limit=5) if vis["sections"]["prescriptions"] else []
    notifications = []
    from datetime import datetime, timedelta
    cutoff = datetime.now() - timedelta(days=7)
    for rx in recent:
        created = rx.get("created_at")
        if created and getattr(created, "replace", None) and created.replace(tzinfo=None) >= cutoff:
            notifications.append({"type": "new_prescription", "message": f"New prescription from {rx.get('doctor_name') or 'your doctor'}", "prescription_id": rx["id"]})
        if not rx["is_current"]:
            notifications.append({"type": "cancelled", "message": f"A prescription from {rx.get('doctor_name') or 'your doctor'} was cancelled", "prescription_id": rx["id"]})
    return {"profile": {**_profile(patient), "patient_name": pp.patient_name(active["hospital_id"], active["hospital_patient_id"])},
            "hospital": pp.hospital_details(db, active["hospital_id"]),
            "patient": pp.filter_details(pp.patient_details(active["hospital_id"], active["hospital_patient_id"]), vis),
            "visibility": vis,
            "recent_prescriptions": recent, "recent_activity": pp.recent_activity(db, patient["id"]), "notifications": notifications}


def _require_section(active: dict, section: str) -> dict:
    vis = pp.get_visibility(active["hospital_id"])
    if not vis["sections"].get(section, True):
        raise HTTPException(status_code=403, detail="Your hospital has not enabled this section in the Patient Portal.")
    return vis


@router.get("/visibility")
def patient_visibility(response: Response, patient: dict = Depends(ready_patient)):
    _no_store(response)
    return {"visibility": pp.get_visibility(_active(patient)["hospital_id"])}


@router.get("/records/{kind}")
def patient_records(kind: str, response: Response, patient: dict = Depends(ready_patient), db: Session = Depends(get_control_db)):
    _no_store(response)
    if kind not in pp.RECORD_KINDS:
        raise HTTPException(status_code=404, detail="Unknown record type.")
    active = _active(patient)
    _require_section(active, kind)
    data = pp.list_records(active["hospital_id"], active["hospital_patient_id"], kind)
    return {"hospital": pp.hospital_details(db, active["hospital_id"]), **data}


@router.get("/bills")
def patient_bills(response: Response, patient: dict = Depends(ready_patient), db: Session = Depends(get_control_db)):
    _no_store(response)
    active = _active(patient)
    vis = _require_section(active, "bills")
    data = pp.list_bills(active["hospital_id"], active["hospital_patient_id"], vis)
    return {"hospital": pp.hospital_details(db, active["hospital_id"]), "branding": pp.hospital_branding(active["hospital_id"]), **data}


@router.get("/prescriptions")
def patient_prescriptions(request: Request, response: Response, patient: dict = Depends(ready_patient), db: Session = Depends(get_control_db)):
    _no_store(response)
    active = _active(patient)
    _require_section(active, "prescriptions")
    return {"hospital": pp.hospital_details(db, active["hospital_id"]),
            "prescriptions": pp.list_prescriptions(active["hospital_id"], active["hospital_patient_id"])}


def _owned_prescription(patient: dict, prescription_id: int) -> dict:
    active = _active(patient)
    _require_section(active, "prescriptions")
    rx = pp.get_prescription(active["hospital_id"], active["hospital_patient_id"], prescription_id)
    if not rx:  # not yours, not at this hospital, or not there: all the same answer
        raise HTTPException(status_code=404, detail="Prescription not found.")
    return rx


@router.get("/prescriptions/{prescription_id}")
def patient_prescription_detail(prescription_id: int, request: Request, response: Response, download: bool = False,
                                patient: dict = Depends(ready_patient), db: Session = Depends(get_control_db)):
    _no_store(response)
    rx = _owned_prescription(patient, prescription_id)
    active = patient["active"]
    pp.audit("prescription.pdf" if download else "prescription.view", account_id=patient["id"], hospital_id=active["hospital_id"], actor="patient",
             ip=client_ip(request), details={"prescription_id": prescription_id})
    return {"hospital": pp.hospital_details(db, active["hospital_id"]), "prescription": rx, "branding": pp.hospital_branding(active["hospital_id"])}


@router.get("/prescriptions/{prescription_id}/pdf")
def patient_prescription_pdf(prescription_id: int, request: Request, patient: dict = Depends(ready_patient), db: Session = Depends(get_control_db)):
    rx = _owned_prescription(patient, prescription_id)
    active = patient["active"]
    pdf = pp.prescription_pdf(active["hospital_id"], pp.hospital_details(db, active["hospital_id"]), rx)
    pp.audit("prescription.pdf", account_id=patient["id"], hospital_id=active["hospital_id"], actor="patient", ip=client_ip(request), details={"prescription_id": prescription_id})
    name = f"prescription-{rx.get('prescription_no') or prescription_id}.pdf".replace("/", "-").replace("\\", "-")
    return StreamingResponse(io.BytesIO(pdf), media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="{name}"', "Cache-Control": "no-store"})


# ---------------------------------------------------------------- surveys --

class SurveyAnswerBody(BaseModel):
    question_id: int
    rating_value: Optional[float] = None
    answer_text: Optional[str] = None
    answer_options: Optional[list[str]] = None


class SurveySubmitBody(BaseModel):
    overall_rating: Optional[float] = None
    comments: Optional[str] = None
    answers: list[SurveyAnswerBody] = []


@router.get("/surveys")
def patient_surveys(response: Response, patient: dict = Depends(ready_patient)):
    _no_store(response)
    active = _active(patient)
    _require_section(active, "surveys")
    return {"surveys": pp.list_surveys(active["hospital_id"], active["hospital_patient_id"])}


@router.get("/surveys/{request_id}")
def patient_survey_detail(request_id: int, response: Response, patient: dict = Depends(ready_patient)):
    _no_store(response)
    active = _active(patient)
    _require_section(active, "surveys")
    survey = pp.get_survey(active["hospital_id"], active["hospital_patient_id"], request_id)
    if not survey or survey["status"] not in ("NOT_SENT", "PENDING"):
        raise HTTPException(status_code=404, detail="Survey not found or already answered.")
    return {"survey": survey}


@router.post("/surveys/{request_id}/respond")
def patient_survey_respond(request_id: int, request: Request, payload: SurveySubmitBody, response: Response, patient: dict = Depends(ready_patient)):
    _no_store(response)
    active = _active(patient)
    _require_section(active, "surveys")
    try:
        result = pp.submit_survey(active["hospital_id"], active["hospital_patient_id"], request_id, payload.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    pp.audit("survey.submit", account_id=patient["id"], hospital_id=active["hospital_id"], actor="patient", ip=client_ip(request), details={"survey_request_id": request_id})
    return {"success": True, **result}


# ------------------------------------------- staff: what patients may see --

class VisibilityBody(BaseModel):
    sections: Optional[dict] = None
    detail_fields: Optional[dict] = None
    bill_options: Optional[dict] = None


@router.get("/staff/visibility")
def staff_visibility_get(db: Session = Depends(get_db), user: dict = Depends(require_permissions("patients.read")),
                         hospital_id: int = Depends(current_hospital_id)):
    return {"visibility": pp.read_visibility(db, hospital_id)}


@router.put("/staff/visibility")
def staff_visibility_put(request: Request, payload: VisibilityBody, db: Session = Depends(get_db),
                         user: dict = Depends(require_permissions("patients.write")),
                         hospital_id: int = Depends(current_hospital_id)):
    saved = pp.save_visibility(db, hospital_id, payload.model_dump(exclude_none=True), user.get("username"))
    log_audit_event(db, user, client_ip(request), "update", "patient_portal_settings", str(hospital_id), saved)
    return {"visibility": saved}
