"""DQ-LG1 LabGuard: website + control centre backend.

Run:  uvicorn main:app --reload
"""

import asyncio
import csv
import io
import json
import logging
import os
import random
import secrets
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import Depends, FastAPI, Form, Header, HTTPException, Query, Request
from fastapi.responses import (
    FileResponse,
    JSONResponse,
    RedirectResponse,
    StreamingResponse,
)
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictFloat, StrictInt
from starlette.middleware.sessions import SessionMiddleware

import db

BASE = Path(__file__).resolve().parent
STATIC = BASE / "static"
logger = logging.getLogger(__name__)

# ---------- configuration (see .env.example) ----------
IS_PRODUCTION = (
    os.getenv("ENVIRONMENT", "").lower() == "production"
    or os.getenv("RENDER", "").lower() == "true"
)
DASHBOARD_PASSWORD = os.getenv("DASHBOARD_PASSWORD", "")
SECRET_KEY_CONFIGURED = bool(os.getenv("SECRET_KEY"))
SECRET_KEY = os.getenv("SECRET_KEY") or secrets.token_urlsafe(32)
DEVICE_API_KEY = os.getenv("DEVICE_API_KEY", "")
SIMULATION = os.getenv("SIMULATION", "1") == "1"
SIM_INTERVAL = 5            # seconds between simulated readings
try:
    HARDWARE_TIMEOUT = int(os.getenv("HARDWARE_TIMEOUT_SECONDS", "30"))
except ValueError:
    raise RuntimeError(
        "HARDWARE_TIMEOUT_SECONDS must be a positive integer"
    ) from None
if HARDWARE_TIMEOUT < 1:
    raise RuntimeError("HARDWARE_TIMEOUT_SECONDS must be a positive integer")

if IS_PRODUCTION:
    insecure_settings = []

    def is_placeholder(value):
        return value.lower().startswith(("change-", "replace-"))

    if len(DASHBOARD_PASSWORD) < 12 or is_placeholder(DASHBOARD_PASSWORD):
        insecure_settings.append("DASHBOARD_PASSWORD (minimum 12 characters)")
    if (
        not SECRET_KEY_CONFIGURED
        or len(SECRET_KEY) < 32
        or is_placeholder(SECRET_KEY)
    ):
        insecure_settings.append("SECRET_KEY (minimum 32 characters)")
    if len(DEVICE_API_KEY) < 24 or is_placeholder(DEVICE_API_KEY):
        insecure_settings.append("DEVICE_API_KEY (minimum 24 characters)")
    if insecure_settings:
        raise RuntimeError(
            "Set secure production environment values: "
            + ", ".join(insecure_settings)
        )


# ---------- simulator ----------
class Simulator:
    """Random-walk sensor values so charts look like a real lab, not noise."""

    def __init__(self):
        last = db.latest_reading()
        self.temperature = last["temperature"] if last else 28.0
        self.humidity = last["humidity"] if last else 58.0
        self.gas = last["gas_level"] if last else 260
        self.battery = last["battery"] if last else 100

    def step(self):
        self.temperature = min(36, max(23, self.temperature + random.uniform(-0.7, 0.7)))
        self.humidity = min(78, max(40, self.humidity + random.uniform(-1.8, 1.8)))
        self.gas += (280 - self.gas) * 0.08 + random.uniform(-28, 28)   # drifts back to normal
        if random.random() < 0.04:                     # occasional gas spike
            self.gas += random.uniform(110, 200)
        self.gas = min(620, max(110, self.gas))
        if random.random() < 0.2:
            self.battery = max(0, self.battery - 1)
        return dict(
            temperature=round(self.temperature, 1),
            humidity=round(self.humidity, 1),
            gas_level=int(self.gas),
            battery=int(self.battery),
            robot_status="SIMULATED",
            obstacle=None,
        )


sim = None


def hardware_online(reading=None) -> bool:
    last = reading or db.latest_reading()
    if not last or last["source"] != "hardware":
        return False
    try:
        timestamp = datetime.fromisoformat(last["timestamp"])
    except (TypeError, ValueError):
        return False
    if timestamp.tzinfo is None:
        timestamp = timestamp.replace(tzinfo=timezone.utc)
    age = datetime.now(timezone.utc) - timestamp.astimezone(timezone.utc)
    return timedelta(0) <= age < timedelta(seconds=HARDWARE_TIMEOUT)


def resolve_stale_hardware_alerts(reading=None):
    last = reading or db.latest_reading()
    if last and last["source"] == "hardware" and not hardware_online(last):
        db.update_alerts([])


def ingest(data: dict, source: str, timestamp=None, run_alerts=True) -> dict:
    reading = db.save_reading(source=source, timestamp=timestamp, **data)
    if run_alerts:
        db.update_alerts(db.current_alerts(reading))
    return reading


