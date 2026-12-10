"""Consultation fees come from the Doctor Scheduling master, never from the booking screen.

resolve_consultation_fee() decides the fee for an appointment from:
  - the doctor's schedule row (consultation_fee / review_fee), the same row the
    /api/op/doctors list shows,
  - fee_kind sent by the screen: "consultation" (default), "review" (review / follow-up
    rate) or "free_followup" (no charge, only when the patient had a completed visit in
    the last FREE_FOLLOWUP_DAYS days, the rule Registration Desk already shows),
  - emergency visits with a duty doctor who is not in the master are booked at 0 and
    billed through the emergency workflow.
Whatever amount the screen sends is ignored, so a fee cannot be typed over.
"""

from datetime import date, datetime, timedelta
import legacy_queries as lq
from legacy_sql import get_connection

FREE_FOLLOWUP_DAYS = 7
FEE_KINDS = ('consultation', 'review', 'free_followup')


def normalize_fee_kind(value) -> str:
    kind = str(value or '').strip().lower().replace('-', '_').replace(' ', '_')
    if kind in ('review', 'follow_up', 'followup', 'revisit', 're_visit'):
        return 'review'
    if kind in ('free_followup', 'free_follow_up', 'free'):
        return 'free_followup'
    return 'consultation'


def doctor_fees(db, doctor_name):
    """(consultation_fee, review_fee) from the doctor's schedule, or None if not in the master."""
    name = str(doctor_name or '').strip()
    if not name:
        return None
    rows = lq.list_doctor_schedules(db, doctor_name=name)
    if not rows:
        return None
    row = dict(rows[0])
    return (row.get('consultation_fee'), row.get('review_fee'))


def _to_date(value, default=None):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        try:
            return datetime.strptime(value.split('T')[0].split(' ')[0], '%Y-%m-%d').date()
        except ValueError:
            return default
    return default


def doctor_validity_days(db, doctor_name) -> int:
    """Days a paid consultation with this doctor stays valid (from Doctor Scheduling); 0 when none is set."""
    name = str(doctor_name or '').strip()
    if not name:
        return 0
    for row in lq.list_doctor_schedules(db, doctor_name=name):
        days = dict(row).get('validity_days')
        if days and int(days) > 0:
            return int(days)
    return 0


def consultation_validity(db, patient_id, doctor_name, on_date=None) -> dict:
    """Is the patient's latest PAID consultation with this doctor still valid on `on_date`?

    A consultation counts when it was booked with a fee (follow-ups and free follow-ups do not renew it) and was
    not cancelled or marked no-show. It is valid for the doctor's validity_days after its date, that day included
    ("valid until" = consultation date + validity days)."""
    result = {'applies': False, 'valid': False, 'validity_days': 0, 'doctor_name': str(doctor_name or '').strip(),
              'last_consultation_date': None, 'valid_until': None, 'days_left': None,
              'review_used': False, 'review_used_date': None}
    days = doctor_validity_days(db, doctor_name)
    if not patient_id or not days:
        return result
    result['applies'] = True
    result['validity_days'] = days
    target = _to_date(on_date, date.today())
    with get_connection(db) as conn:
        cursor = conn.cursor()
        cursor.execute(
            """SELECT appointment_date FROM appointments
               WHERE patient_id = ? AND doctor_name = ? AND COALESCE(consultation_fee, 0) > 0
                 AND status NOT IN ('cancelled') AND COALESCE(no_show_marked, 0) = 0
                 AND LOWER(COALESCE(appointment_kind, 'new')) NOT IN ('follow_up', 'followup', 'review', 'revisit')
                 AND DATE(appointment_date) <= ?
               ORDER BY appointment_date DESC LIMIT 1""",
            (patient_id, str(doctor_name).strip(), target.isoformat()),
        )
        row = cursor.fetchone()
    last = _to_date(row['appointment_date'] if row and isinstance(row, dict) else (row[0] if row else None))
    if not last:
        return result
    until = last + timedelta(days=days)
    result.update({'last_consultation_date': last.isoformat(), 'valid_until': until.isoformat(),
                   'days_left': (until - target).days, 'valid': target <= until})
    if result['valid']:
        # The review (follow-up) visit that comes with a paid consultation can be used once per validity window.
        with get_connection(db) as conn:
            cursor = conn.cursor()
            cursor.execute(
                """SELECT appointment_date FROM appointments
                   WHERE patient_id = ? AND doctor_name = ?
                     AND status NOT IN ('cancelled') AND COALESCE(no_show_marked, 0) = 0
                     AND LOWER(COALESCE(appointment_kind, 'new')) IN ('follow_up', 'followup', 'review', 'revisit')
                     AND DATE(appointment_date) >= ? AND DATE(appointment_date) <= ?
                   ORDER BY appointment_date DESC LIMIT 1""",
                (patient_id, str(doctor_name).strip(), last.isoformat(), target.isoformat()),
            )
            used = cursor.fetchone()
        if used:
            used_on = _to_date(used['appointment_date'] if isinstance(used, dict) else used[0])
            result.update({'review_used': True, 'review_used_date': used_on.isoformat() if used_on else None})
    return result


