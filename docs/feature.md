# HospAI - Application Features

Hospital management software for outpatient, emergency, inpatient, diagnostics, pharmacy and billing work, with patient engagement and multi-hospital administration.

- Notification bell on every screen (on the dashboard it sits in the header beside your profile), which blinks while an emergency patient is active: emergency patients, patients waiting for admission, for nursing staff the medicines to give to admitted patients (overdue, due now or coming in the next 24 hours), doses held, refused or missed, orders still waiting for pharmacy and each patient's latest vitals, doctors' medicines still to be issued, and out-of-stock, low-stock, expired and soon-to-expire medicines; each login sees only what it has access to, and the list refreshes by itself
- Notifications follow the login's role: a doctor sees their own patients arriving (name and ID), their emergency cases, test results and doses not given; nurses see medication alerts; reception sees arrivals and admissions waiting; pharmacists see medicine orders and stock; lab staff see tests waiting; billing staff see payments pending; administrators see everything
- Notifications can be removed one at a time or a group at a time, and brought back; a removed one returns if its situation changes, or after a day if still unresolved (removal applies to that login on that device)

## Navigation
- The side menu shows all of a user's modules on every screen, including the pharmacy screens
- On desktop screens the side menu can be collapsed to a narrow icon-only bar to give pages more room, and expanded again; the choice is remembered on that device

## 1. Dashboard
- Dashboard menu with an Overview screen showing the day's patients, collections, bed occupancy and shortcuts
- Role-based dashboards that show each user their own work
- Analytics screen for operations, finance and revenue, clinical figures and demographics, by day, week, month, year or date range
- Drill-down from a figure to the records behind it
- Export of dashboard data to PDF, CSV and Excel

## 2. OP Management

### Master Setup
- Departments and doctor scheduling with consultation fee, review fee and consultation validity
- Services price list
- Lab tests, shared with the Lab & Diagnostics Test Catalogue
- Patient name titles
- Control of what patients see in the Patient Portal
- Confirmation with full details before a doctor, service or test is added

### Pre-booking and Registration
- Appointment pre-booking and conversion of a booking into a registration
- Patient registration with a unique hospital ID (UHID), vitals and insurance provider
- Service billing from the registration screens
- Set or correct a patient's registration date and time (Super Admin, and employees given this permission)

### Queue Management
- Outpatient queue tracking by status
- The queue updates on its own within a few seconds, so a consultation started or completed by one user shows on other users' screens without reloading the page
- TV display for the waiting area

### Doctor Prescription
- Vitals and clinical assessment
- AI voice assistant: speak (words appear as you talk) or type to fill the prescription, add, change or remove medicines, get allergy warnings and undo
- Symptoms / chief complaint carried over from Queue Management, editable by the doctor and saved with the prescription
- The day's patient queue appears on the prescription screen only while a patient is under consultation
- Medicine suggestions from pharmacy stock and from past prescriptions for a diagnosis
- Lab test suggestions from the Test Catalogue, with free text for other tests
- Advice, follow-up date, live prescription preview, drafts and printing
- Send the prescription to Pharmacy and share it on WhatsApp

### Patients and Follow-up
- Patient search and detailed records
- Document upload with text reading (OCR)
- Certificates
- Follow-up and re-visit booking
- Patient 360°: one timeline of a patient's visits, vitals, prescriptions, tests, medicines and bills
- Pharmacy history, in Patient 360° and the Patient Portal, shows each purchase once: the same medicine issued more than once on a day at the same price is one line with the combined quantity
- The Patient 360° printed bill shows each charge and the payment against it together in one table
- Doctors History: the patients seen by each doctor

## 3. Emergency
- Emergency worklist with triage priority (Critical, Urgent, Non-urgent)
- Triage recording and disposition

## 4. Inpatient (IPD)
- Inpatient admission with admission types, payer details and bed allotment
- Notification of new inpatient registrations: when a patient is registered with visit type IP, staff who have Inpatient Admission see a pop-up message and a bell with the number waiting, without refreshing the page; the admission screen lists those patients so they can be admitted in one click
- Bed management: wards, bed categories, occupancy, release, cleaning and maintenance
- Inpatient list with admitted and discharged patients
- Doctor Clinicals: daily progress notes, medicine orders and transfer to another doctor; the history for the stay lists both the notes and the medicines ordered
- Nursing Station: vitals, care logs, nurse assignments and medication administration record
- Example text shown inside empty fields is faded, so it is not mistaken for an entered value
- Medication administration history: every dose given, held, refused, missed, discontinued or returned, with time, person and reason, is shown in Nursing Station and Doctor Clinicals; it also appears in Patient 360° (doses given, held, refused and missed) and in the Discharge Summary and its printout
- Discharge Summary: AI-assisted draft from the patient's records, review, approval, finalisation and version history

