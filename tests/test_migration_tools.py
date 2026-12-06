import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import db
from migrate_sqlite_to_postgres import _read_sqlite, migrate
from restore_postgres_to_sqlite import restore


class MigrationUtilitySafetyTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.source = Path(self.temp_dir.name) / "source.sqlite"
        connection = sqlite3.connect(self.source)
        connection.executescript(
            """CREATE TABLE sensor_readings (
                   id INTEGER PRIMARY KEY, timestamp TEXT NOT NULL,
                   temperature REAL NOT NULL, humidity REAL NOT NULL,
                   gas_level INTEGER NOT NULL, battery INTEGER NOT NULL,
                   robot_status TEXT NOT NULL, obstacle INTEGER NOT NULL,
                   source TEXT NOT NULL
               );
               CREATE TABLE alerts (
                   id INTEGER PRIMARY KEY, alert_type TEXT NOT NULL,
                   reading TEXT NOT NULL, status TEXT NOT NULL,
                   created_at TEXT NOT NULL, resolved_at TEXT
               );
               INSERT INTO sensor_readings VALUES
                   (17, '2026-01-02T03:04:05+00:00', 25.5, 52.0, 125, 87,
                    'PATROLLING', -1, 'imported');
               INSERT INTO alerts VALUES
                   (29, 'HIGH TEMPERATURE', '40 C', 'RESOLVED',
                    '2026-01-02T03:05:00+00:00', '2026-01-02T03:06:00+00:00');"""
        )
        connection.commit()
        connection.close()

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_source_is_read_only_and_ids_and_sources_are_preserved(self):
        readings, alerts = _read_sqlite(self.source)

        self.assertEqual(readings[0]["id"], 17)
        self.assertEqual(readings[0]["source"], "imported")
        self.assertEqual(alerts[0]["id"], 29)
        with self.assertRaises(sqlite3.OperationalError):
            connection = sqlite3.connect(
                self.source.resolve().as_uri() + "?mode=ro", uri=True
            )
            try:
                connection.execute("UPDATE sensor_readings SET battery=0 WHERE id=17")
            finally:
                connection.close()

    def test_migration_requires_explicit_postgres_backend(self):
        with patch.object(db, "DATABASE_BACKEND", "sqlite"):
            with self.assertRaisesRegex(ValueError, "DATABASE_BACKEND=postgres"):
                migrate(self.source)
            destination = Path(self.temp_dir.name) / "rollback.sqlite"
            with self.assertRaisesRegex(ValueError, "DATABASE_BACKEND=postgres"):
                restore(destination)
            self.assertFalse(destination.exists())

        connection = sqlite3.connect(self.source)
        battery = connection.execute(
            "SELECT battery FROM sensor_readings WHERE id=17"
        ).fetchone()[0]
        connection.close()
        self.assertEqual(battery, 87)


if __name__ == "__main__":
    unittest.main()
