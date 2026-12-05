#ifndef LABGUARD_TEST_DATA_MODE
#define LABGUARD_TEST_DATA_MODE 1
#endif

#include <Arduino.h>
#if !LABGUARD_TEST_DATA_MODE
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#endif

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstring>

#if !LABGUARD_TEST_DATA_MODE
#include "secrets.h"
#include "sensor_provider.h"
#endif
#include "telemetry.h"

namespace {

constexpr unsigned long kSampleIntervalMs = 5000;
constexpr unsigned long kTestLogIntervalMs = 30000;
#if !LABGUARD_TEST_DATA_MODE
constexpr unsigned long kWifiRetryIntervalMs = 10000;
constexpr unsigned long kWifiConnectTimeoutMs = 20000;
constexpr unsigned long kHttpConnectTimeoutMs = 5000;
constexpr unsigned long kHttpTimeoutMs = 8000;
constexpr unsigned long kMaxRetryDelayMs = 300000;
constexpr unsigned long kPermanentFailureDelayMs = 300000;
#endif

unsigned long nextActionAt = 0;

#if LABGUARD_TEST_DATA_MODE
void runTestDataMode() {
  if (static_cast<long>(millis() - nextActionAt) < 0) {
    return;
  }

  const labguard::TelemetryReading testReading = {
      25.0f, 50.0f, 100, 80, "TEST DATA", true, false};
  Serial.print("TEST DATA (synthetic; never sent): ");
  Serial.println(labguard::buildTelemetryJson(testReading));
  nextActionAt = millis() + kTestLogIntervalMs;
}
#endif

#if !LABGUARD_TEST_DATA_MODE
unsigned long lastWifiAttemptAt = 0;
unsigned int retryCount = 0;
bool configurationValid = false;

bool hasPrefix(const char* value, const char* prefix) {
  return strncmp(value, prefix, strlen(prefix)) == 0;
}

bool hasPemEndMarker(const char* certificate) {
  const char marker[] = "-----END CERTIFICATE-----";
  const size_t markerLength = sizeof(marker) - 1;
  for (const char* position = certificate; *position != '\0'; ++position) {
    if (strncmp(position, marker, markerLength) == 0) {
      return true;
    }
  }
  return false;
}

bool validEndpoint(const char* endpoint) {
  if (!hasPrefix(endpoint, "https://")) {
    return false;
  }

  const char* host = endpoint + 8;
  const char* path = strchr(host, '/');
  if (path == nullptr || path == host ||
      strcmp(path, "/api/readings") != 0) {
    return false;
  }
  return true;
}

bool validateConfiguration() {
  if (labguard::config::WIFI_SSID[0] == '\0' ||
      strcmp(labguard::config::WIFI_SSID, "replace-with-wifi-name") == 0) {
    Serial.println("Configuration error: set a real Wi-Fi SSID.");
    return false;
  }
  if (strlen(labguard::config::DEVICE_API_KEY) < 24 ||
      strcmp(labguard::config::DEVICE_API_KEY,
             "replace-with-device-api-key") == 0) {
    Serial.println("Configuration error: set a device API key of at least 24 characters.");
    return false;
  }
  if (!validEndpoint(labguard::config::API_ENDPOINT)) {
    Serial.println("Configuration error: API endpoint must use HTTPS and end in /api/readings.");
    return false;
  }
  const char certificateStart[] = "-----BEGIN CERTIFICATE-----";
  if (strncmp(labguard::config::API_ROOT_CA, certificateStart,
              sizeof(certificateStart) - 1) != 0 ||
      !hasPemEndMarker(labguard::config::API_ROOT_CA)) {
    Serial.println("Configuration error: HTTPS requires the server root CA certificate.");
    return false;
  }
  return true;
}

void connectWifi() {
  lastWifiAttemptAt = millis();
  Serial.println("Connecting to configured Wi-Fi...");
  WiFi.mode(WIFI_STA);
  WiFi.begin(labguard::config::WIFI_SSID, labguard::config::WIFI_PASSWORD);

  const unsigned long startedAt = millis();
  while (WiFi.status() != WL_CONNECTED &&
         millis() - startedAt < kWifiConnectTimeoutMs) {
    delay(250);
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("Wi-Fi connected.");
  } else {
    Serial.println("Wi-Fi connection timed out; retry scheduled.");
  }
}

enum class PostResult {
  Accepted,
  RetryableFailure,
  PermanentFailure,
};

PostResult transmitTelemetry(const labguard::TelemetryReading& reading) {
  const String payload = labguard::buildTelemetryJson(reading);
  HTTPClient http;
  WiFiClientSecure secureClient;
  secureClient.setCACert(labguard::config::API_ROOT_CA);
  if (!http.begin(secureClient, labguard::config::API_ENDPOINT)) {
    Serial.println("HTTP setup failed.");
    return PostResult::RetryableFailure;
  }

  http.setConnectTimeout(kHttpConnectTimeoutMs);
  http.setTimeout(kHttpTimeoutMs);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-API-Key", labguard::config::DEVICE_API_KEY);
  const int status = http.POST(payload);
  http.end();

  if (status == 201) {
    Serial.println("Telemetry accepted (HTTP 201).");
    return PostResult::Accepted;
  }
  if (status < 0 || status == 408 || status == 429 || status >= 500) {
    Serial.printf("Telemetry POST failed (HTTP %d); retry scheduled.\n", status);
    return PostResult::RetryableFailure;
  }
  Serial.printf("Telemetry rejected (HTTP %d); retry delayed.\n", status);
  return PostResult::PermanentFailure;
}

unsigned long retryDelayMs() {
  const unsigned int exponent = std::min(retryCount, 8U);
  const unsigned long baseDelay =
      std::min(2000UL << exponent, kMaxRetryDelayMs);
  ++retryCount;
  return std::min(
      baseDelay + static_cast<unsigned long>(random(0, 1000)),
      kMaxRetryDelayMs);
}

bool validReading(const labguard::TelemetryReading& reading) {
  if (!std::isfinite(reading.temperature) ||
      reading.temperature < -40.0f || reading.temperature > 85.0f ||
      !std::isfinite(reading.humidity) || reading.humidity < 0.0f ||
      reading.humidity > 100.0f || reading.gasLevel < 0 ||
      reading.gasLevel > 10000 || reading.battery < 0 ||
      reading.battery > 100 || reading.robotStatus == nullptr) {
    return false;
  }

  const size_t statusLength = strlen(reading.robotStatus);
  if (statusLength == 0 || statusLength > 24 ||
      !std::isalpha(static_cast<unsigned char>(reading.robotStatus[0]))) {
    return false;
  }
  for (size_t index = 1; index < statusLength; ++index) {
    const unsigned char character =
        static_cast<unsigned char>(reading.robotStatus[index]);
    if (!std::isalnum(character) && character != ' ' && character != '_' &&
        character != '-') {
      return false;
    }
  }
  return true;
}

void scheduleNextAttempt(PostResult result) {
  if (result == PostResult::Accepted) {
    retryCount = 0;
    nextActionAt = millis() + kSampleIntervalMs;
  } else if (result == PostResult::PermanentFailure) {
    retryCount = 0;
    nextActionAt = millis() + kPermanentFailureDelayMs;
  } else {
    nextActionAt = millis() + retryDelayMs();
  }
}

void runSensorMode() {
  const unsigned long now = millis();
  if (WiFi.status() != WL_CONNECTED) {
    if (now - lastWifiAttemptAt >= kWifiRetryIntervalMs) {
      connectWifi();
    }
    return;
  }

  if (static_cast<long>(now - nextActionAt) < 0) {
    return;
  }

  labguard::TelemetryReading reading = {};
  if (!labguard::readSensors(reading)) {
    Serial.println("Sensor drivers are not implemented; no telemetry sent.");
    nextActionAt = millis() + kTestLogIntervalMs;
    return;
  }
  if (!validReading(reading)) {
    Serial.println("Sensor data failed API contract checks; no telemetry sent.");
    nextActionAt = millis() + kTestLogIntervalMs;
    return;
  }

  scheduleNextAttempt(transmitTelemetry(reading));
}
#endif

}  // namespace

void setup() {
  Serial.begin(115200);
  delay(200);
  randomSeed(micros());

#if LABGUARD_TEST_DATA_MODE
  Serial.println("LabGuard firmware started in TEST DATA mode.");
  Serial.println("Synthetic readings are logged only; no Wi-Fi or POST is used.");
#else
  configurationValid = validateConfiguration();
  if (!configurationValid) {
    return;
  }
  Serial.println("LabGuard firmware started; sensor data will be sent when available.");
  connectWifi();
#endif
}

void loop() {
#if LABGUARD_TEST_DATA_MODE
  runTestDataMode();
#else
  if (!configurationValid) {
    delay(1000);
    return;
  }
  if (validEndpoint(labguard::config::API_ENDPOINT)) {
    runSensorMode();
  } else {
    Serial.println("Configuration error: API endpoint must use HTTPS and end in /api/readings.");
    delay(1000);
  }
#endif
  delay(10);
}
