# HospAI backend test report (pytest)

Last full run: 30 December 2026, about 11 minutes, on a throwaway local PostgreSQL database with a restricted
database login. No production data and no existing database was used.

## Result

| | Before this work | Now |
|---|---|---|
| Passed | 368 | 432 (plus 38 subtests) |
| Failed | 17 | 0 |
| Errors | 13 | 0 |
| Skipped | 3 | 1 |

The last full run also had one error while a test file was removing its temporary database. That was fixed (see
below) and the file then passed on its own (10 passed); the full suite has not been run again since.

The one skipped test is `test_the_shared_application_login_cannot_open_any_hospital_database`: it needs a runtime
database login that is neither a superuser nor the owner of the hospital logins, which the test run does not have.
**That protection is therefore not verified.**

The earlier failures and errors were in the tests, not the application: outdated expectations after the move to
time-zone-aware timestamps, patient IDs in test data that collided, and settings the tests did not set for themselves.

## Added

* `test_core_workflows_pg.py`: sign-in, permissions, registration, appointments, admission, billing, combined
  collection with retry protection, bank transfer, online payment amount, advances and refunds, cashier, pharmacy
  dispense, return and credit note, on a hospital with its own database.
* `test_whatsapp_settings_pg.py`: hospital WhatsApp settings, with Meta's service simulated.

## Bugs found and fixed

| Problem | Effect before the fix |
|---|---|
| Invoice, receipt and other document numbers could repeat | Two records created close together got the same number |
| "Bank transfer" was recorded as cash, and unknown payment types were accepted | Wrong cash totals at day close |
| Invoice payments accepted zero, negative and over-balance amounts, and were not locked | Wrong balances, possible double payment |
| Online (Razorpay) payments trusted the amount sent by the browser and could be reused | A bill could be marked paid for money never received |
| Insurance helpline numbers were validated as mobile numbers | Valid landline numbers were refused |
| Deleting a hospital's database could fail while PostgreSQL was still cleaning it up (cause inferred from the database log) | Deletion stopped with a permission error |
| Patient search did not escape `%` and `_` | Searches containing them matched too much |
| Appointment conflict message read "Dr. Dr." | Cosmetic |

**Please check past day closes:** bank transfers taken before the fix may be counted as cash. Existing records were
not changed.

## Open findings (not fixed)

| Finding | Status |
|---|---|
| The default patient ID format allows only 9,999 patients per hospital before the last four digits run out | Confirmed from the code |
| In the old shared-database mode with row-level security off (the default), one hospital's admission can block another's for the same patient ID | Read from the code, not reproduced by a test |
| Pharmacy returns do not lock the sale, and a return on an unpaid bill may record a negative payment | Read from the code, not reproduced |
| The same user can request and approve a refund | Behaves as written; a policy decision |
| The combined-collection retry log records hospital number 1 for every hospital | Effect not established |
| The local configuration connects to PostgreSQL as a superuser, which bypasses row-level security | Configuration; use a restricted login in production |
| Credit notes exist only for pharmacy returns | Missing feature, not a defect |
| `create_pharmacy_sale` is unused and would update stock wrongly if it were ever called | Dead code |

The API tests in `api-tests/` also found server errors on invalid input. These are fixed; see `api-tests/FINDINGS.md`.

## What was not tested

The tests ran 871 of 1632 functions (53%) and 169 of 480 API routes (35%). A route that ran was called at least once; that does not mean every case of it is checked. Frontend screens, live outside services (WhatsApp, Razorpay, AI and OCR), load and performance were not tested.

| Area | Routes run | Routes in total |
|---|---|---|
| patient_reach | 0 | 23 |
| patient_history | 0 | 1 |
| branding | 0 | 6 |
| doctor_notes | 0 | 6 |
| lab_ot_accounts_hr | 0 | 3 |
| main | 0 | 4 |
| pre_bookings | 0 | 4 |
| pharmacy | 8 | 63 |
| reports_exports | 2 | 14 |
| employees_bed | 7 | 48 |
| clinical | 12 | 46 |
| patients | 11 | 32 |
| billing | 16 | 40 |
| diagnostics | 32 | 73 |
| patient_portal | 17 | 30 |
| organization | 4 | 7 |
| platform | 24 | 37 |
| auth | 15 | 21 |
| lab_orders | 15 | 16 |
| nursing | 4 | 4 |
| analysis_drilldown | 2 | 2 |

## Appendix: routes no pytest test calls

**auth** (6)

