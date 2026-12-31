# Browser test report (Playwright)

Run on 2026-12-31 10:07, Chromium, temporary database.

| Passed | Failed | Not run |
|---|---|---|
| 48 | 0 | 0 |

## 01-auth.spec.js

| Test | Result | Seconds |
|---|---|---|
| sign-in, sign-out and session > signs in, survives a reload and signs out | passed | 8.3 |
| sign-in, sign-out and session > refuses a wrong password | passed | 2.7 |
| sign-in, sign-out and session > refuses an unknown hospital code | passed | 2.2 |
| sign-in, sign-out and session > refuses a user of another hospital | passed | 1.4 |
| sign-in, sign-out and session > does not submit empty fields | passed | 0.8 |
| sign-in, sign-out and session > a second sign-in ends the first session | passed | 5.0 |
| role-based navigation > the administrator sees front office and administration pages | passed | 2.3 |
| role-based navigation > a view-only login is not offered registration or administration | passed | 2.0 |
| role-based navigation > a view-only login opening /employees by address cannot use it | passed | 2.7 |
| role-based navigation > a view-only login opening /add by address cannot use it | passed | 2.3 |
| role-based navigation > a view-only login opening /billing-patient-bills by address cannot use it | passed | 2.0 |

## 02-op-workflow.spec.js

| Test | Result | Seconds |
|---|---|---|
| outpatient visit from registration to payment > front office: registration shows what is missing | passed | 3.2 |
| outpatient visit from registration to payment > front office: registers the patient and books a consultation | passed | 3.7 |
| outpatient visit from registration to payment > queue: the patient is waiting and is called in | passed | 2.9 |
| outpatient visit from registration to payment > doctor: writes the prescription and completes the consultation | passed | 3.0 |
| outpatient visit from registration to payment > queue: the visit now shows as completed | passed | 2.9 |
| outpatient visit from registration to payment > pharmacy: the e-prescription arrives and is dispensed | passed | 3.2 |
| outpatient visit from registration to payment > billing: the visit and the medicines are on the patient's bills | passed | 2.8 |

## 03-ip-workflow.spec.js

| Test | Result | Seconds |
|---|---|---|
| inpatient stay from admission to discharge > admission: refuses to admit without a patient | passed | 2.3 |
| inpatient stay from admission to discharge > admission: admits the patient into a bed | passed | 3.3 |
| inpatient stay from admission to discharge > inpatient list and bed board show the admission | passed | 3.9 |
| inpatient stay from admission to discharge > nursing: records vitals | passed | 2.6 |
| inpatient stay from admission to discharge > doctor: sees the admitted patient and saves a progress note | passed | 2.9 |
| inpatient stay from admission to discharge > billing: discharge bill shows the bed and can be settled | passed | 3.2 |
| inpatient stay from admission to discharge > after discharge the bed is free and the patient is listed as discharged | passed | 3.3 |

## 04-laboratory.spec.js

| Test | Result | Seconds |
|---|---|---|
| laboratory: order, sample, result, approval, release > orders: an invoice cannot be raised with nothing selected | passed | 2.4 |
| laboratory: order, sample, result, approval, release > orders: bills a test for a registered patient | passed | 4.5 |
| laboratory: order, sample, result, approval, release > sample: identity must be confirmed, then it is collected | passed | 4.4 |
| laboratory: order, sample, result, approval, release > sample: the laboratory accepts it | passed | 2.8 |
| laboratory: order, sample, result, approval, release > results: a value outside the reference range is flagged and finalised | passed | 4.1 |
| laboratory: order, sample, result, approval, release > approval: another reviewer authorizes and releases the report | passed | 7.5 |

## 05-billing-refunds.spec.js

| Test | Result | Seconds |
|---|---|---|
| billing: advances, refunds and validation > advances: records a deposit for a registered patient | passed | 3.7 |
| billing: advances, refunds and validation > refunds: refuses a refund greater than available advance | passed | 4.0 |
| billing: advances, refunds and validation > refunds: a refund is requested, approved and paid out | passed | 4.0 |
| billing: advances, refunds and validation > billing overview and day close render without errors | passed | 2.6 |
| billing: advances, refunds and validation > pharmacy OP return: processes a return and issues a credit note | passed | 4.1 |
| billing: advances, refunds and validation > payments: the amount comes from the bill and paying it clears the balance | passed | 3.4 |

## 06-patient-portal.spec.js

| Test | Result | Seconds |
|---|---|---|
| patient portal > the QR code activates an account, once | passed | 2.7 |
| patient portal > refuses a wrong password | passed | 1.2 |
| patient portal > shows the patient their prescription and nobody else's | passed | 2.0 |
| patient portal > gives nothing without signing in | passed | 0.1 |

## 07-platform-org.spec.js

| Test | Result | Seconds |
|---|---|---|
| platform admin console > refuses wrong platform admin credentials | passed | 1.2 |
| platform admin console > signs in, navigates all tabs and signs out | passed | 5.4 |
| group console (/org) > renders the group console login and refuses bad credentials | passed | 1.3 |
| group console (/org) > signs into group console, views both hospitals and opens one | passed | 3.1 |

## 08-prebooking-ui.spec.js

| Test | Result | Seconds |
|---|---|---|
| pre-booking, search, filters and validation > pre-booking: validates required fields before booking | passed | 4.3 |
| pre-booking, search, filters and validation > pre-booking: schedules a pre-appointment and finds it in the list | passed | 2.7 |
| pre-booking, search, filters and validation > patients directory: search, filter tabs and clear work | passed | 3.0 |

Screenshots, traces of failures and each test's browser log are in `output/html` (open with `npx playwright show-report output/html`).
