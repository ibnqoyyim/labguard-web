# DQ-LG1 ESP32 firmware foundation

This is a hardware-independent ESP32 starting point. The default firmware build
is explicitly **TEST DATA** mode: it prints a synthetic sample to Serial and
never connects to Wi-Fi or sends a request. No physical sensors are implemented.

## Framework and dependencies

- PlatformIO Core with the Espressif32 platform and Arduino framework.
- ArduinoJson 7 for safely constructing the API JSON payload.
- Wi-Fi, HTTP, and TLS clients are provided by the ESP32 Arduino framework.

Install PlatformIO Core (`python -m pip install platformio`), then from this
directory build the `esp32dev` environment with `pio run`. With an ESP32
connected, `pio run --target upload` uploads the firmware, and `pio device
monitor` opens its 115200-baud serial output. A generic ESP32 Dev Module is
selected; change the PlatformIO board only if the purchased ESP32 board
requires it.

## Device configuration

Copy `include/secrets.example.h` to `include/secrets.h` and edit the local copy.
That file is excluded from Git. Set:

- `WIFI_SSID` and `WIFI_PASSWORD` for the network.
- `API_ENDPOINT` to the complete endpoint URL, ending exactly in
  `/api/readings`.
- `DEVICE_API_KEY` to the same value configured as the backend's
  `DEVICE_API_KEY`; this firmware requires at least 24 characters.
- `API_ROOT_CA` to the PEM root CA for the HTTPS server, as a C++ raw string
  literal such as
  `R"PEM(-----BEGIN CERTIFICATE-----...-----END CERTIFICATE-----)PEM"`. HTTPS
  is required and configuration fails without a PEM certificate. Plain HTTP
  is not supported, so the API key is never sent without TLS.

The default test-data build does not require `secrets.h`; create and configure
it before setting `LABGUARD_TEST_DATA_MODE=0`.

The device key must be stored on the device to authenticate requests. Do not
commit `secrets.h`, print credentials, or share firmware binaries that contain
production keys.

## Verified device API contract

The backend accepts `POST /api/readings` with `Content-Type: application/json`
and the required `X-API-Key` header. The API key must match the server's
`DEVICE_API_KEY`; a missing or incorrect key is rejected. In production the
server also requires that configured key to be at least 24 characters.

