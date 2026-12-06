# Database setup, migration, and recovery

LabGuard accesses its database only from the FastAPI backend. Browser code does
not receive `DATABASE_URL` or any database credential. SQLite remains the
default; PostgreSQL is selected explicitly. The application does not create
PostgreSQL tables at startup and does not fall back to SQLite after a PostgreSQL
failure.

## PostgreSQL schema

`migrations/001_initial_postgres.sql` creates the PostgreSQL schema. Apply it
once, manually, to a dedicated staging or test Supabase project before starting
LabGuard with the PostgreSQL backend. It creates `sensor_readings` and `alerts`,
preserves the fields in the current SQLite schema, uses UTC-capable
`TIMESTAMPTZ` values, checks reading ranges and enum-like values, and adds a
partial unique index for active alert types. Alert severity remains generated
for the live snapshot as it is today; the existing alerts table has no severity
column, so the migration does not add one. There is no reading-to-alert foreign
key in the existing model.

Apply the SQL using the Supabase Dashboard's SQL Editor while connected to the
intended non-production project. Review the project and SQL before running it.
Do not run it against production without explicit cutover approval. The script
is a one-time initial schema migration, not an application-startup migration.

## Supabase and Render configuration

1. Create or select a **staging** Supabase project.
2. In Supabase, open **Connect** and select **Session pooler** for a persistent
   Render backend that needs IPv4 connectivity. Use the exact pooler host,
   `:5432` port, and project-qualified username shown there; do not construct
   the pooler hostname or username yourself. If your Render service has
   verified IPv6 reachability (or the Supabase project has the IPv4 add-on),
   the direct endpoint is also suitable for a persistent backend. Do not use a
   browser/client-side Supabase key.
3. Keep the connection string in a password manager while preparing the service.
   The backend enforces TLS certificate and hostname verification (`verify-full`);
   it does not accept a plaintext or verification-disabled connection. URL query
   options cannot weaken that setting.
   Download the Supabase database root certificate from the project's Database
   Settings, store it securely, and set `DATABASE_SSLROOTCERT` to its path.
   Hostname verification remains mandatory. Supabase `sslmode=require` alone
   encrypts traffic but does not validate the server certificate.
4. Apply `migrations/001_initial_postgres.sql` manually to the staging project.
   Verify both tables and the `uq_alerts_active_type` index in the Supabase
   database tools.
