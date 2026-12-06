import asyncio
import importlib
import json
import os
import sqlite3
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from unittest.mock import patch
from urllib.parse import urlsplit

from fastapi.testclient import TestClient
import psycopg

import db
import main
from migrate_sqlite_to_postgres import migrate
from restore_postgres_to_sqlite import restore


TEST_DATABASE_URL = os.getenv("LABGUARD_TEST_DATABASE_URL", "")
TEST_DATABASE_HOSTS = {"localhost", "127.0.0.1", "::1"}


@unittest.skipUnless(
    TEST_DATABASE_URL,
    "Set LABGUARD_TEST_DATABASE_URL to an isolated local PostgreSQL test database",
)
class PostgreSQLIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        parsed = urlsplit(TEST_DATABASE_URL)
        database_name = parsed.path.lstrip("/")
        if parsed.hostname not in TEST_DATABASE_HOSTS or "test" not in database_name.lower():
            raise RuntimeError(
                "PostgreSQL integration tests require localhost and a database name containing 'test'"
            )

        cls.original_environment = {
            key: os.environ.get(key)
            for key in ("DATABASE_BACKEND", "DATABASE_URL")
        }
        os.environ["DATABASE_BACKEND"] = "postgres"
        os.environ["DATABASE_URL"] = TEST_DATABASE_URL
        importlib.reload(db)

        migration = (
            Path(__file__).resolve().parents[1]
            / "migrations"
            / "001_initial_postgres.sql"
        ).read_text(encoding="utf-8")
        with db.connect() as connection:
            connection.execute("DROP TABLE IF EXISTS alerts, sensor_readings CASCADE")
            for statement in migration.split(";"):
                if statement.strip():
                    connection.execute(statement)
        db.initialize_db()

    @classmethod
    def tearDownClass(cls):
        db.close()
        for key, value in cls.original_environment.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        importlib.reload(db)

    def setUp(self):
        with db.connect() as connection:
            connection.execute("TRUNCATE sensor_readings, alerts RESTART IDENTITY")

    def test_connection_and_migrated_schema(self):
        with db.connect() as connection:
            database_name = connection.execute("SELECT current_database()").fetchone()[
                "current_database"
            ]
            scalar = connection.execute("SELECT 17 AS value").fetchone()[0]
            tls = connection.execute(
                """SELECT ssl, version FROM pg_stat_ssl
                   WHERE pid = pg_backend_pid()"""
            ).fetchone()
            constraints = connection.execute(
                """SELECT COUNT(*) AS count FROM information_schema.table_constraints
                   WHERE table_schema = current_schema()
                     AND table_name IN ('sensor_readings', 'alerts')
                     AND constraint_type IN ('CHECK', 'PRIMARY KEY')"""
            ).fetchone()["count"]

        self.assertIn("test", database_name.lower())
        self.assertEqual(scalar, 17)
        self.assertTrue(tls["ssl"])
        self.assertIn("TLS", tls["version"])
        self.assertGreaterEqual(constraints, 6)

    def test_schema_check_fails_closed_when_required_index_is_missing(self):
        with db.connect() as connection:
            connection.execute("DROP INDEX uq_alerts_active_type")

        with self.assertRaises(db.DatabaseUnavailableError):
            db.initialize_db()

        with db.connect() as connection:
            connection.execute(
                """CREATE UNIQUE INDEX uq_alerts_active_type
                   ON alerts(alert_type) WHERE status = 'ACTIVE'"""
            )
        db.initialize_db()

    def test_tls_rejects_untrusted_hostname(self):
        with self.assertRaises(db.psycopg.OperationalError):
            db.psycopg.connect(
                db._postgres_conninfo(),
                host="not-localhost.invalid",
                hostaddr="127.0.0.1",
                connect_timeout=3,
            )

    def test_reading_insertion_history_and_utc_timestamp(self):
        reading = db.save_reading(
            25.5,
            52.0,
            125,
            87,
            robot_status="PATROLLING",
            obstacle=None,
            source="hardware",
            timestamp="2026-01-02T03:04:05+02:00",
        )

        self.assertEqual(reading["source"], "hardware")
        self.assertEqual(reading["obstacle"], -1)
        self.assertEqual(reading["timestamp"], "2026-01-02T01:04:05+00:00")
        self.assertEqual(db.latest_reading()["id"], reading["id"])
        self.assertEqual(db.sensor_history(limit=1), [reading])

    def test_historical_readings_are_ordered_and_limited(self):
        first = db.save_reading(20, 40, 100, 90, timestamp="2026-01-01T00:00:00Z")
        second = db.save_reading(21, 41, 101, 89, timestamp="2026-01-02T00:00:00Z")
        third = db.save_reading(22, 42, 102, 88, timestamp="2026-01-03T00:00:00Z")

        self.assertEqual(
            [row["id"] for row in db.sensor_history(limit=2)],
            [second["id"], third["id"]],
        )
        self.assertEqual([row["id"] for row in db.sensor_history(limit=3)], [
            first["id"], second["id"], third["id"]
        ])

    def test_invalid_database_reading_is_rejected(self):
        with self.assertRaises(db.psycopg.errors.CheckViolation):
            db.save_reading(temperature=100, humidity=50, gas_level=100, battery=80)
        self.assertIsNone(db.latest_reading())

    def test_alert_deduplication_is_transaction_safe_and_resolution_preserves_history(self):
        active = [("HIGH TEMPERATURE", "40 C", "warn")]
        barrier = Barrier(8)

        def update():
            barrier.wait()
            db.update_alerts(active)

        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(lambda _index: update(), range(8)))

        alerts = db.alert_history()
        self.assertEqual(len(alerts), 1)
        self.assertEqual(alerts[0]["status"], "ACTIVE")

        db.update_alerts([])
        resolved = db.alert_history()
        self.assertEqual(len(resolved), 1)
        self.assertEqual(resolved[0]["status"], "RESOLVED")
        self.assertIsNotNone(resolved[0]["resolved_at"])

    def test_transaction_rolls_back_failed_writes(self):
        with self.assertRaises(RuntimeError):
            with db.connect() as connection:
                connection.execute(
                    """INSERT INTO sensor_readings
                       (timestamp, temperature, humidity, gas_level, battery,
                        robot_status, obstacle, source)
                       VALUES (NOW(), 25, 50, 100, 80, 'PATROLLING', 0, 'hardware')"""
                )
                raise RuntimeError("force rollback")
        self.assertIsNone(db.latest_reading())

    def test_interrupted_sqlite_migration_rolls_back_target_and_preserves_source(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "interrupted.sqlite"
            connection = sqlite3.connect(source)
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
                       (1, '2026-01-02T03:04:05+00:00', 25.5, 52.0, 125, 87,
                        'PATROLLING', -1, 'imported');
                   INSERT INTO sensor_readings VALUES
                       (2, '2026-01-02T03:04:06+00:00', 100, 52.0, 125, 87,
                        'PATROLLING', -1, 'imported');"""
            )
            connection.commit()
            connection.close()

            with self.assertRaises(db.psycopg.errors.CheckViolation):
                migrate(source)

            source_connection = sqlite3.connect(source)
            source_count = source_connection.execute(
                "SELECT COUNT(*) FROM sensor_readings"
            ).fetchone()[0]
            source_connection.close()

        with db.connect() as target:
            target_count = target.execute(
                "SELECT COUNT(*) AS count FROM sensor_readings"
            ).fetchone()["count"]
        self.assertEqual(source_count, 2)
        self.assertEqual(target_count, 0)

    def test_sqlite_migration_preserves_ids_and_is_safe_to_rerun(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source.sqlite"
            connection = sqlite3.connect(source)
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
                   );"""
            )
            connection.executemany(
                "INSERT INTO sensor_readings VALUES (?,?,?,?,?,?,?,?,?)",
                [
                    (42, "2026-01-02T03:04:05+02:00", 25.5, 52.0, 125, 87,
                     "PATROLLING", -1, "imported"),
                    (44, "2026-01-03T03:04:05+00:00", 26.0, 51.5, 200, 80,
                     "SIMULATED", 0, "simulation"),
                    (55, "2026-01-04T03:04:05+00:00", 29.0, 60.0, 345, 90,
                     "PATROLLING", 1, "hardware"),
                ],
            )
            connection.executemany(
                "INSERT INTO alerts VALUES (?,?,?,?,?,?)",
                [
                    (23, "HIGH TEMPERATURE", "40 C", "RESOLVED",
                     "2026-01-02T03:05:00+00:00", "2026-01-02T03:06:00+00:00"),
                    (24, "OBSTACLE DETECTED", "Navigation warning", "ACTIVE",
                     "2026-01-04T03:06:00+00:00", None),
                ],
            )
            connection.commit()
            connection.close()

            first = migrate(source)
            second = migrate(source)
            rollback_copy = Path(directory) / "rollback.sqlite"
            restored = restore(rollback_copy)
            with self.assertRaises(ValueError):
                restore(rollback_copy)
            rollback_connection = sqlite3.connect(rollback_copy)
            rollback_connection.row_factory = sqlite3.Row
            rollback_ids = [
                row["id"]
                for row in rollback_connection.execute(
                "SELECT id FROM sensor_readings"
                ).fetchall()
            ]
            rollback_rows = rollback_connection.execute(
                "SELECT source, obstacle, timestamp FROM sensor_readings ORDER BY id"
            ).fetchall()
            rollback_alert_count = rollback_connection.execute(
                "SELECT COUNT(*) FROM alerts"
            ).fetchone()[0]
            integrity = rollback_connection.execute("PRAGMA integrity_check").fetchone()[0]
            rollback_connection.close()

        self.assertEqual(first["validation"], "passed")
        self.assertEqual(first["readings"]["source_count"], 3)
        self.assertEqual(first["alerts"]["source_count"], 2)
        self.assertEqual(first["readings"]["sha256"], second["readings"]["sha256"])
        self.assertEqual(restored["validation"], "passed")
        self.assertEqual(rollback_ids, [42, 44, 55])
        self.assertEqual(rollback_rows[0]["source"], "imported")
        self.assertEqual(rollback_rows[0]["obstacle"], -1)
        self.assertEqual(rollback_rows[0]["timestamp"], "2026-01-02T01:04:05+00:00")
        self.assertEqual(rollback_rows[1]["source"], "simulation")
        self.assertEqual(rollback_rows[2]["source"], "hardware")
        self.assertEqual(rollback_alert_count, 2)
        self.assertEqual(integrity, "ok")
        self.assertEqual(db.latest_reading()["id"], 55)
        self.assertEqual([row["id"] for row in db.alert_history()], [24, 23])
        next_reading = db.save_reading(27.0, 53.0, 150, 86, source="hardware")
        self.assertEqual(next_reading["id"], 56)

    def test_authenticated_api_csv_invalid_telemetry_and_sse(self):
        with patch.object(main, "SIMULATION", False), patch.object(
            main, "DASHBOARD_PASSWORD", "postgres-test-password"
        ), patch.object(main, "DEVICE_API_KEY", "postgres-test-device-key-32"):
            with TestClient(main.app, follow_redirects=False) as client:
                self.assertEqual(client.get("/api/history").status_code, 401)
                self.assertEqual(client.get("/api/stream").status_code, 401)
                self.assertEqual(
                    client.post(
                        "/login", data={"password": "postgres-test-password"}
                    ).status_code,
                    303,
                )
                invalid = client.post(
                    "/api/readings",
                    headers={"X-API-Key": "postgres-test-device-key-32"},
                    json={"temperature": 100, "humidity": 50, "gas_level": 100, "battery": 80},
                )
                self.assertEqual(invalid.status_code, 422)
                self.assertEqual(db.sensor_history(), [])
                inserted = client.post(
                    "/api/readings",
                    headers={"X-API-Key": "postgres-test-device-key-32"},
                    json={"temperature": 40.0, "humidity": 50.0, "gas_level": 100, "battery": 80},
                )
                self.assertEqual(inserted.status_code, 201)
                self.assertIn("temperature_c", client.get("/api/export/sensors.csv").text)
                self.assertIn("alert_type", client.get("/api/export/alerts.csv").text)

                class ConnectedRequest:
                    async def is_disconnected(self):
                        return False

                async def first_event():
                    response = await main.api_stream(ConnectedRequest())
                    iterator = response.body_iterator
                    try:
                        chunk = await anext(iterator)
                    finally:
                        await iterator.aclose()
                    return chunk.decode() if isinstance(chunk, bytes) else chunk

                event = json.loads(
                    asyncio.run(first_event()).removeprefix("data: ")
                )
                self.assertEqual(event["reading"]["id"], inserted.json()["id"])
                self.assertEqual(event["reading"]["source"], "hardware")

    def test_database_disconnect_and_connection_pool_recovery(self):
        db.close()
        with db.connect() as connection:
            backend_pid = connection.execute(
                "SELECT pg_backend_pid() AS pid"
            ).fetchone()["pid"]

        with psycopg.connect(db._postgres_conninfo()) as killer:
            terminated = killer.execute(
                "SELECT pg_terminate_backend(%s)", (backend_pid,)
            ).fetchone()[0]
        self.assertTrue(terminated)

        recovered = False
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            try:
                with db.connect() as connection:
                    self.assertEqual(
                        connection.execute("SELECT 1 AS value").fetchone()["value"],
                        1,
                    )
                recovered = True
                break
            except psycopg.OperationalError:
                time.sleep(0.25)
        self.assertTrue(recovered, "pool did not recover after the server disconnected a connection")

    def test_pool_can_reconnect_after_explicit_close(self):
        db.close()
        self.assertIsNone(db._pool)
        with db.connect() as connection:
            first_pid = connection.execute(
                "SELECT pg_backend_pid() AS pid"
            ).fetchone()["pid"]
        with db.connect() as connection:
            second_pid = connection.execute(
                "SELECT pg_backend_pid() AS pid"
            ).fetchone()["pid"]
        self.assertEqual(first_pid, second_pid)
        self.assertGreaterEqual(db._pool.get_stats()["pool_size"], 1)
        self.assertIsNotNone(db._pool)
        db.close()
        self.assertIsNone(db._pool)


if __name__ == "__main__":
    unittest.main()
