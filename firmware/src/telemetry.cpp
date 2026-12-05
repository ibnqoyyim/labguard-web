#include "telemetry.h"

#include <ArduinoJson.h>

namespace labguard {

String buildTelemetryJson(const TelemetryReading& reading) {
  JsonDocument document;
  document["temperature"] = reading.temperature;
  document["humidity"] = reading.humidity;
  document["gas_level"] = reading.gasLevel;
  document["battery"] = reading.battery;
  document["robot_status"] = reading.robotStatus;
  if (reading.obstacleKnown) {
    document["obstacle"] = reading.obstacle;
  } else {
    document["obstacle"] = nullptr;
  }

  String payload;
  serializeJson(document, payload);
  return payload;
}

}  // namespace labguard
