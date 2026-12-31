"""What the notification bell shows depends on the login's role (the same persona as its dashboard)."""
from sqlalchemy import text
from sqlalchemy.orm import Session

import legacy_queries as lq
import role_dashboard
import security


def _rows(db: Session, sql: str, params: dict) -> list[dict]:
    return [dict(r._mapping) for r in db.execute(text(sql), params).fetchall()]


def build(db: Session, user: dict) -> dict:
    perms = security.resolve_user_permissions(user)
    persona = role_dashboard.resolve_persona(user, perms)
    doctor = (security.scoped_doctor_name(user) or "").strip().lower()
    # A doctor hears only about their own patients; an unlinked doctor login hears about none.
    own = {"doctor": doctor, "only_own": persona == "doctor"}
    out = {"persona": persona, "arrivals": [], "lab_pending": [], "lab_results": [], "payments": []}
    today = lq.current_ist_datetime().date().isoformat()

    if persona in ("admin", "doctor", "receptionist") and "patients.read" in perms:
        out["arrivals"] = _rows(db, """
            SELECT id, patient_id, patient_name, token_no, doctor_name, LOWER(status) AS status,
                   to_char(appointment_date, 'HH24:MI') AS time
            FROM appointments
            WHERE DATE(appointment_date) = DATE(:day) AND LOWER(status) IN ('scheduled', 'waiting', 'checked_in')
              AND (NOT :only_own OR LOWER(TRIM(doctor_name)) = :doctor)
            ORDER BY CASE WHEN LOWER(status) = 'checked_in' THEN 0 ELSE 1 END, appointment_date, token_no
        """, {**own, "day": today})

    tests = """
        SELECT oi.id, o.patient_id, TRIM(p.name || ' ' || COALESCE(p.last_name, '')) AS patient_name,
               oi.service_name, o.priority
        FROM diag_order_items oi
        JOIN diag_orders o ON o.id = oi.order_id
        LEFT JOIN patients p ON p.patient_id = o.patient_id
        WHERE o.status = 'confirmed' AND oi.cancelled_at IS NULL AND {where}
        ORDER BY CASE o.priority WHEN 'STAT' THEN 0 WHEN 'Urgent' THEN 1 ELSE 2 END, oi.id
        LIMIT 100
    """
    if persona in ("admin", "lab_technician") and "diag.read" in perms:
        out["lab_pending"] = _rows(db, tests.format(where="oi.progress_status NOT IN ('released', 'cancelled')"), {})
    if persona == "doctor" and doctor:
        out["lab_results"] = _rows(db, tests.format(where="""oi.progress_status = 'released'
            AND LOWER(TRIM(o.referring_clinician)) = :doctor AND o.created_at >= CAST(:day AS date) - INTERVAL '2 days'"""),
            {"doctor": doctor, "day": today})

    if persona in ("admin", "billing") and "billing.read" in perms:
        out["payments"] = _rows(db, """
            SELECT i.id, i.patient_id, TRIM(p.name || ' ' || COALESCE(p.last_name, '')) AS patient_name,
                   i.module, CAST(i.due_amount AS TEXT) AS due
            FROM invoices i LEFT JOIN patients p ON p.patient_id = i.patient_id
            WHERE i.due_amount > 0
            ORDER BY i.created_at DESC
            LIMIT 100
        """, {})
    return out
