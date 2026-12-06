"""Copy an existing LabGuard SQLite database to the selected PostgreSQL database.

The SQLite source is opened read-only. The PostgreSQL schema migration must be
applied manually before running this utility.
"""

import argparse
import hashlib
import json
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

import db

MIGRATION_ERRORS = (ValueError, sqlite3.Error) + db.DATABASE_ERRORS


READING_COLUMNS = (
    "id",
    "timestamp",
    "temperature",
    "humidity",
    "gas_level",
    "battery",
    "robot_status",
    "obstacle",
    "source",
)
ALERT_COLUMNS = (
    "id",
    "alert_type",
    "reading",
    "status",
    "created_at",
    "resolved_at",
)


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


def _read_sqlite(source):
    uri = source.resolve().as_uri() + "?mode=ro"
    connection = sqlite3.connect(uri, uri=True)
    connection.row_factory = sqlite3.Row
    try:
        readings = [
            dict(row)
            for row in connection.execute(
                "SELECT " + ", ".join(READING_COLUMNS)
                + " FROM sensor_readings ORDER BY id"
            )
        ]
        alerts = [
            dict(row)
            for row in connection.execute(
                "SELECT " + ", ".join(ALERT_COLUMNS) + " FROM alerts ORDER BY id"
            )
        ]
    finally:
        connection.close()
    return readings, alerts


def migrate(source):
    if db.DATABASE_BACKEND != "postgres":
        raise ValueError("Set DATABASE_BACKEND=postgres before running this utility")
    if not source.is_file():
        raise ValueError("The SQLite source file does not exist")

    readings, alerts = _read_sqlite(source)
    reading_count, reading_digest = _digest(readings, {"timestamp"})
    alert_count, alert_digest = _digest(alerts, {"created_at", "resolved_at"})

    with db.connect() as target:
        for reading in readings:
            target.execute(
                """INSERT INTO sensor_readings
                   (id, timestamp, temperature, humidity, gas_level, battery,
                    robot_status, obstacle, source)
                   VALUES (?,?,?,?,?,?,?,?,?)
                   ON CONFLICT (id) DO NOTHING""",
                tuple(reading[column] for column in READING_COLUMNS),
            )
        for alert in alerts:
            target.execute(
                """INSERT INTO alerts
                   (id, alert_type, reading, status, created_at, resolved_at)
                   VALUES (?,?,?,?,?,?)
                   ON CONFLICT (id) DO NOTHING""",
                tuple(alert[column] for column in ALERT_COLUMNS),
            )

        target.execute(
            """SELECT setval(
                   pg_get_serial_sequence('sensor_readings', 'id'),
                   COALESCE(MAX(id), 1),
                   MAX(id) IS NOT NULL
               ) FROM sensor_readings"""
        )
        target.execute(
            """SELECT setval(
                   pg_get_serial_sequence('alerts', 'id'),
                   COALESCE(MAX(id), 1),
                   MAX(id) IS NOT NULL
               ) FROM alerts"""
        )

        target_readings = [
            dict(row)
            for row in target.execute(
                "SELECT " + ", ".join(READING_COLUMNS) + " FROM sensor_readings ORDER BY id"
            )
        ]
        target_alerts = [
            dict(row)
            for row in target.execute(
                "SELECT " + ", ".join(ALERT_COLUMNS) + " FROM alerts ORDER BY id"
            )
        ]
        target_reading_count, target_reading_digest = _digest(
            target_readings, {"timestamp"}
        )
        target_alert_count, target_alert_digest = _digest(
            target_alerts, {"created_at", "resolved_at"}
        )
        if (
            target_reading_count != reading_count
            or target_reading_digest != reading_digest
            or target_alert_count != alert_count
            or target_alert_digest != alert_digest
        ):
            raise ValueError(
                "PostgreSQL validation failed: target rows differ from the SQLite source"
            )

    return {
        "source": str(source.resolve()),
        "readings": {
            "source_count": reading_count,
            "target_count": target_reading_count,
            "sha256": reading_digest,
        },
        "alerts": {
            "source_count": alert_count,
            "target_count": target_alert_count,
            "sha256": alert_digest,
        },
        "validation": "passed",
    }


def main():
    parser = argparse.ArgumentParser(description="Migrate LabGuard SQLite records to PostgreSQL")
    parser.add_argument("sqlite_db", type=Path, help="existing LabGuard SQLite database")
    parser.add_argument(
        "--report",
        type=Path,
        help="optional path to write the JSON migration report (default: stdout)",
    )
    args = parser.parse_args()
    if args.report and args.report.resolve() == args.sqlite_db.resolve():
        parser.error("the report path must not overwrite the SQLite source")

    try:
        report = migrate(args.sqlite_db)
    except MIGRATION_ERRORS as error:
        # Do not print connection details or credentials from driver exceptions.
        print(
            f"Migration failed ({type(error).__name__}); "
            "the SQLite source was not modified.",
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
