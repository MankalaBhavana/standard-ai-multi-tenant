"""Hospital workloads for Locust. Run through run.py, which builds the dedicated environment first.

Each simulated user belongs to hospital A or B and does one job. Every response is checked for data of the
other hospital (its names carry the marker ZZA or ZZB).
"""
import datetime
import itertools
import json
import os
import random
import uuid

import requests
from locust import HttpUser, between, events, task
from locust.exception import StopUser

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "output", "stack.json"), encoding="utf-8") as handle:
    DATA = json.load(handle)

TIMEOUT = 30  # seconds; anything slower counts as a failed (timed out) request
counter = itertools.count()
booking_slot = itertools.count()
login_counter = {"A": itertools.count(), "B": itertools.count()}
free_beds = {side: list(h["beds"]) for side, h in DATA["hospitals"].items()}


@events.test_start.add_listener
def beds_still_free(**_):
    """An earlier stage may have left patients in beds, so ask the server which are free now."""
    for side, h in DATA["hospitals"].items():
        beds = requests.get(DATA["base"] + "/api/beds", headers={"Cookie": h["staff"][0]}, timeout=60).json()["beds"]
        free_beds[side] = [[b["room_no"], b["bed_no"]] for b in beds if b["status"] == "available"]


@events.init.add_listener
def only_the_test_server(environment, **_):
    if environment.host and environment.host.rstrip("/") != DATA["base"]:
        raise SystemExit(f"Refusing to load {environment.host}: these tests only run against {DATA['base']}.")


def next_slot():
    """A future time no one else in this stage is booking: the app allows one patient per doctor per minute."""
    n = next(booking_slot) + random.randrange(100000)
    day = datetime.date.fromisoformat(DATA["today"]) + datetime.timedelta(days=1 + n % 300)
    return f"{day}T{9 + (n // 300) % 8:02d}:{random.randrange(60):02d}"


class Hospital(HttpUser):
    abstract = True
    host = DATA["base"]
    wait_time = between(1, 3)  # a person reading the screen between actions

    def on_start(self):
        n = next(counter)
        self.side = "A" if n % 3 else "B"  # two thirds of the traffic on the big hospital
        self.h = DATA["hospitals"][self.side]
        self.other = DATA["hospitals"]["B" if self.side == "A" else "A"]
        self.n = n
        self.cookie = self.h["staff"][n % len(self.h["staff"])]

    def call(self, method, path, name, expect=(200,), cookie=None, headers=None, **kwargs):
        self.client.cookies.clear()
        head = {"Cookie": cookie or self.cookie, **(headers or {})}
        with self.client.request(method, path, name=name, headers=head, timeout=TIMEOUT, catch_response=True, **kwargs) as r:
            if self.other["marker"] in (r.text or ""):
                r.failure("TENANT LEAK: response contains the other hospital's data")
            elif r.status_code in expect:
                r.success()
                try:
                    return r.json()
                except ValueError:
                    return {}
            elif r.status_code == 0:
                r.failure("timeout or connection error")
            else:
                r.failure(f"HTTP {r.status_code}: {(r.text or '')[:120]}")
        return None

    def someone(self):
        return random.choice(self.h["sample"])

    def register(self):
        tag = uuid.uuid4().hex[:10]
        body = self.call("POST", "/api/patients", "POST /api/patients (register)", json={
            "name": f"New{self.h['marker']}{tag}", "last_name": "Load", "phone": f"8{random.randrange(10**9):09d}",
            "gender": "Female", "age": random.randrange(18, 80)})
        return body and body.get("patient_id")


class LoginUser(Hospital):
    weight = 8
    wait_time = between(3, 8)

    def on_start(self):
        super().on_start()
        # its own account: a second sign-in to the same account signs the first one out
        self.username = self.h["logins"][next(login_counter[self.side]) % len(self.h["logins"])]

    @task
    def sign_in_and_out(self):
        self.client.cookies.clear()
        with self.client.post("/api/auth/login", name="POST /api/auth/login", headers={"X-Hospital-Code": self.h["code"]},
                              json={"username": self.username, "password": DATA["password"]}, timeout=TIMEOUT, catch_response=True) as r:
            if r.status_code != 200:
                r.failure(f"HTTP {r.status_code}" if r.status_code else "timeout or connection error")
                return
            cookie = "; ".join(f"{k}={v}" for k, v in r.cookies.items())
        self.call("GET", "/api/auth/session", "GET /api/auth/session", cookie=cookie)
        self.call("POST", "/api/auth/logout", "POST /api/auth/logout", cookie=cookie)


