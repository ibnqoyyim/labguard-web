# DQ-LG1 LabGuard — Phase 5C hardware specification

**Status:** Preliminary integration specification; not a released wiring design
**Hardware state:** No physical ESP32, sensors, motors, or drivers have been
identified, purchased, or assembled in the repository evidence reviewed.

## 1. Scope and evidence

This specification prepares component selection and safe integration. It does
not add sensor drivers, GPIO assignments, motor control, or camera streaming.

Evidence inspected:

- The firmware setup and API contract in
  [`firmware/README.md`](../../firmware/README.md).
- The `ReadingIn` model and `POST /api/readings` implementation in
  [`main.py`](../../main.py).
- Repository files and tracked changes for a BOM or vendor quotation. No
  quotation, BOM, supplier part number, or price sheet was present.

The PlatformIO `esp32dev` target is a build target, not proof that a matching
physical board has been selected. Telemetry fields are software requirements,
not evidence that corresponding sensors have been chosen.

### Confirmed telemetry needs

The backend requires `temperature` and `humidity` as strict JSON floats,
`gas_level` and `battery` as strict JSON integers, and accepts optional
`obstacle` as boolean or null. It accepts optional `robot_status`, defaults it
to `UNKNOWN`, assigns the timestamp itself, rejects extra fields such as
`source`, and marks accepted device posts as `hardware`.

The API defines ranges but does **not** define sensor models, units/scaling for
the raw gas value, a battery measurement/calibration method, or an obstacle
sensing method. Those require engineering decisions before driver work.

## 2. Hardware inventory

“Unselected” means no exact purchasable model is established. Voltages, current
draw, pin needs, and procurement status remain **TBD** until the exact board,
module, motor, and datasheet are recorded.

| Component | Exact model | Operating voltage | Interface | Power requirements | GPIO requirements | Procurement status | Verification status |
|---|---|---|---|---|---|---|---|
| ESP32 development board | Unselected; `esp32dev` is only the PlatformIO target | TBD by board/module; do not assume header power-pin behavior | USB/programming plus board-specific GPIO | Board input and peak current TBD; choose regulated supply after board selection | Not assigned; verify the exact board pinout, module flash/PSRAM reservations, boot straps, and exposed pins | No purchase evidence | Not verified against a physical board |
| Motor driver option A | L298N-based module; exact manufacturer/revision unknown | Module and motor rail limits TBD from the module schematic/datasheet | Two brushed-DC full bridges; exact control interface/module wiring TBD | Motor stall current, driver losses, heatsinking, and module regulator behavior TBD | Not assigned; derive from selected module pins and board pinout | No purchase evidence | IC family is known as an option only; no module verified |
| Motor driver option B | Toshiba TB6612FNG IC or a named carrier; exact carrier unknown | Logic and motor rail ranges must be taken from the selected IC/carrier datasheet | Two brushed-DC full bridges; carrier pinout TBD | Motor stall current, thermal limits, and carrier components TBD | Not assigned; derive from the selected carrier and board pinout | No purchase evidence | Datasheet candidate only; carrier and motors unverified |
| Temperature sensor | Unselected | TBD | TBD (I²C/SPI/UART/analog/digital not decided) | Supply and peak current TBD | Not assigned | No purchase evidence | Not selected or tested |
| Humidity sensor | Unselected; may be a combined temperature/humidity part | TBD | TBD | Supply and peak current TBD | Not assigned | No purchase evidence | Not selected or tested |
| Gas sensor | Unselected; target gas and sensing technology unspecified | TBD; heater/sensor requirements may apply depending on selected part | TBD (analog/digital/interface module unspecified) | Heater and warm-up current TBD from exact part documentation | Not assigned; analog range/ADC compatibility TBD | No purchase evidence | Not selected; no gas unit/scaling defined by backend |
| Obstacle sensor | Unselected; sensing modality and range unspecified | TBD | TBD | Supply/current TBD | Not assigned | No purchase evidence | Not selected or tested |
| Battery monitor / fuel gauge | Unselected; telemetry percentage method undefined | Must match selected cell chemistry, pack voltage, and monitor input limits | TBD (ADC divider, gauge IC, or other documented method) | Quiescent current and divider/gauge draw TBD | Not assigned; ADC input must remain within the selected ESP32's documented limits | No purchase evidence | Not selected; backend only requires an integer 0–100 |
| ESP32-CAM | Unselected; exact board/module, camera, and revision unknown | TBD by the exact board; do not assume a generic dev-board supply is adequate | Camera sensor interface and board-specific GPIO assignments TBD | Board/camera peak current and regulator requirements TBD | No pins reserved; use the exact camera board schematic/pin map before selecting the main controller | No purchase evidence | Not selected; streaming out of scope |
| DC motors / gearbox | Unselected; motor count, model, voltage, and stall current unknown | TBD | Driver outputs | Startup/stall current and duty cycle TBD | Driver control pins not assigned | No purchase evidence | No motor evidence |
| Battery pack | Unselected; chemistry, cell count, protection, and capacity unknown | TBD | Pack connection to protected power distribution | Continuous and peak current, runtime, charge/discharge limits TBD | None directly; monitor interface TBD | No purchase evidence | No pack or protection system verified |
| Regulators / power distribution | Unselected | Rails must be selected from actual loads and input range | Battery input to separate regulated branches | Current, thermal, ripple, efficiency, and transient response TBD | None unless enable/status signals are selected | No purchase evidence | No design or module verified |
| Fuses, switch, connectors, wiring | Unselected | Ratings depend on pack, branches, and wire selection | Inline/branch power, signal connectors | Fuse ratings and wire gauge TBD from worst-case current and conductor limits | Signal connector pinout TBD | No purchase evidence | No harness or ratings verified |

