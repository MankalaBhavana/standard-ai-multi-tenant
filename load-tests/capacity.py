"""What happens when a hospital reaches the UHID limit: fills the small hospital's numbers and registers one more."""
import psycopg2
import requests


def run(url, data):
    h = data["hospitals"]["B"]
    conn = psycopg2.connect(host=url.host, port=url.port, user=url.username, password=url.password, dbname=h["db_name"])
    with conn, conn.cursor() as cur:
        cur.execute("""
            INSERT INTO patients (patient_id, name, last_name, hospital_id)
            SELECT 'PAT-FILL' || %(m)s || '-' || lpad(n::text, 4, '0'), 'Fill' || %(m)s || n, 'Load', %(h)s
            FROM generate_series(0, 9999) n
            WHERE NOT EXISTS (SELECT 1 FROM patients p WHERE right(p.patient_id, 4) = lpad(n::text, 4, '0'))""",
                    {"m": h["marker"], "h": h["id"]})
        cur.execute("SELECT count(*) FROM patients")
        patients = cur.fetchone()[0]
    conn.close()
    r = requests.post(data["base"] + "/api/patients", headers={"Cookie": h["staff"][0]}, timeout=60, json={
        "name": "OnePast" + h["marker"], "last_name": "Load", "phone": "9000000002", "gender": "Male", "age": 40})
    return {"patients": patients, "status": r.status_code, "answer": r.text[:200]}