* GET `/health`
* GET `/payments/razorpay/config`
* GET `/languages`
* POST `/auth/account/change-password`
* POST `/auth/signup`
* GET `/auth/check-username`

**billing** (24)

* POST `/razorpay/order`
* POST `/direct-payment`
* GET `/revenue-by-date`
* GET `/claims`
* POST `/claims`
* PUT `/claims/{claim_id}`
* DELETE `/claims/{claim_id}`
* GET `/overview-stats`
* GET `/overview-details`
* GET `/worklist`
* GET `/patient-bills/{patient_id}`
* GET `/ip-discharge/{admission_id}`
* POST `/ip-discharge/finalise`
* GET `/advances`
* GET `/doctor-payouts/summary`
* POST `/doctor-payouts/salary`
* DELETE `/doctor-payouts/salary/{payment_id}`
* POST `/doctor-payouts/statements/{statement_id}/pay`
* GET `/reports/data`
* GET `/reports/export`
* POST `/cashier-session/open`
* GET `/reports/monthly`
* GET `/reports/department`
* GET `/reports/day-close-history`

**branding** (6)

* GET `/public`
* POST `/logo`
* POST `/footer`
* DELETE `/logo`
* DELETE `/footer`
* GET `/asset/{kind}`

**clinical** (34)

* GET `/dashboard/revenue-breakdown`
* GET `/dashboard/revenue-details`
* GET `/dashboard/payment-mode-details`
* POST `/appointments/razorpay/order`
* POST `/appointments/razorpay/verify`
* GET `/op/summary`
* GET `/op/doctor-schedules`
* PUT `/op/doctor-schedules/{schedule_id}`
* DELETE `/op/doctor-schedules/{schedule_id}`
* POST `/ocr/prescription-fields`
* POST `/voice/assistant`
* GET `/prescriptions/medicine-search`
* GET `/prescriptions/test-catalogue`
* GET `/prescriptions/suggestions`
* PUT `/prescriptions/{prescription_id}`
* GET `/prescriptions`
* GET `/registration/departments`
* POST `/registration/departments`
* DELETE `/registration/departments/{department_id}`
* GET `/master-setup/titles`
* PUT `/master-setup/titles`
* GET `/master-setup/services`
* POST `/master-setup/services`
* PUT `/master-setup/services/{service_id}`
* DELETE `/master-setup/services/{service_id}`
* GET `/master-setup/lab-tests`
* POST `/master-setup/service-bills`
* GET `/master-setup/service-bills`
* GET `/registration/consents`
* POST `/registration/consents`
* PUT `/registration/consents/{consent_id}`
* GET `/registration/insurance`
* POST `/registration/insurance`
* PUT `/registration/insurance/{verification_id}`

**diagnostics** (41)

* GET `/diag/overview`
* GET `/diag/services`
* POST `/diag/services`
* GET `/diag/services/{service_id}`
* PUT `/diag/services/{service_id}`
* DELETE `/diag/services/{service_id}`
* PUT `/diag/services/{service_id}/parameters`
* GET `/diag/packages`
* POST `/diag/packages`
* PUT `/diag/packages/{package_id}`
* GET `/diag/report-templates`
* POST `/diag/report-templates`
* DELETE `/diag/report-templates/{template_id}`
* GET `/diag/orders/check-duplicates`
* GET `/diag/orders/{order_id}`
* POST `/diag/orders/{order_id}/cancel`
* POST `/diag/orders/{order_id}/items`
* GET `/admissions/{admission_id}/diag-running-charges`
* GET `/diag/invoices`
* GET `/diag/invoices/{invoice_id}`
* GET `/diag/lab/worklist`
* POST `/diag/lab/items/{item_id}/ocr`
* GET `/diag/lab/external-referrals`
* GET `/lab/vendors-list`
* POST `/lab/vendors-list`
* PUT `/lab/vendors-list/{vendor_id}`
* GET `/diag/imaging/worklist`
* GET `/diag/imaging/items/{item_id}`
* POST `/diag/imaging/exams/{exam_id}/schedule`
* POST `/diag/imaging/exams/{exam_id}/cancel`
* POST `/diag/imaging/exams/{exam_id}/status`
* POST `/diag/reports/{report_id}/ai-summary`
* GET `/diag/reports`
* GET `/diag/critical-alerts`
* GET `/diag/quality/overview`
* GET `/diag/equipment`
* PUT `/diag/equipment/{equipment_id}`
* POST `/diag/equipment/{equipment_id}/return-to-service`
* GET `/diag/equipment/{equipment_id}/maintenance`
* GET `/diag/qc/runs`
* POST `/diag/qc/runs/{run_id}/review`

