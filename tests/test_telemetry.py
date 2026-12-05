import asyncio
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import Barrier

from fastapi.testclient import TestClient

import db
import main


class DatabaseReliabilityTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_db_path = db.DB_PATH
        db.DB_PATH = Path(self.temp_dir.name) / "nested" / "telemetry.sqlite"
        db.initialize_db()

    def tearDown(self):
        db.DB_PATH = self.original_db_path
        self.temp_dir.cleanup()

    def test_initialization_creates_database_and_preserves_records(self):
        db.save_reading(25, 50, 100, 80, source="hardware")
        db.initialize_db()

        self.assertTrue(db.DB_PATH.is_file())
        self.assertEqual(len(db.sensor_history()), 1)
        self.assertEqual(db.sensor_history()[0]["source"], "hardware")

    def test_file_database_uses_wal_journal_mode(self):
        with db.connect() as connection:
            mode = connection.execute("PRAGMA journal_mode").fetchone()[0]

        self.assertEqual(mode.lower(), "wal")

    def test_failed_write_rolls_back_transaction(self):
        with self.assertRaises(sqlite3.IntegrityError):
            with db.connect() as connection:
                connection.execute(
                    "INSERT INTO sensor_readings "
                    "(timestamp, temperature, humidity, gas_level, battery) "
                    "VALUES (?, ?, ?, ?, ?)",
                    (db.now_iso(), None, 50, 100, 80),
                )

        self.assertEqual(len(db.sensor_history()), 0)

    def test_concurrent_reads_and_writes_complete(self):
        count = 64
        barrier = Barrier(8)

        def operation(index):
            barrier.wait()
            if index % 2 == 0:
                return db.sensor_history()
            return db.save_reading(
                temperature=20 + index / 10,
                humidity=50,
                gas_level=index,
                battery=90,
                source="hardware",
            )

        with ThreadPoolExecutor(max_workers=8) as pool:
            outcomes = list(pool.map(operation, range(count)))

        written = [row for row in outcomes if isinstance(row, dict)]
        self.assertEqual(len(outcomes), count)
        self.assertEqual(len(written), count // 2)
        self.assertEqual(len(db.sensor_history(limit=count)), count // 2)
        self.assertEqual(len({row["id"] for row in written}), count // 2)

    def test_concurrent_identical_alert_updates_do_not_duplicate(self):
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

    def test_duplicate_samples_keep_single_active_alert(self):
        sample = {
            "temperature": 40,
            "humidity": 50,
            "gas_level": 100,
            "battery": 80,
        }
        for _ in range(2):
            reading = main.ingest(sample.copy(), "hardware")
            db.update_alerts(db.current_alerts(reading))

        self.assertEqual(len(db.sensor_history()), 2)
        self.assertEqual(len(db.alert_history()), 1)

    def test_alerts_resolve_without_deleting_history(self):
        high = db.save_reading(
            temperature=40, humidity=50, gas_level=100, battery=80
        )
        db.update_alerts(db.current_alerts(high))
        normal = db.save_reading(
            temperature=25, humidity=50, gas_level=100, battery=80
        )
        db.update_alerts(db.current_alerts(normal))

        alerts = db.alert_history()
        self.assertEqual(len(alerts), 1)
        self.assertEqual(alerts[0]["status"], "RESOLVED")
        self.assertIsNotNone(alerts[0]["resolved_at"])


class TelemetryIntegrityTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_db_path = db.DB_PATH
        self.original_device_api_key = main.DEVICE_API_KEY
        self.original_simulation = main.SIMULATION
        self.original_timeout = main.HARDWARE_TIMEOUT
        db.DB_PATH = Path(self.temp_dir.name) / "telemetry.sqlite"
        main.DEVICE_API_KEY = "phase-two-test-device-key"
        main.SIMULATION = False
        db.initialize_db()
        self.client = TestClient(main.app, follow_redirects=False)

    def tearDown(self):
        self.client.close()
        db.DB_PATH = self.original_db_path
        main.DEVICE_API_KEY = self.original_device_api_key
        main.SIMULATION = self.original_simulation
        main.HARDWARE_TIMEOUT = self.original_timeout
        self.temp_dir.cleanup()

    @staticmethod
    def payload():
        return {
            "temperature": 25.0,
            "humidity": 50.0,
            "gas_level": 100,
            "battery": 80,
        }

    def post_reading(self, payload):
        return self.client.post(
            "/api/readings",
            headers={"X-API-Key": main.DEVICE_API_KEY},
            json=payload,
        )

    def test_hardware_timeout_is_configurable(self):
        env = os.environ.copy()
        env.pop("RENDER", None)
        env["ENVIRONMENT"] = "development"
        env["HARDWARE_TIMEOUT_SECONDS"] = "7"
        result = subprocess.run(
            [
                sys.executable,
                "-c",
                "import main; print(main.HARDWARE_TIMEOUT)",
            ],
            cwd=Path(__file__).resolve().parents[1],
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "7")

    def test_invalid_payloads_do_not_write(self):
        cases = [
            {**self.payload(), "temperature": 86},
            {**self.payload(), "humidity": 101},
            {**self.payload(), "gas_level": -1},
            {**self.payload(), "battery": 101},
            {
                key: value
                for key, value in self.payload().items()
                if key != "humidity"
            },
            {**self.payload(), "timestamp": "not-a-timestamp"},
            {**self.payload(), "unexpected": "extra field"},
            {**self.payload(), "obstacle": "yes"},
            {**self.payload(), "robot_status": "<script>"},
        ]

        for payload in cases:
            with self.subTest(payload=payload):
                self.assertEqual(self.post_reading(payload).status_code, 422)

        self.assertEqual(len(db.sensor_history()), 0)

    def test_numeric_strings_are_rejected_as_malformed_sensor_data(self):
        payload = {**self.payload(), "temperature": "25.0"}

        response = self.post_reading(payload)

        self.assertEqual(response.status_code, 422)
        self.assertEqual(len(db.sensor_history()), 0)

    def test_valid_hardware_reading_uses_server_utc_timestamp(self):
        response = self.post_reading(
            {**self.payload(), "timestamp": "1900-01-01T00:00:00Z"}
        )
        reading = db.latest_reading()

        self.assertEqual(response.status_code, 201)
        self.assertEqual(reading["source"], "hardware")
        self.assertEqual(reading["obstacle"], -1)
        timestamp = datetime.fromisoformat(reading["timestamp"])
        self.assertIsNotNone(timestamp.tzinfo)
        self.assertGreater(
            timestamp,
            datetime.now(timezone.utc) - timedelta(seconds=5),
        )

    def test_firmware_contract_sample_is_accepted_by_device_api(self):
        sample_path = (
            Path(__file__).resolve().parents[1]
            / "firmware"
            / "testdata"
            / "valid_reading.json"
        )
        with sample_path.open(encoding="utf-8") as sample_file:
            payload = json.load(sample_file)

        response = self.post_reading(payload)

        self.assertEqual(response.status_code, 201, response.text)
        reading = db.latest_reading()
        self.assertEqual(reading["source"], "hardware")
        self.assertEqual(reading["temperature"], 25.0)
        self.assertEqual(reading["humidity"], 50.0)
        self.assertEqual(reading["gas_level"], 100)
        self.assertEqual(reading["battery"], 80)

    def test_simulation_and_imported_rows_keep_their_source(self):
        simulated = main.ingest(main.Simulator().step(), "simulation")
        imported = db.save_reading(
            temperature=25,
            humidity=50,
            gas_level=100,
            battery=80,
            robot_status="UNKNOWN",
            obstacle=None,
            source="imported",
        )

        self.assertEqual(simulated["source"], "simulation")
        self.assertEqual(imported["source"], "imported")
        self.assertEqual(
            [row["source"] for row in db.sensor_history()],
            ["simulation", "imported"],
        )

    def test_hardware_stale_and_reconnect_resolves_alert(self):
        main.HARDWARE_TIMEOUT = 30
        old_timestamp = (
            datetime.now(timezone.utc) - timedelta(seconds=60)
        ).isoformat(timespec="seconds")
        stale = main.ingest(
            {
                "temperature": 40,
                "humidity": 50,
                "gas_level": 100,
                "battery": 80,
                "robot_status": "PATROLLING",
                "obstacle": False,
            },
            "hardware",
            timestamp=old_timestamp,
        )
        db.update_alerts(db.current_alerts(stale))
        main.resolve_stale_hardware_alerts(stale)

        stale_snapshot = main.snapshot()
        self.assertFalse(stale_snapshot["hardware_online"])
        self.assertEqual(stale_snapshot["mode"], "Disconnected")
        self.assertEqual(stale_snapshot["alerts"], [])
        self.assertEqual(len(db.alert_history()), 1)
        self.assertEqual(db.alert_history()[0]["status"], "RESOLVED")

        fresh = main.ingest(
            {
                "temperature": 25,
                "humidity": 50,
                "gas_level": 100,
                "battery": 80,
                "robot_status": "PATROLLING",
                "obstacle": False,
            },
            "hardware",
        )
        db.update_alerts(db.current_alerts(fresh))
        reconnected_snapshot = main.snapshot()

        self.assertTrue(reconnected_snapshot["hardware_online"])
        self.assertEqual(reconnected_snapshot["mode"], "Live hardware")
        self.assertEqual(len(db.alert_history()), 1)
        self.assertEqual(db.alert_history()[0]["status"], "RESOLVED")

    def test_stale_naive_legacy_timestamp_is_handled_as_utc(self):
        old_timestamp = (
            datetime.now(timezone.utc) - timedelta(seconds=60)
        ).replace(tzinfo=None).isoformat(timespec="seconds")
        reading = db.save_reading(
            25, 50, 100, 80, source="hardware", timestamp=old_timestamp
        )

        self.assertFalse(main.hardware_online(reading))


class StreamTransitionTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_db_path = db.DB_PATH
        self.original_timeout = main.HARDWARE_TIMEOUT
        db.DB_PATH = Path(self.temp_dir.name) / "stream.sqlite"
        db.initialize_db()

    def tearDown(self):
        db.DB_PATH = self.original_db_path
        main.HARDWARE_TIMEOUT = self.original_timeout
        self.temp_dir.cleanup()

    def test_sse_emits_online_to_stale_transition_without_new_reading(self):
        class DisconnectingRequest:
            def __init__(self, stale_timestamp):
                self.checks = 0
                self.stale_timestamp = stale_timestamp

            async def is_disconnected(self):
                self.checks += 1
                if self.checks == 2:
                    with db.connect() as connection:
                        connection.execute(
                            "UPDATE sensor_readings SET timestamp=? "
                            "WHERE id=(SELECT MAX(id) FROM sensor_readings)",
                            (self.stale_timestamp,),
                        )
                return self.checks > 2

        db.save_reading(
            25,
            50,
            100,
            80,
            robot_status="PATROLLING",
            obstacle=False,
            source="hardware",
        )
        main.HARDWARE_TIMEOUT = 30
        stale_timestamp = (
            datetime.now(timezone.utc) - timedelta(seconds=60)
        ).isoformat(timespec="seconds")

        async def collect_events():
            response = await main.api_stream(
                DisconnectingRequest(stale_timestamp)
            )
            events = []
            iterator = response.body_iterator
            events.append(await anext(iterator))
            events.append(await asyncio.wait_for(anext(iterator), timeout=3))
            await iterator.aclose()
            return events

        events = asyncio.run(collect_events())
        payloads = [
            (chunk.decode() if isinstance(chunk, bytes) else chunk)
            .removeprefix("data: ")
            .strip()
            for chunk in events
        ]
        self.assertTrue(json.loads(payloads[0])["hardware_online"])
        self.assertFalse(json.loads(payloads[1])["hardware_online"])


if __name__ == "__main__":
    unittest.main()
