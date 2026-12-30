"""Runs the API tests end to end on a throwaway server and writes REPORT.md.

    set API_TEST_ADMIN_URL=postgresql://postgres:PASSWORD@127.0.0.1:5432/postgres
    python run.py                 # Newman and Bruno
    python run.py --only newman

API_TEST_ADMIN_URL is a LOCAL PostgreSQL login that may create databases and roles. The run creates its own
role and databases (all starting apit_), starts the backend on port 8010 against them, and drops them again.
The server gets none of the settings in backend/.env and never opens an existing database.
"""
import argparse
import datetime
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from collections import Counter

import psycopg2
from cryptography.fernet import Fernet
from sqlalchemy.engine import make_url

# Taken before importing the app, which loads any .env file into this process.
SHELL_ENV = dict(os.environ)

import generate  # noqa: E402
from routes import FRONT_DESK_MODULES  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
BACKEND = os.path.join(HERE, "..", "backend")
OUTPUT = os.path.join(HERE, "output")
PORT = 8010
BASE = f"http://127.0.0.1:{PORT}"
PASSWORD = "Api-test-pass-123"


# ------------------------------------------------------------------- the server --

def connect(admin_url):
    url = make_url(admin_url)
    if url.host not in ("127.0.0.1", "localhost"):
        sys.exit("API_TEST_ADMIN_URL must point to a PostgreSQL server on this computer.")
    conn = psycopg2.connect(host=url.host, port=url.port, user=url.username, password=url.password, dbname=url.database or "postgres")
    conn.autocommit = True
    return url, conn


def drop_test_objects(conn, prefix):
    cur = conn.cursor()
    cur.execute("SELECT datname FROM pg_database WHERE starts_with(datname, %s)", (prefix,))
    for (name,) in cur.fetchall():
        cur.execute(f'DROP DATABASE "{name}" WITH (FORCE)')
    cur.execute("SELECT rolname FROM pg_roles WHERE starts_with(rolname, %s) ORDER BY rolname = %s", (prefix, prefix + "owner"))
    for (name,) in cur.fetchall():
        cur.execute(f'DROP ROLE "{name}"')


def start_server(url, conn, prefix):
    owner, password, database = prefix + "owner", secrets.token_hex(16), prefix + "control_test"
    cur = conn.cursor()
    cur.execute(f'CREATE ROLE "{owner}" LOGIN NOSUPERUSER CREATEDB CREATEROLE PASSWORD %s', (password,))
    if conn.server_version >= 160000:
        cur.execute(f"ALTER ROLE \"{owner}\" SET createrole_self_grant = 'set, inherit'")
    cur.execute(f'CREATE DATABASE "{database}" OWNER "{owner}"')
    database_url = url.set(database=database, username=owner, password=password, drivername="postgresql+psycopg2")

    work = tempfile.mkdtemp(prefix="hospai-api-")  # a copy, so no .env and no uploads of the real install are used
    shutil.copytree(BACKEND, os.path.join(work, "backend"),
                    ignore=shutil.ignore_patterns(".env", "uploads", "backups", "__pycache__", "tests", ".*"))
    env = dict(SHELL_ENV)
    for name in ("QWEN_OCR_URL", "QWEN_API_KEY", "OPENAI_API_KEY", "RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET",
                 "MIGRATION_DATABASE_URL", "API_TEST_ADMIN_URL"):
        env.pop(name, None)  # nothing may reach an outside service or another database
    env.update({
        "DATABASE_URL": database_url.render_as_string(hide_password=False),
        "HOSPITAL_DB_PREFIX": prefix, "HOSPITAL_SECRET_KEY": Fernet.generate_key().decode(),
        "PLATFORM_ADMIN_USERNAME": "apiroot", "PLATFORM_ADMIN_PASSWORD": PASSWORD + "-platform",
        "DEFAULT_ADMIN_USERNAME": "apiadmin", "DEFAULT_ADMIN_PASSWORD": PASSWORD, "BACKUP_BEFORE_MIGRATION": "false",
        "BACKUP_DIR": os.path.join(work, "backups"),
    })
    log = open(os.path.join(OUTPUT, "server.log"), "w", encoding="utf-8")
    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", str(PORT)],
                              cwd=os.path.join(work, "backend"), env=env, stdout=log, stderr=subprocess.STDOUT)
    for _ in range(240):
        time.sleep(1)
        if server.poll() is not None:
            break
        try:
            urllib.request.urlopen(f"{BASE}/health", timeout=2)
            return server, work
        except (urllib.error.URLError, OSError):
            pass
    server.kill()
    sys.exit("The server did not start; see output/server.log")


