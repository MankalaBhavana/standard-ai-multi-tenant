# Load test findings (31 December 2026)

Full figures are in [REPORT.md](REPORT.md). One Windows laptop ran the database, the API (one worker) and the load
generator, so compare the figures with each other rather than expecting them from a server.

## Capacity on this machine

* **25 users working continuously for 10 minutes:** 12,717 requests, 1 failed, 95% answered within 1 second. Memory and
  database connections stayed level.
* **Around 50 users** throughput stops growing at about 24 requests per second.
* **100 to 200 users:** 95% of requests take up to 9-11 seconds and some time out (30 s).

## Bottlenecks, in the order I would fix them

1. **The API is a single Python process.** Most request time is spent outside the database, waiting for a thread or CPU
   (all 40 worker threads busy, API using about 1.7 cores). Running more workers is the first thing to try. It is a
   deployment change, so it has not been made, and the number of database connections must be checked with it.
2. **The patient list has no paging.** It returns every patient: 5.6 MB at 6,800 patients, 2.3 s with 12 users and 10 s
   with 200. It grows with each registration.
3. **Patient search and the list run several sub-queries per patient** (14% of all database time).
4. **Appointments are read by full scan very often** (266 million rows read in hospital A). Indexes matching the queries
   are needed.
5. **Every request costs several queries before doing its work** (hospital setting, session, user, hospital, session
   update).
6. **Sign-in is slow under load** (6 s at 200 users, 15 timeouts).

## Safety under load

* No data crossed between hospitals in any response. Of 1,044 deliberate attempts, one gave an unexpected result: a
  timeout, not a leak.
* All six same-instant collisions passed after the fixes (one bed, one bill, last units of stock, repeated dispense,
  bookings, registrations).
* A hospital with 10,000 patients registered the next one.
* No deadlocks, duplicate tokens, double-booked beds or unbalanced bills.

## Not covered

File uploads, outside services (WhatsApp, online payment, OCR, AI), a Linux server with nginx, and runs longer than
10 minutes (`python run.py --profile soak --soak-minutes 60`).
