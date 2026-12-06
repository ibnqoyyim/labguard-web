"""SQLite and PostgreSQL storage and alert engine for DQ-LG1 LabGuard."""

import logging
import os
import re
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

import psycopg
from psycopg.conninfo import make_conninfo
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool, PoolTimeout

logger = logging.getLogger(__name__)

DATABASE_BACKEND = os.getenv("DATABASE_BACKEND", "sqlite").strip().lower()
if DATABASE_BACKEND not in {"sqlite", "postgres"}:
    raise RuntimeError("DATABASE_BACKEND must be either 'sqlite' or 'postgres'")

DATABASE_URL = os.getenv("DATABASE_URL", "")
DATABASE_SSLROOTCERT = os.getenv("DATABASE_SSLROOTCERT", "")
DB_PATH = Path(os.getenv("LABGUARD_DB", Path(__file__).resolve().parent / "labguard.db"))

try:
    DATABASE_POOL_SIZE = int(os.getenv("DATABASE_POOL_SIZE", "5"))
    DATABASE_MAX_OVERFLOW = int(os.getenv("DATABASE_MAX_OVERFLOW", "5"))
except ValueError:
    raise RuntimeError("DATABASE_POOL_SIZE and DATABASE_MAX_OVERFLOW must be integers") from None
if DATABASE_POOL_SIZE < 1 or DATABASE_MAX_OVERFLOW < 0:
    raise RuntimeError("DATABASE_POOL_SIZE must be positive and DATABASE_MAX_OVERFLOW non-negative")

# Alert thresholds (single source of truth for the API and the dashboard)
LIMITS = {"temperature": 32.0, "humidity": 70.0, "gas": 450, "battery": 20}
SQLITE_TIMEOUT_SECONDS = 30
POSTGRES_CONNECT_TIMEOUT_SECONDS = 10
POSTGRES_POOL_INIT_TIMEOUT_SECONDS = POSTGRES_CONNECT_TIMEOUT_SECONDS + 5
POSTGRES_POOL_TIMEOUT_SECONDS = 10


class DatabaseUnavailableError(RuntimeError):
    """Raised when the selected database cannot be reached or is not migrated."""


DATABASE_ERRORS = (sqlite3.Error, psycopg.Error, PoolTimeout, DatabaseUnavailableError)

_pool = None
_pool_lock = threading.Lock()


class _PostgresConnection:
    """Keep the existing small DB-API surface while adapting SQLite placeholders."""

    def __init__(self, connection):
        self._connection = connection

    def execute(self, query, parameters=()):
        cursor = self._connection.execute(re.sub(r"\?", "%s", query), parameters)
        return _PostgresCursor(cursor)

    def executemany(self, query, parameters):
        cursor = self._connection.executemany(re.sub(r"\?", "%s", query), parameters)
        return _PostgresCursor(cursor)


class _PostgresRow(dict):
    def __getitem__(self, key):
        if isinstance(key, int):
            return tuple(self.values())[key]
        return super().__getitem__(key)


class _PostgresCursor:
    def __init__(self, cursor):
        self._cursor = cursor

    def fetchone(self):
        row = self._cursor.fetchone()
        return _PostgresRow(row) if row is not None else None

    def fetchall(self):
        return [_PostgresRow(row) for row in self._cursor.fetchall()]

    def __iter__(self):
        for row in self._cursor:
            yield _PostgresRow(row)

    def __getattr__(self, name):
        return getattr(self._cursor, name)


def _postgres_conninfo():
    if not DATABASE_URL:
        raise DatabaseUnavailableError(
            "DATABASE_URL is required when DATABASE_BACKEND=postgres"
        )
    options = {
        "sslmode": "verify-full",
        "connect_timeout": POSTGRES_CONNECT_TIMEOUT_SECONDS,
    }
    if DATABASE_SSLROOTCERT:
        options["sslrootcert"] = DATABASE_SSLROOTCERT
    try:
        return make_conninfo(DATABASE_URL, **options)
    except psycopg.ProgrammingError:
        logger.error("PostgreSQL connection settings are invalid")
        raise DatabaseUnavailableError("PostgreSQL connection configuration invalid") from None


