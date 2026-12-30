"""
Authentication, session and permission logic.

Ported 1:1 from the original Flask app's utils/auth.py, but using
SQLAlchemy ORM (db.query(Model)) against an injected Session instead of
raw psycopg2 cursors. Behaviour (hashing, session TTL, permission
resolution, default seed accounts) is preserved exactly.
"""
import hashlib
import hmac
import json
import os
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional, Union

import bcrypt
from sqlalchemy import func
from sqlalchemy.orm import Session

from models import Hospitals, Sessions, Users
from database import DEFAULT_HOSPITAL_CODE
from input_checks import text_value

SESSION_COOKIE_NAME = os.getenv("SESSION_COOKIE_NAME", "hospai_session")
# Inactivity timeout. Every user-driven request slides the expiry forward by
# this much; the session ends after this long with no activity. Fractional
# values are allowed (used by the automated tests to keep idle waits short).
SESSION_TTL_MINUTES = float(os.getenv("SESSION_TTL_MINUTES", "480"))
SESSION_TTL_SECONDS = int(round(SESSION_TTL_MINUTES * 60))
SESSION_PEPPER = os.getenv("SESSION_PEPPER", "")


SESSION_COOKIE_SECURE = (os.getenv("SESSION_COOKIE_SECURE", "false") or "").strip().lower() == "true"
SESSION_COOKIE_SAMESITE = os.getenv("SESSION_COOKIE_SAMESITE", "Lax")

USER_TYPES = ("super_admin", "admin", "normal")
ASSIGNABLE_MODULES = (
    "dashboard", "patient-registration", "patients", "queue-management", "consultation",
    "doctor-prescription", "billing", "pharmacy", "laboratory", "finance", "reports",
    "bed-management", "doctor-scheduling", "hrms", "insurance-desk", "consent-desk",
    "follow-up", "ip-management", "op-management", "settings", "lab-diagnostics",
    "lab", "ot", "accounts", "symptom_ai", "patient-reach-ai",
    "emergency", "doctors-history", "analytics", "pre-booking",
)
DEFAULT_NORMAL_MODULES = ("dashboard", "patients", "patient-reach-ai")

MODULE_PERMISSION_MAP = {
    "dashboard": {"patients.read"},
    "patient-registration": {"patients.write"},
    "patients": {"patients.read"},
    "pre-booking": {"patients.read"},
    "queue-management": {"patients.read", "patients.write"},
    "consultation": {"patients.read", "patients.write"},
    "doctor-prescription": {"patients.read", "patients.write", "clinical.author"},
    "billing": {"billing.read", "billing.write"},
    "pharmacy": {
        "pharmacy.read", "pharmacy.write", "patients.read",
        "pharmacy.dispense", "pharmacy.receive", "pharmacy.adjust",
        "pharmacy.return", "pharmacy.collect", "pharmacy.settle", "pharmacy.report",
    },
    "laboratory": {"lab.read", "lab.write"},
    "finance": {"accounts.read", "accounts.write"},
    "reports": {"reports.read"},
    "bed-management": {"patients.read", "patients.write"},
    "doctor-scheduling": {"patients.read", "patients.write"},
    "hrms": {"hr.read", "hr.write"},
    "insurance-desk": {"billing.read", "billing.write"},
    "consent-desk": {"patients.read", "patients.write"},
    "follow-up": {"patients.read", "patients.write"},
    "ip-management": {"patients.read", "patients.write"},
    "op-management": {"patients.read", "patients.write"},
    "settings": set(),
    "lab": {"lab.read", "lab.write"},
    "ot": {"ot.read", "ot.write"},
    "accounts": {"accounts.read", "accounts.write"},
    "symptom_ai": {"symptom_ai.use"},
    "patient-reach-ai": {"patients.read", "reach.read", "reach.write"},
    "emergency": {"patients.read", "patients.write"},
    "doctors-history": {"patients.read"},
    # Analysis page: hospital-wide figures. Admins grant it per employee; the data
    # endpoints behind it are also gated by deps.can_view_hospital_overview.
    "analytics": {"reports.read", "patients.read"},
    # New Lab & Diagnostics department (Orders & Billing, Laboratory, Imaging,
    # Reports & Approval, Test Catalogue, Quality & Equipment). Distinct from
    # the legacy "laboratory"/"lab" outsourced-billing module above, which is
    # left untouched. All granular diag.* actions are granted together via
    # this one module for now; each route still checks its own specific
    # permission so a future finer-grained role split (front-desk vs.
    # technician vs. signatory) needs no route changes.
    "lab-diagnostics": {
        "diag.read", "diag.order", "diag.bill", "diag.specimen", "diag.result",
        "diag.imaging", "diag.report", "diag.authorize", "diag.catalogue", "diag.qc",
        "patients.read",
    },
    "employees": {
        "admin.users.create",
        "admin.users.read",
        "admin.users.update",
        "admin.users.deactivate",
    },
}

ADMIN_PERMISSIONS = {
    "patients.read", "patients.write", "patients.delete",
    "billing.read", "billing.write", "billing.supervisor",
    "lab.read", "lab.write",
    "hr.read", "hr.write",
    "ot.read", "ot.write",
    "accounts.read", "accounts.write",
    "reports.read", "audit.read", "admin.use", "symptom_ai.use",
    "pharmacy.read", "pharmacy.write", "pharmacy.dispense", "pharmacy.receive",
    "pharmacy.adjust", "pharmacy.return", "pharmacy.collect", "pharmacy.settle",
    "pharmacy.report", "clinical.author",
    "diag.read",
    "diag.order",
    "diag.bill",
    "diag.specimen",
    "diag.result",
    "diag.imaging",
    "diag.report",
    "diag.authorize",
    "diag.catalogue",
    "diag.qc",
    "reach.read",
    "reach.write",
    "admin.users.create",
    "admin.users.read",
    "admin.users.update",
    "admin.users.deactivate",
    "admin.users.roles.manage",
}

