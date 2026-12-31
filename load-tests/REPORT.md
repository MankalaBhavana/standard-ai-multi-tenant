# HospAI load test report

Run 2026-12-31 11:29, profile `standard`. One uvicorn worker, PostgreSQL with max_connections 100, on one Windows machine (12 logical cores, 8.1 GB, Python 3.11.0). The load generator runs on the same machine.

Synthetic data per hospital: A: 6,000 patients, 36,320 appointments, 18,000 invoices, 3,000 prescriptions; B: 2,500 patients, 15,320 appointments, 7,500 invoices, 1,250 prescriptions.

## Load stages

| Stage | Users | Length | Requests | Req/s | Failed | p50 ms | p95 ms | p99 ms | Max ms | API CPU % | Postgres CPU % | Locust CPU % | API MB (peak) | DB conns (peak) | Lock waits (peak) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ramp-012 | 12 | 90s | 761 | 8.3 | 0.13% | 160 | 1900 | 3500 | 7568 | 83.7 | 32.9 | 12.5 | 255 | 16 | 0 |
| ramp-025 | 25 | 90s | 1349 | 14.9 | 0.00% | 180 | 2800 | 4200 | 6193 | 100.2 | 50.1 | 11.6 | 270 | 25 | 0 |
| ramp-050 | 50 | 120s | 2955 | 24.2 | 0.10% | 590 | 3300 | 4600 | 17052 | 137.2 | 64.9 | 9.6 | 294 | 44 | 1 |
| ramp-100 | 100 | 120s | 1955 | 15.6 | 0.36% | 4800 | 8900 | 11000 | 30001 | 140.1 | 50.5 | 10.6 | 338 | 48 | 1 |
| ramp-150 | 150 | 120s | 2880 | 22.5 | 0.17% | 4700 | 10000 | 13000 | 30003 | 160.8 | 75.5 | 10.6 | 338 | 48 | 1 |
| ramp-200 | 200 | 120s | 3252 | 24.1 | 0.09% | 7000 | 11000 | 13000 | 19340 | 167.0 | 85.7 | 9.6 | 325 | 48 | 1 |
| sustained | 25 | 600s | 12717 | 21.1 | 0.01% | 63 | 1000 | 2000 | 5123 | 87.2 | 63.9 | 7.1 | 312 | 33 | 0 |

CPU is per core: 100% means one core fully used. Per-stage HTML reports with charts are in `output/`.

## Response times by API (200 users, slowest first)

