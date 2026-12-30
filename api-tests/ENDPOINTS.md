# API endpoints

487 operations, generated from the source by `generate.py`. Do not edit by hand.

`?` marks an optional query parameter. "Errors" lists the statuses the handler itself raises; sign-in (401) and permission (403) refusals come on top of them.

## analysis

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/analysis/drilldown` | hospital user | patients.read, hospital overview (Admin, Super Admin or Analysis access) | kind, key?, date_from?, date_to? | - | 400 |
| GET | `/api/analysis/summary` | hospital user | patients.read, hospital overview (Admin, Super Admin or Analysis access) | date_from, date_to? | - | - |

## auth

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/admin/audit-log` | hospital user | hospital Super Admin | limit?, before_id? | - | - |
| POST | `/api/admin/create-account` | hospital user | admin.users.create | - | - | 400 |
| POST | `/api/admin/memberships` | hospital user | hospital Super Admin, off unless SHARED_ACCOUNTS=true | - | account_username, email, full_name, module_access, password, user_type, username | 400, 409 |
| GET | `/api/admin/users` | hospital user | admin.users.read | - | - | - |
| POST | `/api/admin/users` | hospital user | admin.users.create | - | access_role, module_access, role, user_type | 400 |
| PUT | `/api/admin/users/{employee_id}` | hospital user | admin.users.update | - | access_role, address, department, doctor_name, email, full_name, job_role, module_access, status, user_type | 400, 404, 409 |
| POST | `/api/admin/users/{employee_id}/promote` | hospital user | admin.users.roles.manage | - | - | 404 |
| POST | `/api/auth/account-login` | public | off unless SHARED_ACCOUNTS=true | - | email, login, password | 401, 403 |
| POST | `/api/auth/account/change-password` | hospital user | off unless SHARED_ACCOUNTS=true | - | current_password, new_password | 400, 403 |
| POST | `/api/auth/account/username` | hospital user | off unless SHARED_ACCOUNTS=true | - | username | 400, 403, 409 |
| GET | `/api/auth/check-username` | public | - | username? | - | 400 |
| POST | `/api/auth/login` | public | - | - | password, username | 401, 403 |
| POST | `/api/auth/logout` | public | - | - | - | - |
| GET | `/api/auth/memberships` | hospital user | - | - | - | - |
| POST | `/api/auth/select-hospital` | public | off unless SHARED_ACCOUNTS=true | - | hospital_id, selection_token | 401, 403 |
| GET | `/api/auth/session` | public | - | - | - | - |
| POST | `/api/auth/signup` | public | - | - | - | 400 |
| POST | `/api/auth/switch-hospital` | hospital user | off unless SHARED_ACCOUNTS=true | - | hospital_id | 403 |
| GET | `/api/health` | public | - | - | - | - |
| GET | `/api/languages` | public | - | - | - | - |
| GET | `/api/payments/razorpay/config` | public | - | - | - | - |

## billing

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/billing/advances` | hospital user | billing.read | patient_id?, admission_id? | - | - |
| POST | `/api/billing/advances` | hospital user | billing.write | - | - | - |
| POST | `/api/billing/cashier-session/close` | hospital user | billing.write | - | counted_cash, notes, session_id | - |
| GET | `/api/billing/cashier-session/current` | hospital user | billing.read | counter? | - | - |
| POST | `/api/billing/cashier-session/open` | hospital user | billing.write | - | - | - |
| GET | `/api/billing/claims` | hospital user | billing.read | invoice_id?, status? | - | - |
| POST | `/api/billing/claims` | hospital user | billing.write | - | **claim_amount**, **insurer_name**, **invoice_id** | - |
| DELETE | `/api/billing/claims/{claim_id}` | hospital user | billing.write | - | - | 404 |
| PUT | `/api/billing/claims/{claim_id}` | hospital user | billing.write | - | - | 404 |
| POST | `/api/billing/collect-multi` | hospital user | billing.write | - | idempotency_key | - |
| POST | `/api/billing/direct-payment` | hospital user | billing.write | - | **amount**, converted_from_mode, converted_to_mode, gateway_ref, module, **patient_id**, patient_name, payment_for, **payment_mode** | 400 |
| POST | `/api/billing/doctor-payouts/salary` | hospital user | accounts.write | - | - | - |
| DELETE | `/api/billing/doctor-payouts/salary/{payment_id}` | hospital user | accounts.write | - | - | - |
| POST | `/api/billing/doctor-payouts/statements/{statement_id}/pay` | hospital user | accounts.write | - | - | - |
| GET | `/api/billing/doctor-payouts/summary` | hospital user | accounts.read | month?, department?, q? | - | - |
| GET | `/api/billing/invoices` | hospital user | billing.read | patient_id?, module? | - | - |
| POST | `/api/billing/invoices` | hospital user | billing.write | - | advance_amount, clinic_name, discount, doctor_name, invoice_no, **module**, paid_amount, patient_id, payment_status, referral_source, refunded_amount, subtotal, tax, **total_amount** | - |
| DELETE | `/api/billing/invoices/{invoice_id}` | hospital user | billing.edit | - | - | 404 |
| PUT | `/api/billing/invoices/{invoice_id}` | hospital user | billing.edit | - | - | 404 |
| POST | `/api/billing/invoices/{invoice_id}/edit` | hospital user | billing.edit | - | discount, **reason**, **subtotal**, tax | 400, 404 |
| POST | `/api/billing/invoices/{invoice_id}/payments` | hospital user | billing.write | - | **amount**, converted_from_mode, converted_to_mode, gateway_ref, **payment_mode** | 404 |
| POST | `/api/billing/ip-discharge/finalise` | hospital user | billing.write | - | - | - |
| GET | `/api/billing/ip-discharge/{admission_id}` | hospital user | billing.read | - | - | - |
| GET | `/api/billing/overview-details` | hospital user | billing.read | card, date? | - | - |
| GET | `/api/billing/overview-stats` | hospital user | billing.read | date?, cashier?, counter? | - | - |
| GET | `/api/billing/patient-bills/{patient_id}` | hospital user | billing.read | - | - | - |
| POST | `/api/billing/razorpay/order` | hospital user | billing.write | - | **amount**, currency, **invoice_id**, notes, receipt | 400, 404, 502 |
| POST | `/api/billing/razorpay/verify` | hospital user | billing.write | - | **amount**, converted_from_mode, converted_to_mode, **invoice_id**, payment_mode, **razorpay_order_id**, **razorpay_payment_id**, **razorpay_signature** | 400, 404 |
| POST | `/api/billing/refunds/request` | hospital user | billing.write | - | - | - |
| POST | `/api/billing/refunds/{refund_id}/approve` | hospital user | billing.supervisor | - | - | - |
| POST | `/api/billing/refunds/{refund_id}/pay` | hospital user | billing.write | - | payment_ref, reference | - |
| POST | `/api/billing/refunds/{refund_id}/reject` | hospital user | billing.supervisor | - | reason | - |
| GET | `/api/billing/reports/data` | hospital user | reports.read | date?, cashier?, counter? | - | - |
| GET | `/api/billing/reports/day-close-history` | hospital user | reports.read | limit? | - | - |
| GET | `/api/billing/reports/department` | hospital user | reports.read | date?, end_date? | - | - |
| GET | `/api/billing/reports/export` | hospital user | reports.read | date? | - | - |
| GET | `/api/billing/reports/monthly` | hospital user | reports.read | month? | - | - |
| GET | `/api/billing/revenue-by-date` | hospital user | billing.read | date? | - | 400, 500 |
| GET | `/api/billing/revenue-summary` | hospital user | billing.read | date?, month? | - | 500 |
| GET | `/api/billing/worklist` | hospital user | billing.read | tab?, department?, visit_type?, q? | - | - |

## branding

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/branding` | hospital user | admin.use | - | - | - |
| PUT | `/api/branding` | hospital user | admin.use | - | auto_fit_scaling, footer_text, hospital_title, logo_alignment, logo_offset_x_mm, logo_offset_y_mm, title_alignment, title_bold, title_font_size_pt, title_offset_x_mm, title_offset_y_mm | 400 |
| GET | `/api/branding/asset/{kind}` | hospital user | - | - | - | 404 |
| DELETE | `/api/branding/footer` | hospital user | admin.use | - | - | - |
| POST | `/api/branding/footer` | hospital user | admin.use | - | file upload | - |
| DELETE | `/api/branding/logo` | hospital user | admin.use | - | - | - |
| POST | `/api/branding/logo` | hospital user | admin.use | - | file upload | - |
| GET | `/api/branding/public` | hospital user | - | - | - | - |