def last_visit(db, patient_id, on_date=None) -> dict:
    """The patient's most recent earlier appointment with ANY doctor (not cancelled / no-show), and how many days ago
    it was relative to `on_date`. Used to tell the desk "this patient visited N days ago" when booking again."""
    result = {'last_visit_date': None, 'days_since_last_visit': None, 'last_visit_doctor': None}
    if not patient_id:
        return result
    target = _to_date(on_date, date.today())
    with get_connection(db) as conn:
        cursor = conn.cursor()
        cursor.execute(
            """SELECT appointment_date, doctor_name FROM appointments
               WHERE patient_id = ? AND status NOT IN ('cancelled') AND COALESCE(no_show_marked, 0) = 0
                 AND DATE(appointment_date) <= ?
               ORDER BY appointment_date DESC, id DESC LIMIT 1""",
            (patient_id, target.isoformat()),
        )
        row = cursor.fetchone()
    if not row:
        return result
    row = dict(row) if hasattr(row, 'keys') else {'appointment_date': row[0], 'doctor_name': row[1]}
    last = _to_date(row.get('appointment_date'))
    if not last:
        return result
    result.update({'last_visit_date': last.isoformat(), 'days_since_last_visit': max(0, (target - last).days),
                   'last_visit_doctor': row.get('doctor_name')})
    return result


def eligible_for_free_followup(db, patient_id, on_date=None, doctor_name=None) -> bool:
    """Free follow-up. When the doctor has a validity set it is a still-valid paid consultation with THAT doctor;
    otherwise the original rule: a completed visit within FREE_FOLLOWUP_DAYS days before the appointment date."""
    if not patient_id:
        return False
    if doctor_name and doctor_validity_days(db, doctor_name):
        return consultation_validity(db, patient_id, doctor_name, on_date)['valid']
    with get_connection(db) as conn:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT appointment_date FROM appointments WHERE patient_id = ? AND status = 'completed' ORDER BY appointment_date DESC LIMIT 1",
            (patient_id,),
        )
        row = cursor.fetchone()
        if not row:
            return False
        last = row['appointment_date'] if isinstance(row, dict) else row[0]
        if not last:
            return False
        if isinstance(last, str):
            clean = last.split('T')[0].split(' ')[0]
            try:
                last = datetime.strptime(clean, '%Y-%m-%d').date()
            except Exception:
                return False
        elif isinstance(last, datetime):
            last = last.date()
        today = on_date or date.today()
        if isinstance(today, str):
            clean = today.split('T')[0].split(' ')[0]
            try:
                today = datetime.strptime(clean, '%Y-%m-%d').date()
            except Exception:
                today = date.today()
        elif isinstance(today, datetime):
            today = today.date()
        return 0 <= (today - last).days <= FREE_FOLLOWUP_DAYS


def resolve_consultation_fee(db, payload) -> tuple[float, str]:
    """(fee, fee_kind) for the booking. Raises ValueError with a user-facing message."""
    visit_type = str(payload.get('visit_type') or '').strip().lower()
    kind = normalize_fee_kind(payload.get('fee_kind') or payload.get('appointment_kind'))
    doctor = str(payload.get('doctor_name') or '').strip()
    fees = doctor_fees(db, doctor) if doctor else None

    if visit_type == 'emergency':
        if not fees:
            return (0.0, 'emergency')

    if not fees:
        if doctor:
            raise ValueError(f"Doctor '{doctor}' has no consultation fee in Doctor Scheduling. Add the doctor's schedule and fee first.")
        raise ValueError('Select the consulting doctor.')

    if kind == 'free_followup':
        appt_date = None
        try:
            appt_date = date.fromisoformat(str(payload.get('appointment_date') or '')[:10])
        except (ValueError, TypeError):
            pass
        if eligible_for_free_followup(db, payload.get('patient_id'), appt_date, doctor):
            return (0.0, kind)
        days = doctor_validity_days(db, doctor)
        if days:
            raise ValueError(f"A free follow-up needs a paid consultation with {doctor} within the last {days} days.")
        raise ValueError(f'A free follow-up needs a completed visit within the last {FREE_FOLLOWUP_DAYS} days.')

    consultation_fee, review_fee = fees
    if kind == 'review' and doctor_validity_days(db, doctor):
        # The review that comes with a paid consultation was already used inside its validity: charge the full fee.
        try:
            on = date.fromisoformat(str(payload.get('appointment_date') or '')[:10])
        except (ValueError, TypeError):
            on = None
        if consultation_validity(db, payload.get('patient_id'), doctor, on).get('review_used'):
            kind = 'consultation'
    if kind == 'review':
        fee = review_fee if review_fee is not None else consultation_fee
    else:
        fee = consultation_fee if consultation_fee is not None else review_fee

    return (float(fee or 0), kind)