| API | Requests | Failed | p50 ms | p95 ms | p99 ms | p50 ms with 12 user | Avg KB |
|---|---|---|---|---|---|---|---|
| GET /api/patients (whole list) | 35 | 0 | 10000 | 14000 | 14000 | 2300 | 5,629 |
| GET /api/patients?q= (search by name) | 58 | 0 | 9600 | 14000 | 19000 | 500 | 14 |
| GET /api/patients?q= (search by phone) | 82 | 0 | 9300 | 13000 | 17000 | 970 | 1 |
| POST /api/bed/allot (admit) | 74 | 0 | 8500 | 13000 | 14514 | 380 | 0 |
| PROBE other hospital's header | 29 | 0 | 9900 | 13000 | 15000 | 1300 | 13 |
| GET /api/patients/{id}/active-admission | 39 | 0 | 8000 | 12978 | 12978 | 71 | 0 |
| GET /api/bed/occupancy | 47 | 0 | 8600 | 12000 | 14951 | 180 | 31 |
| GET /api/billing/patient-bills/{id} | 40 | 0 | 7000 | 12000 | 12000 | 390 | 2 |
| GET /api/patients?q= (search by UHID) | 65 | 0 | 9200 | 12000 | 15698 | 600 | 1 |
| GET /api/beds | 47 | 0 | 7200 | 11000 | 11000 | 210 | 113 |
| GET /api/billing/invoices?patient_id= | 100 | 0 | 7400 | 11000 | 12945 | 72 | 4 |
| GET /api/nursing/care-logs?patient_id= | 39 | 0 | 7600 | 11000 | 11757 | 63 | 1 |
| GET /api/patients/{id} | 133 | 0 | 8000 | 11000 | 13000 | 220 | 1 |
| GET /api/pharmacy/sales (today) | 53 | 0 | 8100 | 11000 | 12000 | 120 | 377 |
| POST /api/appointments (book) | 100 | 0 | 8200 | 11000 | 13000 | 190 | 0 |
| POST /api/nursing/care-logs | 39 | 0 | 7500 | 11000 | 12717 | 150 | 0 |
| POST /api/patients (register) | 174 | 0 | 8200 | 11000 | 12000 | 390 | 0 |
| POST /api/pharmacy/dispense | 188 | 0 | 7500 | 11000 | 14000 | 370 | 1 |
| POST /api/prescriptions | 133 | 0 | 7400 | 11000 | 12000 | 130 | 0 |
| PROBE other hospital's bills | 29 | 0 | 8200 | 11000 | 11680 | 46 | 0 |
| PROBE other hospital's patient | 29 | 0 | 7800 | 11000 | 11000 | 140 | 0 |
| GET /api/appointments?date= | 112 | 0 | 6600 | 10000 | 11000 | 300 | 297 |
| GET /api/patients/{id}/journey | 75 | 0 | 7600 | 10000 | 11000 | 190 | 3 |
| GET /api/pharmacy/stock | 95 | 0 | 7200 | 10000 | 11000 | 340 | 720 |
| GET /api/prescriptions?patient_id= | 133 | 0 | 7000 | 10000 | 11000 | 140 | 1 |
| POST /api/bed/release/{id} | 4 | 0 | 9600 | 10000 | 10000 | 1300 | 0 |
| POST /api/billing/invoices/{id}/payments | 200 | 0 | 7100 | 10000 | 12000 | 100 | 0 |
| PROBE other hospital's prescriptions | 29 | 0 | 7200 | 10000 | 15000 | 87 | 0 |
| GET /api/appointments (doctor queue) | 240 | 0 | 6700 | 9900 | 12000 | 380 | 37 |
| GET /api/prescriptions/medicine-search | 133 | 0 | 6900 | 9900 | 11000 | 140 | 2 |
| POST /api/billing/invoices | 100 | 0 | 7200 | 9900 | 12000 | 97 | 0 |
| GET /api/billing/worklist | 15 | 0 | 5800 | 9473 | 9473 | 360 | 34 |
| GET /api/billing/overview-stats | 20 | 0 | 6300 | 8887 | 8887 | 380 | 0 |
| POST /api/auth/login | 133 | 3 | 3700 | 6200 | 7000 | 1900 | 1 |
| PROBE session re-labelled for the other hospital | 37 | 0 | 3900 | 5800 | 6100 | 120 | 0 |
| GET /api/auth/session | 130 | 0 | 3400 | 5500 | 6700 | 160 | 1 |
| POST /api/auth/logout | 130 | 0 | 2500 | 4600 | 5300 | 31 | 0 |
| GET /api/prescriptions/{id} | 133 | 0 | 45 | 310 | 940 | 13 | 0 |

## Where each request spends its time (whole run)

Measured inside the server. `Outside database` is Python work plus waiting for a thread, a connection or the CPU.

| Route | Requests | Avg ms | Avg database ms | Outside database ms | Queries per request | Total time s | 5xx |
|---|---|---|---|---|---|---|---|
| GET /api/patients | 1967 | 3497 | 357 | 3140 | 16.7 | 6878 | 0 |
| GET /api/appointments | 3136 | 1814 | 109 | 1705 | 8.8 | 5689 | 0 |
| POST /api/pharmacy/dispense | 1213 | 3048 | 346 | 2702 | 47.1 | 3697 | 0 |
| POST /api/billing/invoices/{invoice_id}/payments | 2002 | 1697 | 102 | 1596 | 18.9 | 3398 | 0 |
| POST /api/patients | 1176 | 2795 | 170 | 2626 | 20.0 | 3287 | 0 |
| GET /api/patients/{patient_id} | 1578 | 1952 | 109 | 1843 | 13.2 | 3081 | 0 |
| GET /api/prescriptions | 1578 | 1692 | 80 | 1613 | 9.7 | 2671 | 0 |
| POST /api/prescriptions | 1373 | 1679 | 100 | 1579 | 18.0 | 2305 | 0 |
| GET /api/billing/invoices | 1197 | 1763 | 44 | 1719 | 8.0 | 2110 | 0 |
| GET /api/prescriptions/medicine-search | 1373 | 1475 | 78 | 1397 | 9.0 | 2026 | 0 |
| POST /api/appointments | 695 | 2912 | 293 | 2619 | 37.0 | 2024 | 0 |
| POST /api/billing/invoices | 992 | 1694 | 89 | 1605 | 16.0 | 1680 | 0 |
| GET /api/pharmacy/stock | 518 | 2860 | 99 | 2760 | 8.0 | 1481 | 0 |
| POST /api/auth/login | 616 | 2304 | 118 | 2186 | 10.2 | 1419 | 0 |
| POST /api/bed/allot | 498 | 2831 | 189 | 2642 | 29.5 | 1410 | 0 |
| GET /api/patients/{patient_id}/journey | 437 | 2761 | 271 | 2490 | 36.1 | 1207 | 0 |
| GET /api/auth/session | 582 | 1756 | 48 | 1708 | 6.0 | 1022 | 0 |
| GET /api/pharmacy/sales | 268 | 3319 | 83 | 3236 | 8.0 | 889 | 0 |
| GET /api/bed/occupancy | 324 | 2582 | 63 | 2519 | 8.0 | 836 | 0 |
| POST /api/nursing/care-logs | 419 | 1996 | 100 | 1896 | 17.0 | 836 | 0 |