class Reception(Hospital):
    weight = 25

    @task(6)
    def search(self):
        p = self.someone()
        kind, q = random.choice([("name", p["name"]), ("UHID", p["id"]), ("phone", p["phone"][:6])])
        self.call("GET", "/api/patients", f"GET /api/patients?q= (search by {kind})", params={"q": q})

    @task(1)
    def open_patient_list(self):
        self.call("GET", "/api/patients", "GET /api/patients (whole list)")

    @task(3)
    def register_and_book(self):
        patient_id = self.register()
        if not patient_id:
            return
        doctor = random.choice(self.h["doctors"])["name"]
        self.call("POST", "/api/appointments", "POST /api/appointments (book)", expect=(200,), json={
            "patient_id": patient_id, "patient_name": "Load", "visit_type": "OP",
            "appointment_date": next_slot(), "doctor_name": doctor})

    @task(3)
    def todays_appointments(self):
        self.call("GET", "/api/appointments", "GET /api/appointments?date=", params={"date": DATA["today"]})

    @task(2)
    def patient_journey(self):
        self.call("GET", f"/api/patients/{self.someone()['id']}/journey", "GET /api/patients/{id}/journey")


class Doctor(Hospital):
    weight = 22

    def on_start(self):
        super().on_start()
        doctor = self.h["doctors"][self.n % len(self.h["doctors"])]
        self.doctor, self.cookie = doctor["name"], doctor["cookie"]

    def queue(self):
        body = self.call("GET", "/api/appointments", "GET /api/appointments (doctor queue)", params={"date": DATA["today"]})
        return (body or {}).get("appointments") or []

    @task(3)
    def view_queue(self):
        self.queue()

    @task(4)
    def consult(self):
        waiting = [a for a in self.queue() if a.get("status") == "scheduled"]
        if not waiting:
            return
        visit = random.choice(waiting[:20])
        patient_id = visit["patient_id"]
        self.call("GET", f"/api/patients/{patient_id}", "GET /api/patients/{id}")
        self.call("GET", "/api/prescriptions", "GET /api/prescriptions?patient_id=", params={"patient_id": patient_id})
        self.call("GET", "/api/prescriptions/medicine-search", "GET /api/prescriptions/medicine-search",
                  params={"q": "Med" + self.h["marker"]})
        saved = self.call("POST", "/api/prescriptions", "POST /api/prescriptions", json={
            "patient_id": patient_id, "doctor_name": self.doctor, "diagnosis": "Synthetic fever", "complete_consultation": False,
            "save_token": uuid.uuid4().hex,
            "medicines": [{"medicine_name": random.choice(self.h["medicines"]), "dosage": "500mg", "frequency": "1-0-1",
                           "duration": "3 days"}]})
        if saved:
            self.call("GET", f"/api/prescriptions/{saved.get('prescription_id')}", "GET /api/prescriptions/{id}", expect=(200, 404, 405))