`robot_status` is currently a backend field, not a sensor or selected hardware
component.

## 3. Unresolved component decisions

### ESP32 board

Choose the exact manufacturer, product name, module variant, revision, pinout,
USB interface, voltage input method, regulator, and accessible pins. Confirm
whether the planned camera is a separate board or an integrated camera board.
An integrated camera board can substantially constrain available pins and
power; no pin compatibility can be asserted until its exact schematic is
available.

### L298N versus TB6612FNG

Neither is selected. Compare the exact driver/carrier datasheets against the
chosen motors' rated voltage and **measured/documented stall current**, battery
range, thermal conditions, and required control behavior. Do not infer a
carrier's current capability from the driver IC name: module layout, copper,
thermal path, and included components matter.

The L298 and TB6612FNG are different driver IC families; a generic “L298N
module” and a TB6612FNG carrier are not interchangeable pin-for-pin. Obtain
the exact carrier schematic and datasheet before comparing their complete
electrical capability or purchasing. See the [ST L298 datasheet](https://www.st.com/resource/en/datasheet/l298.pdf)
and [Toshiba TB6612FNG product page and datasheet](https://toshiba.semicon-storage.com/ap-en/semiconductor/product/motor-driver-ics/brushed-dc-motor-driver-ics/detail.TB6612FNG.html).

### Battery and protection

Decide chemistry, number of cells, series/parallel arrangement, capacity,
continuous and peak current, connector, charging method, pack protection,
fusing, and low-voltage cutoff only after motor and compute loads are selected.
Do not charge a pack through an ESP32 board or an unidentified protection
module.

### ESP32-CAM

Identify whether a camera is required in this hardware phase. If yes, choose
the exact ESP32-CAM board and sensor, record its schematic and supply
requirements, and check its exposed pins against the main-board and sensor
plan. Camera streaming remains outside this phase.

### Sensor compatibility

For each exact sensor and breakout, verify supply range, output high voltage,
pull-up rail, analog full-scale/output range, and startup/current draw. A
breakout described as “5 V compatible” does not guarantee its signal outputs
are safe for ESP32 GPIO.

## 4. Preliminary power architecture

This is a topology proposal, not a wiring diagram or selected rail design:

```text
Selected battery pack
  -> pack protection appropriate to its chemistry and cell configuration
  -> main fuse sized from pack, wiring, and worst-case load
  -> accessible master switch / protected distribution point
       +-> motor branch fuse -> selected motor-driver VM/motor supply
       +-> regulated logic branch -> ESP32 board input allowed by its manual
       +-> sensor rail(s) -> only sensor voltages confirmed by their datasheets
       +-> optional camera branch -> only if a camera is selected and its
                                     peak current/regulator needs are verified

Battery negative / distribution return
  -> common signal reference for ESP32, sensors, and driver logic
  -> motor return routed to distribution separately from sensitive logic returns
```

Before sizing or wiring:

1. Add motor startup/stall current, ESP32 radio peak current, every sensor,
   optional camera, regulator loss, and design margin.
2. Select regulators for input range, transient response, peak current,
   temperature rise, and output ripple—not merely their nominal current label.
3. Use branch protection and conductor/connectors rated for the actual fault
   and load current. Do not guess fuse values or wire gauges.
4. Keep motor current out of the MCU/sensor return path; join grounds at a
   deliberate low-impedance distribution point and verify voltage drop under
   load.
5. Add decoupling and transient suppression as required by the selected
   driver, motor, and board datasheets.
6. Prevent backfeeding between USB, external board input, and regulator rails.
   The exact board manual determines which simultaneous supply arrangements
   are permitted.

No battery voltage, regulator output, fuse rating, capacity, or current budget
is specified here because the loads and pack are unknown.

## 5. Electrical risks and controls

- **5 V signal into ESP32:** Treat ESP32 GPIO as 3.3 V logic and not 5 V
  tolerant. Never connect an unverified 5 V sensor output, pull-up, UART, or
  driver signal directly to a GPIO. Verify levels from the exact module
  schematic; add a suitable level shifter/divider only after calculating input
  thresholds, current, and tolerances.
- **Analog range:** A sensor output may exceed the selected ADC input range
  even when the sensor's supply is acceptable. Establish range, conditioning,
  attenuation, and calibration from the exact ESP32 and sensor documents.
- **ADC and Wi-Fi:** If the selected chip is the original ESP32 family, consult
  Espressif's GPIO guide: ADC2 channels conflict with Wi-Fi use; analog
  measurements used alongside Wi-Fi should be planned on an appropriate ADC1
  channel after confirming the exact board/module pin availability.
- **Boot and flash pins:** Chip GPIO availability does not mean every signal is
  safe to use on a development board. Check strapping pins, flash/PSRAM pins,
  USB/UART, board circuitry, and camera allocations against exact schematics.
- **Motor transients:** Brushed motors can produce high stall current and
  supply transients. Do not power motors from the ESP32 3.3 V rail or route
  motor return current through sensitive MCU/sensor wiring.
- **Battery safety:** Use protection and charging matched to the exact cell
  chemistry/configuration. Protect against reverse polarity, shorts,
  overcurrent, and undervoltage; do not leave charging unattended.
- **Sensor claims:** Do not map a raw gas value or battery voltage to a
  meaningful physical unit/percentage without a documented conversion and
  calibration process.

## 6. GPIO proposal

**No GPIO numbers are assigned.** Exact board, module, sensors, driver carrier,
and camera are unknown; a pin table now would be speculative. The firmware's
generic `esp32dev` PlatformIO target is insufficient evidence for pin
availability.

| Function to plan | GPIO assignment | Required evidence before assignment |
|---|---|---|
| Temperature/humidity interface | Unassigned | Exact sensor/breakout interface and voltage; board pinout and reserved-pin review |
| Gas sensing output/interface | Unassigned | Exact sensor output range, interface, ADC requirements, and Wi-Fi/ADC compatibility |
| Obstacle sensor output/interface | Unassigned | Exact module output level, interface, timing, and pin requirements |
| Battery monitor | Unassigned | Exact monitor circuit, maximum output, ADC/input limits, and calibration |
| Motor-driver logic | Unassigned; no motor-control implementation in this phase | Exact driver carrier, motor count, control truth table, PWM needs, and board pinout |
| Camera | Unassigned; camera integration out of scope | Exact camera board schematic and its reserved pins |

After selection, create a revision-controlled pin map with signal name, board
header label, chip GPIO, direction, voltage domain, boot behavior, peripheral,
connector pin, and verification state. Bench-check pin numbering against the
physical board silkscreen before power-on.

## 7. Wiring and procurement checklist

### Before ordering

- [ ] Obtain and review supplier quotations, including manufacturer part
  numbers, exact revisions, quantities, unit/total prices, shipping, and
  substitution policy.
- [ ] Select the ESP32 board and obtain its official pinout, schematic, and
  board/module datasheet.
- [ ] Specify each sensor's target range, required accuracy, environment,
  interface, voltage, and output compatibility.
- [ ] Specify motor count, rated voltage, stall current, gearbox, and expected
  load before choosing a driver or battery.
- [ ] Decide whether a camera is actually required; if so, identify the exact
  camera board/module and include its supply load.
- [ ] Select battery chemistry/configuration, capacity, protection, charging,
  and connectors with an appropriate supplier.
- [ ] Select regulator(s), branch fuses, main switch, reverse-polarity
  protection, and wire/connectors after calculating the load budget.
- [ ] Obtain exact sensor/driver carrier schematics; do not buy based only on
  IC or listing titles.

### Before wiring

- [ ] Record all part numbers, revisions, datasheet links, supply ranges,
  absolute maximums, and logic-level thresholds.
- [ ] Produce the reviewed GPIO/pin map and labelled harness/connector drawing.
- [ ] Confirm every GPIO-facing output and pull-up is within the board's input
  limits; identify any required level translation.
- [ ] Verify connector polarity, pin numbering, wire gauge, current rating,
  insulation, strain relief, and motor/sensor cable routing.
- [ ] Confirm fuse and protection placement, regulator output rails, common
  ground point, and separation of motor and logic current returns.
- [ ] Check for shorts and polarity with the battery disconnected.
- [ ] Power the controller alone from a current-limited source; then add
  peripherals individually while measuring rail voltage and current.
- [ ] Test brownout, Wi-Fi transmission, sensor behavior, and motor transients
  only after the relevant hardware and firmware scopes are approved.

## 8. Quotation comparison and unpriced items

No vendor quotation or BOM was found in the repository, so quoted prices,
availability, and substitutions cannot be compared. The following items are
not priced or sufficiently specified:

- ESP32 board and (if needed) separate ESP32-CAM/camera module.
- Temperature/humidity, gas, obstacle, and battery-monitor components.
- Motors/gearbox and one selected motor-driver carrier.
- Battery pack, chemistry-matched protection/charger, and battery connector.
- Regulator(s), main/branch fuses, switch, reverse-polarity protection, and
  decoupling/transient components.
- Level shifters or analog conditioning, if required by the chosen sensors.
- Rated wiring, connectors, crimps, strain relief, mounting hardware, and
  enclosure.
- Bench supply/current limiting, multimeter, and any sensor calibration
  equipment needed for safe verification.

**Procurement recommendation:** Do not purchase the driver, battery, regulators,
or sensor breakouts until exact motor/sensor models and electrical loads are
defined. Request revised itemized quotations with manufacturer part numbers and
the evidence listed above. A low-cost board listing without a schematic or
revision is not adequate for pin- or voltage-critical procurement.

## 9. Questions requiring answers or physical inspection

1. What exact ESP32 board/module and revision will be purchased?
2. Which temperature/humidity, gas, and obstacle sensors are intended, and what
   are their required range, accuracy, target gas, and interfaces?
3. What raw measurement should `gas_level` represent, and how will it be
   calibrated? How should battery state become an integer percentage?
4. How many motors are planned? What are their exact model, rated voltage,
   stall current, gearbox, and expected load?
5. Is a camera required? If so, which exact ESP32-CAM board and camera sensor?
6. What battery chemistry, cell count, capacity, and charging approach are
   permitted?
7. Are the modules bare ICs or breakout/carrier boards? Can suppliers provide
   schematics and exact revisions?
8. Where are the vendor quotations? Please provide the files or itemized
   manufacturer part numbers/prices; no quotes were found in this repository.
9. What enclosure, operating environment, runtime, and maintenance constraints
   should power, wiring, and sensor selection satisfy?

## 10. References

- [Espressif ESP32 GPIO guide](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/peripherals/gpio.html) — GPIO reservations/restrictions and ADC2/Wi-Fi considerations for the documented ESP32 target.
- [Espressif ESP32-DevKitC V4 user guide](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32/esp32-devkitc/user_guide.html) — example board-specific power and header documentation; **not evidence that this board is selected**.
- [Espressif ESP32 datasheet](https://documentation.espressif.com/esp32_datasheet_en.pdf) — chip-level electrical and absolute-maximum reference; confirm the exact selected chip/module revision.
- [ST L298 datasheet](https://www.st.com/resource/en/datasheet/l298.pdf) — IC reference; a third-party L298N carrier still requires its own schematic/specification.
- [Toshiba TB6612FNG product page and datasheet](https://toshiba.semicon-storage.com/ap-en/semiconductor/product/motor-driver-ics/brushed-dc-motor-driver-ics/detail.TB6612FNG.html) — IC reference; a carrier still requires its own schematic/specification.
- [`main.py`](../../main.py) — current backend ingestion model and authentication behavior.
- [`firmware/README.md`](../../firmware/README.md) — firmware configuration, provenance, and test-data limitations.