# ----------------------------------------------------------------------- seeding --

def api(method, path, body=None, cookie=None, hospital=None):
    headers = {"Content-Type": "application/json"}
    if cookie:
        headers["Cookie"] = cookie
    if hospital:
        headers["X-Hospital-Code"] = hospital
    request = urllib.request.Request(BASE + path, method=method, headers=headers,
                                     data=None if body is None else json.dumps(body).encode())
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            jar = response.headers.get_all("Set-Cookie") or []
            return json.loads(response.read() or "{}"), "; ".join(c.split(";")[0] for c in jar)
    except urllib.error.HTTPError as exc:
        raise SystemExit(f"Seeding failed: {method} {path} -> {exc.code} {exc.read()[:300]}")


def seed(tag):
    """Fresh hospitals and records for one runner; returns the environment variables."""
    today = datetime.date.today()
    v = {"tag": tag, "password": PASSWORD, "codeA": f"api-a-{tag}", "codeB": f"api-b-{tag}", "usernameA": f"login_a_{tag}",
         "today": today.isoformat(), "tomorrow": str(today + datetime.timedelta(1)), "yesterday": str(today - datetime.timedelta(1)),
         "doctorNameA": f"Dr. Anil {tag}", "doctorNameB": f"Dr. Beena {tag}", "patientNameA": f"Alpha{tag}",
         "medicine": f"Med-{tag}"}
    _, v["platform"] = api("POST", "/api/platform/auth/login", {"username": "apiroot", "password": PASSWORD + "-platform"})
    for side in ("A", "B"):
        api("POST", "/api/platform/hospitals", {"hospital_code": v["code" + side], "name": f"API Test Hospital {side}",
                                                 "admin": {"username": f"boss_{side.lower()}_{tag}", "password": PASSWORD}},
            cookie=v["platform"])

    def sign_in(username, code):
        return api("POST", "/api/auth/login", {"username": username, "password": PASSWORD}, hospital=code)[1]

    v["boss"], v["bossB"] = sign_in(f"boss_a_{tag}", v["codeA"]), sign_in(f"boss_b_{tag}", v["codeB"])
    staff = [("front", f"front_{tag}", {"job_role": "Receptionist", "module_access": FRONT_DESK_MODULES}),
             ("doctorA", f"doc_a_{tag}", {"job_role": "Doctor", "doctor_name": v["doctorNameA"]}),
             ("doctorB", f"doc_b_{tag}", {"job_role": "Doctor", "doctor_name": v["doctorNameB"]})]
    for key, username, extra in staff:
        api("POST", "/api/employees", {"username": username, "password": PASSWORD, "full_name": username, "user_type": "normal",
                                       "module_access": ["dashboard", "patients", "op-queue-management", "doctor-prescription"], **extra},
            cookie=v["boss"])
        v[key] = sign_in(username, v["codeA"])
    api("POST", "/api/employees", {"username": v["usernameA"], "password": PASSWORD, "full_name": v["usernameA"],
                                   "user_type": "normal", "job_role": "Receptionist", "module_access": FRONT_DESK_MODULES}, cookie=v["boss"])
    for doctor in (v["doctorNameA"], v["doctorNameB"]):
        api("POST", "/api/op/doctor-schedules", {"doctor_name": doctor, "department": "General Medicine", "consultation_fee": 500}, cookie=v["boss"])
    patient = {"last_name": "Patient", "phone": "9876543210", "gender": "Female", "age": 30}
    v["patientA"] = api("POST", "/api/patients", {**patient, "name": v["patientNameA"]}, cookie=v["boss"])[0]["patient_id"]
    v["patientB"] = api("POST", "/api/patients", {**patient, "name": f"Bravo{tag}"}, cookie=v["bossB"])[0]["patient_id"]
    api("POST", "/api/pharmacy/stock", {"medicine_name": v["medicine"], "batch_no": "B1", "stock_source": "CASH", "qty_available": 10,
                                        "unit_price": 2.35, "expiry_date": str(today + datetime.timedelta(365))}, cookie=v["boss"])
    return v