def snapshot(reading=None) -> dict:
    reading = reading or db.latest_reading()
    if not reading:
        return {
            "reading": None,
            "alerts": [],
            "counts": db.alert_counts(),
            "limits": db.LIMITS,
            "mode": "Simulation" if SIMULATION else "Disconnected",
            "hardware_online": False,
        }
    online = hardware_online(reading)
    inactive_source = reading["source"] == "imported" or (
        reading["source"] == "hardware" and not online
    )
    active = [] if inactive_source else db.current_alerts(reading)
    mode = (
        "Live hardware"
        if online
        else "Simulation"
        if reading["source"] == "simulation"
        else "Imported history"
        if reading["source"] == "imported"
        else "Disconnected"
    )
    return {
        "reading": reading,
        "alerts": [{"type": t, "reading": r, "severity": s} for t, r, s in active],
        "counts": db.alert_counts(),
        "limits": db.LIMITS,
        "mode": mode,
        "hardware_online": online,
    }


async def simulator_loop():
    while True:
        await asyncio.sleep(SIM_INTERVAL)
        latest = await asyncio.to_thread(db.latest_reading)
        online = await asyncio.to_thread(hardware_online, latest)
        if not online:
            await asyncio.to_thread(resolve_stale_hardware_alerts, latest)
        if SIMULATION and not online:
            await asyncio.to_thread(ingest, sim.step(), "simulation")


def seed_history(n=60):
    """Give a brand-new database some history so charts are not empty."""
    if db.latest_reading():
        return
    s = Simulator()
    start = datetime.now(timezone.utc) - timedelta(seconds=SIM_INTERVAL * n)
    for i in range(n):
        ts = (start + timedelta(seconds=SIM_INTERVAL * i)).isoformat(timespec="seconds")
        ingest(s.step(), "simulation", timestamp=ts, run_alerts=False)


@asynccontextmanager
async def lifespan(_app):
    global sim
    db.initialize_db()
    if SIMULATION:
        seed_history()
    sim = Simulator()
    task = asyncio.create_task(simulator_loop())
    try:
        yield
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        db.close()


app = FastAPI(title="DQ-LG1 LabGuard", lifespan=lifespan)
app.add_middleware(
    SessionMiddleware,
    secret_key=SECRET_KEY,
    max_age=60 * 60 * 12,
    https_only=IS_PRODUCTION,
)
app.mount("/static", StaticFiles(directory=STATIC), name="static")


# ---------- auth ----------
def authed(request: Request) -> bool:
    return (not DASHBOARD_PASSWORD) or bool(request.session.get("auth"))


def require_auth(request: Request):
    if not authed(request):
        raise HTTPException(status_code=401, detail="Login required")


async def database_error_handler(_request: Request, _error: Exception):
    logger.error("Database operation failed")
    return JSONResponse(
        status_code=503,
        content={"detail": "Database unavailable"},
    )


for database_error in db.DATABASE_ERRORS:
    app.add_exception_handler(database_error, database_error_handler)


# ---------- pages ----------
@app.get("/", include_in_schema=False)
def home():
    return FileResponse(STATIC / "index.html")


@app.get("/dashboard", include_in_schema=False)
def dashboard(request: Request):
    if not authed(request):
        return RedirectResponse("/login", status_code=303)
    return FileResponse(STATIC / "dashboard.html")


@app.get("/login", include_in_schema=False)
def login_page(request: Request):
    if authed(request):
        return RedirectResponse("/dashboard", status_code=303)
    return FileResponse(STATIC / "login.html")


@app.post("/login", include_in_schema=False)
def login(request: Request, password: str = Form(...)):
    password_matches = secrets.compare_digest(
        password.encode("utf-8"), DASHBOARD_PASSWORD.encode("utf-8")
    )
    if DASHBOARD_PASSWORD and password_matches:
        request.session.clear()
        request.session["auth"] = True
        return RedirectResponse("/dashboard", status_code=303)
    return RedirectResponse("/login?error=1", status_code=303)


@app.get("/logout", include_in_schema=False)
def logout(request: Request):
    request.session.clear()
    return RedirectResponse("/", status_code=303)


@app.get("/health", include_in_schema=False)
def health():
    try:
        with db.connect() as connection:
            connection.execute("SELECT 1").fetchone()
    except db.DATABASE_ERRORS as error:
        raise HTTPException(
            status_code=503, detail="Database unavailable"
        ) from error
    return {"status": "ok", "database": "ok"}


# ---------- public API (landing page) ----------
@app.get("/api/public/snapshot")
def public_snapshot(request: Request):
    if DASHBOARD_PASSWORD and not authed(request):
        return {"available": False, "protected": True}
    snap = snapshot()
    r = snap.get("reading")
    if not r:
        return {
            "available": False,
            "mode": snap["mode"],
            "hardware_online": False,
        }
    return {
        "available": True,
        "temperature": r["temperature"],
        "humidity": r["humidity"],
        "gas_level": r["gas_level"],
        "mode": snap["mode"],
        "source": r["source"],
        "hardware_online": snap["hardware_online"],
        "timestamp": r["timestamp"],
    }