## clinical

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/appointments` | hospital user | patients.read | date?, status?, visit_type?, doctor_name?, patient_id? | - | - |
| POST | `/api/appointments` | hospital user | patients.write | - | _fee_kind, **appointment_date**, consultation_fee, doctor_name, notes, patient_id, **patient_name**, **visit_type** | 400, 500 |
| POST | `/api/appointments/razorpay/order` | hospital user | patients.write | - | **amount**, notes, receipt | 400, 502 |
| POST | `/api/appointments/razorpay/verify` | hospital user | patients.write | - | appointment, **appointment_date**, converted_from_mode, converted_to_mode, **patient_name**, payment_mode, razorpay_order_id, razorpay_payment_id, razorpay_signature, **visit_type** | 400 |
| PUT | `/api/appointments/{appointment_id}` | hospital user | patients.write | - | doctor_name, status | 400, 404 |
| GET | `/api/dashboard/analytics` | hospital user | patients.read, hospital overview (Admin, Super Admin or Analysis access) | days?, date? | - | - |
| GET | `/api/dashboard/hospital-summary` | hospital user | patients.read, hospital overview (Admin, Super Admin or Analysis access) | date? | - | - |
| GET | `/api/dashboard/my` | hospital user | patients.read | date? | - | - |
| GET | `/api/dashboard/payment-mode-details` | hospital user | patients.read, hospital overview (Admin, Super Admin or Analysis access) | mode?, date?, period?, date_to? | - | 400 |
| GET | `/api/dashboard/revenue-breakdown` | hospital user | patients.read, hospital overview (Admin, Super Admin or Analysis access) | date?, period?, date_to? | - | 400 |
| GET | `/api/dashboard/revenue-details` | hospital user | patients.read, hospital overview (Admin, Super Admin or Analysis access) | category, date?, period?, date_to? | - | 400 |
| GET | `/api/dashboard/stats` | hospital user | patients.read | date? | - | - |
| GET | `/api/dashboard/summary` | hospital user | patients.read, hospital overview (Admin, Super Admin or Analysis access) | date? | - | - |
| GET | `/api/doctors-history` | hospital user | patients.read | doctor_name?, from_date?, to_date?, department? | - | - |
| GET | `/api/hospital/summary` | hospital user | patients.read, hospital overview (Admin, Super Admin or Analysis access) | date? | - | - |
| GET | `/api/master-setup/lab-tests` | hospital user | billing.read | - | - | - |
| GET | `/api/master-setup/service-bills` | hospital user | billing.read | patient_id? | - | - |
| POST | `/api/master-setup/service-bills` | hospital user | billing.write | - | discount, items, paid_amount, patient_id, payment_mode | 400, 404 |
| GET | `/api/master-setup/services` | hospital user | patients.read | - | - | - |
| POST | `/api/master-setup/services` | hospital user | patients.write | - | price, service_name | 400 |
| DELETE | `/api/master-setup/services/{service_id}` | hospital user | patients.write | - | - | 404 |
| PUT | `/api/master-setup/services/{service_id}` | hospital user | patients.write | - | price, service_name | 400, 404 |
| GET | `/api/master-setup/titles` | hospital user | patients.read | - | - | - |
| PUT | `/api/master-setup/titles` | hospital user | patients.write | - | titles | 400 |
| POST | `/api/ocr/prescription-fields` | hospital user | patients.write | - | file upload | 400, 404, 409, 502 |
| GET | `/api/op/consultation-validity` | hospital user | patients.read | patient_id, doctor_name, date? | - | - |
| GET | `/api/op/doctor-schedules` | hospital user | patients.read | date?, doctor_name?, status?, department? | - | - |
| POST | `/api/op/doctor-schedules` | hospital user | patients.write | - | **doctor_name**, end_time, schedule_date, start_time | 409 |
| DELETE | `/api/op/doctor-schedules/{schedule_id}` | hospital user | patients.write | - | - | 404 |
| PUT | `/api/op/doctor-schedules/{schedule_id}` | hospital user | patients.write | - | - | 404, 409 |
| GET | `/api/op/doctors` | hospital user | patients.read | department? | - | - |
| GET | `/api/op/summary` | hospital user | patients.read | date? | - | - |
| GET | `/api/prescriptions` | hospital user | patients.read | patient_id? | - | 400, 500 |
| POST | `/api/prescriptions` | hospital user | patients.write | - | advice, appointment_id, chief_complaint, complete_consultation, department, diagnosis, doctor_name, follow_up_date, lab_fbs, lab_hba1c, lab_ldl, lab_ppbs, lab_tchol, lab_tests, lab_tgl, lab_vitd, medicines, patient_id, save_token, send_to_pharmacy, vitals | 400, 404, 500 |
| GET | `/api/prescriptions/medicine-search` | hospital user | patients.read | q?, limit? | - | - |
| GET | `/api/prescriptions/suggestions` | hospital user | patients.read | diagnosis?, doctor_name? | - | - |
| GET | `/api/prescriptions/test-catalogue` | hospital user | patients.read | - | - | - |
| PUT | `/api/prescriptions/{prescription_id}` | hospital user | patients.write | - | advice, chief_complaint, diagnosis, follow_up_date, lab_tests, medicines | 403, 404 |
| GET | `/api/registration/consents` | hospital user | patients.read | patient_id? | - | - |
| POST | `/api/registration/consents` | hospital user | patients.write | - | **consent_type**, **patient_name**, **signed_by** | - |
| PUT | `/api/registration/consents/{consent_id}` | hospital user | patients.write | - | - | 404 |
| GET | `/api/registration/departments` | hospital user | patients.read | - | - | - |
| POST | `/api/registration/departments` | hospital user | patients.write | - | department_name | - |
| DELETE | `/api/registration/departments/{department_id}` | hospital user | patients.write | - | - | 400 |
| GET | `/api/registration/insurance` | hospital user | patients.read | patient_id? | - | - |
| POST | `/api/registration/insurance` | hospital user | patients.write | - | **insurer_name**, **patient_name** | - |
| PUT | `/api/registration/insurance/{verification_id}` | hospital user | patients.write | - | - | 404 |
| GET | `/api/stats` | hospital user | patients.read | date? | - | - |
| POST | `/api/voice/assistant` | hospital user | patients.write | - | current, patient_id, transcript | 400, 502 |

## diagnostics

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/admissions/{admission_id}/diag-running-charges` | hospital user | diag.read | - | - | - |
| GET | `/api/diag/critical-alerts` | hospital user | diag.read | open_only? | - | - |
| POST | `/api/diag/critical-alerts/{alert_id}/contact` | hospital user | diag.report | - | contacted_person | - |
| POST | `/api/diag/critical-alerts/{alert_id}/escalate` | hospital user | diag.report | - | escalated_to | - |
| POST | `/api/diag/critical-alerts/{alert_id}/resolve` | hospital user | diag.report | - | - | - |
| GET | `/api/diag/equipment` | hospital user | diag.read | status? | - | - |
| POST | `/api/diag/equipment` | hospital user | diag.qc | - | **asset_id**, **name** | - |
| POST | `/api/diag/equipment/maintenance` | hospital user | diag.qc | - | **equipment_id** | - |
| PUT | `/api/diag/equipment/{equipment_id}` | hospital user | diag.qc | - | - | 404 |
| GET | `/api/diag/equipment/{equipment_id}/maintenance` | hospital user | diag.read | - | - | - |
| POST | `/api/diag/equipment/{equipment_id}/return-to-service` | hospital user | diag.qc | - | - | - |
| POST | `/api/diag/imaging/exams/{exam_id}/cancel` | hospital user | diag.imaging | - | reason | - |
| POST | `/api/diag/imaging/exams/{exam_id}/schedule` | hospital user | diag.imaging | - | scheduled_at | - |
| POST | `/api/diag/imaging/exams/{exam_id}/status` | hospital user | diag.imaging | - | status | 400 |
| GET | `/api/diag/imaging/items/{item_id}` | hospital user | diag.read | - | - | 404 |
| GET | `/api/diag/imaging/worklist` | hospital user | diag.read | stage?, modality?, room?, q?, date_from?, date_to? | - | - |
| GET | `/api/diag/invoices` | hospital user | diag.read | patient_id?, sale_type? | - | - |
| GET | `/api/diag/invoices/{invoice_id}` | hospital user | diag.read | - | - | 404 |
| POST | `/api/diag/invoices/{invoice_id}/payments` | hospital user | diag.bill | - | **amount**, gateway_ref, **payment_mode** | 400, 404 |
| POST | `/api/diag/items/{item_id}/report-draft` | hospital user | diag.report | - | report_type, template | - |
| PUT | `/api/diag/lab/external-referral/{referral_id}` | hospital user | diag.specimen | - | - | 404 |
| GET | `/api/diag/lab/external-referrals` | hospital user | diag.read | status? | - | - |
| GET | `/api/diag/lab/items/{item_id}` | hospital user | diag.read | - | - | 404 |
| POST | `/api/diag/lab/items/{item_id}/external-referral` | hospital user | diag.specimen | - | - | - |
| POST | `/api/diag/lab/items/{item_id}/ocr` | hospital user | diag.result | - | file upload | 400, 404, 502 |
| POST | `/api/diag/lab/items/{item_id}/results` | hospital user | diag.result | - | and_release, is_draft, results | 400 |
| POST | `/api/diag/lab/specimens/{specimen_id}/collect` | hospital user | diag.specimen | - | - | - |
| POST | `/api/diag/lab/specimens/{specimen_id}/receive` | hospital user | diag.specimen | - | accept | - |
| GET | `/api/diag/lab/worklist` | hospital user | diag.read | stage?, q?, priority?, date? | - | - |
| POST | `/api/diag/order-items/{item_id}/cancel` | hospital user | diag.order | - | reason, refund_mode | - |
| GET | `/api/diag/orders` | hospital user | diag.read | patient_id?, status?, department_type?, priority?, encounter_type?, admission_id?, sale_type?, q? | - | - |
| POST | `/api/diag/orders` | hospital user | diag.order | - | patient_id, sale_type | - |
| GET | `/api/diag/orders/check-duplicates` | hospital user | diag.read | patient_id?, service_id?, admission_id?, appointment_id?, recent_days? | - | - |
| GET | `/api/diag/orders/{order_id}` | hospital user | diag.read | - | - | 404 |
| POST | `/api/diag/orders/{order_id}/cancel` | hospital user | diag.order | - | - | - |
| POST | `/api/diag/orders/{order_id}/confirm` | hospital user | diag.order | - | - | - |
| POST | `/api/diag/orders/{order_id}/items` | hospital user | diag.order | - | items | 400 |
| GET | `/api/diag/overview` | hospital user | diag.read | - | - | - |
| GET | `/api/diag/packages` | hospital user | diag.read | active_only? | - | - |
| POST | `/api/diag/packages` | hospital user | diag.catalogue | - | **code**, **name** | - |
| PUT | `/api/diag/packages/{package_id}` | hospital user | diag.catalogue | - | - | 404 |
| GET | `/api/diag/qc/holds` | hospital user | diag.read | status? | - | - |
| POST | `/api/diag/qc/holds/{hold_id}/corrective-action` | hospital user | diag.qc | - | assigned_to, corrective_action | - |
| POST | `/api/diag/qc/holds/{hold_id}/release` | hospital user | diag.qc | - | release_notes | - |
| POST | `/api/diag/qc/holds/{hold_id}/repeat-qc` | hospital user | diag.qc | - | - | - |
| GET | `/api/diag/qc/runs` | hospital user | diag.read | equipment_id?, outcome? | - | - |
| POST | `/api/diag/qc/runs` | hospital user | diag.qc | - | **equipment_id**, **outcome** | - |
| POST | `/api/diag/qc/runs/{run_id}/review` | hospital user | diag.qc | - | notes | - |
| GET | `/api/diag/quality/overview` | hospital user | diag.read | - | - | - |
| GET | `/api/diag/reagent-lots` | hospital user | diag.read | status?, expiring_within_days? | - | - |
| POST | `/api/diag/reagent-lots` | hospital user | diag.qc | - | **item_name**, **lot_no** | - |
| POST | `/api/diag/reagent-lots/{lot_id}/status` | hospital user | diag.qc | - | notes, status | 400 |
| GET | `/api/diag/report-templates` | hospital user | diag.read | report_type? | - | - |
| POST | `/api/diag/report-templates` | hospital user | diag.catalogue | - | **code**, **name**, **report_type** | - |
| DELETE | `/api/diag/report-templates/{template_id}` | hospital user | diag.catalogue | - | - | 404 |
| GET | `/api/diag/reports` | hospital user | diag.read | status?, report_type?, q?, date_from?, date_to? | - | - |
| GET | `/api/diag/reports/{report_id}` | hospital user | diag.read | - | - | 404 |
| PUT | `/api/diag/reports/{report_id}` | hospital user | diag.report | - | content, is_preliminary | - |
| POST | `/api/diag/reports/{report_id}/ai-summary` | hospital user | diag.report | - | - | 400, 404, 502 |
| POST | `/api/diag/reports/{report_id}/amend` | hospital user | diag.authorize | - | content, reason | - |
| POST | `/api/diag/reports/{report_id}/authorize` | hospital user | diag.authorize | - | also_release | - |
| POST | `/api/diag/reports/{report_id}/release` | hospital user | diag.authorize | - | - | - |
| POST | `/api/diag/reports/{report_id}/return` | hospital user | diag.authorize | - | reason | - |
| POST | `/api/diag/reports/{report_id}/submit` | hospital user | diag.report | - | - | - |
| GET | `/api/diag/services` | hospital user | diag.read | service_type?, department?, active_only?, q? | - | - |
| POST | `/api/diag/services` | hospital user | diag.catalogue | - | **code**, **name**, **service_type** | - |
| DELETE | `/api/diag/services/{service_id}` | hospital user | diag.catalogue | - | - | 404 |
| GET | `/api/diag/services/{service_id}` | hospital user | diag.read | - | - | 404 |
| PUT | `/api/diag/services/{service_id}` | hospital user | diag.catalogue | - | - | 404 |
| PUT | `/api/diag/services/{service_id}/parameters` | hospital user | diag.catalogue | - | parameters | - |
| GET | `/api/lab/vendors-list` | hospital user | diag.read | - | - | - |
| POST | `/api/lab/vendors-list` | hospital user | diag.order | - | - | 400 |
| PUT | `/api/lab/vendors-list/{vendor_id}` | hospital user | diag.order | - | - | 400, 404 |

