# DQ-LG1 LabGuard: website and control centre

Public website (`/`) plus a live control centre (`/dashboard`) for the DQ-LG1 robot.

## Database

SQLite remains the default and rollback backend. PostgreSQL (including Supabase)
is opt-in through `DATABASE_BACKEND=postgres`; configure the backend and apply the
SQL schema manually before starting the application. Startup never applies schema
migrations or falls back to SQLite. See the [database setup and migration guide](docs/database-setup.md)
for secure Supabase/Render configuration, rehearsal steps, backup, and recovery.

## Run it on your computer

```bash
pip install -r requirements.txt
python -m uvicorn main:app --reload --env-file .env
```

Open the website at `http://localhost:8000` and the control centre at
`http://localhost:8000/dashboard`. Local development leaves the dashboard open
unless `DASHBOARD_PASSWORD` is set. Simulated readings are marked as simulation.

## Bring over your old Streamlit data (optional)

```bash
python import_old_db.py .\dq_lg1.db
```

Replace `.\dq_lg1.db` with the actual path to the legacy database if it is elsewhere.
Run this before the first start. If you already started the website, add `--replace`
(this clears the website database first). The source file is opened read-only.
Imported readings are marked as `imported`; navigation fields absent from the source
are shown as unknown.

## Settings

Copy the values from `.env.example` into your environment (or your host's settings page):

| Name                 | What it does                                                             |
| -------------------- | ------------------------------------------------------------------------ |
| `DASHBOARD_PASSWORD` | Turns on the login page for the control centre                           |
| `SECRET_KEY`         | Signs login cookies. Use a long random string                            |
| `DEVICE_API_KEY`     | The key your ESP32 must send                                             |
| `ENVIRONMENT`        | Set to `production` outside Render to require secrets and secure cookies |
| `SIMULATION`         | `1` fills in simulated data when no robot is connected                   |
| `LABGUARD_DB`        | Path of the SQLite file (put it on a persistent disk)                    |
| `DATABASE_BACKEND`   | `sqlite` (default) or `postgres`                                          |
| `DATABASE_URL`       | Backend-only PostgreSQL connection string; required for `postgres`      |
| `DATABASE_SSLROOTCERT` | Optional PostgreSQL provider CA certificate path                       |
| `DATABASE_POOL_SIZE` | PostgreSQL connection pool size (default `5`)                            |
| `DATABASE_MAX_OVERFLOW` | Additional PostgreSQL connections above pool size (default `5`)       |

`HARDWARE_TIMEOUT_SECONDS` sets the stale-device threshold in seconds and
defaults to `30`. Freshness uses the server's UTC receipt time rather than the
device-supplied timestamp.

On Render and in production mode, the app refuses to start unless the dashboard
password is at least 12 characters, the session key is at least 32 characters, and
the device API key is at least 24 characters. Use unique random values, not the
examples in `.env.example`. Production session cookies are HTTPS-only.

For local PowerShell testing, set values in the same terminal before starting the
app. Choose your own dashboard password; generate separate session and device
keys with the commands below. These values apply only to that terminal session.

```powershell
$env:DASHBOARD_PASSWORD = "<your-dashboard-password>"
$env:SECRET_KEY = python -c "import secrets; print(secrets.token_urlsafe(32))"
$env:DEVICE_API_KEY = python -c "import secrets; print(secrets.token_urlsafe(32))"
python -m uvicorn main:app --reload
```

## ESP32 firmware foundation

The hardware-independent ESP32 firmware preparation is in [`firmware/`](firmware/README.md).
It uses PlatformIO with the Arduino framework. Its default TEST DATA mode only
logs clearly labelled synthetic payloads; it never sends them to the ingestion
API, which marks accepted device posts as hardware. Physical sensor drivers
and an ESP32 board have not yet been selected or tested.

See the [firmware setup instructions](firmware/README.md) for Wi-Fi/API
configuration, TLS, test mode, and the next steps for adding actual sensors.
The [Phase 5C hardware specification](docs/hardware/phase-5c-specification.md)
records open component choices, electrical constraints, and procurement gaps.

## Connect the real robot

The ESP32 sends a reading every few seconds:

Generate a random key and configure the same value for the FastAPI service and
the device. Keep it in environment or device configuration, not in source files:

```bash
export DEVICE_API_KEY="$(python -c 'import secrets; print(secrets.token_urlsafe(32))')"
```

```bash
curl -X POST http://localhost:8000/api/readings \
  -H "Content-Type: application/json" \
  -H "X-API-Key: ${DEVICE_API_KEY}" \
  -d '{"temperature": 28.4, "humidity": 67.0, "gas_level": 310, "battery": 92,
       "robot_status": "PATROLLING", "obstacle": false}'
```

When hardware readings arrive, the dashboard identifies them as hardware; after
`HARDWARE_TIMEOUT_SECONDS` without one, it reports the device offline and uses
simulation only if `SIMULATION=1`.
The server records
each accepted POST as a distinct received sample and assigns its own UTC timestamp;
client timestamps are validated but never used to determine freshness. Alert
history is deduplicated while a condition remains active; sensor samples are not,
because identical readings may be separate periodic observations.

## Deploy

- **Docker:** `docker build -t labguard .` then `docker run -p 8000:8000 -v labguard-data:/data --env-file .env labguard`
- **Render:** create a persistent disk for the web service and set its mount path to `/data`. The Docker image stores SQLite at `/data/labguard.db`; without an attached persistent disk mounted at that exact path, records may be lost when the service restarts or redeploys. The repository has no Render blueprint, so disk existence must be confirmed in the Render dashboard.
- **Railway, Fly.io:** deploy the Dockerfile and attach persistent storage at `/data`.
- **Any server:** `uvicorn main:app --host 0.0.0.0 --port 8000` behind nginx or Caddy with HTTPS.

Always set `DASHBOARD_PASSWORD`, `SECRET_KEY` and `DEVICE_API_KEY` before putting it online.
Set `SIMULATION=0` when only real device readings should be accepted for display. The
current repository does not include device firmware or camera streaming integration.
For PostgreSQL/Supabase setup and a controlled, non-production migration rehearsal,
follow the [database setup guide](docs/database-setup.md).

## To edit

- Robot photo: `static/img/robot.png`
- Alert limits: `LIMITS` in `db.py`