5. In a **staging Render service only**, configure these environment variables
   in the Render dashboard's secret environment settings:

   | Variable | Staging value |
   | --- | --- |
   | `DATABASE_BACKEND` | `postgres` |
   | `DATABASE_URL` | Supabase PostgreSQL Session pooler URI |
   | `DATABASE_SSLROOTCERT` | Path to Supabase root certificate (required unless it is in libpq's default trust store) |
   | `DATABASE_POOL_SIZE` | `3` |
   | `DATABASE_MAX_OVERFLOW` | `2` |
   | `SIMULATION` | Keep the value appropriate for the rehearsal |

   Keep the total pool size (`DATABASE_POOL_SIZE` plus
   `DATABASE_MAX_OVERFLOW`) within Supabase's connection limit after accounting
   for every Render instance. Do not put the URI in frontend configuration,
   source files, command output, issue reports, or Git. Do not print it to verify
   it; verify only whether it is configured.
6. Configure the existing dashboard password, session secret, and device API
   key through Render's secret settings as before. No service-role key is used.
7. Leave the production Render service and its database variables unchanged until
   the migration rehearsal has been reviewed and cutover explicitly approved.

To obtain the connection string, use the Supabase Dashboard's **Connect**
control for the selected project, select the appropriate Session pooler, and
copy its URI from the secure dashboard. Retain the database root certificate
using the provider's documented secure method and do not disable certificate
checks. Percent-encode
reserved characters in URI usernames/passwords as required by PostgreSQL URI
syntax. Never paste the URI into a support ticket or frontend `.env` file.

The configured shared **Session pooler** is compatible with this persistent
Psycopg pool: each application connection retains its PostgreSQL session, and
the application does not depend on direct database connections. Do not select
the shared **Transaction pooler** (`:6543`) with this configuration: Supabase
documents that mode as not supporting prepared statements, while Psycopg
enables automatic preparation by default. If a transaction-pooler endpoint is
required later, disable Psycopg preparation explicitly and rehearse its
transaction/session semantics before changing the endpoint. Keep the combined
maximum pool connections across all Render instances within Supabase's limits.

## Local backend selection

SQLite is the default and needs no PostgreSQL settings:

```powershell
$env:DATABASE_BACKEND = "sqlite"
$env:LABGUARD_DB = ".\labguard.db"
python -m uvicorn main:app --reload
```

For PostgreSQL, set the connection URI through the terminal's environment or a
secret manager, not in source control. The URI is intentionally not shown in
commands or output:

```powershell
$env:DATABASE_BACKEND = "postgres"
$env:DATABASE_POOL_SIZE = "3"
$env:DATABASE_MAX_OVERFLOW = "2"
python -m uvicorn main:app --reload
```

Set `DATABASE_URL` securely in that process environment before startup. A
missing connection, failed TLS verification, or missing schema fails closed.
Health checks return a generic database-unavailable response and logs avoid
connection details.

## Migration rehearsal: SQLite to PostgreSQL

Use an isolated staging PostgreSQL database, never the production Supabase
project during development. First take a protected backup of the SQLite source
and apply the PostgreSQL SQL migration manually. Then select the PostgreSQL
backend and run:

```powershell
$env:DATABASE_BACKEND = "postgres"
# Set DATABASE_URL securely in the process environment; do not echo it.
python .\migrate_sqlite_to_postgres.py .\labguard.db --report "$env:TEMP\labguard-migration-report.json"
```

The utility opens the source SQLite file read-only, preserves reading and alert
IDs/timestamps/source values, inserts with conflict-safe IDs, and validates
counts plus SHA-256 digests before committing. A second run is safe when the
PostgreSQL contents still match the source. It rejects unexpected extra or
conflicting target rows rather than silently merging histories. Failures roll
back the PostgreSQL data transaction; the SQLite source is never changed. The
JSON report contains counts and digests, not credentials or telemetry values.

The utility expects the current LabGuard `sensor_readings` and `alerts` SQLite
schema. It does not import the separate legacy Streamlit schema; use
`import_old_db.py` for that legacy source. Review and retain the generated
report with the rehearsal records.

## PostgreSQL integration tests

The PostgreSQL integration tests require a **dedicated local** PostgreSQL test
database with TLS configured for certificate and hostname verification. Its
hostname must be `localhost`, `127.0.0.1`, or `::1`, and its database name must
contain `test`. The test suite applies the migration and truncates these tables,
and drops/recreates the application tables before applying the migration, so
never point this variable at staging or production:

```powershell
$env:LABGUARD_TEST_DATABASE_URL = "postgresql://<local-test-role>@127.0.0.1:5432/labguard_test?sslmode=verify-full&sslrootcert=C:/path/to/test-root.crt"
python -m unittest discover -s tests -p test_postgres_integration.py -v
```

Without this variable, the PostgreSQL integration suite is skipped. Existing
SQLite and frontend tests remain runnable without PostgreSQL.

## Backup and recovery

- **SQLite:** stop the application before copying its database file, or use a
  SQLite-consistent backup procedure. Keep the original file read-only during
  migration rehearsal and retain an independent encrypted backup.
- **Supabase PostgreSQL:** configure and periodically verify the backups and
  point-in-time recovery available for the selected Supabase plan. Also retain
  an encrypted `pg_dump` backup outside the application repository. Verify
  restores into a separate test project; a backup that has not been restored is
  not a tested recovery plan.
- **Failed migration rehearsal:** the migration utility rolls back its
  PostgreSQL transaction and leaves SQLite untouched. Correct the cause and
  rerun against the same staging database after verifying its contents.
- **Application rollback:** before any approved cutover, SQLite remains the
  authoritative production database and can be reselected with
  `DATABASE_BACKEND=sqlite` and its original `LABGUARD_DB` path. Once PostgreSQL
  accepts production writes, do **not** simply switch back to the old SQLite
  file; that would omit newer records. Stop all writers, export a consistent
  snapshot to a **new, non-existing** SQLite path, and review the report before
  selecting that copy:

  ```powershell
  $env:DATABASE_BACKEND = "postgres"
  # Keep DATABASE_URL in the protected process environment.
  python .\restore_postgres_to_sqlite.py "$env:TEMP\labguard-rollback.sqlite" --report "$env:TEMP\labguard-rollback-report.json"
  ```

  The exporter uses one repeatable-read PostgreSQL snapshot, preserves IDs and
  timestamps, validates counts and SHA-256 digests, and refuses to overwrite an
  existing SQLite file. It does not modify PostgreSQL or the original SQLite
  database. Point the application at the verified export only as part of an
  explicitly approved recovery.

No production migration, environment change, deployment, or database cutover is
performed by this repository change.

Supabase references: [connect to Postgres](https://supabase.com/docs/guides/database/connecting-to-postgres),
[SSL configuration](https://supabase.com/docs/guides/database/connecting-to-postgres#ssl),
and [connection pooling and limits](https://supabase.com/docs/guides/database/connecting-to-postgres/pooling-and-limits).
