import asyncio
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError

import db
import main


class BackendContractTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_db_path = db.DB_PATH
        db.DB_PATH = Path(self.temp_dir.name) / "test.sqlite"
        db.initialize_db()

    def tearDown(self):
        db.DB_PATH = self.original_db_path
        self.temp_dir.cleanup()

    def test_empty_snapshot_reports_disconnected_when_simulation_is_off(self):
        with patch.object(main, "SIMULATION", False):
            snapshot = main.snapshot()

        self.assertIsNone(snapshot["reading"])
        self.assertEqual(snapshot["mode"], "Disconnected")
        self.assertFalse(snapshot["hardware_online"])

    def test_imported_history_is_not_current_hardware_or_simulation(self):
        reading = db.save_reading(
            temperature=25,
            humidity=50,
            gas_level=100,
            battery=80,
            robot_status="UNKNOWN",
            obstacle=None,
            source="imported",
        )

        snapshot = main.snapshot()

        self.assertEqual(reading["obstacle"], -1)
        self.assertEqual(snapshot["mode"], "Imported history")
        self.assertFalse(snapshot["hardware_online"])
        self.assertEqual(snapshot["alerts"], [])
        self.assertFalse(
            any(
                alert[0] == "OBSTACLE DETECTED"
                for alert in db.current_alerts(reading)
            )
        )

    def test_public_snapshot_is_protected_when_dashboard_password_is_set(self):
        request = SimpleNamespace(session={})
        with patch.object(
            main, "DASHBOARD_PASSWORD", "a-secure-test-password"
        ):
            result = main.public_snapshot(request)

        self.assertEqual(result, {"available": False, "protected": True})

    def test_dashboard_api_auth_rejects_anonymous_request(self):
        request = SimpleNamespace(session={})
        with patch.object(
            main, "DASHBOARD_PASSWORD", "a-secure-test-password"
        ):
            with self.assertRaises(HTTPException) as raised:
                main.require_auth(request)

        self.assertEqual(raised.exception.status_code, 401)

    def test_robot_status_rejects_markup(self):
        with self.assertRaises(ValidationError):
            main.ReadingIn(
                temperature=25,
                humidity=50,
                gas_level=100,
                battery=80,
                robot_status="<script>",
            )

    def test_simulator_does_not_invent_robot_navigation_telemetry(self):
        reading = main.Simulator().step()

        self.assertEqual(reading["robot_status"], "SIMULATED")
        self.assertIsNone(reading["obstacle"])

    def test_csv_escapes_formula_values_with_leading_whitespace(self):
        response = main.csv_response(
            [{"value": " =1+1"}], "test.csv", ["value"], lambda row: row
        )

        async def read_body():
            chunks = []
            async for chunk in response.body_iterator:
                content = chunk.decode() if isinstance(chunk, bytes) else chunk
                chunks.append(content)
            return "".join(chunks)

        body = asyncio.run(read_body())
        self.assertIn("' =1+1", body)


if __name__ == "__main__":
    unittest.main()
