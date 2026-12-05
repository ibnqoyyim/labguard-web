#pragma once

#include <Arduino.h>

namespace labguard {

struct TelemetryReading {
  float temperature;
  float humidity;
  int gasLevel;
  int battery;
  const char* robotStatus;
  bool obstacleKnown;
  bool obstacle;
};

String buildTelemetryJson(const TelemetryReading& reading);

}  // namespace labguard