## doctor-notes

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/admissions/{admission_id}/doctor-notes` | hospital user | patients.read | - | - | 404 |
| POST | `/api/admissions/{admission_id}/doctor-notes` | hospital user | patients.write | - | - | 403, 404, 409 |
| GET | `/api/admissions/{admission_id}/doctor-transfers` | hospital user | patients.read | - | - | - |
| POST | `/api/admissions/{admission_id}/transfer-doctor` | hospital user | patients.write | - | reason, to_department, to_doctor | 400, 403, 404, 409 |
| GET | `/api/doctor-notes/my-patients` | hospital user | patients.read | - | - | - |
| PUT | `/api/doctor-notes/{note_id}` | hospital user | patients.write | - | - | 403, 404, 409 |

## emar

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/admissions/{admission_id}/running-pharmacy-charges` | hospital user | billing.read | - | - | - |
| POST | `/api/emar/indent-items/{indent_item_id}/discontinue` | hospital user | patients.write | - | **reason** | 400 |
| POST | `/api/emar/{emar_id}/administer` | hospital user | patients.write | - | notes | 400 |
| POST | `/api/emar/{emar_id}/return` | hospital user | pharmacy.return | - | quantity, **reason** | 400 |
| POST | `/api/emar/{emar_id}/status` | hospital user | patients.write | - | notes, **status** | 400 |
| GET | `/api/patients/{patient_id}/emar` | hospital user | patients.read | admission_id?, status? | - | - |