**doctor_notes** (6)

* GET `/doctor-notes/my-patients`
* GET `/admissions/{admission_id}/doctor-notes`
* POST `/admissions/{admission_id}/doctor-notes`
* PUT `/doctor-notes/{note_id}`
* GET `/admissions/{admission_id}/doctor-transfers`
* POST `/admissions/{admission_id}/transfer-doctor`

**employees_bed** (41)

* GET `/employees`
* GET `/employees/stats`
* GET `/employees/search`
* POST `/employees/{employee_id}/reset-password`
* GET `/employees/{employee_id}/password`
* GET `/patients/{patient_id}/vitals`
* POST `/patients/{patient_id}/vitals`
* GET `/nursing/care-logs`
* POST `/nursing/care-logs`
* GET `/patients/{patient_id}/encounters`
* POST `/patients/{patient_id}/encounters`
* POST `/encounters/{encounter_id}/triage`
* POST `/encounters/{encounter_id}/disposition`
* GET `/patients/{patient_id}/beds`
* POST `/patients/{patient_id}/beds`
* GET `/patients/{patient_id}/medications`
* POST `/patients/{patient_id}/medications`
* GET `/patients/{patient_id}/notes`
* POST `/patients/{patient_id}/notes`
* GET `/patients/{patient_id}/certificates`
* POST `/patients/{patient_id}/certificates`
* DELETE `/certificates/{certificate_id}`
* GET `/patients/{patient_id}/movements`
* POST `/patients/{patient_id}/movements`
* GET `/bed/config`
* POST `/bed/config`
* GET `/bed/occupancy`
* POST `/bed/allot`
* POST `/bed/release/{allocation_id}`
* GET `/bed/history`
* GET `/admissions/discharged`
* GET `/bed/requests`
* GET `/beds`
* POST `/beds`
* DELETE `/beds/{bed_id}`
* POST `/beds/status`
* GET `/bed/allocations/{allocation_id}/discharge-bill`
* POST `/bed/allocations/{allocation_id}/discharge`
* GET `/admissions/{admission_id}/discharge-bill`
* POST `/admissions/{admission_id}/discharge`
* GET `/admissions/{identifier}/summary-data`

**lab_orders** (1)

* GET `/diag/services/{service_id}/routing`

**lab_ot_accounts_hr** (3)

* GET `/lab/diagnostics`
* GET `/accounts/doctors`
* GET `/audit/logs`

**main** (4)

* GET `/health`
* GET `/`
* GET `/{frontend_path:path}`
* GET `/`

**organization** (3)

* GET `/auth/me`
* POST `/auth/change-password`
* GET `/hospitals`

**patient_history** (1)

* GET `/patients/{patient_id}/module-history/{module}`

**patient_portal** (13)

* GET `/{patient_id}/portal`
* POST `/auth/select-patient`
* GET `/hospitals`
* POST `/sessions/revoke-others`
* GET `/dashboard`
* GET `/visibility`
* GET `/records/{kind}`
* GET `/bills`
* GET `/surveys`
* GET `/surveys/{request_id}`
* POST `/surveys/{request_id}/respond`
* GET `/staff/visibility`
* PUT `/staff/visibility`

**patient_reach** (23)

* GET `/survey-templates`
* GET `/survey-templates/{template_id}`
* POST `/survey-templates`
* PUT `/survey-templates/{template_id}`
* PUT `/survey-templates/{template_id}/status`
* POST `/survey-templates/{template_id}/duplicate`
* DELETE `/survey-templates/{template_id}`
* GET `/whatsapp-templates`
* POST `/whatsapp-templates`
* PUT `/whatsapp-templates/{template_id}`
* DELETE `/whatsapp-templates/{template_id}`
* GET `/surveys`
* GET `/surveys/export.xlsx`
* GET `/surveys/{request_id}`
* POST `/surveys`
* POST `/surveys/{request_id}/mark-sent`
* POST `/surveys/{request_id}/cancel`
* POST `/survey-responses`
* DELETE `/survey-responses/{response_id}`
* GET `/survey-summary`
* GET `/survey-reports`
* GET `/whatsapp-messages`
* POST `/whatsapp-messages`

**patients** (21)

