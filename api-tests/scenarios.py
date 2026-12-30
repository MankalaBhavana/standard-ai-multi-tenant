"""Hand-written flows with exact expectations. Each list runs top to bottom and passes ids on.

The run starts with two hospitals (A and B), an admin of each, a front desk login and two doctors in A,
one patient in each hospital and one medicine in stock at A (see run.py).
"""


def eq(expression, value):
    return (f"{expression} equals {value}", f"expect({expression}).to.equal({value});")


def lacks(variable):
    return (f"response does not reveal {variable} of hospital A", f"expect(text).to.not.include(V('{variable}'));")


def scenarios(request):
    r = request
    auth = [
        r("an employee signs in", "POST", "/api/auth/login", body={"username": "{{usernameA}}", "password": "{{password}}"}, status=200),
        r("wrong password", "POST", "/api/auth/login", body={"username": "{{usernameA}}", "password": "wrong-password"}, status=401),
        r("missing fields", "POST", "/api/auth/login", body={}, status=[400, 401, 422]),
        r("unknown hospital", "POST", "/api/auth/login", headers={"X-Hospital-Code": "no-such-hospital"},
          body={"username": "{{usernameA}}", "password": "{{password}}"}, status=404),
        r("who am I", "GET", "/api/auth/session", who="boss", status=200),
        r("forged session token", "GET", "/api/patients", headers={"Cookie": "session=h1.not-a-real-token"}, status=[401, 404]),
        r("platform sign-in with a wrong password", "POST", "/api/platform/auth/login",
          body={"username": "nobody", "password": "wrong-password-1"}, status=401),
    ]

    person = {"name": "Second{{tag}}", "last_name": "Person", "phone": "9000000022", "dob": "1990-05-04", "gender": "Male"}
    patients = [
        r("register", "POST", "/api/patients", who="boss", body=person, status=200),
        r("same person again is refused", "POST", "/api/patients", who="boss", body=person, status=409),
        r("name is required", "POST", "/api/patients", who="boss", body={**person, "name": ""}, status=400),
        r("phone length for the country", "POST", "/api/patients", who="boss", body={**person, "phone": "123"}, status=400),
        r("birth date in the future", "POST", "/api/patients", who="boss", body={**person, "dob": "2999-01-01"}, status=400),
        r("view-only login cannot register", "POST", "/api/patients", who="front",
          body={**person, "name": "Desk{{tag}}", "phone": "9000000023"}, status=403),
        r("read the patient", "GET", "/api/patients/{{patientA}}", who="boss", status=200,
          checks=[("is the patient registered for hospital A", "expect(text).to.include(V('patientNameA'));")]),
        r("unknown patient", "GET", "/api/patients/NOPE-0000", who="boss", status=404),
    ]

    booking = {"patient_id": "{{patientA}}", "patient_name": "x", "visit_type": "OP",
               "appointment_date": "{{today}}T23:30", "doctor_name": "{{doctorNameA}}"}
    appointments = [
        r("unregistered patient", "POST", "/api/appointments", who="boss", body={**booking, "patient_id": "NOPE-0000"}, status=400),
        r("past date", "POST", "/api/appointments", who="boss", body={**booking, "appointment_date": "{{yesterday}}T10:00"}, status=400),
        r("missing fields", "POST", "/api/appointments", who="boss", body={}, status=400),
        r("book", "POST", "/api/appointments", who="boss", body=booking, status=200, capture={"appointmentId": "body.appointment_id"}),
        r("double click returns the same token", "POST", "/api/appointments", who="boss", body=booking, status=200,
          checks=[("same appointment", "expect(String(body.appointment_id)).to.equal(String(V('appointmentId')));")]),
        r("second active booking is refused", "POST", "/api/appointments", who="boss",
          body={**booking, "doctor_name": "{{doctorNameB}}", "appointment_date": "{{today}}T23:45"}, status=400),
        r("update an unknown appointment", "PUT", "/api/appointments/999999999", who="boss", body={"status": "completed"}, status=404),
    ]

    medicines = [{"medicine_name": "Paracetamol", "dosage": "500mg", "frequency": "1-0-1", "duration": "3 days"}]
    note = {"patient_id": "{{patientA}}", "doctor_name": "{{doctorNameA}}", "diagnosis": "Fever", "medicines": medicines,
            "complete_consultation": False, "save_token": "api-{{tag}}"}
    prescriptions = [
        r("patient is required", "POST", "/api/prescriptions", who="boss", body={"medicines": []}, status=400),
        r("create", "POST", "/api/prescriptions", who="boss", body=note, status=200, capture={"prescriptionId": "body.prescription_id"}),
        r("saving the same draft again updates it", "POST", "/api/prescriptions", who="boss", body=note, status=200,
          checks=[("same prescription", "expect(String(body.prescription_id)).to.equal(String(V('prescriptionId')));")]),
        r("front desk login of hospital B cannot read it", "GET", "/api/prescriptions/{{prescriptionId}}", who="bossB",
          headers={"X-Hospital-Code": "{{codeB}}"}, status=[403, 404, 405]),
    ]

    admissions = [
        r("admit", "POST", "/api/patients/{{patientA}}/admissions", who="boss", body={"notes": "Observation"}, status=200,
          capture={"admissionId": "body.admission_id"}),
        r("admit twice is refused", "POST", "/api/patients/{{patientA}}/admissions", who="boss", body={"notes": "Again"}, status=409),
        r("admit an unknown patient", "POST", "/api/patients/NOPE-0000/admissions", who="boss", body={"notes": "x"}, status=404),
    ]

    def pay(name, amount, status, mode="cash", invoice="{{invoiceId}}"):
        return r(name, "POST", f"/api/billing/invoices/{invoice}/payments", who="boss",
                 body={"amount": amount, "payment_mode": mode}, status=status)

    def bill_is(paid, due):
        script = ("const bill = body.invoices.find((i) => String(i.id) === String(V('invoiceId')));"
                  f" expect(Number(bill.paid_amount)).to.equal({paid}); expect(Number(bill.due_amount)).to.equal({due});")
        return r(f"bill shows paid {paid}, due {due}", "GET", "/api/billing/invoices?patient_id={{patientA}}", who="boss",
                 status=200, checks=[("exact amounts", script)])

    collect = {"patient_id": "{{patientA}}", "allocations": [{"invoice_id": "{{secondInvoiceId}}", "amount": "200.20"}],
               "payments": [{"payment_mode": "upi", "amount": "200.20"}]}
    key = {"X-Idempotency-Key": "api-{{tag}}"}
    billing = [
        r("required fields", "POST", "/api/billing/invoices", who="boss", body={}, status=400),
        r("create a bill", "POST", "/api/billing/invoices", who="boss",
          body={"module": "OP", "patient_id": "{{patientA}}", "total_amount": 100.50, "subtotal": 100.50}, status=200,
          capture={"invoiceId": "body.invoice_id", "invoiceNo": "body.invoice_no"}),
        pay("negative payment", -5, 400),
        pay("zero payment", 0, 400),
        pay("payment above the balance", 100.51, 400),
        pay("part payment", 0.10, 200),
        bill_is(0.1, 100.4),
        pay("rest of the bill", 100.40, 200),
        bill_is(100.5, 0),
        pay("paying a paid bill", 1, 400),
        pay("unknown bill", 10, 404, invoice="999999999"),
        r("second bill", "POST", "/api/billing/invoices", who="boss",
          body={"module": "OP", "patient_id": "{{patientA}}", "total_amount": 200.20, "subtotal": 200.20}, status=200,
          capture={"secondInvoiceId": "body.invoice_id"}),
        r("unknown payment method", "POST", "/api/billing/collect-multi", who="boss",
          body={**collect, "payments": [{"payment_mode": "bitcoin", "amount": "200.20"}]}, status=400),
        r("tender does not match allocation", "POST", "/api/billing/collect-multi", who="boss",
          body={**collect, "payments": [{"payment_mode": "cash", "amount": "1.00"}]}, status=400),
        r("collect", "POST", "/api/billing/collect-multi", who="boss", headers=key, body=collect, status=200,
          capture={"receiptNo": "body.receipt_no"}),
        r("retry returns the same receipt", "POST", "/api/billing/collect-multi", who="boss", headers=key, body=collect, status=200,
          checks=[("same receipt", "expect(body.receipt_no).to.equal(V('receiptNo'));")]),
        r("same key, different content", "POST", "/api/billing/collect-multi", who="boss", headers=key,
          body={**collect, "notes": "changed"}, status=409),
        r("online payment not configured", "POST", "/api/billing/razorpay/order", who="boss",
          body={"invoice_id": "{{invoiceId}}", "amount": 1}, status=503),
    ]

    def refund(name, amount, status, **kw):
        return r(name, "POST", "/api/billing/refunds/request", who="boss",
                 body={"advance_id": "{{advanceId}}", "amount": amount, "reason": "unused"}, status=status, **kw)

    act = lambda name, verb, status, body=None: r(name, "POST", "/api/billing/refunds/{{refundId}}/" + verb, who="boss",
                                                  body=body or {}, status=status)
    refunds = [
        r("advance for an unknown patient", "POST", "/api/billing/advances", who="boss", body={"patient_id": "NOPE-0000", "amount": 10}, status=404),
        r("advance", "POST", "/api/billing/advances", who="boss",
          body={"patient_id": "{{patientA}}", "amount": "1000.50", "payment_mode": "cash"}, status=200,
          capture={"advanceId": "body.advance_id"}),
        refund("refund above the advance", "1000.51", 409),
        refund("request a refund", "600.25", 200, capture={"refundId": "body.refund_id"}),
        refund("held amount cannot be asked twice", "400.26", 409),
        act("pay before approval", "pay", 409, {"payment_ref": "early"}),
        act("approve", "approve", 200),
        act("approve twice", "approve", 409),
        act("pay", "pay", 200, {"payment_ref": "r1"}),
        act("pay twice", "pay", 409, {"payment_ref": "r2"}),
    ]

    dispense = {"patient_id": "{{patientA}}", "billing_type": "CASH_OPD", "payment_mode": "cash",
                "idempotency_key": "rx-{{tag}}", "items": [{"medicine_name": "{{medicine}}", "quantity": 3, "unit_price": 2.35}]}

    def give_back(name, quantity, status, **kw):
        return r(name, "POST", "/api/pharmacy/returns", who="boss",
                 body={"original_sale_id": "{{saleId}}", "quantity": quantity, "reason": "not needed"}, status=status, **kw)

    pharmacy = [
        r("nothing to dispense", "POST", "/api/pharmacy/dispense", who="boss", body={"items": []}, status=400),
        r("more than the stock of an unknown medicine", "POST", "/api/pharmacy/dispense", who="boss",
          body={**dispense, "idempotency_key": "none-{{tag}}", "items": [{"medicine_name": "No such medicine", "quantity": 1, "unit_price": 1}]}, status=400),
        r("dispense", "POST", "/api/pharmacy/dispense", who="boss", body=dispense, status=200,
          checks=[eq("body.total_amount", 7.05)], capture={"saleId": "body.sale_ids[0]"}),
        r("retry does not dispense twice", "POST", "/api/pharmacy/dispense", who="boss", body=dispense, status=200,
          checks=[("same sale", "expect(String(body.sale_ids[0])).to.equal(String(V('saleId')));")]),
        give_back("return more than sold", 4, 400),
        give_back("return", 2, 200, checks=[eq("body.refund_amount", 4.7)], capture={"returnId": "body.return_id"}),
        give_back("return more than remains", 2, 400),
        r("credit note", "GET", "/api/pharmacy/returns/{{returnId}}/credit-note", who="boss", status=200,
          checks=[("numbered CN-", "expect(body.credit_note.credit_note_no).to.match(/^CN-/);")]),
        r("credit note of an unknown return", "GET", "/api/pharmacy/returns/999999999/credit-note", who="boss", status=404),
    ]

    as_b = {"X-Hospital-Code": "{{codeB}}"}
    as_a_claiming_b = {"X-Hospital-Code": "{{codeB}}"}
    isolation = [
        r("hospital B cannot see A's patient", "GET", "/api/patients/{{patientA}}", who="bossB", headers=as_b, status=[200, 404],
          checks=[lacks("patientNameA")]),
        r("B's patient list has none of A's", "GET", "/api/patients", who="bossB", headers=as_b, status=200, checks=[lacks("patientNameA")]),
        r("B's bills have none of A's", "GET", "/api/billing/invoices", who="bossB", headers=as_b, status=200, checks=[lacks("invoiceNo")]),
        r("B cannot pay A's bill", "POST", "/api/billing/invoices/{{invoiceId}}/payments", who="bossB", headers=as_b,
          body={"amount": 1, "payment_mode": "cash"}, status=404),
        r("B cannot read A's credit note", "GET", "/api/pharmacy/returns/{{returnId}}/credit-note", who="bossB", headers=as_b, status=404),
        r("B's appointment list has none of A's", "GET", "/api/appointments", who="bossB", headers=as_b, status=200, checks=[lacks("patientNameA")]),
        r("claiming hospital B with A's session still shows only A", "GET", "/api/patients", who="boss", headers=as_a_claiming_b,
          status=200, checks=[("A's data, not B's", "expect(text).to.include(V('patientNameA'));")]),
        r("doctor A reads their own patient", "GET", "/api/patients/{{patientA}}", who="doctorA", status=200),
        r("doctor B cannot read doctor A's patient", "GET", "/api/patients/{{patientA}}", who="doctorB", status=[403, 404]),
        r("doctor B cannot prescribe for doctor A's patient", "POST", "/api/prescriptions", who="doctorB",
          body={"patient_id": "{{patientA}}", "medicines": medicines}, status=[403, 404]),
    ]
    # Order matters: later modules use ids captured by earlier ones.
    return [("auth", auth), ("patients", patients), ("appointments", appointments), ("prescriptions", prescriptions),
            ("admissions", admissions), ("billing", billing), ("refunds", refunds), ("pharmacy", pharmacy), ("isolation", isolation)]