## employees-bed

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/admissions/discharged` | hospital user | patients.read | from_date?, to_date?, q? | - | - |
| POST | `/api/admissions/{admission_id}/discharge` | hospital user | patients.write | - | admission_id | 400 |
| GET | `/api/admissions/{admission_id}/discharge-bill` | hospital user | billing.read | - | - | 400 |
| GET | `/api/admissions/{identifier}/summary-data` | hospital user | patients.read | - | - | 404 |
| POST | `/api/bed/allocations/{allocation_id}/discharge` | hospital user | patients.write | - | allocation_id | 400 |
| GET | `/api/bed/allocations/{allocation_id}/discharge-bill` | hospital user | billing.read | - | - | 400 |
| POST | `/api/bed/allot` | hospital user | patients.write | - | admission_id, amount_per_day, bed_no, patient_id, room_no, total_amount, total_days, ward | 400, 404, 409 |
| GET | `/api/bed/config` | hospital user | patients.read | - | - | - |
| POST | `/api/bed/config` | hospital user | patients.write | - | capacity | - |
| GET | `/api/bed/history` | hospital user | patients.read | patient_id? | - | - |
| GET | `/api/bed/occupancy` | hospital user | patients.read | - | - | - |
| POST | `/api/bed/release/{allocation_id}` | hospital user | patients.write | - | - | - |
| GET | `/api/bed/requests` | hospital user | patients.read | - | - | - |
| GET | `/api/beds` | hospital user | patients.read | ward?, status? | - | - |
| POST | `/api/beds` | hospital user | patients.write | - | bed_no, bed_type, daily_rate, notes, room_no, ward | 400 |
| POST | `/api/beds/status` | hospital user | patients.write | - | bed_no, status, ward | 400 |
| DELETE | `/api/beds/{bed_id}` | hospital user | patients.write | - | - | 400 |
| DELETE | `/api/certificates/{certificate_id}` | hospital user | patients.write | - | - | 404 |
| GET | `/api/employees` | hospital user | admin.users.read | - | - | - |
| POST | `/api/employees` | hospital user | admin.users.create | - | access_role, role, user_type | 400 |
| GET | `/api/employees/search` | hospital user | admin.users.read | q? | - | - |
| GET | `/api/employees/stats` | hospital user | admin.users.read | - | - | - |
| DELETE | `/api/employees/{employee_id}` | hospital user | admin.users.deactivate | - | - | 404, 409 |
| GET | `/api/employees/{employee_id}` | hospital user | admin.users.read | - | - | 404 |
| PUT | `/api/employees/{employee_id}` | hospital user | admin.users.update | - | access_role, status | 400, 404, 409 |
| POST | `/api/employees/{employee_id}/activate` | hospital user | admin.users.deactivate | - | - | 404 |
| POST | `/api/employees/{employee_id}/deactivate` | hospital user | admin.users.deactivate | - | - | 404, 409 |
| GET | `/api/employees/{employee_id}/password` | hospital user | hospital Super Admin | - | - | 403, 404, 409 |
| POST | `/api/employees/{employee_id}/reset-password` | hospital user | hospital Super Admin | - | new_password | 400, 404, 409 |
| GET | `/api/encounters` | hospital user | patients.read | encounter_type?, active_only? | - | - |
| POST | `/api/encounters/{encounter_id}/disposition` | hospital user | patients.write | - | **disposition**, notes | 400 |
| POST | `/api/encounters/{encounter_id}/triage` | hospital user | patients.write | - | **triage_priority** | - |
| GET | `/api/nursing/care-logs` | hospital user | patients.read | patient_id?, admission_id? | - | - |
| POST | `/api/nursing/care-logs` | hospital user | patients.write | - | **activity**, **patient_id** | - |
| GET | `/api/patients/{patient_id}/beds` | hospital user | patients.read | active_only? | - | - |
| POST | `/api/patients/{patient_id}/beds` | hospital user | patients.write | - | **admission_id**, **bed_no**, **room_no**, status, **ward** | 409 |
| GET | `/api/patients/{patient_id}/certificates` | hospital user | patients.read | - | - | - |
| POST | `/api/patients/{patient_id}/certificates` | hospital user | patients.write | - | admission_id, **body**, **certificate_type**, **title** | - |
| GET | `/api/patients/{patient_id}/encounters` | hospital user | patients.read | - | - | - |
| POST | `/api/patients/{patient_id}/encounters` | hospital user | patients.write | - | appointment_id, attendant_name, attending_doctor, chief_complaint, **encounter_type**, insurance_policy_no, insurance_provider, is_accident, referral_name, referral_source, status, triage_priority | - |
| GET | `/api/patients/{patient_id}/medications` | hospital user | patients.read | pending_only? | - | - |
| POST | `/api/patients/{patient_id}/medications` | hospital user | patients.write | - | administered, alert_enabled, dosage, **medicine_name**, notes, schedule_time | - |
| GET | `/api/patients/{patient_id}/movements` | hospital user | patients.read | - | - | - |
| POST | `/api/patients/{patient_id}/movements` | hospital user | patients.write | - | admission_id, from_department, **to_department** | - |
| GET | `/api/patients/{patient_id}/notes` | hospital user | patients.read | - | - | - |
| POST | `/api/patients/{patient_id}/notes` | hospital user | patients.write | - | admission_id, doctor_name, **note**, treatment_plan | - |
| GET | `/api/patients/{patient_id}/vitals` | hospital user | patients.read | admission_id? | - | - |
| POST | `/api/patients/{patient_id}/vitals` | hospital user | patients.write | - | admission_id, chief_complaint, encounter_id | 400 |

## lab-orders

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/diag/home-visits` | hospital user | diag.read | visit_status?, date_from?, date_to?, q? | - | - |
| POST | `/api/diag/home-visits/{order_id}/cancel` | hospital user | diag.order | - | reason, refund_mode | - |
| POST | `/api/diag/home-visits/{order_id}/collect` | hospital user | diag.specimen | - | - | - |
| POST | `/api/diag/home-visits/{order_id}/receive` | hospital user | diag.specimen | - | - | - |
| POST | `/api/diag/home-visits/{order_id}/reschedule` | hospital user | diag.order | - | - | - |
| POST | `/api/diag/lab/items/{item_id}/results/import` | hospital user | diag.result | - | file upload | 400, 404 |
| GET | `/api/diag/order-history` | hospital user | diag.read | service_type?, date_from?, date_to?, q?, status?, payment_mode?, page?, page_size? | - | 400 |
| POST | `/api/diag/order-items/{item_id}/assign-vendor` | hospital user | diag.specimen | - | vendor_id | 400 |
| GET | `/api/diag/routing/pending-vendor` | hospital user | diag.read | - | - | - |
| POST | `/api/diag/service-orders` | hospital user | diag.order | - | outsource_vendor_id, patient_id, service_type | - |
| GET | `/api/diag/services/{service_id}/routing` | hospital user | diag.read | - | - | 404 |
| PUT | `/api/diag/services/{service_id}/routing` | hospital user | diag.catalogue | - | equipment_ids, preferred_vendor_id | 400 |
| GET | `/api/diag/settings` | hospital user | diag.read | - | - | - |
| PUT | `/api/diag/settings` | hospital user | diag.catalogue | - | - | - |
| GET | `/api/diag/vendor-rates` | hospital user | diag.catalogue | vendor_id?, service_id? | - | - |
| PUT | `/api/diag/vendor-rates` | hospital user | diag.catalogue | - | cost, service_id, vendor_id | 400 |

