"""End-to-end API tests: sign-in and permissions, registration, appointments, admission, billing,
payments, advances and refunds, cashier day close, pharmacy dispensing, returns and credit notes.

Every request goes through the real application, into a hospital created for the run. Money is
compared as exact Decimal values read back from the database.

Skipped unless TEST_DATABASE_URL is set to a database whose name contains "test".
"""
import hashlib
import hmac
import os
import sys
import threading
import unittest
import uuid
from datetime import date, timedelta
from decimal import Decimal
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
from test_session_timeout_pg import SKIP_REASON, call, PASSWORD  # noqa: E402

if not SKIP_REASON and not (os.environ.get("HOSPITAL_DB_PREFIX") or "").startswith("t"):
    SKIP_REASON = "set HOSPITAL_DB_PREFIX to a test-only prefix (e.g. ttest_)"

if not SKIP_REASON:
    from http.cookies import SimpleCookie

    from sqlalchemy import text

    import common
    import database
    import platform_service as ps
    import schema_setup
    import security
    import tenant_provision


def money(value):
    return Decimal(str(value)).quantize(Decimal("0.01"))


@unittest.skipIf(SKIP_REASON, SKIP_REASON or "")
class CoreWorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        schema_setup.ensure_schema()
        cls.tag = uuid.uuid4().hex[:8]
        cls.code = f"wf-{cls.tag}"
        # A hospital with its own database, created the way the platform console creates one.
        with database.db_session() as db:
            ps.create_admin(db, f"wfroot_{cls.tag}", PASSWORD + "-platform", is_root=True)
            db.commit()
        status, _, data, cookies = call("POST", "/api/platform/auth/login",
                                        body={"username": f"wfroot_{cls.tag}", "password": PASSWORD + "-platform"})
        assert status == 200, data
        cookie = SimpleCookie()
        cookie.load(cookies[0])
        platform = f"{ps.PLATFORM_COOKIE_NAME}={cookie[ps.PLATFORM_COOKIE_NAME].value}"
        status, _, data, _ = call("POST", "/api/platform/hospitals", headers={"Cookie": platform}, body={
            "hospital_code": cls.code, "name": "Workflow Test Hospital",
            "admin": {"username": f"boss_{cls.tag}", "password": PASSWORD}})
        assert status == 200, data
        cls.hid = data.get("hospital_id") or data["hospital"]["id"]
        with database.db_session(hospital_id=cls.hid) as db:
            res = security.signup_employee(db, {
                "username": f"front_{cls.tag}", "password": PASSWORD, "full_name": "front",
                "user_type": "normal", "module_access": ["dashboard", "patients"], "job_role": "Staff",
            }, hospital_id=cls.hid)
            assert res["success"], res
        cls.boss = cls.sign_in(f"boss_{cls.tag}")
        cls.front = cls.sign_in(f"front_{cls.tag}")

    @classmethod
    def tearDownClass(cls):
        with database.engine.connect() as conn:
            row = conn.execute(text("SELECT db_name, db_user FROM hospitals WHERE id = :i"), {"i": cls.hid}).first()
        if row and row.db_name:
            tenant_provision.drop_database(row.db_name, row.db_user)
        with database.engine.begin() as conn:
            conn.execute(text("DELETE FROM hospitals WHERE id = :i"), {"i": cls.hid})

    @classmethod
    def sign_in(cls, username):
        status, _, data, cookies = call("POST", "/api/auth/login", headers={"X-Hospital-Code": cls.code},
                                        body={"username": username, "password": PASSWORD})
        assert status == 200, data
        cookie = SimpleCookie()
        cookie.load(cookies[0])
        return cookie[security.SESSION_COOKIE_NAME].value

    # ------------------------------------------------------------ helpers --

    def api(self, method, path, body=None, token=None, headers=None, expect=200):
        status, _, data, _ = call(method, path, token=self.boss if token is None else token, headers=headers, body=body)
        if expect is not None:
            self.assertEqual(status, expect, f"{method} {path} {body} -> {status} {data}")
        return data if expect is not None else (status, data)

    def status_of(self, method, path, body=None, **kwargs):
        return self.api(method, path, body, expect=None, **kwargs)[0]

    def row(self, sql, **params):
        with database.db_session(hospital_id=self.hid) as db:
            found = db.execute(text(sql), params).mappings().first()
            return dict(found) if found else None

    def register(self, **extra):
        body = {"name": "Test" + uuid.uuid4().hex[:6], "last_name": "Patient", "phone": "9876543210",
                "gender": "Female", "age": 30, **extra}
        return self.api("POST", "/api/patients", body)["patient_id"]

    def bill(self, total, patient_id=None):
        patient_id = patient_id or self.register()
        made = self.api("POST", "/api/billing/invoices", {"module": "OP", "patient_id": patient_id, "total_amount": total, "subtotal": total})
        return made["invoice_id"], patient_id

    def pay(self, invoice_id, amount, **kwargs):
        return self.api("POST", f"/api/billing/invoices/{invoice_id}/payments", {"amount": amount, "payment_mode": "cash"}, **kwargs)

    def invoice(self, invoice_id):
        return self.row("SELECT total_amount, paid_amount, due_amount, payment_status, refunded_amount FROM invoices WHERE id = :i", i=invoice_id)

    def assert_bill(self, invoice_id, paid, due, status):
        bill = self.invoice(invoice_id)
        self.assertEqual((money(bill["paid_amount"]), money(bill["due_amount"]), bill["payment_status"]),
                         (money(paid), money(due), status))

    # ------------------------------------------------- sign-in and permissions --

    def test_requests_without_a_session_are_refused(self):
        for path in ("/api/patients", "/api/billing/invoices", "/api/pharmacy/sales", "/api/appointments"):
            self.assertEqual(call("GET", path)[0], 401, path)

    def test_wrong_password_is_refused(self):
        status = call("POST", "/api/auth/login", headers={"X-Hospital-Code": self.code},
                      body={"username": f"front_{self.tag}", "password": "not-the-password"})[0]
        self.assertEqual(status, 401)

    def test_front_desk_cannot_use_billing_or_pharmacy(self):
        invoice_id, patient_id = self.bill(100)
        for method, path, body in (
            ("POST", f"/api/billing/invoices/{invoice_id}/payments", {"amount": 10, "payment_mode": "cash"}),
            ("DELETE", f"/api/billing/invoices/{invoice_id}", None),
            ("POST", "/api/billing/advances", {"patient_id": patient_id, "amount": 10}),
            ("POST", "/api/pharmacy/dispense", {"items": [{"medicine_name": "X", "quantity": 1}]}),
        ):
            self.assertEqual(self.status_of(method, path, body, token=self.front), 403, path)
        self.assert_bill(invoice_id, 0, 100, "due")

    # ------------------------------------------------------------ registration --

    def test_registration_stores_the_patient(self):
        patient_id = self.register(name="Kavya", last_name="Nair")
        saved = self.row("SELECT name, last_name, phone FROM patients WHERE patient_id = :p", p=patient_id)
        self.assertEqual((saved["name"], saved["last_name"], saved["phone"]), ("Kavya", "Nair", "9876543210"))

    def test_registration_rejects_invalid_input(self):
        tomorrow = (date.today() + timedelta(days=1)).isoformat()
        for field, value in (("name", ""), ("phone", "12345"), ("dob", tomorrow), ("age", 200), ("age", "abc")):
            body = {"name": "Bad", "last_name": "Input", "phone": "9876543210", field: value}
            data = self.api("POST", "/api/patients", body, expect=400)
            self.assertIn(field, data.get("fields", {}), (field, value, data))

    def test_registering_the_same_person_twice_is_refused(self):
        body = {"name": "Dup" + self.tag, "last_name": "Person", "phone": "9000000011", "dob": "1990-05-04"}
        first = self.api("POST", "/api/patients", body)["patient_id"]
        data = self.api("POST", "/api/patients", body, expect=409)
        self.assertIn(first, data["error"])

    # ------------------------------------------------- appointments and admission --

    def appointment(self, patient_id, **extra):
        return {"patient_id": patient_id, "patient_name": "Ignored", "visit_type": "OP",
                "appointment_date": date.today().isoformat() + "T23:30", **extra}

    def test_appointment_needs_a_registered_patient_and_a_date_that_is_not_past(self):
        self.api("POST", "/api/appointments", self.appointment("NOPE-0000"), expect=400)
        yesterday = (date.today() - timedelta(days=1)).isoformat()
        self.api("POST", "/api/appointments", self.appointment(self.register(), appointment_date=yesterday), expect=400)

    def test_a_patient_cannot_hold_two_active_tokens(self):
        first_patient, second_patient = self.register(), self.register()
        doctor = "Dr. Workflow"
        self.api("POST", "/api/op/doctor-schedules", {"doctor_name": doctor, "department": "General Medicine", "consultation_fee": 500})
        first = self.api("POST", "/api/appointments", self.appointment(first_patient, doctor_name=doctor))
        # A double click returns the same token; a second booking with someone else is refused.
        again = self.api("POST", "/api/appointments", self.appointment(first_patient, doctor_name=doctor))
        self.assertEqual(again["appointment_id"], first["appointment_id"])
        other = "Dr. Second"
        self.api("POST", "/api/op/doctor-schedules", {"doctor_name": other, "department": "General Medicine", "consultation_fee": 300})
        self.api("POST", "/api/appointments", self.appointment(first_patient, doctor_name=other), expect=400)
        self.assertEqual(self.row("SELECT count(*) AS n FROM appointments WHERE patient_id = :p", p=first_patient)["n"], 1)
        second = self.api("POST", "/api/appointments", self.appointment(
            second_patient, doctor_name=doctor, appointment_date=date.today().isoformat() + "T23:45"))
        self.assertNotEqual(first["token_no"], second["token_no"])
        self.api("PUT", "/api/appointments/999999999", {"status": "completed"}, expect=404)

    def test_a_patient_cannot_be_admitted_twice(self):
        patient_id = self.register()
        first = self.api("POST", f"/api/patients/{patient_id}/admissions", {"notes": "Fever"})["admission_id"]
        self.api("POST", f"/api/patients/{patient_id}/admissions", {"notes": "Again"}, expect=409)
        self.assertEqual(self.row("SELECT count(*) AS n FROM admissions WHERE patient_id = :p", p=patient_id)["n"], 1)
        self.assertTrue(first)
        self.api("POST", "/api/patients/NOPE-0000/admissions", {"notes": "x"}, expect=404)

    # ------------------------------------------------------------ bill payments --

    def test_part_payments_add_up_exactly(self):
        invoice_id, _ = self.bill(1.10)
        self.pay(invoice_id, 0.70)
        self.assert_bill(invoice_id, "0.70", "0.40", "partial")
        self.pay(invoice_id, 0.30)
        self.pay(invoice_id, 0.10)
        self.assert_bill(invoice_id, "1.10", "0.00", "paid")

    def test_payment_that_is_not_positive_is_refused(self):
        invoice_id, _ = self.bill(500)
        self.pay(invoice_id, 200)
        for amount in (-200, 0, "abc"):
            self.assertIn(self.status_of("POST", f"/api/billing/invoices/{invoice_id}/payments",
                                         {"amount": amount, "payment_mode": "cash"}), (400, 422), amount)
        self.assert_bill(invoice_id, 200, 300, "partial")

    def test_payment_above_the_balance_is_refused(self):
        invoice_id, _ = self.bill(500)
        self.pay(invoice_id, "500.01", expect=400)
        self.assert_bill(invoice_id, 0, 500, "due")
        self.pay(invoice_id, 500)
        self.pay(invoice_id, 1, expect=400)
        self.assert_bill(invoice_id, 500, 0, "paid")

    def test_payment_on_a_missing_bill_is_404(self):
        self.pay(999999999, 10, expect=404)

    def test_bill_edit_recalculates_and_cannot_drop_below_what_was_paid(self):
        invoice_id, _ = self.bill(1000)
        self.pay(invoice_id, 600)
        url = f"/api/billing/invoices/{invoice_id}/edit"
        self.api("POST", url, {"subtotal": 500, "reason": "too low"}, expect=400)
        self.api("POST", url, {"subtotal": 100, "discount": 200, "reason": "bad discount"}, expect=400)
        data = self.api("POST", url, {"subtotal": 999.99, "discount": 0.99, "tax": 0, "reason": "correction"})
        self.assertEqual((money(data["total_amount"]), money(data["due_amount"])), (money(999), money(399)))

    def test_razorpay_records_what_was_paid_not_what_the_browser_says(self):
        invoice_id, _ = self.bill(10000)
        other, _ = self.bill(10000)

        def verify(bill, payment, **kwargs):
            signature = hmac.new(b"test-secret", f"order_1|{payment}".encode(), hashlib.sha256).hexdigest()
            return self.api("POST", "/api/billing/razorpay/verify", {
                "invoice_id": bill, "amount": 10000, "razorpay_order_id": "order_1",
                "razorpay_payment_id": payment, "razorpay_signature": signature}, **kwargs)

        order = {"amount": 100, "notes": {"invoice_id": str(invoice_id)}}  # one rupee was paid
        with mock.patch.object(common, "RAZORPAY_KEY_ID", "test-key"), mock.patch.object(common, "RAZORPAY_KEY_SECRET", "test-secret"), \
                mock.patch.object(common, "fetch_razorpay_order", return_value=order):
            verify(other, "pay_1", expect=400)
            verify(invoice_id, "pay_1")
            verify(invoice_id, "pay_1", expect=409)
        self.assert_bill(invoice_id, 1, 9999, "partial")
        self.assert_bill(other, 0, 10000, "due")

    # ---------------------------------------------- one receipt for many bills --

    def collect(self, patient_id, allocations, payments, **kwargs):
        return self.api("POST", "/api/billing/collect-multi",
                        {"patient_id": patient_id, "allocations": allocations, "payments": payments}, **kwargs)

    def test_split_payment_settles_two_bills_and_a_retry_does_not_charge_twice(self):
        first, patient_id = self.bill("100.10")
        second, _ = self.bill("200.20", patient_id)
        allocations = [{"invoice_id": first, "amount": "100.10"}, {"invoice_id": second, "amount": "200.20"}]
        payments = [{"payment_mode": "cash", "amount": "150.15"}, {"payment_mode": "upi", "amount": "150.15"}]
        key = {"X-Idempotency-Key": uuid.uuid4().hex}
        receipt = self.collect(patient_id, allocations, payments, headers=key)
        again = self.collect(patient_id, allocations, payments, headers=key)
        self.assertEqual(again["receipt_no"], receipt["receipt_no"])
        self.assert_bill(first, "100.10", 0, "paid")
        self.assert_bill(second, "200.20", 0, "paid")
        self.assertEqual(self.row("SELECT count(*) AS n FROM financial_receipts WHERE patient_id = :p", p=patient_id)["n"], 1)
        # The same key with different content is a mistake, not a retry.
        self.collect(patient_id, allocations[:1], [{"payment_mode": "cash", "amount": "100.10"}], headers=key, expect=409)

    def test_collection_refuses_mismatches_duplicates_and_other_patients_bills(self):
        invoice_id, patient_id = self.bill(100)
        other = self.register()
        cash = lambda amount: [{"payment_mode": "cash", "amount": amount}]
        line = lambda amount: {"invoice_id": invoice_id, "amount": amount}
        self.collect(patient_id, [line(100)], cash(90), expect=400)
        self.collect(patient_id, [line(50), line(50)], cash(100), expect=400)
        self.collect(patient_id, [line(101)], cash(101), expect=409)
        self.collect(other, [line(100)], cash(100), expect=400)
        self.collect(patient_id, [line(-5)], cash(-5), expect=400)
        self.assert_bill(invoice_id, 0, 100, "due")

    def test_an_unknown_payment_method_is_not_treated_as_cash(self):
        invoice_id, patient_id = self.bill(100)
        for mode in ("bitcoin", "advance_allocation"):
            self.collect(patient_id, [{"invoice_id": invoice_id, "amount": 100}], [{"payment_mode": mode, "amount": 100}], expect=400)
        self.assert_bill(invoice_id, 0, 100, "due")

    def test_bank_transfer_as_the_screens_send_it_is_not_counted_as_cash(self):
        invoice_id, patient_id = self.bill(100)
        before = self.api("GET", "/api/billing/cashier-session/current")
        self.collect(patient_id, [{"invoice_id": invoice_id, "amount": 100}], [{"payment_mode": "bank transfer", "amount": 100}])
        self.api("POST", "/api/billing/advances", {"patient_id": patient_id, "amount": 50, "payment_mode": "bank transfer"})
        after = self.api("GET", "/api/billing/cashier-session/current")
        self.assertEqual(money(after["expected_cash"]), money(before["expected_cash"]))
        line = self.row("SELECT payment_mode FROM invoice_payments WHERE invoice_id = :i", i=invoice_id)
        self.assertEqual(line["payment_mode"], "bank_transfer")

    # ------------------------------------------------------ advances and refunds --

    def test_refund_goes_through_request_approval_and_payment_once(self):
        patient_id = self.register()
        advance = self.api("POST", "/api/billing/advances", {"patient_id": patient_id, "amount": "1000.50", "payment_mode": "cash"})
        ask = lambda amount, **kw: self.api("POST", "/api/billing/refunds/request",
                                            {"advance_id": advance["advance_id"], "amount": amount, "reason": "unused"}, **kw)
        ask("1000.51", expect=409)
        ask(0, expect=400)
        first = ask("600.25")
        ask("400.26", expect=409)  # the first request holds its amount
        base = f"/api/billing/refunds/{first['refund_id']}"
        self.api("POST", base + "/pay", {"payment_ref": "early"}, expect=409)  # not approved yet
        self.api("POST", base + "/approve", {})
        self.api("POST", base + "/approve", {}, expect=409)
        self.api("POST", base + "/pay", {"payment_ref": "r1"})
        self.api("POST", base + "/pay", {"payment_ref": "r2"}, expect=409)
        second = ask("400.25")
        self.api("POST", f"/api/billing/refunds/{second['refund_id']}/reject", {"reason": "keep on account"})
        held = self.row("SELECT refunded_amount, reserved_refund_amount FROM patient_advances WHERE id = :i", i=advance["advance_id"])
        self.assertEqual((money(held["refunded_amount"]), money(held["reserved_refund_amount"])), (money("600.25"), money(0)))

    def test_advance_needs_a_real_patient_and_a_positive_amount(self):
        self.api("POST", "/api/billing/advances", {"patient_id": "NOPE-0000", "amount": 10}, expect=404)
        self.api("POST", "/api/billing/advances", {"patient_id": self.register(), "amount": -10}, expect=400)

    def test_cashier_drawer_expected_cash_and_closing_once(self):
        before = self.api("GET", "/api/billing/cashier-session/current")
        invoice_id, patient_id = self.bill("250.75")
        self.collect(patient_id, [{"invoice_id": invoice_id, "amount": "250.75"}], [{"payment_mode": "cash", "amount": "250.75"}])
        after = self.api("GET", "/api/billing/cashier-session/current")
        self.assertEqual(money(after["expected_cash"]) - money(before["expected_cash"]), money("250.75"))
        body = {"session_id": after["id"], "counted_cash": float(money(after["expected_cash"]) - money("0.25"))}
        closed = self.api("POST", "/api/billing/cashier-session/close", body)
        self.assertEqual(money(closed["variance"]), money("-0.25"))
        self.api("POST", "/api/billing/cashier-session/close", body, expect=409)

    # ----------------------------------------------- the same thing at once --

    def together(self, calls):
        gate, statuses = threading.Barrier(len(calls)), [None] * len(calls)

        def run(i, c):
            gate.wait()
            statuses[i] = c()

        workers = [threading.Thread(target=run, args=(i, c)) for i, c in enumerate(calls)]
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join()
        return statuses

    def test_one_bed_cannot_go_to_two_patients_at_once(self):
        patients = [self.register() for _ in range(8)]
        bed = "B-" + uuid.uuid4().hex[:6]
        codes = self.together([lambda p=p: self.status_of("POST", "/api/bed/allot", {
            "patient_id": p, "ward": "General", "room_no": "R1", "bed_no": bed, "total_days": 1}) for p in patients])
        self.assertEqual(sorted(codes), [200] + [409] * 7)
        self.assertEqual(self.row("SELECT COUNT(*) AS n FROM bed_allocations WHERE bed_no = :b AND status = 'active'", b=bed)["n"], 1)

    def test_registrations_at_once_all_succeed_with_their_own_uhid(self):
        results = []

        def one():
            results.append(self.register())

        self.together([one] * 8)
        self.assertEqual(len(set(results)), 8, results)

    def test_uhid_numbers_continue_past_9999_and_lookups_stay_exact(self):
        with database.db_session(hospital_id=self.hid) as db:  # every four-digit number is taken
            db.execute(text(
                "INSERT INTO patients (hospital_id, patient_id, name, last_name) "
                "SELECT :h, 'PAT-20200101-' || lpad(n::text, 4, '0'), 'Old' || n, 'Patient' FROM generate_series(1, 9999) n "
                "WHERE NOT EXISTS (SELECT 1 FROM patients p WHERE ltrim(substring(p.patient_id from '[0-9]+$'), '0') = n::text)"),
                {"h": self.hid})
            db.commit()
        try:
            first, second = self.register(), self.register()
            self.assertTrue(first.endswith("-10000"), first)
            self.assertTrue(second.endswith("-10001"), second)
            one = self.row("SELECT patient_id FROM patients WHERE patient_id ~ '-0001$'")["patient_id"]
            found = self.api("GET", "/api/patients/0001")
            self.assertEqual((found.get("patient") or found)["patient_id"], one)  # not the newer 10001
            found = self.api("GET", "/api/patients/10001")
            self.assertEqual((found.get("patient") or found)["patient_id"], second)
        finally:
            with database.db_session(hospital_id=self.hid) as db:
                db.execute(text("DELETE FROM patients WHERE patient_id LIKE 'PAT-20200101-%'"))
                db.commit()

    # ----------------------------------------------- pharmacy and credit notes --

    def stock(self, quantity, price):
        name = "Med-" + uuid.uuid4().hex[:8]
        self.api("POST", "/api/pharmacy/stock", {"medicine_name": name, "batch_no": "B1", "stock_source": "CASH",
                                                  "qty_available": quantity, "unit_price": price,
                                                  "expiry_date": (date.today() + timedelta(days=365)).isoformat()})
        return name

    def on_hand(self, name):
        return self.row("SELECT COALESCE(SUM(qty_available), 0) AS n, COALESCE(SUM(qty_quarantine), 0) AS q "
                        "FROM pharmacy_inventory WHERE medicine_name = :m", m=name)

    def dispense(self, patient_id, name, quantity, price, **kwargs):
        return self.api("POST", "/api/pharmacy/dispense", {
            "patient_id": patient_id, "billing_type": "CASH_OPD", "payment_mode": "cash",
            "items": [{"medicine_name": name, "quantity": quantity, "unit_price": price}], **kwargs.pop("extra", {})}, **kwargs)

    def test_batch_gst_is_what_was_entered_never_an_assumed_rate(self):
        name = self.stock(20, 12)
        rate = lambda: next(b["gst_rate"] for b in self.api("GET", "/api/pharmacy/stock")["batches"]
                            if b["medicine_name"] == name)
        self.assertEqual(rate(), 0)  # nothing entered anywhere
        with database.db_session(hospital_id=self.hid) as db:
            db.execute(text("INSERT INTO medicines (name, gst_rate) VALUES (:m, 5)"), {"m": name})
            db.commit()
        self.assertEqual(rate(), 5)  # no goods receipt: the medicine master's rate
        with database.db_session(hospital_id=self.hid) as db:
            db.execute(text("INSERT INTO goods_receipt_items (grn_id, medicine_name, batch_no, gst_rate) "
                            "VALUES (0, :m, 'B1', 0)"), {"m": name})
            db.commit()
        self.assertEqual(rate(), 0)  # received with GST left blank

    def test_dispensing_reduces_stock_once_and_bills_the_exact_amount(self):
        name, patient_id = self.stock(10, 2.35), self.register()
        key = {"idempotency_key": uuid.uuid4().hex}
        first = self.dispense(patient_id, name, 3, 2.35, extra=key)
        again = self.dispense(patient_id, name, 3, 2.35, extra=key)
        self.assertEqual(again["sale_ids"], first["sale_ids"])
        self.assertEqual(money(first["total_amount"]), money("7.05"))
        self.assertEqual(self.on_hand(name)["n"], 7)

    def test_dispensing_without_stock_is_refused(self):
        name = self.stock(0, 5)
        self.dispense(self.register(), name, 1, 5, expect=400)
        self.assertEqual(self.on_hand(name)["n"], 0)

    def test_return_issues_a_credit_note_and_cannot_exceed_what_was_sold(self):
        name, patient_id = self.stock(10, 4.20), self.register()
        sale_id = self.dispense(patient_id, name, 5, 4.20)["sale_ids"][0]
        body = lambda quantity: {"original_sale_id": sale_id, "quantity": quantity, "reason": "not needed"}
        self.api("POST", "/api/pharmacy/returns", body(6), expect=400)
        self.api("POST", "/api/pharmacy/returns", body(-1), expect=400)
        made = self.api("POST", "/api/pharmacy/returns", body(2))
        self.assertEqual(money(made["refund_amount"]), money("8.40"))
        self.api("POST", "/api/pharmacy/returns", body(4), expect=400)
        note = self.api("GET", f"/api/pharmacy/returns/{made['return_id']}/credit-note")["credit_note"]
        self.assertTrue(note["credit_note_no"].startswith("CN-"))
        # Returned stock waits in quarantine; it is not saleable again by itself.
        held = self.on_hand(name)
        self.assertEqual((held["n"], held["q"]), (5, 2))
        self.api("GET", "/api/pharmacy/returns/999999999/credit-note", expect=404)


if __name__ == "__main__":
    unittest.main()