def _get_pool():
    global _pool
    with _pool_lock:
        if _pool is None:
            conninfo = _postgres_conninfo()
            pool = ConnectionPool(
                conninfo=conninfo,
                min_size=1,
                max_size=DATABASE_POOL_SIZE + DATABASE_MAX_OVERFLOW,
                timeout=POSTGRES_POOL_TIMEOUT_SECONDS,
                open=False,
                kwargs={"row_factory": dict_row},
            )
            try:
                pool.open(wait=True, timeout=POSTGRES_POOL_INIT_TIMEOUT_SECONDS)
            except (psycopg.Error, PoolTimeout, OSError):
                pool.close()
                logger.error("PostgreSQL connection failed; check DATABASE_URL and network access")
                raise DatabaseUnavailableError("PostgreSQL database unavailable") from None
            _pool = pool
    return _pool


@contextmanager
def connect():
    if DATABASE_BACKEND == "sqlite":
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
        return

    with _get_pool().connection(timeout=POSTGRES_POOL_TIMEOUT_SECONDS) as connection:
        yield _PostgresConnection(connection)


def close():
    """Close the PostgreSQL pool during application shutdown."""
    global _pool
    with _pool_lock:
        if _pool is not None:
            _pool.close()
            _pool = None


def _as_datetime(value):
    if isinstance(value, datetime):
        result = value
    else:
        result = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if result.tzinfo is None:
        result = result.replace(tzinfo=timezone.utc)
    return result.astimezone(timezone.utc)


def _normalize_row(row):
    if row is None:
        return None
    result = dict(row)
    for key in ("timestamp", "created_at", "resolved_at"):
        value = result.get(key)
        if isinstance(value, datetime):
            utc_value = value.astimezone(timezone.utc)
            result[key] = utc_value.isoformat().replace(".000000+00:00", "+00:00")
    return result


def _row_dict(row, cursor):
    if row is None:
        return None
    if isinstance(row, sqlite3.Row) or isinstance(row, dict):
        return _normalize_row(row)
    return _normalize_row(dict(zip((column.name for column in cursor.description), row)))


def _fetchone_dict(cursor):
    return _row_dict(cursor.fetchone(), cursor)


def _fetchall_dict(cursor):
    return [_row_dict(row, cursor) for row in cursor]


