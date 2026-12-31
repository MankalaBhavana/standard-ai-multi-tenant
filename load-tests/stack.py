"""A dedicated, temporary HospAI for load testing, filled with synthetic data.

Creates its own PostgreSQL role and databases (all starting perf_), runs a copy of the backend on port 8020
and drops everything afterwards. Needs API_TEST_ADMIN_URL: a LOCAL PostgreSQL superuser. No existing database
is opened and nothing in backend/.env is used.
"""
import datetime
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

import psycopg2
from cryptography.fernet import Fernet

HERE = os.path.dirname(os.path.abspath(__file__))
OUTPUT = os.path.join(HERE, "output")
sys.path.insert(0, os.path.join(HERE, "..", "api-tests"))
import run as api_stack  # noqa: E402  (connect, clean-up and the seeding HTTP helper are shared with the API tests)

PORT = 8020
BASE = f"http://127.0.0.1:{PORT}"
PASSWORD = "Load-test-pass-123"
STAFF_PER_ROLE = 8
LOGIN_ACCOUNTS = 30
STAFF_MODULES = list(api_stack.FRONT_DESK_MODULES)
STAFF_MODULES += [m for m in ("dashboard", "patients", "op-queue-management", "doctor-prescription", "pharmacy",
                              "billing", "bed-management", "inpatient") if m not in STAFF_MODULES]
# Records per hospital at --scale 1. Hospital A is the big tenant, B the small one. A hospital cannot hold more than
# about 10,000 patients (the last four UHID digits must be unique), so history depth carries the volume.
VOLUME = {"A": {"patients": 6000, "medicines": 300, "beds": 400}, "B": {"patients": 2500, "medicines": 200, "beds": 200}}


def start_server(url, conn, prefix):
    owner, password, database = prefix + "owner", secrets.token_hex(16), prefix + "control_test"
    cur = conn.cursor()
    cur.execute(f'CREATE ROLE "{owner}" LOGIN NOSUPERUSER CREATEDB CREATEROLE PASSWORD %s', (password,))
    if conn.server_version >= 160000:
        cur.execute(f"ALTER ROLE \"{owner}\" SET createrole_self_grant = 'set, inherit'")
    cur.execute(f'CREATE DATABASE "{database}" OWNER "{owner}"')
    database_url = url.set(database=database, username=owner, password=password, drivername="postgresql+psycopg2")
    work = tempfile.mkdtemp(prefix="hospai-load-")
    shutil.copytree(api_stack.BACKEND, os.path.join(work, "backend"),
                    ignore=shutil.ignore_patterns(".env", "uploads", "backups", "__pycache__", "tests", ".*"))
    env = dict(api_stack.SHELL_ENV)
    for name in ("QWEN_OCR_URL", "QWEN_API_KEY", "OPENAI_API_KEY", "RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET",
                 "MIGRATION_DATABASE_URL", "API_TEST_ADMIN_URL"):
        env.pop(name, None)  # nothing may reach an outside service or another database
    env.update({
        "DATABASE_URL": database_url.render_as_string(hide_password=False),
        "HOSPITAL_DB_PREFIX": prefix, "HOSPITAL_SECRET_KEY": Fernet.generate_key().decode(),
        "PLATFORM_ADMIN_USERNAME": "apiroot", "PLATFORM_ADMIN_PASSWORD": api_stack.PASSWORD + "-platform",
        "DEFAULT_ADMIN_USERNAME": "apiadmin", "DEFAULT_ADMIN_PASSWORD": api_stack.PASSWORD,
        "BACKUP_BEFORE_MIGRATION": "false", "BACKUP_DIR": os.path.join(work, "backups"),
        "PERF_PORT": str(PORT), "PERF_STATS_FILE": os.path.join(OUTPUT, "server_stats.json"),
    })
    log = open(os.path.join(OUTPUT, "server.log"), "w", encoding="utf-8")
    server = subprocess.Popen([sys.executable, os.path.join(HERE, "instrumented_server.py")],
                              cwd=os.path.join(work, "backend"), env=env, stdout=log, stderr=subprocess.STDOUT)
    for _ in range(240):
        time.sleep(1)
        if server.poll() is not None:
            break
        try:
            urllib.request.urlopen(f"{BASE}/health", timeout=2)
            return server, work
        except OSError:
            pass
    server.kill()
    sys.exit("The server did not start; see load-tests/output/server.log")


def api(*args, **kwargs):
    api_stack.BASE = BASE
    return api_stack.api(*args, **kwargs)