# ----------------------------------------------------------------------- runners --

def node(*args, cwd=HERE):
    return subprocess.run(["node", *args], cwd=cwd).returncode


def run_newman(variables):
    env_file, result = os.path.join(OUTPUT, "newman.env.json"), os.path.join(OUTPUT, "newman.json")
    with open(env_file, "w", encoding="utf-8") as handle:
        json.dump({"name": "run", "values": [{"key": k, "value": v, "enabled": True} for k, v in {"baseUrl": BASE, **variables}.items()]}, handle)
    node(os.path.join(HERE, "node_modules", "newman", "bin", "newman.js"), "run",
         os.path.join(HERE, "collections", "hospai.postman_collection.json"), "-e", env_file,
         "--reporters", "json", "--reporter-json-export", result, "--timeout-request", "120000")
    with open(result, encoding="utf-8") as handle:
        data = json.load(handle)
    rows = []
    for execution in data["run"]["executions"]:
        failed = [f"{a['assertion']}: {a['error']['message']}" for a in execution.get("assertions", []) if a.get("error")]
        if execution.get("requestError"):
            failed.append("request error: " + str(execution["requestError"].get("message") or execution["requestError"].get("code")))
        rows.append({"name": execution["item"]["name"], "code": (execution.get("response") or {}).get("code"),
                     "checks": len(execution.get("assertions", [])), "failed": failed})
    return rows


def run_bruno(variables):
    env_file, result = os.path.join(OUTPUT, "run.bru"), os.path.join(OUTPUT, "bruno.json")
    with open(env_file, "w", encoding="utf-8") as handle:
        handle.write("vars {\n" + "".join(f"  {k}: {v}\n" for k, v in {"baseUrl": BASE, **variables}.items()) + "}\n")
    node(os.path.join(HERE, "node_modules", "@usebruno", "cli", "bin", "bru.js"), "run", "1-scenarios", "2-contract", "-r",
         "--env-file", env_file, "--disable-cookies", "--reporter-json", result, "--reporter-skip-all-headers",
         "--reporter-skip-body", cwd=os.path.join(HERE, "collections", "bruno"))
    with open(result, encoding="utf-8") as handle:
        data = json.load(handle)
    rows = []
    for iteration in data if isinstance(data, list) else [data]:
        for entry in iteration["results"]:
            tests = entry.get("testResults", []) + entry.get("assertionResults", [])
            failed = [f"{t.get('description') or t.get('lhsExpr')}: {t.get('error')}" for t in tests if t.get("status") != "pass"]
            if entry.get("error"):
                failed.append(f"request error: {entry['error']}")
            name = entry.get("name") or (entry.get("test") or {}).get("filename")
            rows.append({"name": str(name)[5:] if str(name)[:4].isdigit() else str(name),
                         "code": (entry.get("response") or {}).get("status"), "checks": len(tests), "failed": failed})
    return rows


# ------------------------------------------------------------------------ report --