## 5. Lab & Diagnostics
- Department overview with order pipeline and urgent (STAT) work
- Orders and billing for in-house, external and outsourced tests, with order history
- Home visits for sample collection and partner lab assignment
- Laboratory worklist from sample collection to release, with result entry and import
- Imaging and radiology scheduling, examination and reporting
- Report review, authorisation, release and amendment
- Critical result alerts with contact and escalation
- Reports history with printing and WhatsApp sharing
- Quality control runs, equipment maintenance and reagent lots
- Test Catalogue: tests, parameters, rates, panels and packages, report templates and vendor rates

## 6. Pharmacy
- Overview of sales, cost, profit, returns and notifications
- OP and IP dispensing, including ward indents
- Medicines a doctor writes for an admitted patient (in Doctor Clinicals or Doctor Prescription) appear on that patient's IP Dispense screen without refreshing; one click adds the pending quantity to the dispense cart, using the earliest-expiry stock first, and dispensing it marks the order as issued
- Goods receipt amounts (rate, discount, MRP, sale rate, GST) can be entered or corrected afterwards, also after the stock has been added; receipts saved without a rate are marked "Amount missing"
- On OP sales, GST follows the rate entered when the stock was received (none entered means no GST), and a different GST percentage can be typed on the bill when needed
- Stock overview showing each medicine's dosage, which can be entered or changed there
- Stock by batch and expiry, stock ledger, physical count and adjustments
- Purchase requests, purchase orders and goods receipt (GRN), including invoice import and OCR
- Purchase and patient returns with credit notes
- Suppliers, supplier ledger and payments
- Insurance claims
- Sales, inventory valuation and ward consumption reports
- Profit and loss analysis
- Settings for dosage forms, categories, rack locations and label printing

## 7. Billing & Accounts
- Edit a bill's amount, discount and tax with a recorded reason (Super Admin, and employees given this permission)
- Give a discount as a percentage or a flat rupee amount on consultation booking and readmission, service bills, pharmacy OP sales, lab orders and inpatient discharge bills
- Billing overview and worklist
- Patient bills and payments, including payment across several bills and split tender; each bill shows what it is for (consultation, medicines, tests or services) along with its invoice number
- Online payment through Razorpay, when configured
- IP discharge billing that brings together stay, pharmacy, test and consultation charges
- Advances, refund requests and approvals
- See consultation fees collected by each doctor and record the salary paid to them month by month
- Reports and day close with cashier reconciliation

## 8. Patient Reach AI
- One menu entry opens the module; Survey Management, Survey Templates, WhatsApp Templates and Survey Reports are tabs inside it
- Patient outreach with WhatsApp care summaries and message history
- Patient 360° timeline for the selected patient
- Survey templates, sending surveys, recording responses and ratings
- WhatsApp message templates
- Survey reports and Excel export

## 9. Patient Portal
- Activation and password reset by QR link
- One login for family members and more than one hospital
- Prescriptions with PDF download, bills, lab and imaging reports, appointments, vitals, pharmacy purchases and admissions
- Feedback surveys
- The hospital chooses which sections and details patients can see

## 10. Administration

### Employee Management
- An Admin or Super Admin ticks who may edit bills and who may change registration date and time
- Employee logins with user type, job title, department and module or page access
- Activate, deactivate and delete employees
- The hospital Super Admin can view and reset other employees' passwords; each view and reset is audited

### Branding and Settings
- Hospital logo, header and footer on printed documents, with live preview
- Upload the logo and footer as JPG, JPEG, PNG, SVG or PDF (first page)
- Choose whether the hospital title is printed in normal or bold text
- Settings and audit trail

## 11. Platform and Multi-hospital
- Platform console to add, disable and manage hospitals and their licensed modules, choosing each screen individually
- A separate database for each hospital
- Encrypted backup and restore per hospital
- WhatsApp Business setup for each hospital: save its number and Meta account details, switch it on or off, check the connection and send a test message. Patient messages are still sent by staff from the hospital screens
- Organization portal for groups that run several hospitals, with consolidated reports
- Platform administrators and platform audit log

## 12. Security and Documents
- Role and permission based access
- Automatic session timeout
- Passwords checked against one-way hashes; viewable staff passwords are stored encrypted
- PDF, Word, CSV and Excel exports

## Notes
- AI drafting, document reading and the voice assistant need the AI model server to be running.
- Speaking to the assistant needs Chrome or Edge, an internet connection and a secure (https or localhost) address.
- Which modules a hospital sees depends on the modules enabled for it.
