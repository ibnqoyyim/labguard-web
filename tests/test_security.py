import os
import secrets
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient

import db
import main


class SecurityRegressionTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_db_path = db.DB_PATH
        self.original_dashboard_password = main.DASHBOARD_PASSWORD
        self.original_device_api_key = main.DEVICE_API_KEY
        db.DB_PATH = Path(self.temp_dir.name) / "security-tests.sqlite"
        main.DASHBOARD_PASSWORD = "test-password-for-security"
        main.DEVICE_API_KEY = "test-device-key-for-security-32"
        db.initialize_db()
        self.client = TestClient(main.app, follow_redirects=False)

    def tearDown(self):
        self.client.close()
        db.DB_PATH = self.original_db_path
        main.DASHBOARD_PASSWORD = self.original_dashboard_password
        main.DEVICE_API_KEY = self.original_device_api_key
        self.temp_dir.cleanup()

    def login(self, password=None):
        return self.client.post(
            "/login",
            data={"password": password or main.DASHBOARD_PASSWORD},
        )

    @staticmethod
    def reading_payload():
        return {
            "temperature": 25,
            "humidity": 50,
            "gas_level": 100,
            "battery": 80,
        }

    def test_dashboard_redirects_unauthorized_user(self):
        response = self.client.get("/dashboard")

        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["location"], "/login")

    def test_successful_login_grants_dashboard_access(self):
        response = self.login()

        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["location"], "/dashboard")
        self.assertEqual(self.client.get("/dashboard").status_code, 200)

    def test_invalid_login_does_not_grant_access(self):
        response = self.login("incorrect-password")

        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["location"], "/login?error=1")
        self.assertEqual(self.client.get("/dashboard").status_code, 303)

    def test_non_ascii_invalid_password_is_rejected_without_server_error(self):
        response = self.login("incorrect-\u00e9-password")

        self.assertEqual(response.status_code, 303)
        self.assertEqual(self.client.get("/dashboard").status_code, 303)

    def test_logout_clears_session(self):
        self.login()
        self.assertEqual(self.client.get("/dashboard").status_code, 200)

        response = self.client.get("/logout")

        self.assertEqual(response.status_code, 303)
        self.assertEqual(self.client.get("/dashboard").status_code, 303)

    def test_all_sensor_data_routes_require_authentication(self):
        paths = (
            "/api/snapshot",
            "/api/history",
            "/api/alerts",
            "/api/stream",
            "/api/export/sensors.csv",
            "/api/export/alerts.csv",
        )

        for path in paths:
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 401)

    def test_public_snapshot_is_protected_and_allowlisted(self):
        response = self.client.get("/api/public/snapshot")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(), {"available": False, "protected": True}
        )

        self.login()
        db.save_reading(
            temperature=25,
            humidity=50,
            gas_level=100,
            battery=80,
            robot_status="SIMULATED",
            obstacle=None,
            source="simulation",
        )
        snapshot = self.client.get("/api/public/snapshot").json()
        self.assertEqual(
            set(snapshot),
            {
                "available",
                "temperature",
                "humidity",
                "gas_level",
                "mode",
                "source",
                "hardware_online",
                "timestamp",
            },
        )
        self.assertNotIn("battery", snapshot)
        self.assertNotIn("robot_status", snapshot)

    def test_authenticated_user_can_read_protected_snapshot(self):
        self.login()

        response = self.client.get("/api/snapshot")

        self.assertEqual(response.status_code, 200)
        self.assertIn("reading", response.json())

    def test_invalid_device_api_key_is_rejected(self):
        response = self.client.post(
            "/api/readings",
            headers={"X-API-Key": "invalid-key"},
            json=self.reading_payload(),
        )

        self.assertEqual(response.status_code, 401)
        self.assertFalse(
            main.DEVICE_API_KEY in response.text,
            "device key was echoed",
        )

    def test_non_ascii_device_key_is_rejected_without_server_error(self):
        payload = main.ReadingIn(**self.reading_payload())
        with self.assertRaises(HTTPException) as raised:
            main.post_reading(payload, x_api_key="invalid-\u00e9-key")

        self.assertEqual(raised.exception.status_code, 401)

    def test_valid_device_api_key_allows_ingestion(self):
        response = self.client.post(
            "/api/readings",
            headers={"X-API-Key": main.DEVICE_API_KEY},
            json=self.reading_payload(),
        )

        self.assertEqual(response.status_code, 201)
        self.assertNotIn(main.DEVICE_API_KEY, response.text)
        self.assertEqual(db.latest_reading()["source"], "hardware")

    def test_device_ingestion_fails_closed_without_a_configured_key(self):
        with patch.object(main, "DEVICE_API_KEY", ""):
            response = self.client.post(
                "/api/readings",
                headers={"X-API-Key": "anything"},
                json=self.reading_payload(),
            )

        self.assertEqual(response.status_code, 503)
        self.assertEqual(
            response.json()["detail"], "Device ingestion is not configured"
        )

    def test_missing_production_secrets_fail_startup(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            env = os.environ.copy()
            for name in ("DASHBOARD_PASSWORD", "SECRET_KEY", "DEVICE_API_KEY"):
                env.pop(name, None)
            env["RENDER"] = "true"
            env["SIMULATION"] = "0"
            env["LABGUARD_DB"] = str(Path(temp_dir) / "production.sqlite")
            result = subprocess.run(
                [sys.executable, "-c", "import main"],
                cwd=Path(__file__).resolve().parents[1],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "Set secure production environment values", result.stderr
        )

    def test_production_requires_explicit_session_secret(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            env = os.environ.copy()
            env.update(
                {
                    "RENDER": "true",
                    "DASHBOARD_PASSWORD": "Secure-test-password-2026",
                    "DEVICE_API_KEY": secrets.token_urlsafe(32),
                    "SIMULATION": "0",
                    "LABGUARD_DB": str(
                        Path(temp_dir) / "missing-secret.sqlite"
                    ),
                }
            )
            env.pop("SECRET_KEY", None)
            result = subprocess.run(
                [sys.executable, "-c", "import main"],
                cwd=Path(__file__).resolve().parents[1],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("SECRET_KEY (minimum 32 characters)", result.stderr)
        self.assertFalse("dev-only-change-me" in result.stderr)
        self.assertFalse("dq-lg1-dev-key" in result.stderr)

    def test_production_placeholders_fail_startup(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            env = os.environ.copy()
            env.update(
                {
                    "RENDER": "true",
                    "DASHBOARD_PASSWORD": "change-this-password",
                    "SECRET_KEY": "change-this-to-a-long-random-string",
                    "DEVICE_API_KEY": (
                        "replace-with-a-random-device-key-32-characters"
                    ),
                    "SIMULATION": "0",
                    "LABGUARD_DB": str(Path(temp_dir) / "placeholder.sqlite"),
                }
            )
            result = subprocess.run(
                [sys.executable, "-c", "import main"],
                cwd=Path(__file__).resolve().parents[1],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "Set secure production environment values", result.stderr
        )

    def test_production_session_cookie_is_secure_http_only_and_expires(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            env = os.environ.copy()
            env.update(
                {
                    "RENDER": "true",
                    "DASHBOARD_PASSWORD": "Secure-test-password-2026",
                    "SECRET_KEY": secrets.token_urlsafe(32),
                    "DEVICE_API_KEY": secrets.token_urlsafe(32),
                    "SIMULATION": "0",
                    "LABGUARD_DB": str(Path(temp_dir) / "cookie.sqlite"),
                }
            )
            script = """
import os
from fastapi.testclient import TestClient
import main

with TestClient(main.app, follow_redirects=False) as client:
    response = client.post(
        '/login',
        data={'password': os.environ['DASHBOARD_PASSWORD']},
    )
    cookie = response.headers['set-cookie'].lower()
    assert response.status_code == 303
    assert '; secure' in cookie
    assert '; httponly' in cookie
    assert 'samesite=lax' in cookie
    assert 'max-age=43200' in cookie
"""
            result = subprocess.run(
                [sys.executable, "-c", script],
                cwd=Path(__file__).resolve().parents[1],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )

        self.assertEqual(result.returncode, 0, result.stderr)
        output = result.stdout + result.stderr
        self.assertFalse(
            env["SECRET_KEY"] in output, "session secret was echoed"
        )
        self.assertFalse(
            env["DEVICE_API_KEY"] in output, "device key was echoed"
        )

    def test_database_errors_return_generic_health_response(self):
        db.DB_PATH = (
            Path(self.temp_dir.name) / "missing-parent" / "database.sqlite"
        )

        response = self.client.get("/health")

        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json(), {"detail": "Database unavailable"})
        self.assertNotIn(str(db.DB_PATH), response.text)

    def test_database_errors_on_api_return_generic_response(self):
        self.login()
        db.DB_PATH = (
            Path(self.temp_dir.name) / "missing-parent" / "database.sqlite"
        )

        with self.assertLogs("main", level="ERROR") as captured:
            response = self.client.get("/api/history")

        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json(), {"detail": "Database unavailable"})
        self.assertNotIn(str(db.DB_PATH), response.text)
        self.assertEqual(
            captured.output,
            ["ERROR:main:Database operation failed"],
        )


if __name__ == "__main__":
    unittest.main()