class Ward(Hospital):
    """IP: admit, give a bed, record care and notes, then free the bed."""
    weight = 13

    def on_start(self):
        super().on_start()
        self.stays = []

    @task(3)
    def admit(self):
        if not free_beds[self.side]:
            return
        patient_id = self.register()
        if not patient_id:
            return
        room, bed = free_beds[self.side].pop()
        allotted = self.call("POST", "/api/bed/allot", "POST /api/bed/allot (admit)", json={
            "patient_id": patient_id, "ward": "General", "room_no": room, "bed_no": bed, "total_days": 2})
        if allotted:
            self.stays.append((patient_id, allotted["bed_allocation_id"], [room, bed]))
        else:
            free_beds[self.side].append([room, bed])

    @task(3)
    def care(self):
        if not self.stays:
            return
        patient_id = random.choice(self.stays)[0]
        self.call("POST", "/api/nursing/care-logs", "POST /api/nursing/care-logs",
                  json={"patient_id": patient_id, "activity": "Vitals checked"})
        self.call("GET", "/api/nursing/care-logs", "GET /api/nursing/care-logs?patient_id=", params={"patient_id": patient_id})
        self.call("GET", f"/api/patients/{patient_id}/active-admission", "GET /api/patients/{id}/active-admission")

    @task(2)
    def occupancy(self):
        self.call("GET", "/api/bed/occupancy", "GET /api/bed/occupancy")
        self.call("GET", "/api/beds", "GET /api/beds")

    @task(2)
    def release(self):
        if len(self.stays) > 2:
            _patient, allocation, bed = self.stays.pop(0)
            if self.call("POST", f"/api/bed/release/{allocation}", "POST /api/bed/release/{id}"):
                free_beds[self.side].append(bed)


class Pharmacist(Hospital):
    weight = 13

    @task(2)
    def stock(self):
        self.call("GET", "/api/pharmacy/stock", "GET /api/pharmacy/stock")

    @task(5)
    def dispense(self):
        items = [{"medicine_name": m, "quantity": random.randint(1, 5), "unit_price": 2.35}
                 for m in random.sample(self.h["medicines"], random.randint(1, 3))]
        self.call("POST", "/api/pharmacy/dispense", "POST /api/pharmacy/dispense", json={
            "patient_id": self.someone()["id"], "billing_type": "CASH_OPD", "payment_mode": "cash",
            "idempotency_key": uuid.uuid4().hex, "items": items})

    @task(1)
    def sales(self):
        self.call("GET", "/api/pharmacy/sales", "GET /api/pharmacy/sales (today)",
                  params={"from_date": DATA["today"], "to_date": DATA["today"]})


class Cashier(Hospital):
    weight = 14

    @task(5)
    def bill_and_pay(self):
        patient_id = self.someone()["id"]
        bill = self.call("POST", "/api/billing/invoices", "POST /api/billing/invoices", json={
            "module": "OP", "patient_id": patient_id, "total_amount": 100.50, "subtotal": 100.50})
        if not bill:
            return
        url = f"/api/billing/invoices/{bill['invoice_id']}/payments"
        for amount in (0.10, 100.40):
            self.call("POST", url, "POST /api/billing/invoices/{id}/payments", json={"amount": amount, "payment_mode": "cash"})
        self.call("GET", "/api/billing/invoices", "GET /api/billing/invoices?patient_id=", params={"patient_id": patient_id})

    @task(2)
    def patient_bills(self):
        self.call("GET", f"/api/billing/patient-bills/{self.someone()['id']}", "GET /api/billing/patient-bills/{id}")

    @task(1)
    def worklist(self):
        self.call("GET", "/api/billing/worklist", "GET /api/billing/worklist")

    @task(1)
    def overview(self):
        self.call("GET", "/api/billing/overview-stats", "GET /api/billing/overview-stats")


class IsolationProbe(Hospital):
    """Tries to reach the other hospital's records while everyone else is working."""
    weight = 5

    @task
    def read_other_patient(self):
        target = random.choice(self.other["sample"])["id"]
        self.call("GET", f"/api/patients/{target}", "PROBE other hospital's patient", expect=(403, 404))
        self.call("GET", "/api/prescriptions", "PROBE other hospital's prescriptions", expect=(200, 403, 404),
                  params={"patient_id": target})
        self.call("GET", "/api/billing/invoices", "PROBE other hospital's bills", expect=(200, 403, 404), params={"patient_id": target})

    @task
    def claim_other_hospital(self):
        # own session, other hospital's code in the header: the session must win
        self.call("GET", "/api/patients", "PROBE other hospital's header", headers={"X-Hospital-Code": self.other["code"]},
                  params={"q": self.someone()["name"]})

    @task
    def forged_token(self):
        forged = f"session=h{self.other['id']}." + self.cookie.split(".", 1)[-1]
        self.call("GET", "/api/patients", "PROBE session re-labelled for the other hospital", cookie=forged, expect=(401, 403, 404))
