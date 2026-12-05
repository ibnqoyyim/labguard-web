import configparser
import json
import subprocess
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
FIRMWARE = ROOT / "firmware"
MAIN_CPP = (FIRMWARE / "src" / "main.cpp").read_text(encoding="utf-8")


def function_body(source, signature):
    start = source.index(signature)
    opening = source.index("{", start)
    depth = 0
    for index in range(opening, len(source)):
        if source[index] == "{":
            depth += 1
        elif source[index] == "}":
            depth -= 1
            if depth == 0:
                return source[opening + 1:index]
    raise AssertionError("Unclosed function body: " + signature)


class FirmwareSafetyTests(unittest.TestCase):
    def test_default_platformio_environment_is_test_data_mode(self):
        project = configparser.ConfigParser()
        project.read(FIRMWARE / "platformio.ini")

        self.assertEqual(project["platformio"]["default_envs"], "esp32dev")
        self.assertIn(
            "-D LABGUARD_TEST_DATA_MODE=1",
            project["env:esp32dev"]["build_flags"],
        )
        self.assertIn(
            "-D LABGUARD_TEST_DATA_MODE=0",
            project["env:esp32dev-sensor"]["build_flags"],
        )

    def test_test_data_build_excludes_network_and_post_code(self):
        test_branch = function_body(MAIN_CPP, "void runTestDataMode()")
        setup_body = function_body(MAIN_CPP, "void setup()")
        loop_body = function_body(MAIN_CPP, "void loop()")

        self.assertIn("TEST DATA (synthetic; never sent)", test_branch)
        self.assertNotRegex(
            test_branch + setup_body.split("#else", 1)[0] + loop_body.split("#else", 1)[0],
            r"\b(?:WiFi|HTTPClient|transmitTelemetry|readSensors)\b",
        )
        self.assertRegex(MAIN_CPP, r"#if !LABGUARD_TEST_DATA_MODE\s*\n#include <HTTPClient\.h>")

    def test_unavailable_or_invalid_sensor_data_returns_before_post(self):
        sensor_mode = function_body(MAIN_CPP, "void runSensorMode()")
        unavailable_check = sensor_mode.index("if (!labguard::readSensors(reading))")
        invalid_check = sensor_mode.index("if (!validReading(reading))")
        post_call = sensor_mode.index("transmitTelemetry(reading)")

        self.assertLess(unavailable_check, invalid_check)
        self.assertLess(invalid_check, post_call)
        self.assertIn("no telemetry sent", sensor_mode)

        provider = (
            FIRMWARE / "src" / "sensor_provider.cpp"
        ).read_text(encoding="utf-8")
        self.assertRegex(provider, r"bool readSensors\(TelemetryReading& reading\)\s*\{\s*\(void\)reading;\s*return false;")

    def test_configuration_requires_real_key_endpoint_and_pem_ca(self):
        config_validation = function_body(
            MAIN_CPP, "bool validateConfiguration()"
        )

        self.assertIn('"replace-with-wifi-name"', config_validation)
        self.assertIn('"replace-with-device-api-key"', config_validation)
        self.assertRegex(config_validation, r"strlen\(labguard::config::DEVICE_API_KEY\)\s*<\s*24")
        self.assertIn("validEndpoint(labguard::config::API_ENDPOINT)", config_validation)
        self.assertIn("-----BEGIN CERTIFICATE-----", config_validation)
        self.assertIn("hasPemEndMarker(labguard::config::API_ROOT_CA)", config_validation)
        self.assertIn('hasPrefix(endpoint, "https://")', function_body(
            MAIN_CPP, "bool validEndpoint("
        ))

    def test_tls_timeouts_retry_bounds_and_nonsecret_logging(self):
        transport = function_body(
            MAIN_CPP, "PostResult transmitTelemetry("
        )
        retry = function_body(MAIN_CPP, "unsigned long retryDelayMs()")

        self.assertIn("secureClient.setCACert", transport)
        self.assertIn("http.begin(secureClient", transport)
        self.assertNotIn("WiFiClient plainClient", transport)
        self.assertIn("http.setConnectTimeout(kHttpConnectTimeoutMs)", transport)
        self.assertIn("http.setTimeout(kHttpTimeoutMs)", transport)
        self.assertIn("std::min(", retry)
        self.assertIn("kMaxRetryDelayMs", retry)
        self.assertIn("PostResult::PermanentFailure", transport)
        self.assertNotRegex(
            "\n".join(line for line in MAIN_CPP.splitlines() if "Serial." in line),
            r"WIFI_PASSWORD|DEVICE_API_KEY|API_ROOT_CA",
        )

    def test_device_secrets_are_ignored_and_not_tracked(self):
        result = subprocess.run(
            ["git", "ls-files", "--error-unmatch", "firmware/include/secrets.h"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )

        self.assertNotEqual(result.returncode, 0)
        with (FIRMWARE / "testdata" / "valid_reading.json").open(
            encoding="utf-8"
        ) as sample_file:
            payload = json.load(sample_file)
        self.assertEqual(
            set(payload),
            {
                "temperature",
                "humidity",
                "gas_level",
                "battery",
                "robot_status",
                "obstacle",
            },
        )
        self.assertIs(type(payload["temperature"]), float)
        self.assertIs(type(payload["humidity"]), float)
        self.assertIs(type(payload["gas_level"]), int)
        self.assertIs(type(payload["battery"]), int)
        self.assertNotIn("source", payload)
        self.assertNotIn("timestamp", payload)


if __name__ == "__main__":
    unittest.main()
