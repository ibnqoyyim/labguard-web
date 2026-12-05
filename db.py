"""SQLite storage and alert engine for DQ-LG1 LabGuard."""

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

DB_PATH = Path(os.getenv("LABGUARD_DB", Path(__file__).resolve().parent / "labguard.db"))

# Alert thresholds (single source of truth for the API and the dashboard)
LIMITS = {"temperature": 32.0, "humidity": 70.0, "gas": 450, "battery": 20}
SQLITE_TIMEOUT_SECONDS = 30


@contextmanager
def connect():
    conn = sqlite3.connect(DB_PATH, timeout=SQLITE_TIMEOUT_SECONDS)
    try:
        conn.row_factory = sqlite3.Row
        conn.execute(f"PRAGMA busy_timeout = {SQLITE_TIMEOUT_SECONDS * 1000}")
        conn.execute("PRAGMA foreign_keys = ON")
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def initialize_db():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with connect() as c:
        c.execute("PRAGMA journal_mode = WAL")
        c.execute("PRAGMA synchronous = NORMAL")
        c.execute(
            """CREATE TABLE IF NOT EXISTS sensor_readings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp TEXT NOT NULL,
                temperature REAL NOT NULL,
                humidity REAL NOT NULL,
                gas_level INTEGER NOT NULL,
                battery INTEGER NOT NULL,
                robot_status TEXT NOT NULL DEFAULT 'PATROLLING',
                obstacle INTEGER NOT NULL DEFAULT 0,
                source TEXT NOT NULL DEFAULT 'simulation'
            )"""
        )
        c.execute(
            """CREATE TABLE IF NOT EXISTS alerts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                alert_type TEXT NOT NULL,
                reading TEXT NOT NULL,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL,
                resolved_at TEXT
            )"""
        )
        c.execute("CREATE INDEX IF NOT EXISTS idx_readings_ts ON sensor_readings(timestamp)")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def save_reading(temperature, humidity, gas_level, battery,
                 robot_status="PATROLLING", obstacle=False, source="simulation",
                 timestamp=None) -> dict:
    ts = timestamp or now_iso()
    with connect() as c:
        cur = c.execute(
            """INSERT INTO sensor_readings
               (timestamp, temperature, humidity, gas_level, battery, robot_status, obstacle, source)
               VALUES (?,?,?,?,?,?,?,?)""",
            (
                ts, temperature, humidity, gas_level, battery, robot_status,
                -1 if obstacle is None else int(obstacle), source,
            ),
        )
        row = c.execute("SELECT * FROM sensor_readings WHERE id=?", (cur.lastrowid,)).fetchone()
    return dict(row)


def latest_reading():
    with connect() as c:
        row = c.execute("SELECT * FROM sensor_readings ORDER BY id DESC LIMIT 1").fetchone()
    return dict(row) if row else None


def sensor_history(limit=100):
    with connect() as c:
        rows = c.execute(
            "SELECT * FROM sensor_readings ORDER BY id DESC LIMIT ?", (limit,)
        ).fetchall()
    return [dict(r) for r in reversed(rows)]  # oldest first, ready for charts


def iter_sensor_history():
    with connect() as c:
        for row in c.execute("SELECT * FROM sensor_readings ORDER BY id"):
            yield dict(row)


def current_alerts(reading: dict):
    """Which alert conditions does this reading trigger right now?"""
    found = []
    if reading["temperature"] >= LIMITS["temperature"]:
        found.append(("HIGH TEMPERATURE", f"{reading['temperature']} °C", "warn"))
    if reading["humidity"] >= LIMITS["humidity"]:
        found.append(("HIGH HUMIDITY", f"{reading['humidity']}%", "warn"))
    if reading["gas_level"] >= LIMITS["gas"]:
        found.append(("ELEVATED GAS READING", str(reading["gas_level"]), "danger"))
    if reading["obstacle"] == 1:
        found.append(("OBSTACLE DETECTED", "Navigation warning", "warn"))
    if reading["battery"] <= LIMITS["battery"]:
        found.append(("LOW BATTERY", f"{reading['battery']}%", "danger"))
    return found


def update_alerts(active):
    """Open new alerts, resolve cleared ones, never duplicate an active alert.

    `active` is a list of (alert_type, reading, severity) tuples.
    """
    active_types = {a[0] for a in active}
    ts = now_iso()
    with connect() as c:
        c.execute("BEGIN IMMEDIATE")
        open_rows = c.execute("SELECT id, alert_type FROM alerts WHERE status='ACTIVE'").fetchall()
        open_types = {r["alert_type"] for r in open_rows}

        for alert_type, reading, _sev in active:
            if alert_type not in open_types:
                c.execute(
                    "INSERT INTO alerts (alert_type, reading, status, created_at) VALUES (?,?,?,?)",
                    (alert_type, reading, "ACTIVE", ts),
                )
                open_types.add(alert_type)
        for r in open_rows:
            if r["alert_type"] not in active_types:
                c.execute(
                    "UPDATE alerts SET status='RESOLVED', resolved_at=? WHERE id=?", (ts, r["id"])
                )


def alert_history(limit=200):
    with connect() as c:
        rows = c.execute("SELECT * FROM alerts ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    return [dict(r) for r in rows]


def iter_alert_history():
    with connect() as c:
        for row in c.execute("SELECT * FROM alerts ORDER BY id DESC"):
            yield dict(row)


def alert_counts():
    with connect() as c:
        rows = c.execute("SELECT status, COUNT(*) n FROM alerts GROUP BY status").fetchall()
    counts = {r["status"]: r["n"] for r in rows}
    return {"active": counts.get("ACTIVE", 0), "resolved": counts.get("RESOLVED", 0)}