## lab-ot-accounts-hr

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/accounts/doctors` | hospital user | accounts.read | doctor_name? | - | - |
| GET | `/api/audit/logs` | hospital user | audit.read | module?, limit? | - | - |
| GET | `/api/lab/diagnostics` | hospital user | lab.read | patient_id?, doctor_name? | - | - |

## nursing

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/nursing/assignments` | hospital user | patients.read | mine? | - | - |
| POST | `/api/nursing/assignments` | hospital user | patients.write | - | admission_id, nurse_username, priority, shift | 400 |
| POST | `/api/nursing/assignments/{assignment_id}/end` | hospital user | patients.write | - | - | 404 |
| GET | `/api/nursing/workload` | hospital user | patients.read | date? | - | - |

## organization

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| POST | `/api/org/auth/change-password` | organization admin | - | - | current_password, new_password | 400 |
| POST | `/api/org/auth/login` | public | - | - | password, username | 401, 403 |
| POST | `/api/org/auth/logout` | public | - | - | - | - |
| GET | `/api/org/auth/me` | organization admin | - | - | - | - |
| GET | `/api/org/hospitals` | organization admin | - | - | - | - |
| POST | `/api/org/hospitals/{hospital_code}/open` | organization admin | - | - | - | 403, 409 |
| GET | `/api/org/reports/summary` | organization admin | - | hospital_id?, from?, to? | - | 400, 403 |

## patient-history

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/patients/{patient_id}/module-history/{module}` | hospital user | patients.read | - | - | 400, 403, 404 |

## patient-portal

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| POST | `/api/patient-portal/activation/complete` | public | - | - | accept_terms, confirm_password, password, token | 400 |
| POST | `/api/patient-portal/activation/inspect` | public | - | - | token | 400 |
| POST | `/api/patient-portal/activation/link` | public | - | - | accept_terms, login_id, password, token | 400, 401, 403 |
| POST | `/api/patient-portal/auth/change-password` | patient portal | - | - | confirm_password, current_password, new_password | 400 |
| POST | `/api/patient-portal/auth/login` | public | - | - | login_id, password | 401, 403 |
| POST | `/api/patient-portal/auth/logout` | public | - | - | - | - |
| POST | `/api/patient-portal/auth/select-patient` | public | - | - | **account_id**, selection_token | 401, 403 |
| GET | `/api/patient-portal/bills` | patient portal | - | - | - | - |
| GET | `/api/patient-portal/dashboard` | patient portal | - | - | - | - |
| GET | `/api/patient-portal/hospitals` | patient portal | - | - | - | - |
| GET | `/api/patient-portal/me` | patient portal | - | - | - | - |
| GET | `/api/patient-portal/prescriptions` | patient portal | - | - | - | - |
| GET | `/api/patient-portal/prescriptions/{prescription_id}` | patient portal | - | download? | - | - |
| GET | `/api/patient-portal/prescriptions/{prescription_id}/pdf` | patient portal | - | - | - | - |
| GET | `/api/patient-portal/records/{kind}` | patient portal | - | - | - | 404 |
| POST | `/api/patient-portal/reset/complete` | public | - | - | confirm_password, password, token | 400 |
| POST | `/api/patient-portal/reset/inspect` | public | - | - | token | 400 |
| POST | `/api/patient-portal/sessions/revoke-others` | patient portal | - | - | - | - |
| GET | `/api/patient-portal/staff/visibility` | hospital user | patients.read | - | - | - |
| PUT | `/api/patient-portal/staff/visibility` | hospital user | patients.write | - | bill_options, detail_fields, sections | - |
| GET | `/api/patient-portal/surveys` | patient portal | - | - | - | - |
| GET | `/api/patient-portal/surveys/{request_id}` | patient portal | - | - | - | 404 |
| POST | `/api/patient-portal/surveys/{request_id}/respond` | patient portal | - | - | answers, comments, overall_rating | 400 |
| POST | `/api/patient-portal/switch-hospital` | patient portal | - | - | hospital_id | 403 |
| GET | `/api/patient-portal/visibility` | patient portal | - | - | - | - |

## patient-portal-staff

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/patients/{patient_id}/portal` | hospital user | patients.read | - | - | - |
| POST | `/api/patients/{patient_id}/portal/activation` | hospital user | patients.write | - | - | 403, 409 |
| DELETE | `/api/patients/{patient_id}/portal/activation/{token_id}` | hospital user | patients.write | - | - | 404 |
| POST | `/api/patients/{patient_id}/portal/password-reset` | hospital user | patients.write | - | identity_verified | 400, 409 |
| POST | `/api/patients/{patient_id}/portal/revoke` | hospital user | hospital Super Admin | - | - | 404 |

