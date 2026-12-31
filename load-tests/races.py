"""Many people doing the same thing to the same record at the same instant. Random load almost never does this."""
import datetime
import threading
import uuid
from collections import Counter

import requests

N = 20
REFUSALS = Counter()  # what the server said when it refused, for the last burst


def together(calls):
    """Releases all calls at once; returns their status codes (0 = no answer)."""
    gate, codes = threading.Barrier(len(calls)), [0] * len(calls)
    REFUSALS.clear()

    def fire(i, call):
        gate.wait()
        try:
            response = call()
            codes[i] = response.status_code
            if response.status_code != 200:
                REFUSALS[response.text[:200]] += 1
        except requests.RequestException:
            pass

    threads = [threading.Thread(target=fire, args=(i, c)) for i, c in enumerate(calls)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return codes


def run(data):
    base, h = data["base"], data["hospitals"]["A"]
    head = {"Cookie": h["staff"][0]}

    def post(path, body, extra=None):
        return requests.post(base + path, json=body, headers={**head, **(extra or {})}, timeout=60)

    def get(path, **params):
        return requests.get(base + path, params=params, headers=head, timeout=60).json()

    def patient():
        r = post("/api/patients", {"name": f"Race{h['marker']}{uuid.uuid4().hex[:8]}", "last_name": "Load",
                                   "phone": "9000000000", "gender": "Male", "age": 40})
        return r.json()["patient_id"]

    results = []

    def record(name, codes, expected, actual, ok):
        results.append({"refusals": [t for t, _ in REFUSALS.most_common(2)], "name": name, "expected": expected, "actual": actual, "ok": ok,
                        "codes": ", ".join(f"{c}: {n}" for c, n in sorted(Counter(codes).items()))})

    patients = [patient() for _ in range(N)]

    # one bed, many patients
    bed = "RACE-" + uuid.uuid4().hex[:6]
    post("/api/beds", {"ward": "General", "room_no": "RR", "bed_no": bed, "daily_rate": 1000}).raise_for_status()
    codes = together([lambda p=p: post("/api/bed/allot", {"patient_id": p, "ward": "General", "room_no": "RR", "bed_no": bed,
                                                          "total_days": 1}) for p in patients])
    record(f"{N} patients admitted to one bed", codes, "1 succeeds", f"{codes.count(200)} succeeded", codes.count(200) == 1)

    # one bill, paid in full many times
    invoice = post("/api/billing/invoices", {"module": "OP", "patient_id": patients[0], "total_amount": 500, "subtotal": 500}).json()
    codes = together([lambda: post(f"/api/billing/invoices/{invoice['invoice_id']}/payments",
                                   {"amount": 500, "payment_mode": "cash"}) for _ in range(N)])
    bill = next(i for i in get("/api/billing/invoices", patient_id=patients[0])["invoices"] if i["id"] == invoice["invoice_id"])
    record(f"One Rs.500 bill paid in full {N} times at once", codes, "Rs.500 recorded",
           f"Rs.{float(bill['paid_amount']):g} recorded, {codes.count(200)} succeeded",
           codes.count(200) == 1 and float(bill["paid_amount"]) == 500)

    # ten units left, many buyers
    medicine = f"Race{h['marker']}{uuid.uuid4().hex[:6]}"
    expiry = str(datetime.date.today() + datetime.timedelta(365))
    post("/api/pharmacy/stock", {"medicine_name": medicine, "batch_no": "R1", "stock_source": "CASH", "qty_available": 10,
                                 "unit_price": 2, "expiry_date": expiry}).raise_for_status()

    def dispense(patient_id, key, quantity=1):
        return post("/api/pharmacy/dispense", {"patient_id": patient_id, "billing_type": "CASH_OPD", "payment_mode": "cash",
                                               "idempotency_key": key,
                                               "items": [{"medicine_name": medicine, "quantity": quantity, "unit_price": 2}]})

    codes = together([lambda p=p: dispense(p, uuid.uuid4().hex) for p in patients])
    left = sum(b["qty_available"] for b in get("/api/pharmacy/stock")["batches"] if b["medicine_name"] == medicine)
    record(f"{N} people buy one unit each when 10 are left", codes, "10 sold, 0 left",
           f"{codes.count(200)} sold, {left} left", codes.count(200) == 10 and left == 0)

    # a double click that reaches the server many times
    medicine = medicine + "K"
    post("/api/pharmacy/stock", {"medicine_name": medicine, "batch_no": "R2", "stock_source": "CASH", "qty_available": 100,
                                 "unit_price": 2, "expiry_date": expiry}).raise_for_status()
    key = uuid.uuid4().hex
    codes = together([lambda: dispense(patients[1], key, 3) for _ in range(N)])
    left = sum(b["qty_available"] for b in get("/api/pharmacy/stock")["batches"] if b["medicine_name"] == medicine)
    record(f"The same dispense sent {N} times at once", codes, "3 units taken once",
           f"{100 - left} units taken", left == 97)

    # many bookings for one doctor
    doctor = h["doctors"][0]["name"]
    day = str(datetime.date.fromisoformat(data["today"]) + datetime.timedelta(400))
    codes = together([lambda p=p, i=i: post("/api/appointments", {"patient_id": p, "patient_name": "Race", "visit_type": "OP",
                                                                  "appointment_date": f"{day}T10:{i:02d}",
                                                                  "doctor_name": doctor}) for i, p in enumerate(patients)])
    queue = get("/api/appointments", date=day, doctor_name=doctor)["appointments"]
    tokens = [a["token_no"] for a in queue if a["patient_id"] in patients]
    duplicates = len(tokens) - len(set(tokens))
    record(f"{N} bookings for one doctor at once", codes, "every token different",
           f"{len(tokens)} booked, {duplicates} duplicate tokens", duplicates == 0 and codes.count(200) == N)

    # many registrations: every one needs its own UHID
    ids = []

    def register():
        r = post("/api/patients", {"name": f"Race{h['marker']}{uuid.uuid4().hex[:8]}", "last_name": "Load",
                                   "phone": "9000000001", "gender": "Male", "age": 40})
        if r.status_code == 200:
            ids.append(r.json()["patient_id"])
        return r

    codes = together([register] * N)
    record(f"{N} registrations at once", codes, f"{N} different UHIDs",
           f"{len(set(ids))} different UHIDs, {codes.count(200)} succeeded", len(set(ids)) == N)
    return results
