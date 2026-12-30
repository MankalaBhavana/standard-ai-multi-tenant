"""Create or upgrade the database schema at application startup (idempotent)."""
import os

from sqlalchemy import text
import logging

from database import admin_engine

logger = logging.getLogger(__name__)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
MIGRATIONS = ["migrations_billing_v2.sql", "migrations_insurance_providers.sql", "migrations_user_types.sql", "migrations_grn_item_fields.sql", "migrations_diag_turnaround.sql", "migrations_schema_gaps.sql", "migrations_diag_external_sale.sql", "migrations_patient_reach_surveys.sql", "migrations_ward_indent_ip_orders.sql", "migrations_discharge_summaries.sql", "migrations_diag_result_reagent_lot.sql", "migrations_user_doctor_link.sql", "migrations_nurse_assignments.sql", "migrations_diag_service_types.sql", "migrations_patient_phone_country.sql", "migrations_phone_country_codes.sql", "migrations_pharmacy_profit_indexes.sql", "migrations_admission_payer.sql", "migrations_supplier_payments.sql", "migrations_doctor_statements_by_name.sql", "migrations_document_branding.sql", "migrations_timestamptz_utc.sql", "migrations_appointment_consultation_times.sql", "migrations_doctor_clinical_notes.sql", "migrations_temperature_fahrenheit.sql", "migrations_accounts_memberships.sql", "migrations_platform_admins.sql", "migrations_organizations.sql", "migrations_hospital_databases.sql", "migrations_hospital_modules.sql", "migrations_module_split_backfill.sql", "migrations_org_owner_sessions.sql", "migrations_doctor_validity_days.sql", "migrations_patient_portal.sql", "migrations_patient_portal_family.sql", "migrations_patient_uhid_suffix_unique.sql", "migrations_pharmacy_settings.sql", "migrations_pre_booking_gender.sql", "migrations_branding_title_position.sql", "migrations_appointment_status_check.sql", "migrations_survey_delivery_channel.sql", "migrations_hospital_uhid_format.sql", "migrations_grn_multi_po.sql", "migrations_po_unit_type.sql", "migrations_hospital_services.sql", "migrations_service_bills.sql", "migrations_patient_portal_settings.sql", "migrations_hospital_settings.sql", "migrations_user_password_view.sql", "migrations_prescription_complaint.sql", "migrations_branding_title_bold.sql", "migrations_doctor_salary.sql", "migrations_edit_rights.sql", "migrations_hospital_whatsapp.sql"]
LOCK_ID = 7482915001


def ensure_schema(engine=None, seed_hospital: dict | None = None, enforce_rls: bool | None = None, before_migrate=None) -> dict:
    """Create/upgrade the schema in `engine` (default: the control database).

    `seed_hospital` ({id, code, name, status}) inserts that hospital row before tenant isolation runs, so a
    hospital's own database holds exactly one hospital. `enforce_rls=False` keeps row-level security off
    (a hospital database has only one hospital, so there is nothing to separate)."""
    from models import Base
    engine = engine or admin_engine
    result = {"applied": [], "pending_before": [], "latest": MIGRATIONS[-1]}

    # Session-level advisory lock: only one process migrates at a time.
    with engine.connect() as lock_conn:
        lock_conn.execute(text("SELECT pg_advisory_lock(:k)"), {"k": LOCK_ID})
        try:
            Base.metadata.create_all(engine)
            if seed_hospital:
                with engine.begin() as seed_conn:
                    seed_conn.execute(text("""
                        INSERT INTO hospitals (id, code, name, status) VALUES (:id, :code, :name, :status)
                        ON CONFLICT (id) DO NOTHING"""), seed_hospital)
                    seed_conn.execute(text("SELECT setval(pg_get_serial_sequence('hospitals', 'id'), (SELECT MAX(id) FROM hospitals))"))
            # In a hospital's own database there is exactly one hospital: migrations that seed rows get its id.
            with engine.connect() as id_conn:
                hospital_ids = [r[0] for r in id_conn.execute(text("SELECT id FROM hospitals"))]
            bound_hospital = hospital_ids[0] if len(hospital_ids) == 1 else None
            with engine.begin() as track_conn:  # which migrations this database has already recorded
                track_conn.execute(text("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT now())"))
                recorded = {r[0] for r in track_conn.execute(text("SELECT name FROM schema_migrations"))}
            result["pending_before"] = [m for m in MIGRATIONS if m not in recorded]
            if before_migrate and result["pending_before"]:
                before_migrate(result["pending_before"])  # e.g. take a backup before changing a hospital's database
            for name in MIGRATIONS:
                path = os.path.join(BASE_DIR, "migrations", name)
                if not os.path.exists(path):
                    logger.info(f"[schema] skip {name} (not found)")
                    continue
                raw = engine.raw_connection()
                try:
                    cur = raw.cursor()
                    if bound_hospital:
                        cur.execute("SELECT set_config('app.hospital_id', %s, false)", (str(bound_hospital),))
                    with open(path, "r", encoding="utf-8") as f:
                        cur.execute(f.read())
                    cur.execute("INSERT INTO schema_migrations (name) VALUES (%s) ON CONFLICT (name) DO UPDATE SET applied_at = now()", (name,))
                    raw.commit()
                    result["applied"].append(name)
                    logger.info(f"[schema] applied {name}")
                except Exception:
                    raw.rollback()
                    raise
                finally:
                    try:  # never leave the binding on a pooled connection
                        raw.rollback()
                        cur.execute("RESET app.hospital_id")
                        raw.commit()
                    except Exception:
                        pass
                    raw.close()
        finally:
            lock_conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": LOCK_ID})
            lock_conn.commit()
    # Tenant isolation runs after every table and migration exists. It takes its own lock and never
    # aborts startup: a step it cannot apply is logged and left as it was.
    import tenant_isolation
    tenant_isolation.apply(engine, enforce=enforce_rls)
    return result