## patient-reach

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/reach/survey-reports` | hospital user | reach.read | date_from?, date_to?, template_id?, survey_type?, doctor?, department? | - | - |
| POST | `/api/reach/survey-responses` | hospital user | reach.write | - | overall_rating | - |
| DELETE | `/api/reach/survey-responses/{response_id}` | hospital user | reach.write | - | - | 404 |
| GET | `/api/reach/survey-summary` | hospital user | reach.read | patient_id?, template_id? | - | - |
| GET | `/api/reach/survey-templates` | hospital user | reach.read | status?, survey_type?, q? | - | - |
| POST | `/api/reach/survey-templates` | hospital user | reach.write | - | name | - |
| DELETE | `/api/reach/survey-templates/{template_id}` | hospital user | reach.write | - | - | 404 |
| GET | `/api/reach/survey-templates/{template_id}` | hospital user | reach.read | - | - | 404 |
| PUT | `/api/reach/survey-templates/{template_id}` | hospital user | reach.write | - | name | 404 |
| POST | `/api/reach/survey-templates/{template_id}/duplicate` | hospital user | reach.write | - | - | 404 |
| PUT | `/api/reach/survey-templates/{template_id}/status` | hospital user | reach.write | - | status | 404 |
| GET | `/api/reach/surveys` | hospital user | reach.read | status?, q?, template_id?, patient_id?, survey_type?, rating?, date_from?, date_to?, limit?, offset? | - | - |
| POST | `/api/reach/surveys` | hospital user | reach.write | - | template_id | - |
| GET | `/api/reach/surveys/export.xlsx` | hospital user | reach.read | status?, q?, template_id?, patient_id?, survey_type?, rating?, date_from?, date_to? | - | - |
| GET | `/api/reach/surveys/{request_id}` | hospital user | reach.read | - | - | 404 |
| POST | `/api/reach/surveys/{request_id}/cancel` | hospital user | reach.write | - | - | 404 |
| POST | `/api/reach/surveys/{request_id}/mark-sent` | hospital user | reach.write | - | - | 404 |
| GET | `/api/reach/whatsapp-messages` | hospital user | reach.read | patient_id?, purpose?, limit? | - | - |
| POST | `/api/reach/whatsapp-messages` | hospital user | reach.write | - | - | - |
| GET | `/api/reach/whatsapp-templates` | hospital user | reach.read | category?, active_only?, q? | - | - |
| POST | `/api/reach/whatsapp-templates` | hospital user | reach.write | - | name | - |
| DELETE | `/api/reach/whatsapp-templates/{template_id}` | hospital user | reach.write | - | - | 404 |
| PUT | `/api/reach/whatsapp-templates/{template_id}` | hospital user | reach.write | - | name | 404 |

## patients

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| PUT | `/api/admissions/{admission_id}/payer` | hospital user | patients.write | - | - | 400, 404, 409 |
| GET | `/api/discharge-summaries/{summary_id}` | hospital user | patients.read | - | - | 404 |
| GET | `/api/discharge-summaries/{summary_id}/versions/{version}` | hospital user | patients.read | - | - | 404 |
| POST | `/api/discharge-summaries/{summary_id}/{action}` | hospital user | patients.read | - | expected_version, note | 403, 404 |
| DELETE | `/api/documents/{document_id}` | hospital user | patients.write | - | - | 404 |
| GET | `/api/documents/{document_id}/file` | hospital user | patients.read | - | - | 404 |
| POST | `/api/documents/{document_id}/ocr` | hospital user | patients.write | - | language | 400, 404 |
| GET | `/api/export/patients/csv` | hospital user | patients.read | q? | - | - |
| POST | `/api/export/pdf` | hospital user | patients.read | - | date, doc_type, ocr_text, patient_name | - |
| POST | `/api/export/word` | hospital user | patients.read | - | date, doc_type, ocr_text, patient_name | - |
| GET | `/api/insurance-providers` | hospital user | - | - | - | - |
| POST | `/api/insurance-providers` | hospital user | patients.write | - | contact_person, contact_phone, contact_phone_country_code, **name**, notes | 400, 409 |
| POST | `/api/ocr` | hospital user | patients.write | - | file upload | - |
| GET | `/api/patients` | hospital user | patients.read | q?, visit_status? | - | - |
| POST | `/api/patients` | hospital user | patients.write | - | address, age, allergies, dob, email, emergency_contact, emergency_relation, gender, height, insurance_policy_no, insurance_provider, last_name, marital_status, middle_name, name, nationality, no_known_allergies, pregnant, registered_at, symptoms, visit_type, weight | 400, 409 |
| GET | `/api/patients/next-id` | hospital user | - | - | - | - |
| DELETE | `/api/patients/{patient_id}` | hospital user | patients.delete | - | - | 403, 404, 409 |
| GET | `/api/patients/{patient_id}` | hospital user | patients.read | - | - | 404 |
| PUT | `/api/patients/{patient_id}` | hospital user | patients.write | - | allergies, allergy_status, emergency_country_code, emergency_mobile, family_country_code, family_mobile, no_known_allergies, phone, phone_country_code | 400, 500 |
| GET | `/api/patients/{patient_id}/active-admission` | hospital user | patients.read | - | - | - |
| GET | `/api/patients/{patient_id}/admissions` | hospital user | patients.read | - | - | - |
| POST | `/api/patients/{patient_id}/admissions` | hospital user | patients.write | - | doctor_name, notes, payment_mode, review_fee | 400, 409 |
| GET | `/api/patients/{patient_id}/discharge-summaries` | hospital user | patients.read | - | - | 404 |
| GET | `/api/patients/{patient_id}/discharge-summary` | hospital user | patients.read | encounter_type?, encounter_id? | - | - |
| PUT | `/api/patients/{patient_id}/discharge-summary` | hospital user | patients.write | - | **content**, **encounter_id**, **encounter_type** | - |
| POST | `/api/patients/{patient_id}/discharge-summary/generate` | hospital user | patients.read | - | encounter_id, encounter_type | 400, 502 |
| GET | `/api/patients/{patient_id}/documents` | hospital user | patients.read | - | - | - |
| POST | `/api/patients/{patient_id}/documents` | hospital user | patients.write | - | file upload | 400 |
| GET | `/api/patients/{patient_id}/journey` | hospital user | patients.read | encounter_type?, encounter_id? | - | 404 |
| GET | `/api/patients/{patient_id}/last-consultation` | hospital user | patients.read | - | - | - |
| PUT | `/api/patients/{patient_id}/registration-date` | hospital user | patients.write | - | registered_at | - |
| POST | `/api/patients/{patient_id}/verify-insurance` | hospital user | pharmacy.dispense | - | reference | 400, 404 |

## pharmacy

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| POST | `/api/pharmacy/dispense` | hospital user | pharmacy.dispense | - | items | 400 |
| GET | `/api/pharmacy/goods-receipts` | hospital user | pharmacy.read | - | - | - |
| POST | `/api/pharmacy/goods-receipts` | hospital user | pharmacy.receive | - | items, supplier_id | 400 |
| POST | `/api/pharmacy/goods-receipts/import` | hospital user | pharmacy.receive | - | file upload | - |
| POST | `/api/pharmacy/goods-receipts/ocr` | hospital user | pharmacy.receive | - | file upload | - |
| POST | `/api/pharmacy/goods-receipts/{grn_id}/verify` | hospital user | pharmacy.receive | - | - | 400 |
| GET | `/api/pharmacy/insurance-cases` | hospital user | pharmacy.read | invoice_id?, status? | - | - |
| PUT | `/api/pharmacy/insurance-cases/{claim_id}` | hospital user | pharmacy.settle | - | - | 404 |
| POST | `/api/pharmacy/insurance-cases/{claim_id}/close` | hospital user | pharmacy.settle | - | outcome, reason | 400, 404 |
| POST | `/api/pharmacy/insurance-cases/{claim_id}/settle` | hospital user | pharmacy.settle | - | **amount**, payment_mode, reference | 400, 404, 409 |
| GET | `/api/pharmacy/insurance-claims` | hospital user | pharmacy.read | status? | - | - |
| GET | `/api/pharmacy/invoices` | hospital user | pharmacy.read | patient_id?, payment_status?, search?, limit? | - | - |
| GET | `/api/pharmacy/invoices/{invoice_id}` | hospital user | pharmacy.read | - | - | 404 |
| POST | `/api/pharmacy/invoices/{invoice_id}/payment` | hospital user | pharmacy.collect | - | **amount**, **payment_mode** | 400, 404 |
| GET | `/api/pharmacy/invoices/{invoice_id}/payments` | hospital user | pharmacy.read | - | - | - |
| POST | `/api/pharmacy/invoices/{invoice_id}/payments` | hospital user | pharmacy.collect | - | **amount**, **payment_mode** | 400, 404 |
| GET | `/api/pharmacy/medicines` | hospital user | pharmacy.read | active_only? | - | - |
| POST | `/api/pharmacy/medicines` | hospital user | pharmacy.write | - | **name** | - |
| PUT | `/api/pharmacy/medicines/{medicine_id}` | hospital user | pharmacy.write | - | - | 404 |
| GET | `/api/pharmacy/prescription-scans` | hospital user | pharmacy.read | - | - | - |
| GET | `/api/pharmacy/prescriptions` | hospital user | pharmacy.read | status? | - | - |
| POST | `/api/pharmacy/prescriptions/{prescription_id}/dismiss` | hospital user | pharmacy.dispense | - | - | 400 |
| GET | `/api/pharmacy/profit-analysis` | hospital user | pharmacy.report | from_date?, to_date?, q?, group_by?, group_value?, sort_by?, sort_dir?, page?, page_size? | - | 400 |
| GET | `/api/pharmacy/purchase-orders` | hospital user | pharmacy.read | status? | - | - |
| POST | `/api/pharmacy/purchase-orders` | hospital user | pharmacy.write | - | **medicine_name**, **quantity**, **unit_cost** | - |
| DELETE | `/api/pharmacy/purchase-orders/{purchase_id}` | hospital user | pharmacy.write | - | - | 404 |
| PUT | `/api/pharmacy/purchase-orders/{purchase_id}` | hospital user | pharmacy.write | - | - | 404 |
| GET | `/api/pharmacy/purchase-requests` | hospital user | pharmacy.read | status? | - | - |
| POST | `/api/pharmacy/purchase-requests` | hospital user | pharmacy.write | - | items, preferred_supplier_id, supplier_id | 400 |
| POST | `/api/pharmacy/purchase-requests/{pr_id}/approve` | hospital user | pharmacy.write | - | supplier_id | 400 |
| POST | `/api/pharmacy/purchase-requests/{pr_id}/reject` | hospital user | pharmacy.write | - | reason | 400 |
| POST | `/api/pharmacy/purchase-requests/{pr_id}/status` | hospital user | pharmacy.write | - | reason, status | 400 |
| GET | `/api/pharmacy/returns` | hospital user | pharmacy.read | status?, admission_id?, patient_id? | - | - |
| POST | `/api/pharmacy/returns` | hospital user | pharmacy.return | - | **original_sale_id**, **quantity**, **reason** | 400 |
| GET | `/api/pharmacy/returns/{return_id}/credit-note` | hospital user | pharmacy.read | - | - | 404 |
| POST | `/api/pharmacy/returns/{return_id}/reject` | hospital user | pharmacy.return | - | reason | 400 |
| POST | `/api/pharmacy/returns/{return_id}/release` | hospital user | pharmacy.return | - | - | 400 |
| GET | `/api/pharmacy/sales` | hospital user | pharmacy.read | medicine_name?, patient_id?, invoice_id?, admission_id?, billing_type?, from_date?, to_date?, q?, customer? | - | - |
| GET | `/api/pharmacy/settings` | hospital user | pharmacy.read | - | - | - |
| PUT | `/api/pharmacy/settings` | hospital user | pharmacy.write | - | dosage_forms, store_locations | 400 |
| GET | `/api/pharmacy/stock` | hospital user | pharmacy.read | stock_source? | - | - |
| POST | `/api/pharmacy/stock` | hospital user | pharmacy.receive | - | **medicine_name** | 400 |
| POST | `/api/pharmacy/stock/adjust` | hospital user | pharmacy.adjust | - | **delta_qty**, **pharmacy_inventory_id**, **reason** | 400 |
| GET | `/api/pharmacy/stock/adjustments` | hospital user | pharmacy.read | - | - | - |
| GET | `/api/pharmacy/stock/ledger` | hospital user | pharmacy.report | stock_source?, medicine_name? | - | - |
| POST | `/api/pharmacy/stock/{batch_id}/classify-source` | hospital user | pharmacy.adjust | - | **stock_source** | 400 |
| DELETE | `/api/pharmacy/stock/{item_id}` | hospital user | pharmacy.write | - | - | 404 |
| GET | `/api/pharmacy/summary` | hospital user | pharmacy.read | - | - | - |
| GET | `/api/pharmacy/suppliers` | hospital user | pharmacy.read | - | - | - |
| POST | `/api/pharmacy/suppliers` | hospital user | pharmacy.write | - | **supplier_name** | - |
| DELETE | `/api/pharmacy/suppliers/{supplier_id}` | hospital user | pharmacy.write | - | - | 404 |
| PUT | `/api/pharmacy/suppliers/{supplier_id}` | hospital user | pharmacy.write | - | - | 404 |
| GET | `/api/pharmacy/suppliers/{supplier_id}/ledger` | hospital user | pharmacy.read | - | - | 404 |
| POST | `/api/pharmacy/suppliers/{supplier_id}/payments` | hospital user | pharmacy.write | - | amount, payment_mode | 400, 404 |
| PUT | `/api/pharmacy/ward-indent-items/{item_id}` | hospital user | pharmacy.write | - | - | 400 |
| POST | `/api/pharmacy/ward-indent-items/{item_id}/cancel` | hospital user | pharmacy.write | - | **reason** | 400 |
| GET | `/api/pharmacy/ward-indents` | hospital user | pharmacy.read | status?, ward?, patient_id?, admission_id? | - | - |
| POST | `/api/pharmacy/ward-indents` | hospital user | pharmacy.write | - | **items**, **patient_id** | 400 |
| POST | `/api/pharmacy/ward-indents/{indent_id}/dispense` | hospital user | pharmacy.dispense | - | billing_type, indent_id, items | 400 |

## platform

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/platform/admins` | platform admin | root platform admin | - | - | - |
| POST | `/api/platform/admins` | platform admin | root platform admin | - | email, full_name, is_root, password, username | 400, 409 |
| POST | `/api/platform/admins/{admin_id}/activate` | platform admin | root platform admin | - | - | 404 |
| POST | `/api/platform/admins/{admin_id}/deactivate` | platform admin | root platform admin | - | - | 404, 409 |
| POST | `/api/platform/admins/{admin_id}/reset-password` | platform admin | root platform admin | - | new_password | 400, 404 |
| GET | `/api/platform/audit-log` | platform admin | - | limit?, before_id?, hospital_code? | - | - |
| POST | `/api/platform/auth/change-password` | platform admin | - | - | current_password, new_password | 400 |
| POST | `/api/platform/auth/login` | public | - | - | password, username | 401, 403 |
| POST | `/api/platform/auth/logout` | public | - | - | - | - |
| GET | `/api/platform/auth/me` | platform admin | - | - | - | - |
| GET | `/api/platform/hospitals` | platform admin | - | - | - | - |
| POST | `/api/platform/hospitals` | platform admin | - | - | admin, hospital_code, modules, name, uhid_format | 400, 500 |
| PATCH | `/api/platform/hospitals/{hospital_code}` | platform admin | - | - | name | 400 |
| POST | `/api/platform/hospitals/{hospital_code}/admin` | platform admin | - | - | username | - |
| POST | `/api/platform/hospitals/{hospital_code}/admin/reset-password` | platform admin | - | - | new_password, username | 400 |
| POST | `/api/platform/hospitals/{hospital_code}/backup` | platform admin | root platform admin | - | - | 409 |
| GET | `/api/platform/hospitals/{hospital_code}/backups` | platform admin | root platform admin | - | - | - |
| POST | `/api/platform/hospitals/{hospital_code}/delete` | platform admin | root platform admin | - | confirm_code | 400, 409 |
| POST | `/api/platform/hospitals/{hospital_code}/disable` | platform admin | - | - | - | - |
| POST | `/api/platform/hospitals/{hospital_code}/enable` | platform admin | - | - | - | - |
| PUT | `/api/platform/hospitals/{hospital_code}/modules` | platform admin | - | - | modules | 400 |
| POST | `/api/platform/hospitals/{hospital_code}/restore` | platform admin | root platform admin | - | file | 409 |
| POST | `/api/platform/hospitals/{hospital_code}/restore/promote` | platform admin | root platform admin | - | restored_db | 409 |
| DELETE | `/api/platform/hospitals/{hospital_code}/whatsapp` | platform admin | - | - | - | - |
| GET | `/api/platform/hospitals/{hospital_code}/whatsapp` | platform admin | - | - | - | - |
| PUT | `/api/platform/hospitals/{hospital_code}/whatsapp` | platform admin | - | - | access_token | 400 |
| POST | `/api/platform/hospitals/{hospital_code}/whatsapp/check` | platform admin | - | - | - | 400, 502 |
| POST | `/api/platform/hospitals/{hospital_code}/whatsapp/test` | platform admin | - | - | language, template, to | 400, 502 |
| GET | `/api/platform/modules` | platform admin | - | - | - | - |
| GET | `/api/platform/organizations` | platform admin | - | - | - | - |
| POST | `/api/platform/organizations` | platform admin | - | - | code, name | 400, 409 |
| POST | `/api/platform/organizations/{org_id}/admins` | platform admin | - | - | email, full_name, hospital_ids, password, username | 400, 409 |
| PUT | `/api/platform/organizations/{org_id}/admins/{admin_id}/hospitals` | platform admin | - | - | hospital_ids | 400, 404 |
| POST | `/api/platform/organizations/{org_id}/admins/{admin_id}/{action}` | platform admin | - | - | new_password | 400, 404 |
| POST | `/api/platform/organizations/{org_id}/hospitals` | platform admin | - | - | hospital_code | 409 |
| DELETE | `/api/platform/organizations/{org_id}/hospitals/{hospital_code}` | platform admin | - | - | - | - |
| GET | `/api/platform/tenant-isolation` | platform admin | - | - | - | - |