* GET `/patients/next-id`
* PUT `/patients/{patient_id}/registration-date`
* GET `/patients/{patient_id}/last-consultation`
* GET `/patients/{patient_id}/active-admission`
* POST `/patients/{patient_id}/verify-insurance`
* GET `/patients/{patient_id}/journey`
* GET `/patients/{patient_id}/discharge-summary`
* POST `/patients/{patient_id}/discharge-summary/generate`
* PUT `/patients/{patient_id}/discharge-summary`
* GET `/patients/{patient_id}/discharge-summaries`
* GET `/discharge-summaries/{summary_id}`
* GET `/discharge-summaries/{summary_id}/versions/{version}`
* POST `/discharge-summaries/{summary_id}/{action}`
* GET `/patients/{patient_id}/admissions`
* PUT `/admissions/{admission_id}/payer`
* DELETE `/documents/{document_id}`
* POST `/documents/{document_id}/ocr`
* POST `/ocr`
* POST `/export/pdf`
* POST `/export/word`
* GET `/export/patients/csv`

**pharmacy** (55)

* GET `/medicines`
* PUT `/medicines/{medicine_id}`
* POST `/stock/{batch_id}/classify-source`
* GET `/stock/ledger`
* DELETE `/stock/{item_id}`
* POST `/stock/adjust`
* GET `/stock/adjustments`
* GET `/suppliers`
* DELETE `/suppliers/{supplier_id}`
* GET `/purchase-orders`
* POST `/purchase-orders`
* PUT `/purchase-orders/{purchase_id}`
* DELETE `/purchase-orders/{purchase_id}`
* GET `/goods-receipts`
* POST `/goods-receipts`
* POST `/goods-receipts/import`
* POST `/goods-receipts/{grn_id}/verify`
* GET `/prescriptions`
* POST `/prescriptions/{prescription_id}/dismiss`
* GET `/prescription-scans`
* GET `/returns`
* POST `/returns/{return_id}/release`
* POST `/returns/{return_id}/reject`
* GET `/invoices`
* GET `/invoices/{invoice_id}`
* GET `/invoices/{invoice_id}/payments`
* GET `/insurance-cases`
* GET `/insurance-claims`
* POST `/insurance-cases/{claim_id}/close`
* PUT `/insurance-cases/{claim_id}`
* POST `/invoices/{invoice_id}/payment`
* POST `/insurance-cases/{claim_id}/settle`
* GET `/sales`
* GET `/summary`
* GET `/profit-analysis`
* GET `/purchase-requests`
* POST `/purchase-requests`
* POST `/purchase-requests/{pr_id}/approve`
* POST `/purchase-requests/{pr_id}/reject`
* POST `/purchase-requests/{pr_id}/status`
* GET `/suppliers/{supplier_id}/ledger`
* POST `/suppliers/{supplier_id}/payments`
* GET `/ward-indents`
* POST `/ward-indents`
* PUT `/ward-indent-items/{item_id}`
* POST `/ward-indent-items/{item_id}/cancel`
* POST `/ward-indents/{indent_id}/dispense`
* GET `/patients/{patient_id}/emar`
* POST `/emar/{emar_id}/administer`
* POST `/emar/{emar_id}/status`
* POST `/emar/indent-items/{indent_item_id}/discontinue`
* POST `/emar/{emar_id}/return`
* GET `/admissions/{admission_id}/running-pharmacy-charges`
* GET `/settings`
* PUT `/settings`

**platform** (13)

* GET `/modules`
* PUT `/hospitals/{hospital_code}/modules`
* POST `/hospitals/{hospital_code}/admin`
* POST `/hospitals/{hospital_code}/admin/reset-password`
* GET `/hospitals/{hospital_code}/backups`
* POST `/hospitals/{hospital_code}/restore/promote`
* GET `/admins`
* POST `/admins/{admin_id}/activate`
* POST `/admins/{admin_id}/reset-password`
* GET `/organizations`
* POST `/organizations`
* POST `/organizations/{org_id}/admins`
* GET `/tenant-isolation`

**pre_bookings** (4)

* GET `/{pre_booking_id}`
* PUT `/{pre_booking_id}`
* PUT `/{pre_booking_id}/convert`
* DELETE `/{pre_booking_id}`

**reports_exports** (12)

* GET `/reports/overview`
* GET `/reports/revenue-summary`
* GET `/reports/live-summary`
* GET `/reports/patient-history`
* GET `/reports/export/csv`
* GET `/reports/export/pdf`
* GET `/reports/export/word`
* GET `/dashboard/export/pdf`
* GET `/dashboard/print/pdf`
* GET `/dashboard/export/csv`
* GET `/dashboard/export/excel`
* POST `/reports/export/pdf`