def bulk(cur, marker, hid, volume, scale, doctors):
    """Synthetic history written straight into one hospital's own database. Every name carries the hospital's marker."""
    patients = max(100, int(volume["patients"] * scale))
    cur.execute("""
        INSERT INTO patients (patient_id, name, last_name, phone, gender, age, address, hospital_id, created_at)
        SELECT 'PAT-' || %(m)s || '-' || lpad(n::text, 6, '0'),
               (ARRAY['Asha','Ravi','Kiran','Meena','Suresh','Divya','Arun','Latha','Vijay','Sana'])[1 + n %% 10] || %(m)s || n,
               (ARRAY['Rao','Reddy','Iyer','Khan','Das','Nair','Gupta','Shah'])[1 + n %% 8],
               '9' || lpad(((n * 7919) %% 1000000000)::text, 9, '0'), CASE WHEN n %% 2 = 0 THEN 'Female' ELSE 'Male' END,
               18 + n %% 60, 'Synthetic street ' || n, %(h)s, now() - (n %% 720) * interval '1 day'
        FROM generate_series(1, %(count)s) n""", {"m": marker, "h": hid, "count": patients})
    cur.execute("""
        INSERT INTO appointments (patient_name, visit_type, appointment_date, token_no, status, patient_id, doctor_name,
                                  department, hospital_id, created_at)
        SELECT p.name, 'OP', CURRENT_DATE - (1 + (p.id + k * 97) %% 365) * interval '1 day' + interval '10 hours', 1 + p.id %% 60,
               'completed', p.patient_id, (%(doctors)s::text[])[1 + p.id %% %(nd)s], 'General Medicine', %(h)s,
               now() - ((p.id + k * 97) %% 365) * interval '1 day'
        FROM patients p, generate_series(1, 6) k""", {"doctors": doctors, "nd": len(doctors), "h": hid})
    # today's waiting room: forty booked patients for every doctor
    cur.execute("""
        INSERT INTO appointments (patient_name, visit_type, appointment_date, token_no, status, patient_id, doctor_name,
                                  department, hospital_id)
        SELECT p.name, 'OP', CURRENT_DATE + interval '9 hours' + t * interval '10 minutes', t, 'scheduled', p.patient_id, d.name,
               'General Medicine', %(h)s
        FROM unnest(%(doctors)s::text[]) WITH ORDINALITY d(name, i)
        CROSS JOIN generate_series(1, 40) t
        JOIN patients p ON p.patient_id = 'PAT-' || %(m)s || '-' || lpad((((d.i - 1) * 40 + t) %% %(count)s + 1)::text, 6, '0')""",
                {"doctors": doctors, "h": hid, "m": marker, "count": patients})
    cur.execute("""
        INSERT INTO invoices (invoice_no, module, total_amount, subtotal, patient_id, paid_amount, due_amount, payment_status,
                              hospital_id, created_at, patient_name)
        SELECT 'SEED-' || %(m)s || '-' || p.id || '-' || k, (ARRAY['OP','LAB','PHARMACY'])[1 + (p.id + k) %% 3],
               500, 500, p.patient_id, CASE WHEN p.id %% 10 = 0 THEN 0 ELSE 500 END, CASE WHEN p.id %% 10 = 0 THEN 500 ELSE 0 END,
               CASE WHEN p.id %% 10 = 0 THEN 'due' ELSE 'paid' END, %(h)s,
               now() - ((p.id + k * 31) %% 365) * interval '1 day', p.name
        FROM patients p, generate_series(1, 3) k""", {"m": marker, "h": hid})
    cur.execute("""
        INSERT INTO prescriptions (patient_id, patient_name, doctor_name, diagnosis, status, prescription_no, hospital_id, created_at)
        SELECT p.patient_id, p.name, (%(doctors)s::text[])[1 + p.id %% %(nd)s], 'Synthetic fever', 'pending',
               'SRX-' || %(m)s || '-' || p.id, %(h)s, now() - (p.id %% 365) * interval '1 day'
        FROM patients p WHERE p.id %% 2 = 0""", {"doctors": doctors, "nd": len(doctors), "m": marker, "h": hid})
    cur.execute("""
        INSERT INTO medicines (name, generic_name, unit, gst_rate, hospital_id)
        SELECT 'Med' || %(m)s || n, 'Generic' || n %% 40, 'Tablet', 5, %(h)s FROM generate_series(1, %(n)s) n""",
                {"m": marker, "n": volume["medicines"], "h": hid})
    cur.execute("""
        INSERT INTO pharmacy_inventory (medicine_id, medicine_name, batch_no, expiry_date, qty_available, quantity, unit_price,
                                        stock_source, unit_type, hospital_id)
        SELECT m.id, m.name, 'B' || k, CURRENT_DATE + (200 + k * 100), 100000, 100000, 2.35, 'CASH', 'Tablet', %(h)s
        FROM medicines m, generate_series(1, 3) k""", {"h": hid})
    cur.execute("""
        INSERT INTO hospital_beds (ward, room_no, bed_no, daily_rate, status, hospital_id)
        SELECT 'General', 'R' || (n / 4), 'G' || n, 1200, 'available', %(h)s FROM generate_series(1, %(n)s) n""",
                {"n": volume["beds"], "h": hid})
    cur.execute("ANALYZE")


