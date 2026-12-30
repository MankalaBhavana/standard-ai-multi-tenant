# Database per hospital

## Architecture (verified, not assumed)

| | |
|---|---|
| Control database (`DATABASE_URL`, e.g. `hospai`) | hospital registry (`hospitals`: code, name, status, `db_name`, per-hospital login, **encrypted** password, provisioning / migration / backup state), platform admins, organizations. **No hospital records.** |
| Hospital database (`hosp_<code>`) | everything of that hospital: users, patients, appointments, admissions, pharmacy, billing, payments, lab, radiology, HR, reports, documents' rows, admin audit log. One `hospitals` row. |
| Hospital login (`hosp_<code>_app`) | PostgreSQL role that can connect to **its** database only. `PUBLIC` and the shared application login are revoked on every hospital database. |
| Owner login (`MIGRATION_DATABASE_URL`) | creates databases/roles, runs schema upgrades, backups, moves. Never used for request handling. |
| Files | `uploads/h<ID>/<type>/…` (or the same key prefix in the bucket). Reads/deletes verify the path's namespace. Public share links carry the hospital id. |

A request is routed **before** anything is read (`tenancy.engine_for_request`): session token `h<ID>.<secret>` →
that hospital's database; public share link `/api/share/view/h<ID>.<token>` → same; otherwise the
`X-Hospital-Code` header (login) via the registry. There is **no default hospital**: no token and no code → any
database use fails with 400; an unknown code → 404; a hospital that is not `ready` → 503. The client never supplies
a database name, connection string or hospital id that is trusted.

## Environment variables

`DATABASE_URL` (runtime login, a normal role) · `MIGRATION_DATABASE_URL` (owner / superuser, can `CREATE DATABASE`/`ROLE`) ·
`HOSPITAL_SECRET_KEY` (**required in production**) · `HOSPITAL_DB_PREFIX` · `BACKUP_DIR`, `BACKUP_RETENTION`,
`BACKUP_BEFORE_MIGRATION` · `AUTO_MOVE_SHARED_HOSPITALS` · `TENANT_POOL_SIZE`, `TENANT_MAX_ENGINES`,
`TENANT_CONNECT_TIMEOUT`, `TENANT_STATEMENT_TIMEOUT_MS` · `SHARED_ACCOUNTS` · `PLATFORM_ADMIN_USERNAME/PASSWORD`
(first start only). See `backend/.env.example`.

An owner that is **not** a superuser needs `CREATEDB, CREATEROLE` and, because restoring a backup and moving a
hospital load rows with triggers off, this grant (PostgreSQL 15 or newer, run once by a superuser):

```sql
GRANT SET ON PARAMETER session_replication_role TO <owner>;
```

## Create a hospital and verify its database

1. Platform console → *Hospitals* → *Add hospital* (code, name, optional first Super Admin). The row is created
   `provisioning`; it becomes `ready` only after database, login, schema, lab catalogue and the first admin succeed.
   Any failure drops the database/login and removes the row. Repeating the request is harmless.
2. The hospital card shows: database name, size, **healthy**, provisioning state, migration state, last backup, created.
3. Verify independently (no secret needed):
   `psql -U <owner> -c "\l hosp_*"` lists the database;
   `psql -U <owner> -d hosp_<code> -c "select code,status from hospitals; select count(*) from users;"`;
   connecting to it as another hospital's login fails with *permission denied*.

## Migrations, backups, restore

* Every start: each hospital database gets the same migrations; applied names are recorded in its own
  `schema_migrations`; the outcome (`ok`/`failed`, version, error) is in the registry and on the dashboard.
  A failed migration on one hospital never touches another.
* Before pending migrations on a hospital that has users, an **encrypted backup** is taken (`BACKUP_BEFORE_MIGRATION`).
* Backup: console *Back up now* or `python tenant_backup.py --all` (schedule it with cron / Task Scheduler).
  One hospital per file, Fernet-encrypted, last `BACKUP_RETENTION` kept per hospital.
* Restore (`POST /api/platform/hospitals/<code>/restore {file}`) builds a **new** database beside the live one,
  verifies every table's row count, and stops. Switching to it (`…/restore/promote`) needs the hospital disabled.
  A backup can only be restored as the hospital it came from.
* Existing shared-database hospitals are copied (`COPY`, counts verified, non-destructive) and switched over by
  `python tenant_provision.py move` (also automatic at start). Afterwards remove the stale shared copy with
  `python tenant_provision.py purge-shared-copy <code>` — refused unless a backup exists and every count matches.

## Remaining risks (be honest)

* All hospital databases live on **one PostgreSQL server**: an attacker with the owner login (`MIGRATION_DATABASE_URL`,
  a superuser here) or server access reaches every hospital. For hard isolation use one server/cluster per group of
  hospitals and a non-superuser owner with only `CREATEDB, CREATEROLE`.
* `HOSPITAL_SECRET_KEY` protects stored passwords and backups; if it is only the generated key file, anyone with the
  host reads both. Use a secrets manager in production.
* Backups are application-level and unscheduled by default; large databases should also use `pg_dump`/pgBackRest.
* Until `purge-shared-copy` is run, the control database still holds the pre-move copy of moved hospitals' records.
* One person working at two hospitals has two independent logins (explicitly granted and audited by each hospital);
  single sign-on across hospitals is off (`SHARED_ACCOUNTS`).
* Support sessions let a root platform admin act inside a hospital; each is reason-gated, time-limited and logged,
  but the content viewed is not recorded.
* No scheduler or background job exists in the code today. Any future job must use `tenancy.for_each_hospital`.
