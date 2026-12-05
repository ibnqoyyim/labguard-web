"""Import readings and alerts from the old Streamlit database (dq_lg1.db).

Usage (run BEFORE the first start of the website, or add --replace):

    python import_old_db.py path/to/dq_lg1.db
    python import_old_db.py path/to/dq_lg1.db --replace

The old file is opened read-only and is never changed.
"""

import argparse
import sqlite3
import sys
from pathlib import Path

import db


def main():
    parser = argparse.ArgumentParser(description="Import old DQ-LG1 data")
    parser.add_argument("old_db", type=Path, help="path to the old dq_lg1.db")
    parser.add_argument("--replace", action="store_true",
                        help="clear the website database first (removes its simulated seed data)")
    args = parser.parse_args()

    if not args.old_db.exists():
        sys.exit(f"Cannot find {args.old_db}")

    db.initialize_db()

    with db.connect() as new:
        existing = new.execute("SELECT COUNT(*) FROM sensor_readings").fetchone()[0]
        if existing and not args.replace:
            sys.exit(
                f"The website database already has {existing} readings.\n"
                "Run again with --replace to clear them first, or delete labguard.db."
            )
        if args.replace:
            new.execute("DELETE FROM sensor_readings")
            new.execute("DELETE FROM alerts")

    old = sqlite3.connect(f"file:{args.old_db.resolve()}?mode=ro", uri=True)
    old.row_factory = sqlite3.Row

    readings = old.execute(
        """SELECT timestamp, temperature, humidity, gas_level, battery
           FROM sensor_readings
           WHERE temperature IS NOT NULL AND humidity IS NOT NULL
             AND gas_level IS NOT NULL AND battery IS NOT NULL
           ORDER BY id"""
    ).fetchall()

    alerts = old.execute(
        """SELECT alert_type, reading, started_at, resolved_at, status
           FROM alerts ORDER BY id"""
    ).fetchall()
    old.close()

    with db.connect() as new:
        new.executemany(
            """INSERT INTO sensor_readings
               (timestamp, temperature, humidity, gas_level, battery, robot_status, obstacle, source)
               VALUES (?,?,?,?,?, 'PATROLLING', 0, 'simulation')""",
            [(r["timestamp"], r["temperature"], r["humidity"], r["gas_level"], r["battery"]) for r in readings],
        )
        new.executemany(
            """INSERT INTO alerts (alert_type, reading, status, created_at, resolved_at)
               VALUES (?,?,?,?,?)""",
            [(a["alert_type"], a["reading"] or "", a["status"], a["started_at"], a["resolved_at"]) for a in alerts],
        )

    print(f"Imported {len(readings)} sensor readings and {len(alerts)} alerts into {db.DB_PATH}")
    print("The robot_events table is not used by the website, so it was left behind.")


if __name__ == "__main__":
    main()