def seed(url, conn, prefix, scale):
    today = datetime.date.today()
    _, platform = api("POST", "/api/platform/auth/login", {"username": "apiroot", "password": api_stack.PASSWORD + "-platform"})
    hospitals = {}
    for side in ("A", "B"):
        marker, code = f"ZZ{side}", f"load-{side.lower()}"
        api("POST", "/api/platform/hospitals", {"hospital_code": code, "name": f"Load Test Hospital {marker}",
                                                 "admin": {"username": f"boss_{side.lower()}", "password": PASSWORD}}, cookie=platform)

        def sign_in(username):
            return api("POST", "/api/auth/login", {"username": username, "password": PASSWORD}, hospital=code)[1]

        boss = sign_in(f"boss_{side.lower()}")
        doctors = [f"Dr. {marker} {i}" for i in range(STAFF_PER_ROLE)]
        h = {"code": code, "marker": marker, "boss": boss, "staff": [], "doctors": [], "logins": []}
        for i in range(STAFF_PER_ROLE):
            for kind in ("staff", "doc"):
                username = f"{kind}_{side.lower()}_{i}"
                extra = {"job_role": "Doctor", "doctor_name": doctors[i]} if kind == "doc" else {"job_role": "Receptionist"}
                api("POST", "/api/employees", {"username": username, "password": PASSWORD, "full_name": username,
                                               "user_type": "normal", "module_access": STAFF_MODULES, **extra}, cookie=boss)
                if kind == "doc":
                    h["doctors"].append({"name": doctors[i], "cookie": sign_in(username)})
                else:
                    h["staff"].append(sign_in(username))
            api("POST", "/api/op/doctor-schedules", {"doctor_name": doctors[i], "department": "General Medicine",
                                                     "consultation_fee": 500}, cookie=boss)
        for i in range(LOGIN_ACCOUNTS):
            username = f"login_{side.lower()}_{i}"
            api("POST", "/api/employees", {"username": username, "password": PASSWORD, "full_name": username, "user_type": "normal",
                                           "job_role": "Receptionist", "module_access": STAFF_MODULES}, cookie=boss)
            h["logins"].append(username)

        control = psycopg2.connect(host=url.host, port=url.port, user=url.username, password=url.password, dbname=prefix + "control_test")
        with control, control.cursor() as c:
            c.execute("SELECT id, db_name FROM hospitals WHERE code = %s", (code,))
            h["id"], h["db_name"] = c.fetchone()
        control.close()
        data = psycopg2.connect(host=url.host, port=url.port, user=url.username, password=url.password, dbname=h["db_name"])
        with data, data.cursor() as c:
            bulk(c, marker, h["id"], VOLUME[side], scale, doctors)
            c.execute("SELECT patient_id, name, phone FROM patients ORDER BY random() LIMIT 500")
            h["sample"] = [{"id": r[0], "name": r[1], "phone": r[2]} for r in c.fetchall()]
            c.execute("SELECT DISTINCT medicine_name FROM pharmacy_inventory LIMIT 100")
            h["medicines"] = [r[0] for r in c.fetchall()]
            c.execute("SELECT room_no, bed_no FROM hospital_beds ORDER BY id")
            h["beds"] = [list(r) for r in c.fetchall()]
            c.execute("SELECT (SELECT count(*) FROM patients), (SELECT count(*) FROM appointments), "
                      "(SELECT count(*) FROM invoices), (SELECT count(*) FROM prescriptions)")
            h["volume"] = dict(zip(("patients", "appointments", "invoices", "prescriptions"), c.fetchone()))
        data.close()
        hospitals[side] = h
    return {"base": BASE, "today": today.isoformat(), "password": PASSWORD, "hospitals": hospitals}


def start(scale):
    admin_url = os.environ.get("API_TEST_ADMIN_URL")
    if not admin_url:
        sys.exit("Set API_TEST_ADMIN_URL (a local PostgreSQL superuser); see README.md.")
    os.makedirs(OUTPUT, exist_ok=True)
    try:
        urllib.request.urlopen(f"{BASE}/health", timeout=2)
        sys.exit(f"Something is already listening on port {PORT}.")
    except OSError:
        pass
    api_stack.OUTPUT = OUTPUT
    url, conn = api_stack.connect(admin_url)
    stack = {"prefix": f"perf_{secrets.token_hex(3)}_", "url": url, "conn": conn, "server": None, "work": None}
    try:
        stack["server"], stack["work"] = start_server(url, conn, stack["prefix"])
        stack["data"] = seed(url, conn, stack["prefix"], scale)
        with open(os.path.join(OUTPUT, "stack.json"), "w", encoding="utf-8") as handle:
            json.dump(stack["data"], handle)
        return stack
    except BaseException:
        stop(stack)
        raise


def stop(stack):
    if stack.get("server"):
        stack["server"].terminate()
        stack["server"].wait(timeout=30)
    api_stack.drop_test_objects(stack["conn"], stack["prefix"])
    if stack.get("work"):
        shutil.rmtree(stack["work"], ignore_errors=True)
    path = os.path.join(OUTPUT, "stack.json")  # holds session cookies of the dropped databases
    if os.path.exists(path):
        os.remove(path)