# ---------- dashboard API (login required when a password is set) ----------
@app.get("/api/snapshot", dependencies=[Depends(require_auth)])
def api_snapshot():
    return snapshot()


@app.get("/api/history", dependencies=[Depends(require_auth)])
def api_history(limit: int = Query(100, ge=1, le=2000)):
    return db.sensor_history(limit)


@app.get("/api/alerts", dependencies=[Depends(require_auth)])
def api_alerts(limit: int = Query(200, ge=1, le=2000)):
    return {"counts": db.alert_counts(), "items": db.alert_history(limit)}


@app.get("/api/stream", dependencies=[Depends(require_auth)])
async def api_stream(request: Request):
    """Server-Sent Events: the browser gets a new snapshot as soon as one exists."""

    async def events():
        last_id = None
        last_online = None
        idle = 0
        while True:
            if await request.is_disconnected():
                break
            latest = await asyncio.to_thread(db.latest_reading)
            online = await asyncio.to_thread(hardware_online, latest)
            if latest and (latest["id"] != last_id or online != last_online):
                last_id = latest["id"]
                last_online = online
                idle = 0
                snap = await asyncio.to_thread(snapshot, latest)
                yield f"data: {json.dumps(snap)}\n\n"
            else:
                idle += 1
                if idle >= 15:
                    idle = 0
                    yield ": keep-alive\n\n"
            await asyncio.sleep(1)

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def csv_response(rows, filename, fieldnames, transform):
    def content():
        buf = io.StringIO(newline="")
        writer = csv.DictWriter(buf, fieldnames=fieldnames)
        writer.writeheader()
        yield buf.getvalue()
        formula_prefixes = ("=", "+", "-", "@", "\t", "\r")
        for row in rows:
            buf.seek(0)
            buf.truncate(0)
            values = transform(row)
            for key, value in values.items():
                is_formula = (
                    isinstance(value, str)
                    and value.lstrip(" \t\r\n").startswith(formula_prefixes)
                )
                if is_formula:
                    values[key] = "'" + value
            writer.writerow(values)
            yield buf.getvalue()

    return StreamingResponse(
        content(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@app.get("/api/export/sensors.csv", dependencies=[Depends(require_auth)])
def export_sensors():
    fields = [
        "timestamp", "temperature_c", "humidity_percent", "gas_level_raw",
        "battery_percent", "robot_status", "obstacle", "source",
    ]
    return csv_response(
        db.iter_sensor_history(),
        "dq_lg1_sensor_data.csv",
        fields,
        lambda row: {
            "timestamp": row["timestamp"],
            "temperature_c": row["temperature"],
            "humidity_percent": row["humidity"],
            "gas_level_raw": row["gas_level"],
            "battery_percent": row["battery"],
            "robot_status": row["robot_status"],
            "obstacle": "" if row["obstacle"] < 0 else bool(row["obstacle"]),
            "source": row["source"],
        },
    )


@app.get("/api/export/alerts.csv", dependencies=[Depends(require_auth)])
def export_alerts():
    fields = ["alert_type", "reading", "status", "created_at", "resolved_at"]
    return csv_response(
        db.iter_alert_history(),
        "dq_lg1_alert_history.csv",
        fields,
        lambda row: {field: row[field] for field in fields},
    )


# ---------- device API (the ESP32 posts here) ----------
class ReadingIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    temperature: StrictFloat = Field(ge=-40, le=85, allow_inf_nan=False)
    humidity: StrictFloat = Field(ge=0, le=100, allow_inf_nan=False)
    gas_level: StrictInt = Field(ge=0, le=10000)
    battery: StrictInt = Field(ge=0, le=100)
    robot_status: str = Field(
        default="UNKNOWN",
        max_length=24,
        pattern=r"^[A-Za-z][A-Za-z0-9 _-]{0,23}$",
    )
    obstacle: StrictBool | None = None
    timestamp: datetime | None = None


@app.post("/api/readings", status_code=201)
def post_reading(payload: ReadingIn, x_api_key: str = Header(default="")):
    if not DEVICE_API_KEY:
        raise HTTPException(
            status_code=503,
            detail="Device ingestion is not configured",
        )
    if not secrets.compare_digest(
        x_api_key.encode("utf-8"), DEVICE_API_KEY.encode("utf-8")
    ):
        raise HTTPException(status_code=401, detail="Invalid device key")
    data = payload.model_dump(exclude={"timestamp"})
    data["robot_status"] = data["robot_status"].upper()
    reading = ingest(data, "hardware")
    return {"ok": True, "id": reading["id"]}
