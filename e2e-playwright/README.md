# HospAI browser tests (Playwright)

Real screens, clicked and filled in Chromium, against a temporary HospAI that is created for the run and removed
afterwards. Everything used is free and runs on your own computer.

## Run

Needs Python with the backend's requirements, Node.js 18 or later, a local PostgreSQL server, and the frontend's
packages installed (`npm install` in `frontend/`).

```powershell
cd e2e-playwright
npm install
npx playwright install chromium
$env:API_TEST_ADMIN_URL = "postgresql://postgres:YOUR_PASSWORD@127.0.0.1:5432/postgres"
python run.py              # all tests
python run.py 02- 03-      # only the outpatient and inpatient journeys
```

The run uses ports 8010 (backend) and 5199 (frontend), so your own app on 8000 and 5173 is not disturbed. The
database address must be on this computer. Databases and logins it creates start with `apit_`.

## What you get

| File | Contents |
|---|---|
| `REPORT.md` | Passed and failed tests, with failure details |
| `output/html/` | Playwright report with a screenshot and browser log for each test: `npx playwright show-report output/html` |
| `output/artifacts/` | Screenshots, and a step-by-step trace for each failure |
| `output/results.json`, `output/junit.xml` | The same results for other tools |
| `output/server.log` | Backend log |

A test also fails if a page script crashes or the server answers with a 500-type error, even when the screen looks
right.

## Writing tests

`python stack.py` starts the temporary HospAI and leaves it running, so tests can be run repeatedly with
`npx playwright test`. Create an empty file `output/stop` (or press Ctrl+C) to remove it.

The `.spec.js` files in `tests/` run one at a time in name order. Records that a test needs but does not test are
created through the API (`tests/fixtures.js`).

`e2e/` in the project root is a separate, older Selenium suite that needs Docker; these tests do not use it.
