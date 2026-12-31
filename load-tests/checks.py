"""After the load: did concurrency corrupt anything, and did anything cross between hospitals?"""
import psycopg2

INTEGRITY = [
    ("Same doctor, same day, same token number given twice",
     """SELECT count(*) FROM (SELECT 1 FROM appointments WHERE appointment_date::date >= CURRENT_DATE AND status <> 'cancelled'
        GROUP BY doctor_name, appointment_date::date, token_no HAVING count(*) > 1) d"""),
    ("Bed with two patients at once",
     "SELECT count(*) FROM (SELECT 1 FROM bed_allocations WHERE status = 'active' GROUP BY ward, bed_no HAVING count(*) > 1) d"),
    ("Patient with two active beds",
     "SELECT count(*) FROM (SELECT 1 FROM bed_allocations WHERE status = 'active' GROUP BY patient_id HAVING count(*) > 1) d"),
    ("Stock batch below zero", "SELECT count(*) FROM pharmacy_inventory WHERE qty_available < 0"),
    ("Units sold differ from units taken out of stock",
     # seeded batches hold 100000 units; the collision tests make their own small "Race..." batches and check them there
     """SELECT abs((SELECT COALESCE(sum(100000 - qty_available), 0) FROM pharmacy_inventory WHERE medicine_name NOT LIKE 'Race%')
                 - (SELECT COALESCE(sum(quantity), 0) FROM pharmacy_sales WHERE medicine_name NOT LIKE 'Race%'))"""),
    ("Bill where paid + due differs from total",
     "SELECT count(*) FROM invoices WHERE abs(round((paid_amount + due_amount - total_amount)::numeric, 2)) > 0.01"),
    ("Test bill fully paid in two parts but not marked paid",
     """SELECT count(*) FROM invoices WHERE total_amount = 100.5 AND round(paid_amount::numeric, 2) = 100.50
        AND payment_status <> 'paid'"""),
    ("Two patients with one UHID", "SELECT count(*) FROM (SELECT 1 FROM patients GROUP BY patient_id HAVING count(*) > 1) d"),
]


def run(url, hospitals):
    results, tables = [], []
    for side, h in hospitals.items():
        other = hospitals["B" if side == "A" else "A"]["marker"]
        conn = psycopg2.connect(host=url.host, port=url.port, user=url.username, password=url.password, dbname=h["db_name"])
        conn.autocommit = True
        cur = conn.cursor()
        for name, sql in INTEGRITY:
            cur.execute(sql)
            results.append((side, name, int(cur.fetchone()[0])))
        cur.execute("""SELECT (SELECT count(*) FROM patients WHERE name LIKE %(o)s) + (SELECT count(*) FROM appointments
                       WHERE patient_name LIKE %(o)s OR doctor_name LIKE %(o)s) + (SELECT count(*) FROM invoices
                       WHERE patient_name LIKE %(o)s OR patient_id LIKE %(o)s) + (SELECT count(*) FROM prescriptions
                       WHERE patient_id LIKE %(o)s) + (SELECT count(*) FROM pharmacy_sales WHERE medicine_name LIKE %(o)s)""",
                    {"o": f"%{other}%"})
        results.append((side, "Rows belonging to the other hospital in this database", int(cur.fetchone()[0])))
        cur.execute("""SELECT relname, seq_scan, seq_tup_read, COALESCE(idx_scan, 0), n_live_tup FROM pg_stat_user_tables
                       WHERE n_live_tup > 1000 AND seq_scan > 20 ORDER BY seq_tup_read DESC LIMIT 8""")
        tables += [(side, *row) for row in cur.fetchall()]
        cur.execute("SELECT deadlocks, temp_files, xact_rollback FROM pg_stat_database WHERE datname = current_database()")
        deadlocks, temp_files, rollbacks = cur.fetchone()
        results.append((side, "Database deadlocks", deadlocks))
        conn.close()
    return results, tables
