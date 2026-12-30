# API test report

Run on 2026-12-30 16:23. 487 API operations.

| Runner | Requests | Checks | Passed requests | Failed requests |
|---|---|---|---|---|
| Newman | 1931 | 1946 | 1931 | 0 |
| Bruno | 1931 | 1946 | 1931 | 0 |

## Newman: response codes

| Code | Requests |
|---|---|
| 200 | 262 |
| 400 | 344 |
| 401 | 521 |
| 403 | 335 |
| 404 | 233 |
| 405 | 1 |
| 409 | 16 |
| 422 | 203 |
| 502 | 2 |
| 503 | 14 |

## Newman: failures (0)

None.

## Bruno: response codes

| Code | Requests |
|---|---|
| 200 | 260 |
| 400 | 344 |
| 401 | 521 |
| 403 | 335 |
| 404 | 233 |
| 405 | 1 |
| 409 | 18 |
| 422 | 203 |
| 502 | 2 |
| 503 | 14 |

## Bruno: failures (0)

None.

## Writes that succeeded with invalid input (32)

Not counted as failures, because only server errors fail these checks. Each one is worth a look: the request sent `-1` or `not-a-valid-value` in every field and the server answered with success.

* negative numbers - POST /api/bed/config
* negative numbers - POST /api/billing/claims
* negative numbers - POST /api/diag/qc/runs/{run_id}/review
* negative numbers - POST /api/emar/indent-items/{indent_item_id}/discontinue
* negative numbers - POST /api/patients/{patient_id}/beds
* negative numbers - POST /api/patients/{patient_id}/movements
* negative numbers - POST /api/patients/{patient_id}/notes
* negative numbers - POST /api/patients/{patient_id}/vitals
* negative numbers - POST /api/pharmacy/medicines
* negative numbers - POST /api/pharmacy/purchase-orders
* negative numbers - POST /api/pharmacy/suppliers
* negative numbers - POST /api/registration/consents
* negative numbers - POST /api/registration/departments
* negative numbers - POST /api/registration/insurance
* wrong values - POST /api/beds/status
* wrong values - POST /api/diag/equipment
* wrong values - POST /api/diag/packages
* wrong values - POST /api/diag/qc/runs/{run_id}/review
* wrong values - POST /api/diag/reagent-lots
* wrong values - POST /api/emar/indent-items/{indent_item_id}/discontinue
* wrong values - POST /api/export/pdf
* wrong values - POST /api/export/word
* wrong values - POST /api/insurance-providers
* wrong values - POST /api/nursing/care-logs
* wrong values - POST /api/patients/{patient_id}/vitals
* wrong values - POST /api/pharmacy/medicines
* wrong values - POST /api/pharmacy/suppliers
* wrong values - POST /api/platform/admins
* wrong values - POST /api/platform/organizations
* wrong values - POST /api/registration/consents
* wrong values - POST /api/registration/departments
* wrong values - POST /api/registration/insurance

## What these tests do not show

* Every operation is checked for sign-in, and writes are checked with missing or wrong input. A successful call with real data is exercised only by the scenarios (sign-in, patients, appointments, prescriptions, admissions, billing, refunds, pharmacy, isolation).
* Signed-in patient portal and organization admin calls are not exercised; only their refusals are.
* File uploads are sent without a file. Online payments and WhatsApp are not configured, so nothing outside this computer is called.
* 25 operations need no sign-in by design (login, share links, portal activation); ENDPOINTS.md marks them `public`.
