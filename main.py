"""DQ-LG1 LabGuard: website + control centre backend.

Run:  uvicorn main:app --reload
"""

import asyncio
import csv
import io
import json
import os
import random
import secrets
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from pathlib import Path

from fastapi import Depends, FastAPI, Form, Header, HTTPException, Query, Request
from fastapi.responses import FileResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.sessions import SessionMiddleware

import db

BASE = Path(__file__).resolve().parent
STATIC = BASE / "static"

# ---------- configuration (see .env.example) ----------
DASHBOARD_PASSWORD = os.getenv("DASHBOARD_PASSWORD", "")      # empty = dashboard is open
SECRET_KEY = os.getenv("SECRET_KEY", "dev-only-change-me")
DEVICE_API_KEY = os.getenv("DEVICE_API_KEY", "dq-lg1-dev-key")  # the ESP32 sends this
SIMULATION = os.getenv("SIMULATION", "1") == "1"
SIM_INTERVAL = 5            # seconds between simulated readings
HARDWARE_TIMEOUT = 30       # seconds without a hardware reading before it counts as offline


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
            robot_status=random.choice(["PATROLLING", "PATROLLING", "MOVING", "SCANNING"]),
            obstacle=random.random() < 0.2,
        )


sim = None


def hardware_online() -> bool:
    last = db.latest_reading()
    if not last or last["source"] != "hardware":
        return False
    age = datetime.now() - datetime.fromisoformat(last["timestamp"])
    return age < timedelta(seconds=HARDWARE_TIMEOUT)


def ingest(data: dict, source: str, timestamp=None, run_alerts=True) -> dict:
    reading = db.save_reading(source=source, timestamp=timestamp, **data)
    if run_alerts:
        db.update_alerts(db.current_alerts(reading))
    return reading


def snapshot(reading=None) -> dict:
    reading = reading or db.latest_reading()
    if not reading:
        return {"reading": None}
    active = db.current_alerts(reading)
    online = hardware_online()
    return {
        "reading": reading,
        "alerts": [{"type": t, "reading": r, "severity": s} for t, r, s in active],
        "counts": db.alert_counts(),
        "limits": db.LIMITS,
        "mode": "Live hardware" if online else "Simulation",
        "hardware_online": online,
    }


async def simulator_loop():
    while True:
        await asyncio.sleep(SIM_INTERVAL)
        if SIMULATION and not await asyncio.to_thread(hardware_online):
            await asyncio.to_thread(ingest, sim.step(), "simulation")


def seed_history(n=60):
    """Give a brand-new database some history so charts are not empty."""
    if db.latest_reading():
        return
    s = Simulator()
    start = datetime.now() - timedelta(seconds=SIM_INTERVAL * n)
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
    yield
    task.cancel()


app = FastAPI(title="DQ-LG1 LabGuard", lifespan=lifespan)
app.add_middleware(SessionMiddleware, secret_key=SECRET_KEY, max_age=60 * 60 * 12)
app.mount("/static", StaticFiles(directory=STATIC), name="static")


# ---------- auth ----------
def authed(request: Request) -> bool:
    return (not DASHBOARD_PASSWORD) or bool(request.session.get("auth"))


def require_auth(request: Request):
    if not authed(request):
        raise HTTPException(status_code=401, detail="Login required")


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
    if DASHBOARD_PASSWORD and secrets.compare_digest(password, DASHBOARD_PASSWORD):
        request.session["auth"] = True
        return RedirectResponse("/dashboard", status_code=303)
    return RedirectResponse("/login?error=1", status_code=303)


@app.get("/logout", include_in_schema=False)
def logout(request: Request):
    request.session.clear()
    return RedirectResponse("/", status_code=303)


@app.get("/health", include_in_schema=False)
def health():
    return {"status": "ok"}


# ---------- public API (landing page) ----------
@app.get("/api/public/snapshot")
def public_snapshot():
    snap = snapshot()
    r = snap.get("reading")
    if not r:
        return {"available": False}
    return {
        "available": True,
        "temperature": r["temperature"],
        "humidity": r["humidity"],
        "gas_level": r["gas_level"],
        "battery": r["battery"],
        "robot_status": r["robot_status"].title(),
        "mode": snap["mode"],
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
        idle = 0
        while True:
            if await request.is_disconnected():
                break
            latest = await asyncio.to_thread(db.latest_reading)
            if latest and latest["id"] != last_id:
                last_id = latest["id"]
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


def csv_response(rows, filename):
    buf = io.StringIO()
    if rows:
        writer = csv.DictWriter(buf, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)
    return Response(
        buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@app.get("/api/export/sensors.csv", dependencies=[Depends(require_auth)])
def export_sensors():
    return csv_response(db.sensor_history(5000), "dq_lg1_sensor_data.csv")


@app.get("/api/export/alerts.csv", dependencies=[Depends(require_auth)])
def export_alerts():
    return csv_response(db.alert_history(5000), "dq_lg1_alert_history.csv")


# ---------- device API (the ESP32 posts here) ----------
class ReadingIn(BaseModel):
    temperature: float = Field(ge=-40, le=85)
    humidity: float = Field(ge=0, le=100)
    gas_level: int = Field(ge=0, le=10000)
    battery: int = Field(ge=0, le=100)
    robot_status: str = Field(default="PATROLLING", max_length=24)
    obstacle: bool = False


@app.post("/api/readings", status_code=201)
def post_reading(payload: ReadingIn, x_api_key: str = Header(default="")):
    if not secrets.compare_digest(x_api_key, DEVICE_API_KEY):
        raise HTTPException(status_code=401, detail="Invalid device key")
    data = payload.model_dump()
    data["robot_status"] = data["robot_status"].upper()
    reading = ingest(data, "hardware")
    return {"ok": True, "id": reading["id"]}