| JSON field | Required | JSON type and accepted values |
| ---------- | -------- | ----------------------------- |
| `temperature` | Yes | Number encoded as a JSON float; -40 through 85 inclusive (temperature in Celsius by the backend's export naming). |
| `humidity` | Yes | JSON float; 0 through 100 inclusive (percent). |
| `gas_level` | Yes | JSON integer; 0 through 10000 (raw level). |
| `battery` | Yes | JSON integer; 0 through 100 (percent). |
| `robot_status` | No | String, default `UNKNOWN`; 1-24 characters, starts with a letter, remaining characters are letters, digits, spaces, `_`, or `-`. |
| `obstacle` | No | JSON boolean or `null`; omitted means unknown. |
| `timestamp` | No | Datetime string or `null`; validated if supplied, but ignored for persistence/freshness. The server assigns the authoritative UTC timestamp. |

Other fields, including `source`, are rejected. The backend sets accepted
device readings' source to `hardware`. Firmware test data must therefore never
be sent to a live ingestion endpoint.

## Test-data and sensor modes

The default `LABGUARD_TEST_DATA_MODE=1` in `platformio.ini` generates visibly
labelled, synthetic sample values and logs the JSON once every 30 seconds. It
does not transmit them: the ingestion API marks every accepted device request
as `hardware`, so sending invented values would misstate their provenance.

Once sensors are available:

1. Implement `readSensors` in `src/sensor_provider.cpp`, mapping actual,
   validated sensor readings to `TelemetryReading`. Set `obstacleKnown` only
   when an obstacle measurement is available; otherwise the payload uses JSON
   `null`.
2. Select the correct ESP32 board and add only the sensor libraries required
   by the purchased components.
3. Configure `include/secrets.h` and verify the endpoint's TLS CA.
4. Build and test the `esp32dev-sensor` environment with
   `pio run -e esp32dev-sensor`, then bench-test and confirm the backend reports
   `hardware` only for readings sourced from actual sensors. The default
   `esp32dev` environment remains in TEST DATA mode.

Sensor acquisition is isolated from JSON serialization and HTTP transmission.
When enabled, Wi-Fi reconnects are spaced by 10 seconds, HTTP operations have
5-second connect and 8-second request timeouts, and HTTPS validates the
configured CA. Transient POST failures retry with exponential backoff and
jitter, capped at 5 minutes. Permanent HTTP 4xx responses (except 408 and 429)
are delayed 5 minutes rather than retried rapidly. Successful samples are
scheduled 5 seconds apart. The device sends no client timestamp or `source`;
the server assigns its own timestamp and hardware provenance.

## Current limitations

- No ESP32 board or physical sensor drivers have been selected or tested.
- `readSensors` intentionally returns unavailable; sensor mode never sends
  invented or uninitialized readings.
- Host-side regression checks verify the safe build mode, configuration and
  sensor-send guards, and the backend validates the payload fixture. These
  checks do not execute the ESP32 Arduino firmware; the current environment
  has neither a host C++ compiler nor physical hardware.
- Test-data mode is local serial output only, not a simulator or live API test.
- Motor control, camera streaming, autonomous navigation, and AI are out of
  scope for this phase.

The backend contract sample in `testdata/valid_reading.json` is checked against
the actual FastAPI endpoint in the repository's telemetry tests using an
isolated test database. It is not posted to a running service.

## Verification commands

From the repository root, run backend and firmware safety checks with
`python -m unittest discover -s tests`. Build both firmware variants with:

```powershell
python -m platformio run -d firmware -e esp32dev
python -m platformio run -d firmware -e esp32dev-sensor
```

The sensor-mode build requires a local ignored `firmware/include/secrets.h`;
never use production credentials for build verification.

## Hardware integration checklist (not yet verified)

Do not assign GPIOs or connect components until exact part numbers and the ESP32
board revision are known. Check and record:

The Phase 5C inventory, unresolved selections, preliminary power topology,
GPIO assignment status, procurement checklist, and vendor-quotation gap are
documented in [`docs/hardware/phase-5c-specification.md`](../docs/hardware/phase-5c-specification.md).

- **ESP32 board:** manufacturer, exact model/revision, module variant, pinout,
  available GPIOs, boot-strapping pins, ADC capabilities, and USB/serial needs.
- **GPIO map:** assign pins only after cross-checking the board pinout, sensor
  interfaces, boot pins, and reserved pins. Record signal direction and
  interface (I2C/SPI/UART/ADC/digital) per component.
- **Sensor operating voltages:** supply range, peak current, output levels,
  and whether each breakout has regulators or pull-ups.
- **Logic compatibility:** ESP32 GPIO uses 3.3 V logic and is not 5 V tolerant;
  verify every signal and use suitable level shifting where required.
- **Power and battery:** chemistry, cell count, voltage range, capacity, peak
  load, regulator ratings/efficiency, charging/protection, brownout margin,
  and separate motor/sensor power requirements.
- **Common ground:** establish a shared reference between ESP32, sensors, and
  driver logic; keep motor return current out of sensitive sensor/MCU paths.
- **Motor driver electrical requirements (future scope):** driver model, motor
  supply and stall current, logic input voltage, enable/brake behavior,
  flyback/current protection, thermal limits, and battery transient handling.
  Motor-control firmware is not part of this phase.
- **Wiring/connectors:** connector family/polarity, pin numbering, wire gauge,
  current rating, strain relief, cable length, shielding/twisting where useful,
  and a labelled wiring diagram with power-off continuity checks.
- **Bench validation:** power the ESP32 alone first, then add one subsystem at
  a time; measure supply rails and current before enabling live telemetry.