## SQL statements using the most database time (whole run)

| Share | Calls | Avg ms | Max ms | Most rows | Statement |
|---|---|---|---|---|---|
| 19.8% | 104467 | 6.5 | 423 | 1 | `SELECT set_config(?, %s, true), set_config(?, %s, true)` |
| 14.2% | 1747 | 279.7 | 1934 | 6762 | `SELECT p.*, (SELECT MAX(appointment_date) FROM appointments a WHERE a.patient_id = p.patient_id AND a.status = ? AND a.visit_type = ?) AS last_consultation_date, (SELECT ` |
| 7.3% | 7972 | 31.3 | 507 | 843 | `SELECT patient_id FROM appointments WHERE LOWER(TRIM(doctor_name)) = %(d)s UNION SELECT patient_id FROM prescriptions WHERE LOWER(TRIM(doctor_name)) = %(d)s UNION SELECT ` |
| 5.5% | 23364 | 8.0 | 467 | 1 | `SELECT sessions.id AS sessions_id, sessions.user_id AS sessions_user_id, sessions.token_hash AS sessions_token_hash, sessions.expires_at AS sessions_expires_at, sessions.` |
| 4.3% | 23455 | 6.4 | 343 | 1 | `SELECT users.id, users.username, users.password_hash, users.password_encrypted, users.role, users.access_role, users.user_type, users.module_access, users.job_role, users` |
| 4.2% | 23361 | 6.2 | 547 | 1 | `SELECT hospitals.id, hospitals.code, hospitals.name, hospitals.status, hospitals.disabled_at, hospitals.disabled_reason, hospitals.created_at, hospitals.db_name, hospital` |
| 3.9% | 23364 | 5.7 | 398 | 1 | `UPDATE sessions SET expires_at=%(expires_at)s, last_seen=%(last_seen)s WHERE sessions.id = %(id_1)s AND sessions.expires_at > %(expires_at_1)s` |
| 3.7% | 20490 | 6.2 | 525 | 0 | `SELECT weight, height, bp, pulse, temperature, spo2 FROM patient_vitals WHERE patient_id = %(p0)s ORDER BY recorded_at DESC LIMIT ?` |
| 3.5% | 4509 | 26.9 | 431 | 418 | `SELECT a.*, p.age AS age, p.gender AS gender, p.weight AS weight, p.height AS height, p.symptoms AS symptoms, p.phone AS mobile, p.phone AS phone, p.created_at AS registr` |
| 2.1% | 15398 | 4.7 | 391 | 0 | `SAVEPOINT sa_savepoint_1` |
| 2.0% | 15398 | 4.6 | 403 | 0 | `RELEASE SAVEPOINT sa_savepoint_1` |
| 1.5% | 2869 | 18.0 | 2168 | 1 | `SELECT pg_advisory_xact_lock(hashtext(%(p0)s))` |

## Tables read by full scan

| Hospital | Table | Full scans | Rows read by full scans | Index scans | Rows in table |
|---|---|---|---|---|---|
| A | appointments | 7,299 | 266,016,397 | 18,028,000 | 36,768 |
| A | patients | 2,803 | 17,736,271 | 328,844 | 6,802 |
| A | prescriptions | 5,152 | 17,431,409 | 1,750 | 3,791 |
| A | invoices | 419 | 7,404,993 | 750,659 | 19,840 |
| A | stock_movements | 31,509 | 2,237,400 | 189,903 | 1,108 |
| A | invoice_payments | 8,951 | 732,493 | 15,073 | 2,671 |
| A | pharmacy_sales | 532 | 99,832 | 2,544 | 1,106 |
| B | appointments | 5,235 | 80,744,092 | 4,293,458 | 15,567 |
| B | prescriptions | 3,726 | 5,692,023 | 1,201 | 1,832 |
| B | patients | 1,359 | 3,552,226 | 77,584 | 2,891 |
| B | stock_movements | 23,409 | 2,106,000 | 139,800 | 1,250 |
| B | invoices | 246 | 1,724,937 | 310,005 | 8,531 |
| B | pharmacy_sales | 381 | 105,274 | 2,177 | 1,250 |
| B | invoice_payments | 11,457 | 62,601 | 45,805 | 1,196 |