def initialize_db():
    if DATABASE_BACKEND == "postgres":
        try:
            with connect() as connection:
                connection.execute(
                    """SELECT id, timestamp, temperature, humidity, gas_level, battery,
                              robot_status, obstacle, source
                       FROM sensor_readings LIMIT 0"""
                )
                connection.execute(
                    """SELECT id, alert_type, reading, status, created_at, resolved_at
                       FROM alerts LIMIT 0"""
                )
                index = connection.execute(
                    """SELECT 1 FROM pg_indexes
                       WHERE schemaname = current_schema()
                         AND indexname = 'uq_alerts_active_type'"""
                ).fetchone()
                if not index:
                    raise DatabaseUnavailableError(
                        "PostgreSQL schema is missing the active-alert uniqueness index"
                    )
        except DATABASE_ERRORS:
            close()
            logger.error("PostgreSQL schema check failed; apply the versioned SQL migration")
            raise DatabaseUnavailableError(
                "PostgreSQL database unavailable or schema is not migrated"
            ) from None
        return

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
    if DATABASE_BACKEND == "postgres":
        ts = _as_datetime(ts)
    obstacle_value = -1 if obstacle is None else int(obstacle)
    with connect() as c:
        if DATABASE_BACKEND == "postgres":
            cur = c.execute(
                """INSERT INTO sensor_readings
                   (timestamp, temperature, humidity, gas_level, battery, robot_status, obstacle, source)
                   VALUES (?,?,?,?,?,?,?,?) RETURNING id""",
                (
                    ts, temperature, humidity, gas_level, battery, robot_status,
                    obstacle_value, source,
                ),
            )
            row_id = cur.fetchone()["id"]
        else:
            cur = c.execute(
                """INSERT INTO sensor_readings
                   (timestamp, temperature, humidity, gas_level, battery, robot_status, obstacle, source)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (
                    ts, temperature, humidity, gas_level, battery, robot_status,
                    obstacle_value, source,
                ),
            )
            row_id = cur.lastrowid
        row = _fetchone_dict(c.execute("SELECT * FROM sensor_readings WHERE id=?", (row_id,)))
    return row


def latest_reading():
    with connect() as c:
        row = _fetchone_dict(c.execute("SELECT * FROM sensor_readings ORDER BY id DESC LIMIT 1"))
    return row


def sensor_history(limit=100):
    with connect() as c:
        rows = _fetchall_dict(
            c.execute("SELECT * FROM sensor_readings ORDER BY id DESC LIMIT ?", (limit,))
        )
    return list(reversed(rows))  # oldest first, ready for charts


def iter_sensor_history():
    with connect() as c:
        cursor = c.execute("SELECT * FROM sensor_readings ORDER BY id")
        for row in cursor:
            yield _row_dict(row, cursor)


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
    """Open new alerts, resolve cleared ones, never duplicate an active alert."""
    active_types = {a[0] for a in active}
    ts = now_iso()
    if DATABASE_BACKEND == "postgres":
        ts = _as_datetime(ts)
    with connect() as c:
        if DATABASE_BACKEND == "sqlite":
            c.execute("BEGIN IMMEDIATE")
        else:
            c.execute("SELECT pg_advisory_xact_lock(?)", (748201934,))
        open_rows = c.execute(
            "SELECT id, alert_type FROM alerts WHERE status='ACTIVE'"
        ).fetchall()
        open_types = {r["alert_type"] for r in open_rows}

        for alert_type, reading, _severity in active:
            if alert_type not in open_types:
                if DATABASE_BACKEND == "postgres":
                    c.execute(
                        """INSERT INTO alerts (alert_type, reading, status, created_at)
                           VALUES (?,?,?,?)
                           ON CONFLICT (alert_type) WHERE status = 'ACTIVE' DO NOTHING""",
                        (alert_type, reading, "ACTIVE", ts),
                    )
                else:
                    c.execute(
                        "INSERT INTO alerts (alert_type, reading, status, created_at) VALUES (?,?,?,?)",
                        (alert_type, reading, "ACTIVE", ts),
                    )
                open_types.add(alert_type)
        for row in open_rows:
            if row["alert_type"] not in active_types:
                c.execute(
                    "UPDATE alerts SET status='RESOLVED', resolved_at=? WHERE id=?",
                    (ts, row["id"]),
                )


def alert_history(limit=200):
    with connect() as c:
        rows = _fetchall_dict(
            c.execute("SELECT * FROM alerts ORDER BY id DESC LIMIT ?", (limit,))
        )
    return rows


def iter_alert_history():
    with connect() as c:
        cursor = c.execute("SELECT * FROM alerts ORDER BY id DESC")
        for row in cursor:
            yield _row_dict(row, cursor)


def alert_counts():
    with connect() as c:
        if DATABASE_BACKEND == "postgres":
            rows = c.execute("SELECT status, COUNT(*) AS n FROM alerts GROUP BY status").fetchall()
        else:
            rows = c.execute("SELECT status, COUNT(*) n FROM alerts GROUP BY status").fetchall()
    counts = {r["status"]: r["n"] for r in rows}
    return {"active": counts.get("ACTIVE", 0), "resolved": counts.get("RESOLVED", 0)}
