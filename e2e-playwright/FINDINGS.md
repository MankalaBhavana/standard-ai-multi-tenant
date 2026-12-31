# Browser testing: findings

31 December 2026. 48 browser tests in Chromium, all passing after the fixes below. Test-by-test results are in
`REPORT.md`.

## Defects found and fixed

| Defect | What a user saw |
|---|---|
| Pop-up windows styled some navy buttons with dark text | **Print Invoice** after dispensing (and buttons styled the same way) was unreadable |
| IP Discharge Billing did not receive the patient's current bed | "No Bed Allocated" for an admitted patient who was in a bed and being charged for it |
| The doctor's prescription screen made a request doctors are not permitted to make, and never used the answer | A refused request (403) on every visit to the screen |
| Usernames differing only in capitals could both be created | Two accounts such as `Ravi` and `ravi` |

## What the tests cover

| Area | Checked in the browser |
|---|---|
| Sign-in and roles | Sign in and out, wrong password, unknown hospital, other hospital's user, single session, menu and direct-address limits of a view-only login |
| Outpatient, end to end | Registration, booking, queue, prescription, pharmacy dispensing, both bills paid |
| Inpatient, end to end | Admission and bed, bed board, vitals, doctor's progress note, discharge billing, bed released |
| Laboratory | Order, collection, receipt, results with analyzer, approval by a second user, release, history |
| Billing | Advance, refund over the limit refused, refund approved and paid out, payment of a bill, pharmacy return with credit note |
| Patient Portal | QR code to account, one-time use, wrong password, own prescription only |
| Platform and group | Platform Admin sign-in and tabs, group console showing both hospitals and opening one |
| Other | Pre-booking, patient list search and filters |

## Not tested in the browser

* Discharge summary drafting, voice assistant, document OCR, online payment and WhatsApp: they need outside services.
* Imaging, procedures, outsourced and home-visit lab orders.
* IP medicine dispensing and the medication chart, purchases and goods receipt, suppliers, insurance claims.
* Emergency, follow-up visits, queue TV display, Patient Reach surveys, employee management, branding, report exports.
* Browsers other than Chromium, and phone-sized screens.

Some screens are only checked to open: billing overview, day close and the Platform Admin tabs.

## Worth knowing

* The Patient Portal refuses requests from any address not in `CORS_ALLOWED_ORIGINS` (or forwarded unchanged by the
  web server). The development server does not forward the original address, so each address used to open the app
  in development, including a phone on the local network, has to be listed.
* A new hospital cannot finalise lab results until an analyzer has been added under Quality & Equipment.