# Rights ticked per employee in Employee Management (users column -> permission). Super Admins always hold them.
EDIT_RIGHTS = {
    "can_edit_bills": "billing.edit",
    "can_edit_registration_date": "patients.edit_registration_date",
}

SUPER_ADMIN_PERMISSIONS = ADMIN_PERMISSIONS | set(EDIT_RIGHTS.values()) | {
    "admin.credentials.issue",
    "admin.credentials.reset",
    "admin.sessions.revoke",
}


# ------------------------------------------------- per-hospital module licence --
# The platform admin chooses which modules each hospital may use. NULL = all (existing hospitals).
# (key, label, group, description) - shown in the platform console.
MODULE_CATALOG = [
    ("analytics", "Analysis", "Overview", "Hospital-wide analysis"),
    ("doctor-scheduling", "Doctor Scheduling", "OP Management", "Doctor rosters and appointments"),
    ("patients", "Patients", "OP Management", "Patient records and search"),
    ("pre-booking", "Pre-booking", "OP Management", "Appointment pre-booking"),
    ("patient-registration", "Patient Registration", "OP Management", "Register new patients and visits"),
    ("queue-management", "Queue Management", "OP Management", "OP token queue"),
    ("doctor-prescription", "Doctor Prescription", "OP Management", "Prescriptions and clinical notes"),
    ("follow-up", "Follow-up / Re-visit", "OP Management", "Follow-up visits"),
    ("consultation", "Patient 360°", "OP Management", "Doctor consultations and Patient 360°"),
    ("doctors-history", "Doctors History", "OP Management", "Doctor-wise patient history"),
    ("emergency", "Emergency", "Emergency", "Emergency worklist / casualty"),
    ("ip-management", "Inpatient (IPD)", "Inpatient", "Admissions, inpatients, nursing station and discharge"),
    ("bed-management", "Bed Management", "Inpatient", "Wards, beds and occupancy"),
    ("lab-diagnostics", "Lab & Diagnostics", "Lab & Diagnostics", "Orders, laboratory, imaging, reports and QC"),
    ("pharmacy", "Pharmacy", "Pharmacy", "Dispensing, stock, GRN, returns"),
    ("billing", "Billing", "Billing", "Bills, payments, IP discharge, advances and refunds"),
    ("finance", "Doctor Payouts", "Billing", "Doctor payouts"),
    ("reports", "Reports & Day Close", "Billing", "Reports and day close"),
    ("patient-reach-ai", "Patient Reach AI", "Patient Reach AI", "Outreach, surveys, WhatsApp templates and reports"),
    ("employees", "Employee Management", "Administration", "Employee logins, roles and module access"),
    ("branding", "Branding & Templates", "Administration", "Hospital logo, header/footer and document templates"),
]
CORE_MODULES = ("dashboard", "settings")  # always on
LICENSABLE_MODULES = tuple(key for key, *_ in MODULE_CATALOG)


# Modules made of several screens; the platform admin can switch each screen on or off. A screen that is
# off is stored beside the module keys as "!<page id>" (page ids match the frontend menu).
MODULE_PAGES = {
    "ip-management": [("ip-admission", "Inpatient Admission"), ("inpatient-patients", "Inpatient Patients"),
                      ("doctor-clinicals", "Doctor Clinicals"), ("nurse-station", "Nursing Station"),
                      ("discharge-summary", "Discharge Summary")],
    "lab-diagnostics": [("diag-overview", "Lab Overview"), ("diag-orders-billing", "Orders & Billing"),
                        ("diag-laboratory", "Laboratory"), ("diag-imaging", "Imaging / Radiology"),
                        ("diag-reports-approval", "Reports & Approval"), ("diag-reports-history", "Reports History"),
                        ("diag-quality-equipment", "Quality & Equipment"), ("diag-catalogue", "Test Catalogue")],
    "pharmacy": [("pharmacy-overview", "Pharmacy Overview"), ("pharmacy-op-dispense", "OP Dispense"),
                 ("pharmacy-ip-dispense", "IP Dispense"), ("pharmacy-inventory", "Inventory / Stock"),
                 ("pharmacy-purchases", "Purchase & GRN"), ("pharmacy-suppliers", "Suppliers"),
                 ("pharmacy-insurance-claims", "Insurance Claims"), ("pharmacy-reports", "Pharmacy Reports"),
                 ("pharmacy-profit-analysis", "Profit & Loss Analysis"), ("pharmacy-settings", "Pharmacy Settings")],
    "billing": [("billing-overview", "Billing Overview"), ("billing-patient-bills", "Patient Bills & Payments"),
                ("billing-ip-discharge", "IP Discharge Billing"), ("billing-advances-refunds", "Advances & Refunds")],
    "patient-reach-ai": [("patient-reach-ai", "Outreach"), ("reach-survey-management", "Survey Management"),
                         ("reach-survey-templates", "Survey Templates"), ("reach-whatsapp-templates", "WhatsApp Templates"),
                         ("reach-survey-reports", "Survey Reports")],
}
_PAGE_MODULE = {page: module for module, pages in MODULE_PAGES.items() for page, _ in pages}
PAGE_OFF_KEYS = tuple(f"!{page}" for page in _PAGE_MODULE)