## Resources and limits

| Measure | Value |
|---|---|
| Server still running at the end | yes |
| Worker threads busy at once (peak / limit) | 50 / 40 |
| Requests in progress at once (peak) | 198 |
| Database connections to the test databases (peak) | 48 |
| Database connections on the whole server (peak / 100) | 67 |
| Connection pool checkouts | 81,385 |
| Checkouts that waited over 100 ms | 6,516 |
| Longest wait for a connection | 7223 ms |
| Failed checkouts (pool or server exhausted) | 0 |
| Longest single query seen | 1.92 s |
| System memory used (peak) | 92.6% |

## Sustained use: first half against second half

| Measure | First half | Second half |
|---|---|---|
| Requests per second | 22.0 | 21.0 |
| p95 ms (10 s window) | 784 | 1044 |
| API memory MB | 296.3 | 299.9 |
| API threads | 29.0 | 29.6 |
| Database connections | 28.2 | 28.2 |
| Idle in transaction | 1.8 | 2.3 |

## Failures

| API | Error | Times |
|---|---|---|
| POST /api/auth/login | CatchResponseError('timeout or connection error') | 15 |
| GET /api/bed/occupancy | CatchResponseError('timeout or connection error') | 2 |
| PROBE other hospital's header | CatchResponseError('timeout or connection error') | 1 |
| POST /api/patients (register) | CatchResponseError('timeout or connection error') | 1 |
| GET /api/patients?q= (search by name) | CatchResponseError('timeout or connection error') | 1 |

Errors in the server log:

| Message | Times |
|---|---|
| UniqueViolation: duplicate key value violates unique constraint "uq_pharmacy_dispense_transactions_h_idempo | 14 |
| IntegrityError: (psycopg2.errors.UniqueViolation) duplicate key value violates unique constraint "uq_pharm | 14 |

## Multi-tenant isolation under load

Every response was checked for the other hospital's data: **0 leaks**. Deliberate cross-hospital attempts: 1,044, of which 1 got an unexpected answer.

## Data integrity after the load

| Check | Hospital A | Hospital B |
|---|---|---|
| Same doctor, same day, same token number given twice | 0 | 0 |
| Bed with two patients at once | 0 | 0 |
| Patient with two active beds | 0 | 0 |
| Stock batch below zero | 0 | 0 |
| Units sold differ from units taken out of stock | see note | 0 |
| Bill where paid + due differs from total | 0 | 0 |
| Test bill fully paid in two parts but not marked paid | 0 | 0 |
| Two patients with one UHID | 0 | 0 |
| Rows belonging to the other hospital in this database | 0 | 0 |
| Database deadlocks | 0 | 0 |

Note on hospital A's stock check: this run reported 199,890, which is a fault in the check, not in the stock. It counted the two small batches made by the collision test below (10 and 100 units) as if they had started with 100,000: (100,000 - 10) + (100,000 - 97 - 3) = 199,890. The check now leaves those batches out; it has not been re-run.\n\n## Same record, same instant

Run once after the load stages: all requests in a row are released together.

| Collision | Expected | What happened | Response codes | Result |
|---|---|---|---|---|
| 20 patients admitted to one bed | 1 succeeds | 1 succeeded | 200: 1, 409: 19 | pass |
| One Rs.500 bill paid in full 20 times at once | Rs.500 recorded | Rs.500 recorded, 1 succeeded | 200: 1, 400: 19 | pass |
| 20 people buy one unit each when 10 are left | 10 sold, 0 left | 10 sold, 0 left | 200: 10, 400: 10 | pass |
| The same dispense sent 20 times at once | 3 units taken once | 3 units taken | 200: 13, 409: 7 | pass |
| 20 bookings for one doctor at once | every token different | 20 booked, 0 duplicate tokens | 200: 20 | pass |
| 20 registrations at once | 20 different UHIDs | 20 different UHIDs, 20 succeeded | 200: 20 | pass |

## Patient capacity of one hospital

With the small hospital filled to 10,000 patients, registering one more answered **HTTP 200**: `{"status":"ok","patient_id":"PAT-20261231-10000","admission_id":null,"encounter_id":null}`

## Limits of this test

* One laptop-class machine runs the database, the API and the load generator, so absolute times are not what a server would give. Compare APIs and stages with each other.
* The deployment uses Linux containers, Python 3.12 and nginx; none of those is in this test.
* Outside services (WhatsApp, online payment, OCR, AI assist) and file uploads are not loaded.
