"""Read endpoints still used by the visible modules.

The OT, HRMS, Accounts (ledger / vendor payments / summary) and legacy Lab
(outsourced billing) endpoints that used to live here were removed along with
their unused frontend pages. What remains:

* GET /api/lab/diagnostics   - patient diagnostics list (Patients page)
* GET /api/accounts/doctors  - doctor payouts (Reports page)
* GET /api/audit/logs        - audit log (Settings page)
"""
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from database import get_db
from deps import require_permissions, current_hospital_id
from access_scope import patient_scope, filter_rows
from common import rows_to_dicts
import legacy_queries as lq

router = APIRouter(prefix="/api", tags=["lab-ot-accounts-hr"])


@router.get("/lab/diagnostics")
def lab_diagnostics_list(patient_id: str | None = None, doctor_name: str | None = None, db: Session = Depends(get_db),
                          user: dict = Depends(require_permissions("lab.read")), hospital_id: int = Depends(current_hospital_id), scope: set | None = Depends(patient_scope)):
    if patient_id:
        patient = lq.get_patient(db, patient_id, hospital_id=hospital_id)
        patient_id = patient["patient_id"] if patient else patient_id
    return {"diagnostics": filter_rows(rows_to_dicts(lq.list_diagnostics(db, patient_id=patient_id, doctor_name=doctor_name)), scope)}


@router.get("/accounts/doctors")
def accounts_doctor_payouts_list(doctor_name: str | None = None, db: Session = Depends(get_db),
                                  user: dict = Depends(require_permissions("accounts.read"))):
    return {"payouts": rows_to_dicts(lq.list_doctor_payouts(db, doctor_name=doctor_name))}


@router.get("/audit/logs")
def audit_logs_list(module: str | None = None, limit: int = 100, db: Session = Depends(get_db),
                     user: dict = Depends(require_permissions("audit.read"))):
    return {"logs": rows_to_dicts(lq.get_audit_logs(db, module_name=module, limit=limit))}
