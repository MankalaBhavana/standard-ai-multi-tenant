# API test findings

Run of 30 December 2026: 487 API operations, 1,931 requests in each of Newman and Bruno. **All passed**, after the
server errors below were fixed. Response codes and each check are in `REPORT.md`.

## Passed

* All hand-written flows: sign-in, patients, appointments, prescriptions, admissions, billing, refunds, pharmacy and
  credit notes, including duplicate requests.
* Isolation: a second hospital could not see or pay the first hospital's records, and a doctor could not open another
  doctor's patient.
* Sign-in and permission refusals on the generated checks.

## Fixed: server errors on bad input

The first run had 53 requests, on 43 operations, answering `500` to missing or wrong-typed input. They now answer
`400`:

* Text, number and list fields are checked before use, and the message names the field (`backend/input_checks.py`).
* A value the database refuses (a word where a number or date belongs) is answered with a general "wrong format"
  message (`backend/main.py`).

## To review: invalid input that was accepted

`REPORT.md` lists 32 requests that sent `-1` or `not-a-valid-value` in every field and succeeded. Many are harmless
free text. Check those that hold amounts or clinical values first, such as insurance claims, purchase orders and
patient vitals. What each one saved was not examined.

## Limits

A successful call with real data is exercised only by the hand-written flows. Signed-in patient portal and
organization admin calls, file uploads with a file, online payments and WhatsApp are not exercised.