def report(results, routes):
    cell = lambda value: str(value).replace("|", "\\|").replace("\n", " ")[:220]
    lines = ["# API test report", "", f"Run on {datetime.datetime.now():%Y-%m-%d %H:%M}. {len(routes)} API operations.", "",
             "| Runner | Requests | Checks | Passed requests | Failed requests |", "|---|---|---|---|---|"]
    for runner, rows in results.items():
        bad = sum(1 for r in rows if r["failed"])
        lines.append(f"| {runner} | {len(rows)} | {sum(r['checks'] for r in rows)} | {len(rows) - bad} | {bad} |")
    for runner, rows in results.items():
        lines += ["", f"## {runner}: response codes", "", "| Code | Requests |", "|---|---|"]
        lines += [f"| {code} | {count} |" for code, count in sorted(Counter(str(r['code']) for r in rows).items())]
        failures = [r for r in rows if r["failed"]]
        lines += ["", f"## {runner}: failures ({len(failures)})", ""]
        if failures:
            lines += ["| Request | Response code | What failed |", "|---|---|---|"]
            lines += [f"| {cell(r['name'])} | {r['code']} | {cell('; '.join(r['failed']))} |" for r in failures]
        else:
            lines.append("None.")
        with open(os.path.join(OUTPUT, f"{runner.lower()}-results.csv"), "w", encoding="utf-8") as handle:
            handle.write("request,response_code,checks,result\n")
            for r in rows:
                handle.write(f"\"{r['name']}\",{r['code']},{r['checks']},{'FAIL' if r['failed'] else 'PASS'}\n")
    rows = next(iter(results.values()))
    junk = sorted(r["name"] for r in rows if str(r["code"]).startswith("2")
                  and r["name"].startswith(("wrong values - ", "negative numbers - ")))
    lines += ["", f"## Writes that succeeded with invalid input ({len(junk)})", "",
              "Not counted as failures, because only server errors fail these checks. Each one is worth a look: the request sent "
              "`-1` or `not-a-valid-value` in every field and the server answered with success.", ""]
    lines += [f"* {name}" for name in junk] or ["None."]
    covered = sum(1 for r in routes if r["audience"] == "public")
    lines += ["", "## What these tests do not show", "",
              "* Every operation is checked for sign-in, and writes are checked with missing or wrong input. A successful "
              "call with real data is exercised only by the scenarios (sign-in, patients, appointments, prescriptions, "
              "admissions, billing, refunds, pharmacy, isolation).",
              "* Signed-in patient portal and organization admin calls are not exercised; only their refusals are.",
              "* File uploads are sent without a file. Online payments and WhatsApp are not configured, so nothing outside "
              "this computer is called.",
              f"* {covered} operations need no sign-in by design (login, share links, portal activation); ENDPOINTS.md marks them `public`.",
              ""]
    with open(os.path.join(HERE, "REPORT.md"), "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", choices=["newman", "bruno"])
    args = parser.parse_args()
    admin_url = os.environ.get("API_TEST_ADMIN_URL")
    if not admin_url:
        sys.exit("Set API_TEST_ADMIN_URL (a local PostgreSQL login that can create databases); see README.md.")
    os.makedirs(OUTPUT, exist_ok=True)
    generate.main_()
    routes = generate.all_routes()
    url, conn = connect(admin_url)
    prefix = f"apit_{secrets.token_hex(3)}_"
    server = work = None
    results = {}
    try:
        server, work = start_server(url, conn, prefix)
        for runner, run in (("Newman", run_newman), ("Bruno", run_bruno)):
            if args.only in (None, runner.lower()):
                results[runner] = run(seed(secrets.token_hex(3)))
        report(results, routes)
    finally:
        if server:
            server.terminate()
            server.wait(timeout=30)
        drop_test_objects(conn, prefix)
        if work:
            shutil.rmtree(work, ignore_errors=True)
        for name in ("newman.env.json", "run.bru", "newman.json"):  # these hold session cookies of the dropped databases
            path = os.path.join(OUTPUT, name)
            if os.path.exists(path):
                os.remove(path)
    for runner, rows in results.items():
        print(f"{runner}: {len(rows)} requests, {sum(1 for r in rows if r['failed'])} failed")
    sys.exit(1 if any(r["failed"] for rows in results.values() for r in rows) else 0)


if __name__ == "__main__":
    main()
