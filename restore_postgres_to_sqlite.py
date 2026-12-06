"""Export PostgreSQL records to a new SQLite file for a controlled rollback."""

import argparse
import hashlib
import json
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

import db
from migrate_sqlite_to_postgres import ALERT_COLUMNS, READING_COLUMNS

RESTORE_ERRORS = (ValueError, OSError, sqlite3.Error) + db.DATABASE_ERRORS


def _canonical_datetime(value):
    if value is None:
        return None
    if isinstance(value, datetime):
        parsed = value
    else:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).isoformat(timespec="microseconds")


def _digest(rows, timestamp_columns):
    digest = hashlib.sha256()
    count = 0
    for row in rows:
        normalized = {
            key: _canonical_datetime(value) if key in timestamp_columns else value
            for key, value in row.items()
        }
        digest.update(
            json.dumps(normalized, sort_keys=True, separators=(",", ":")).encode("utf-8")
        )
        digest.update(b"\n")
        count += 1
    return count, digest.hexdigest()


def _read_postgres():
    with db.connect() as source:
        source.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        readings = [
            db._normalize_row(row)
            for row in source.execute(
                "SELECT " + ", ".join(READING_COLUMNS) + " FROM sensor_readings ORDER BY id"
            )
        ]
        alerts = [
            db._normalize_row(row)
            for row in source.execute(
                "SELECT " + ", ".join(ALERT_COLUMNS) + " FROM alerts ORDER BY id"
            )
        ]
    return readings, alerts


def restore(destination):
    if db.DATABASE_BACKEND != "postgres":
        raise ValueError("Set DATABASE_BACKEND=postgres before exporting")
    destination = destination.resolve()
    if destination.exists():
        raise ValueError("The SQLite destination already exists; refusing to overwrite it")
    if not destination.parent.is_dir():
        raise ValueError("The SQLite destination directory does not exist")

    readings, alerts = _read_postgres()
    reading_count, reading_digest = _digest(readings, {"timestamp"})
    alert_count, alert_digest = _digest(alerts, {"created_at", "resolved_at"})

    with destination.open("xb"):
        pass
    connection = sqlite3.connect(destination)
    connection.row_factory = sqlite3.Row
    try:
        connection.execute("BEGIN")
        connection.execute(
            """CREATE TABLE sensor_readings (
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
        connection.execute(
            """CREATE TABLE alerts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                alert_type TEXT NOT NULL,
                reading TEXT NOT NULL,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL,
                resolved_at TEXT
            )"""
        )
        connection.execute(
            "CREATE INDEX idx_readings_ts ON sensor_readings(timestamp)"
        )
        connection.executemany(
            """INSERT INTO sensor_readings
               (id, timestamp, temperature, humidity, gas_level, battery,
                robot_status, obstacle, source)
               VALUES (?,?,?,?,?,?,?,?,?)""",
            [tuple(row[column] for column in READING_COLUMNS) for row in readings],
        )
        connection.executemany(
            """INSERT INTO alerts
               (id, alert_type, reading, status, created_at, resolved_at)
               VALUES (?,?,?,?,?,?)""",
            [tuple(row[column] for column in ALERT_COLUMNS) for row in alerts],
        )

        restored_readings = [
            dict(row)
            for row in connection.execute(
                "SELECT " + ", ".join(READING_COLUMNS) + " FROM sensor_readings ORDER BY id"
            )
        ]
        restored_alerts = [
            dict(row)
            for row in connection.execute(
                "SELECT " + ", ".join(ALERT_COLUMNS) + " FROM alerts ORDER BY id"
            )
        ]
        restored_reading_count, restored_reading_digest = _digest(
            restored_readings, {"timestamp"}
        )
        restored_alert_count, restored_alert_digest = _digest(
            restored_alerts, {"created_at", "resolved_at"}
        )
        if (
            restored_reading_count != reading_count
            or restored_reading_digest != reading_digest
            or restored_alert_count != alert_count
            or restored_alert_digest != alert_digest
        ):
            raise ValueError("SQLite validation failed: restored records differ from PostgreSQL")
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()

    return {
        "destination": str(destination),
        "readings": {
            "source_count": reading_count,
            "target_count": restored_reading_count,
            "sha256": reading_digest,
        },
        "alerts": {
            "source_count": alert_count,
            "target_count": restored_alert_count,
            "sha256": alert_digest,
        },
        "validation": "passed",
    }


def main():
    parser = argparse.ArgumentParser(
        description="Export PostgreSQL records to a new SQLite rollback database"
    )
    parser.add_argument("sqlite_destination", type=Path, help="new SQLite file to create")
    parser.add_argument("--report", type=Path, help="optional JSON migration report path")
    args = parser.parse_args()
    if args.report and args.report.resolve() == args.sqlite_destination.resolve():
        parser.error("the report path must not overwrite the SQLite destination")

    try:
        report = restore(args.sqlite_destination)
    except RESTORE_ERRORS as error:
        print(
            f"PostgreSQL export failed ({type(error).__name__}); "
            "the PostgreSQL source was not modified.",
            file=sys.stderr,
        )
        return 1

    output = json.dumps(report, indent=2)
    if args.report:
        args.report.write_text(output + "\n", encoding="utf-8")
    else:
        print(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