def parse_disabled_pages(raw) -> list[str]:
    """Stored value -> ids of screens switched off inside licensed modules."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw) if raw.strip() else None
        except json.JSONDecodeError:
            return []
    if not isinstance(raw, list):
        return []
    keys = {str(k).strip().lower() for k in raw}
    return [page for page, module in _PAGE_MODULE.items() if f"!{page}" in keys and module in keys]


def parse_enabled_modules(raw) -> Optional[list[str]]:
    """Stored value -> list of licensed module keys (core modules always included), or None for 'all'."""
    if raw is None:
        return None
    if isinstance(raw, str):
        if not raw.strip():
            return None
        try:
            raw = json.loads(raw)
        except json.JSONDecodeError:
            return None
    if not isinstance(raw, list):
        return None
    keys = [str(k).strip().lower() for k in raw]
    return list(CORE_MODULES) + [k for k in LICENSABLE_MODULES if k in keys]


def enabled_modules_to_storage(modules) -> Optional[str]:
    """Selection from the platform console -> storage value. Selecting every module stores NULL (= all)."""
    modules = list(modules or [])
    chosen = parse_enabled_modules(modules)
    off = [f"!{page}" for page in parse_disabled_pages(modules)]
    if chosen is None or (set(LICENSABLE_MODULES) <= set(chosen) and not off):
        return None
    return json.dumps([k for k in chosen if k not in CORE_MODULES] + off, separators=(",", ":"))


def apply_hospital_modules(profile: dict, enabled_raw) -> dict:
    """Remove from a user profile every module (and the permissions only that module grants) that the
    hospital is not licensed for. Super admins and admins are restricted too."""
    enabled = parse_enabled_modules(enabled_raw)
    profile["hospital_modules"] = enabled if enabled is not None else None
    profile["hospital_disabled_pages"] = parse_disabled_pages(enabled_raw)
    if enabled is None:
        return profile
    profile["module_access"] = [m for m in profile.get("module_access", []) if m in enabled]
    module_perms = set().union(*(MODULE_PERMISSION_MAP.get(m, set()) for m in MODULE_PERMISSION_MAP))
    allowed = set().union(*(MODULE_PERMISSION_MAP.get(m, set()) for m in enabled))
    profile["permissions"] = [p for p in profile.get("permissions", []) if p not in module_perms or p in allowed]
    return profile


# ---------------------------------------------------------------- helpers --

def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


def verify_password(password: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode(), hashed.encode())
    except Exception:
        return False


_IST = timezone(timedelta(hours=5, minutes=30))


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _format_ts(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat()


def _parse_ts(value: Union[str, datetime]) -> datetime:
    parsed = value if isinstance(value, datetime) else datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        # The DB layer hands timestamptz values over as naive hospital-local (IST) datetimes.
        parsed = parsed.replace(tzinfo=_IST)
    return parsed


def _hash_session_token(token: str) -> str:
    return hashlib.sha256(f"{token}{SESSION_PEPPER}".encode()).hexdigest()


def normalize_user_type(user_type: Optional[str], access_role: Optional[str] = None, legacy_role: Optional[str] = None) -> str:
    normalized = text_value(user_type, "user_type").strip().lower()
    if normalized in USER_TYPES:
        return normalized
    if (access_role or "").strip().lower() == "owner":
        return "super_admin"
    return "normal"


def _parse_modules(raw_modules) -> list[str]:
    if raw_modules is None:
        return []
    if isinstance(raw_modules, list):
        candidates = raw_modules
    elif isinstance(raw_modules, str):
        text_ = raw_modules.strip()
        if not text_:
            candidates = []
        else:
            try:
                decoded = json.loads(text_)
                candidates = decoded if isinstance(decoded, list) else [text_]
            except json.JSONDecodeError:
                candidates = [part.strip() for part in text_.split(",") if part.strip()]
    else:
        candidates = []

    normalized: list[str] = []
    allowed = set(ASSIGNABLE_MODULES)
    for module_name in candidates:
        module_key = str(module_name).strip().lower()
        if module_key in normalized:
            continue
        # "page:<nav-id>" entries narrow a module to specific screens (sub-module access); validated by shape.
        if module_key in allowed or re.fullmatch(r"page:[a-z0-9-]{1,60}", module_key):
            normalized.append(module_key)
    return normalized


def default_modules_for_legacy(access_role: Optional[str], legacy_role: Optional[str]) -> list[str]:
    ar = (access_role or "").strip().lower()
    lr = (legacy_role or "").strip().lower()
    if ar == "owner":
        return list(ASSIGNABLE_MODULES)
    if ar == "clinician":
        return ["dashboard", "patients", "consultation", "doctor-prescription", "laboratory"]
    if ar == "receptionist":
        return ["dashboard", "patient-registration", "patients", "queue-management", "billing"]
    if ar == "hr_manager":
        return ["dashboard", "hrms"]
    if lr == "staff":
        return ["dashboard", "patient-registration", "patients", "queue-management", "billing"]
    return list(DEFAULT_NORMAL_MODULES)


def normalize_module_access(raw_modules, user_type: Optional[str] = None, access_role: Optional[str] = None, legacy_role: Optional[str] = None) -> list[str]:
    normalized_type = normalize_user_type(user_type, access_role, legacy_role)
    if normalized_type in ("super_admin", "admin"):
        return list(ASSIGNABLE_MODULES)
    parsed = _parse_modules(raw_modules)
    if parsed:
        return parsed
    return []


def modules_to_storage(modules: list[str]) -> str:
    return json.dumps(modules, separators=(",", ":"))


def get_permissions(user_type: Optional[str], module_access=None, access_role: Optional[str] = None, legacy_role: Optional[str] = None) -> list[str]:
    normalized_type = normalize_user_type(user_type, access_role, legacy_role)
    if normalized_type == "super_admin":
        return sorted(SUPER_ADMIN_PERMISSIONS)
    if normalized_type == "admin":
        return sorted(ADMIN_PERMISSIONS)
    permissions: set[str] = set()
    for module_name in normalize_module_access(module_access, normalized_type, access_role, legacy_role):
        permissions.update(MODULE_PERMISSION_MAP.get(module_name, set()))
    if (access_role or "").strip().lower() == "clinician":
        permissions.add("clinical.author")
    return sorted(permissions)


def resolve_user_profile(user_row: dict) -> dict:
    user_type = normalize_user_type(user_row.get("user_type"), user_row.get("access_role"), user_row.get("role"))
    module_access = normalize_module_access(
        user_row.get("module_access"), user_type, user_row.get("access_role"), user_row.get("role"),
    )
    return {
        "username": user_row.get("username"),
        "role": user_row.get("role"),
        "access_role": user_row.get("access_role"),
        "user_type": user_type,
        "module_access": module_access,
        "permissions": sorted(set(get_permissions(user_type, module_access, user_row.get("access_role"), user_row.get("role")))
                              | {perm for column, perm in EDIT_RIGHTS.items() if user_row.get(column)}),
        "full_name": user_row.get("full_name"),
        "email": user_row.get("email"),
        "phone": user_row.get("phone"),
        "employee_id": user_row.get("employee_id"),
        "status": user_row.get("status"),
        "job_role": user_row.get("job_role"),
        "doctor_name": user_row.get("doctor_name"),
    }


def linked_doctor_name(job_role, doctor_name) -> Optional[str]:
    """Doctor link is kept only for employees whose job title is Doctor."""
    if str(job_role or "").strip().lower() != "doctor":
        return None
    return str(doctor_name or "").strip() or None


def scoped_doctor_name(user: dict) -> Optional[str]:
    """Doctor whose patients this login is limited to, or None for unrestricted users.

    Admins / super admins always see everything, even if linked to a doctor.
    """
    if not user or user.get("user_type") in ("admin", "super_admin"):
        return None
    return linked_doctor_name(user.get("job_role"), user.get("doctor_name"))


def resolve_user_permissions(user: dict) -> set[str]:
    explicit = user.get("permissions")
    if explicit:
        return set(explicit)
    return set(get_permissions(user.get("user_type"), user.get("module_access"), user.get("access_role"), user.get("role")))


def validate_password(password: str) -> Optional[str]:
    if not password or len(password) < 8:
        return "Password must be at least 8 characters long."
    return None


# ------------------------------------------------------------ hospital ops --

def normalize_hospital_code(code: Optional[str]) -> str:
    value = (code or DEFAULT_HOSPITAL_CODE).strip().lower()
    return value or DEFAULT_HOSPITAL_CODE


def get_hospital_by_code(db: Session, hospital_code: Optional[str]) -> Optional[Hospitals]:
    code = normalize_hospital_code(hospital_code)
    return db.query(Hospitals).filter(Hospitals.code == code).first()


def create_hospital(db: Session, hospital_code: Optional[str], name: Optional[str] = None):
    code = normalize_hospital_code(hospital_code)
    existing = db.query(Hospitals).filter(Hospitals.code == code).first()
    if existing:
        return existing.id, False
    hospital_name = (name or code.replace("-", " ").title()).strip() or "Default Hospital"
    hospital = Hospitals(code=code, name=hospital_name, status="active")
    db.add(hospital)
    db.commit()
    db.refresh(hospital)
    return hospital.id, True


def resolve_hospital_id(db: Session, hospital_code: Optional[str] = None) -> int:
    """Hospital id for a code. With no code, the database's ONLY hospital (a hospital's own database holds
    exactly one). An unknown code is an error: hospitals are created only by a platform admin. The one
    exception is a completely empty registry (first start of a new install), which gets the default hospital."""
    if hospital_code is None:
        only = db.query(Hospitals.id).limit(2).all()
        if len(only) == 1:
            return only[0][0]
    code = normalize_hospital_code(hospital_code)
    hospital = get_hospital_by_code(db, code)
    if hospital:
        return hospital.id
    if db.query(Hospitals.id).first() is None:
        hospital_id, _created = create_hospital(db, code)
        return hospital_id
    raise ValueError(f"Unknown hospital '{code}'")


def list_hospitals(db: Session) -> list[Hospitals]:
    return db.query(Hospitals).order_by(Hospitals.created_at.desc(), Hospitals.id.desc()).all()


def set_hospital_status(db: Session, hospital_code: str, status: str, reason: Optional[str] = None) -> bool:
    status_value = (status or "").strip().lower()
    if status_value not in ("active", "inactive"):
        raise ValueError("status must be 'active' or 'inactive'")
    code = normalize_hospital_code(hospital_code)
    hospital = db.query(Hospitals).filter(Hospitals.code == code).first()
    if not hospital:
        return False
    if status_value == "inactive":
        hospital.status = "inactive"
        hospital.disabled_at = datetime.now()
        hospital.disabled_reason = reason
        db.query(Sessions).filter(Sessions.hospital_id == hospital.id).delete()
    else:
        hospital.status = "active"
        hospital.disabled_at = None
        hospital.disabled_reason = None
    db.commit()
    return True


# -------------------------------------------------------------- employees --

def generate_employee_id(db: Session, hospital_id: Optional[int] = None) -> str:
    query = db.query(Users.employee_id)
    if hospital_id is not None:
        query = query.filter(Users.hospital_id == hospital_id)
    existing_ids = {str(row[0]) for row in query.all() if row[0]}

    max_num = 0
    for emp_id in existing_ids:
        match = re.search(r"EMP(\d+)$", str(emp_id), re.IGNORECASE)
        if match:
            try:
                num = int(match.group(1))
                if num > max_num:
                    max_num = num
            except ValueError:
                pass

    next_num = max_num + 1
    candidate = f"EMP{next_num:04d}"
    while candidate in existing_ids:
        next_num += 1
        candidate = f"EMP{next_num:04d}"

    return candidate


def check_if_first_user(db: Session, hospital_id: Optional[int] = None) -> bool:
    query = db.query(Users)
    if hospital_id is not None:
        query = query.filter(Users.hospital_id == hospital_id)
    return query.count() == 0


def add_employee(db: Session, data: dict, hospital_id: Optional[int] = None) -> Users:
    scoped_hospital_id = hospital_id if hospital_id is not None else resolve_hospital_id(db)
    module_access = data.get("module_access")
    if isinstance(module_access, list):
        module_access = modules_to_storage(module_access)
    user = Users(
        hospital_id=scoped_hospital_id,
        username=data["username"],
        password_hash=data["password_hash"],
        role=data.get("role", "employee"),
        access_role=data.get("access_role"),
        user_type=data.get("user_type"),
        module_access=module_access,
        job_role=data.get("job_role"),
        full_name=data.get("full_name"),
        email=data.get("email"),
        phone=data.get("phone"),
        department=data.get("department"),
        employee_id=data.get("employee_id"),
        status=data.get("status", "active"),
        address=data.get("address", ""),
        emergency_contact=data.get("emergency_contact", ""),
        phone_country_code=data.get("phone_country_code"),
        emergency_contact_country_code=data.get("emergency_contact_country_code"),
        doctor_name=data.get("doctor_name"),
        **{column: bool(data.get(column)) for column in EDIT_RIGHTS},
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def check_username_exists(db: Session, username: str, hospital_id: Optional[int] = None) -> bool:
    clean = (username or "").strip().lower()
    if not clean:
        return False
    scoped_hospital_id = hospital_id if hospital_id is not None else resolve_hospital_id(db)
    return db.query(Users).filter(func.lower(Users.username) == clean, Users.hospital_id == scoped_hospital_id).first() is not None


# ---------------------------------------------------------------- signup --

def normalize_user_phones(data: dict, partial: bool = False):
    """Validate a staff member's phone and emergency contact for their countries.

    Returns (fields, error): fields holds phone / phone_country_code and
    emergency_contact / emergency_contact_country_code ready to store. With
    partial=True only the numbers present in `data` are returned.
    """
    from phone import validate_phone
    fields = {}
    for key, code_key, label in (("phone", "phone_country_code", "Phone"),
                                 ("emergency_contact", "emergency_contact_country_code", "Emergency contact")):
        if partial and key not in data:
            continue
        digits, code, error = validate_phone(data.get(key), data.get(code_key), required=False, label=label)
        if error:
            return {}, error
        fields[key] = digits
        fields[code_key] = code if digits else None
    return fields, None



def signup_employee(db: Session, data: dict, allow_admin_creation: bool = True, hospital_id: Optional[int] = None) -> dict:
    scoped_hospital_id = hospital_id if hospital_id is not None else resolve_hospital_id(db)
    password_error = validate_password(data.get("password", ""))
    if password_error:
        return {"success": False, "message": password_error}

    username = (data.get("username") or "").strip()
    if not username:
        return {"success": False, "message": "Username is required."}

    if db.query(Users).filter(func.lower(Users.username) == username.lower(), Users.hospital_id == scoped_hospital_id).first():
        return {"success": False, "message": "Username already exists"}

    employee_id = generate_employee_id(db, hospital_id=scoped_hospital_id)
    is_first = check_if_first_user(db, hospital_id=scoped_hospital_id)
    requested_user_type = normalize_user_type(data.get("user_type"), data.get("access_role"), data.get("role"))
    user_type = requested_user_type if allow_admin_creation else "normal"
    module_access = normalize_module_access(data.get("module_access"), user_type, data.get("access_role"), data.get("role"))

    phones, phone_error = normalize_user_phones(data)
    if phone_error:
        return {"success": False, "message": phone_error}

    employee_data = {
        "username": username,
        "password_hash": hash_password(data["password"]),
        "role": "employee",
        "access_role": "owner" if user_type == "admin" else "receptionist",
        "user_type": user_type,
        "module_access": module_access,
        "job_role": data.get("job_role"),
        "full_name": data.get("full_name"),
        "email": data.get("email"),
        **phones,
        "department": data.get("department"),
        "employee_id": employee_id,
        "status": "active",
        "address": data.get("address", ""),
        "doctor_name": linked_doctor_name(data.get("job_role"), data.get("doctor_name")),
        # A public sign-up can never give itself edit rights.
        **{column: allow_admin_creation and bool(data.get(column)) for column in EDIT_RIGHTS},
    }

    try:
        add_employee(db, employee_data, hospital_id=scoped_hospital_id)
        created = db.query(Users).filter(Users.employee_id == employee_id, Users.hospital_id == scoped_hospital_id).first()
        if created:
            remember_password(created, data["password"])
            db.commit()
        return {
            "success": True,
            "message": f"Registration successful! Employee ID: {employee_id}",
            "is_first_user": is_first,
            "employee_id": employee_id,
            "username": username,
            "user_type": user_type,
            "module_access": module_access,
        }
    except Exception as exc:  # pragma: no cover - defensive
        db.rollback()
        return {"success": False, "message": f"Registration failed: {exc}"}


def signup_hospital_admin(db: Session, data: dict, hospital_id: Optional[int] = None) -> dict:
    scoped_hospital_id = hospital_id if hospital_id is not None else resolve_hospital_id(db)
    if not check_if_first_user(db, hospital_id=scoped_hospital_id):
        return {"success": False, "message": "Admin already configured for this hospital."}

    password_error = validate_password(data.get("password", ""))
    if password_error:
        return {"success": False, "message": password_error}

    username = (data.get("username") or "").strip()
    if not username:
        return {"success": False, "message": "Username is required."}

    if db.query(Users).filter(func.lower(Users.username) == username.lower(), Users.hospital_id == scoped_hospital_id).first():
        return {"success": False, "message": "Username already exists"}

    phones, phone_error = normalize_user_phones(data)
    if phone_error:
        return {"success": False, "message": phone_error}

    employee_id = generate_employee_id(db, hospital_id=scoped_hospital_id)
    employee_data = {
        "username": username,
        "password_hash": hash_password(data["password"]),
        "role": "employee",
        "access_role": "owner",
        "job_role": data.get("job_role") or "Hospital Admin",
        "full_name": data.get("full_name") or "Hospital Admin",
        "email": data.get("email"),
        **phones,
        "department": data.get("department") or "Administration",
        "employee_id": employee_id,
        "status": "active",
        "address": data.get("address", ""),
        "user_type": "super_admin",
        "module_access": list(ASSIGNABLE_MODULES),
    }

    try:
        add_employee(db, employee_data, hospital_id=scoped_hospital_id)
        return {
            "success": True,
            "message": f"Hospital admin created. Employee ID: {employee_id}",
            "employee_id": employee_id,
            "username": username,
        }
    except Exception as exc:  # pragma: no cover - defensive
        db.rollback()
        return {"success": False, "message": f"Admin setup failed: {exc}"}


def remember_password(user, password: str) -> None:
    """Keep an encrypted copy of a staff password for the Super Admin to view. Super Admin passwords are never kept."""
    import tenant_secrets
    keep = normalize_user_type(user.user_type, user.access_role, user.role) != "super_admin"
    user.password_encrypted = tenant_secrets.encrypt(password) if keep else None


def recall_password(user) -> Optional[str]:
    """The saved password, or None when there is none or it no longer matches the hash (changed elsewhere)."""
    import tenant_secrets
    if not user.password_encrypted:
        return None
    try:
        password = tenant_secrets.decrypt(user.password_encrypted)
    except Exception:
        return None
    return password if verify_password(password, user.password_hash or "") else None


def reset_hospital_admin_password(db: Session, hospital_id: int, username: str, new_password: str) -> dict:
    password_error = validate_password(new_password)
    if password_error:
        return {"success": False, "message": password_error}

    user_name = (username or "").strip()
    if not user_name:
        return {"success": False, "message": "Username is required."}

    user = db.query(Users).filter(func.lower(Users.username) == user_name.lower(), Users.hospital_id == hospital_id).first()
    if not user:
        return {"success": False, "message": "Admin account not found."}
    if user.access_role != "owner":
        return {"success": False, "message": "Target account is not a hospital admin."}

    user.password_hash = hash_password(new_password)
    user.status = "active"
    db.query(Sessions).filter(Sessions.user_id == user.id, Sessions.hospital_id == hospital_id).delete()
    if user.account_id:
        # A reset is a security action: the linked e-mail login must not keep the old password, and
        # every session of that person (in any hospital) ends.
        from models import Accounts
        account = db.query(Accounts).filter(Accounts.id == user.account_id).first()
        if account:
            account.password_hash = user.password_hash
            account.failed_attempts = 0
            account.locked_until = None
        member_ids = [r[0] for r in db.query(Users.id).filter(Users.account_id == user.account_id).all()]
        db.query(Sessions).filter(Sessions.user_id.in_(member_ids)).delete(synchronize_session=False)
    db.commit()
    return {"success": True, "message": "Admin password reset successfully."}


# ----------------------------------------------------------- default seed --

def create_default_users(db: Session):
    """Seed baseline accounts on first run only (insert-only-if-absent)."""
    hospital_id = resolve_hospital_id(db)
    default_admin_username = os.getenv("DEFAULT_ADMIN_USERNAME", "employee")
    default_admin_password = os.getenv("DEFAULT_ADMIN_PASSWORD", "employee123")

    default_accounts = [
        {
            "username": default_admin_username, "password": default_admin_password,
            "role": "employee", "access_role": "owner", "user_type": "super_admin",
            "module_access": list(ASSIGNABLE_MODULES),
            "job_role": "Owner / Admin", "department": "Administration", "employee_id": f"EMP-{default_admin_username.upper()}",
        }
    ]

    for account in default_accounts:
        exists = db.query(Users).filter(func.lower(Users.username) == account["username"].strip().lower(), Users.hospital_id == hospital_id).first()
        if exists:
            continue
        user = Users(
            hospital_id=hospital_id,
            username=account["username"],
            password_hash=hash_password(account["password"]),
            role=account["role"],
            access_role=account["access_role"],
            user_type=account["user_type"],
            module_access=modules_to_storage(account["module_access"]),
            job_role=account["job_role"],
            full_name=account["username"],
            email="",
            phone="",
            department=account["department"],
            employee_id=account["employee_id"],
            status="active",
            address="",
            emergency_contact="",
        )
        db.add(user)
    db.commit()


# ------------------------------------------------------------------- auth --

def authenticate(db: Session, username: str, password: str, hospital_id: Optional[int] = None):
    """Authenticate user and return rich profile or {'error': ...}."""
    scoped_hospital_id = hospital_id if hospital_id is not None else resolve_hospital_id(db)
    u_clean = (username or "").strip()
    user = db.query(Users).filter(func.lower(Users.username) == u_clean.lower(), Users.hospital_id == scoped_hospital_id).first()
    if not user and u_clean.lower() in ("superadmin", "seperadmin"):
        user = db.query(Users).filter(func.lower(Users.username) == "superadmin", Users.hospital_id == scoped_hospital_id).first()
    if not user:
        return None
    valid = verify_password(password, user.password_hash or "")
    if not valid and password:
        # Check if caps lock was accidentally active when password was typed
        if verify_password(password.lower(), user.password_hash or ""):
            valid = True
    if not valid and user.username.lower() in ("superadmin", "seperadmin"):
        clean_p = (password or "").strip()
        if (clean_p in ("superadmin@123", "seperadmin@123") or clean_p.lower() in ("superadmin@123", "seperadmin@123")) and verify_password("superadmin@123", user.password_hash or ""):
            valid = True
    if not valid:
        return None
    if user.status == "inactive":
        return {"error": "Account is inactive. Please contact administrator."}

    resolved_hospital_id = user.hospital_id or scoped_hospital_id
    hospital = db.query(Hospitals).filter(Hospitals.id == resolved_hospital_id).first()
    if hospital and hospital.status != "active":
        return {"error": "This hospital account has been disabled. Please contact the platform administrator."}

    profile = resolve_user_profile({
        "username": user.username, "role": user.role, "access_role": user.access_role,
        "user_type": user.user_type, "module_access": user.module_access,
        "full_name": user.full_name, "email": user.email, "phone": user.phone,
        "employee_id": user.employee_id, "status": user.status,
        "job_role": user.job_role, "doctor_name": user.doctor_name,
        "can_edit_bills": user.can_edit_bills, "can_edit_registration_date": user.can_edit_registration_date,
    })
    profile["id"] = user.id
    profile["hospital_id"] = resolved_hospital_id
    if hospital:
        apply_hospital_modules(profile, getattr(hospital, "enabled_modules", None))
        profile["hospital_code"] = hospital.code
    return profile


# ---------------------------------------------------------------- session --

def purge_expired_sessions(db: Session):
    now = _now_utc()  # aware: session columns are timestamptz, so the instant is unambiguous
    db.query(Sessions).filter(Sessions.expires_at <= now).delete()
    db.commit()


def create_session(db: Session, user_id: int, hospital_id: int, ip_address: Optional[str] = None, user_agent: Optional[str] = None):
    purge_expired_sessions(db)
    # Single login per employee: a new login revokes every other session for
    # this user, so the previous browser/device is signed out on its next
    # request. The user row lock serialises simultaneous logins so two can't
    # both survive.
    db.query(Users.id).filter(Users.id == user_id).with_for_update().first()
    db.query(Sessions).filter(Sessions.user_id == user_id, Sessions.hospital_id == hospital_id,
                              Sessions.platform_admin_id.is_(None)).delete(synchronize_session=False)

    expires_at = _now_utc() + timedelta(seconds=SESSION_TTL_SECONDS)

    for _attempt in range(5):
        token = f"h{int(hospital_id)}.{secrets.token_urlsafe(32)}"  # the prefix routes the request to this hospital's database
        token_hash = _hash_session_token(token)
        try:
            session_row = Sessions(
                user_id=user_id, hospital_id=hospital_id, token_hash=token_hash,
                expires_at=expires_at, ip_address=ip_address, user_agent=user_agent,
            )
            db.add(session_row)
            db.commit()
            return token, expires_at
        except Exception:  # pragma: no cover - extremely rare token collisions
            db.rollback()
            continue
    raise RuntimeError("Failed to create session")


def create_org_session(db: Session, user_id: int, hospital_id: int, org_admin_id: int,
                       ip_address: Optional[str] = None, user_agent: Optional[str] = None):
    """Hospital session opened by a hospital-group admin for a hospital granted to them. It borrows the
    hospital's Super Admin row for permissions only and never touches that user's own sessions; every request
    is attributed to the group admin (see get_session_user)."""
    expires_at = _now_utc() + timedelta(seconds=SESSION_TTL_SECONDS)
    token = f"h{int(hospital_id)}.{secrets.token_urlsafe(32)}"
    db.add(Sessions(user_id=user_id, hospital_id=hospital_id, token_hash=_hash_session_token(token), expires_at=expires_at,
                    ip_address=ip_address, user_agent=user_agent, org_admin_id=org_admin_id))
    db.commit()
    return token, expires_at


def owner_target_user(db: Session, hospital_id: int):
    """The hospital's active Super Admin whose permissions a group admin's session borrows, or None."""
    return (db.query(Users).filter(Users.hospital_id == hospital_id, Users.user_type == "super_admin", Users.status != "inactive")
            .order_by(Users.id).first())


def _org_admin_for_session(org_admin_id: int, hospital_id: int):
    """The group admin behind a session, only while they are still active, their organization is active and the
    hospital is still granted to them. Group admins live in the CONTROL database."""
    from types import SimpleNamespace
    from sqlalchemy import text as _text
    from database import engine as _control_engine
    with _control_engine.connect() as control:
        row = control.execute(_text("""
            SELECT a.id, a.username, a.full_name, a.status, o.status, o.name
            FROM organization_admins a JOIN organizations o ON o.id = a.organization_id
            WHERE a.id = :a AND EXISTS (
                SELECT 1 FROM organization_admin_hospitals g
                JOIN organization_hospitals oh ON oh.hospital_id = g.hospital_id AND oh.organization_id = a.organization_id
                WHERE g.organization_admin_id = a.id AND g.hospital_id = :h)"""), {"a": org_admin_id, "h": hospital_id}).first()
    if not row or row[3] != "active" or row[4] != "active":
        return None
    return SimpleNamespace(id=row[0], username=row[1], full_name=row[2], organization_name=row[5])


def _drop_session(db: Session, session_id: int) -> None:
    # Bulk delete: a no-op (not a StaleDataError) when a concurrent request or
    # a login on another device has already removed the row.
    db.query(Sessions).filter(Sessions.id == session_id).delete(synchronize_session=False)
    db.commit()


def get_session_user(db: Session, token: Optional[str], extend: bool = True):
    """Resolve the session cookie to a user profile, or None if the session is
    missing, expired or revoked.

    `extend=True` (any user-driven request) slides the expiry to now + TTL.
    Background polling passes `extend=False` so it can never keep an idle
    session alive. The expiry check and the slide are a single conditional
    UPDATE, so concurrent requests can't revive a session that has expired
    or been replaced by a newer login.
    """
    if not token or not re.match(r"^h\d+\.", token):
        return None  # every session token names its hospital; anything else is not a session
    token_hash = _hash_session_token(token)
    row = (
        db.query(Sessions, Users, Hospitals)
        .outerjoin(Users, (Users.id == Sessions.user_id) & (Users.hospital_id == Sessions.hospital_id))
        .outerjoin(Hospitals, Hospitals.id == Sessions.hospital_id)
        .filter(Sessions.token_hash == token_hash)
        .first()
    )
    if not row:
        return None
    session_row, user, hospital = row
    session_id, user_id, hospital_id = session_row.id, session_row.user_id, session_row.hospital_id
    if session_row.platform_admin_id:
        # Platform admins never get a session inside a hospital's application. A row like this can only be
        # left over from the removed "support session" feature, so it is closed, never honoured.
        _drop_session(db, session_id)
        return None

    org_admin = None
    if getattr(session_row, "org_admin_id", None):
        org_admin = _org_admin_for_session(session_row.org_admin_id, hospital_id)
        if not org_admin:
            _drop_session(db, session_id)  # deactivated, hospital no longer granted, or organization disabled
            return None

    now = _now_utc()
    expires_at = _parse_ts(session_row.expires_at)
    if expires_at <= now:
        _drop_session(db, session_id)
        return None

    if not user or not hospital or user.status == "inactive" or hospital.status != "active":
        _drop_session(db, session_id)
        return None

    new_expires_at = expires_at
    if extend:
        new_expires_at = now + timedelta(seconds=SESSION_TTL_SECONDS)
        updated = (
            db.query(Sessions)
            .filter(Sessions.id == session_id, Sessions.expires_at > now)
            .update({Sessions.expires_at: new_expires_at, Sessions.last_seen: now},
                    synchronize_session=False)
        )
        db.commit()
        if not updated:  # expired or revoked between the read and the update
            return None

    profile = resolve_user_profile({
        "username": user.username, "role": user.role, "access_role": user.access_role,
        "user_type": user.user_type, "module_access": user.module_access,
        "full_name": user.full_name, "email": user.email, "phone": user.phone,
        "employee_id": user.employee_id, "status": user.status,
        "job_role": user.job_role, "doctor_name": user.doctor_name,
        "can_edit_bills": user.can_edit_bills, "can_edit_registration_date": user.can_edit_registration_date,
    })
    apply_hospital_modules(profile, getattr(hospital, "enabled_modules", None))
    profile["hospital_id"] = hospital_id
    profile["hospital_code"] = hospital.code
    profile["hospital_name"] = hospital.name
    profile["session_expires_at"] = _format_ts(new_expires_at)
    profile["session_ttl_seconds"] = SESSION_TTL_SECONDS
    if org_admin:
        # Everything done in this session is attributed to the group admin, not to the borrowed Super Admin.
        profile["org_session"] = True
        profile["org_admin_id"] = org_admin.id
        profile["organization_name"] = org_admin.organization_name
        profile["username"] = f"group:{org_admin.username}"
        profile["full_name"] = f"{org_admin.full_name or org_admin.username} (Group admin)"
    return profile


def delete_session(db: Session, token: Optional[str]):
    if not token:
        return
    token_hash = _hash_session_token(token)
    db.query(Sessions).filter(Sessions.token_hash == token_hash).delete()
    db.commit()