## pre-bookings

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/pre-bookings` | hospital user | patients.read | date?, month?, status?, q? | - | - |
| POST | `/api/pre-bookings` | hospital user | patients.write | - | age, appointment_date, appointment_time, country_code, department, dob, doctor_name, email, gender, mobile, name, patient_id, patient_name, phone, phone_country_code, reason | 400 |
| DELETE | `/api/pre-bookings/{pre_booking_id}` | hospital user | patients.write | hard_delete? | - | 404 |
| GET | `/api/pre-bookings/{pre_booking_id}` | hospital user | patients.read | - | - | 404 |
| PUT | `/api/pre-bookings/{pre_booking_id}` | hospital user | patients.write | - | age, appointment_date, appointment_time, department, dob, doctor_name, email, patient_name, phone, phone_country_code, reason, status | 400, 404 |
| PUT | `/api/pre-bookings/{pre_booking_id}/convert` | hospital user | patients.write | - | appointment_id, patient_id | 400, 404 |

## reports

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/api/dashboard/export/csv` | hospital user | hospital overview (Admin, Super Admin or Analysis access) | - | payment_summary, revenue | 500 |
| GET | `/api/dashboard/export/excel` | hospital user | hospital overview (Admin, Super Admin or Analysis access) | - | payment_summary, revenue | 500 |
| GET | `/api/dashboard/export/pdf` | hospital user | hospital overview (Admin, Super Admin or Analysis access) | - | generated_at | 500 |
| GET | `/api/dashboard/print/pdf` | hospital user | hospital overview (Admin, Super Admin or Analysis access) | - | - | - |
| GET | `/api/reports/export/csv` | hospital user | reports.read | - | - | - |
| GET | `/api/reports/export/pdf` | hospital user | reports.read | - | - | - |
| POST | `/api/reports/export/pdf` | hospital user | - | - | sections | - |
| GET | `/api/reports/export/word` | hospital user | reports.read | - | - | - |
| GET | `/api/reports/live-summary` | hospital user | reports.read | period? | - | - |
| GET | `/api/reports/overview` | hospital user | reports.read | - | - | 500 |
| GET | `/api/reports/patient-history` | hospital user | reports.read | date?, type?, value? | - | - |
| GET | `/api/reports/revenue-summary` | hospital user | reports.read | date? | - | - |
| POST | `/api/share/upload` | hospital user | - | - | file upload | - |
| GET | `/api/share/view/{share_token}` | public | - | - | - | 404 |

## system

| Method | Path | Who | Needs | Query | Body fields (**required**) | Errors |
|---|---|---|---|---|---|---|
| GET | `/` | public | - | - | - | - |
| GET | `/health` | public | - | - | - | - |
