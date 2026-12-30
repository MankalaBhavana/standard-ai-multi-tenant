# HospAI API tests (Bruno and Newman)

Everything used here is free and runs on your own computer. No Bruno or Postman account is needed.

## Run

Needs Python with the backend's requirements, Node.js 18 or later, and a local PostgreSQL server.

```powershell
cd api-tests
npm install
$env:API_TEST_ADMIN_URL = "postgresql://postgres:YOUR_PASSWORD@127.0.0.1:5432/postgres"
python run.py                   # Newman and Bruno
python run.py --only newman     # or bruno
```

The run creates its own database login and databases (names start with `apit_`), starts the backend on port 8010
from a temporary copy without any `.env` file, adds two test hospitals, and removes all of it at the end. It does
not open your existing databases and calls no outside service. The address must be on this computer.

## What you get

| File | Contents |
|---|---|
| `REPORT.md` | Totals, response codes and every failed check |
| `output/newman-results.csv`, `output/bruno-results.csv` | One line per request with its response code |
| `output/server.log` | Server log, with the traceback behind each 500 |
| `ENDPOINTS.md` | Every route: who may call it, inputs, errors (generated) |
| `collections/bruno/` | Bruno collection |
| `collections/hospai.postman_collection.json` | Postman collection with the same requests, used by Newman |

## Changing tests

* `python generate.py` rebuilds the collections and `ENDPOINTS.md` from the backend source. A new route gets its
  sign-in, permission and bad-input tests automatically.
* Flows with exact expected values (billing, refunds, pharmacy, isolation and so on) are in `scenarios.py`.
* Do not edit the generated collections; the next run overwrites them.

## Using the Bruno app

Open the folder `collections/bruno` and choose the `local` environment. Its values are empty: a normal run fills them
for a server that is removed afterwards. To send requests by hand, start your own **test** server, set `baseUrl`,
`codeA` and `password`, sign in, and put the `session=...` cookie in `boss`. Turn off cookie storage in Bruno, because
the requests set the `Cookie` header themselves. Never point the collection at a server holding real patient data:
it creates records, bills and refunds.
