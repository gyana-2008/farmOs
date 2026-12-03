# Farm Voice ESP32 Sensor & Controller Reference

This note documents the **current sketch included in this ZIP**:
`firmware/FarmVoice_ESP32_Controller.ino`.

It distinguishes the current Farm Voice controller wiring from earlier sensor-test experiments. Do not use old prototype pin notes in place of the pin constants in this sketch.

## Current pin map

| Component / signal | ESP32 DevKit V1 pin | What the current firmware does |
|---|---:|---|
| Capacitive soil sensor analog OUT | **GPIO34** | ADC1 input; analogue soil reading |
| DHT22 DATA | **GPIO18** | Temperature and relative-humidity readings |
| I²C LCD SDA | **GPIO21** | I²C data |
| I²C LCD SCL | **GPIO22** | I²C clock |
| Pump driver control IN / SIG | **GPIO25** | One pump-driver control signal |
| On-board status LED | **GPIO2** | Output used for USB/Bluetooth link heartbeat |
| On-board BOOT button | **GPIO0** | Active-low button for local control |

The LCD address in the sketch is `0x27`. The Bluetooth Classic SPP device name is `ESP32_SOIL_MONITOR`. USB serial runs at **115200 baud**.

## Important change from earlier sensor-test wiring

Earlier sensor-test notes mentioned using **GPIO2 / D2 for the soil signal** and experimenting with GPIO pins as sensor supply controls. The current packaged firmware has a different assignment:

- Soil analogue output is **GPIO34**, not GPIO2.
- GPIO2 is configured as an **OUTPUT** for the ESP32 status LED.
- GPIO34 is an ADC1 input-only pin. It is not a power output.
- The current sketch does not configure GPIO15, GPIO27 or GPIO23 as switched sensor-power pins.

Therefore, do **not** connect the soil sensor's analogue OUT to GPIO2 when using this firmware. Use GPIO34. Power the sensor from an appropriate board power rail according to the sensor-module specification, connect grounds together, and ensure the sensor signal never exceeds the ESP32 input-voltage limit. Do not power a sensor from a GPIO output unless a separately designed switching circuit is explicitly implemented.

## Sensor readings and irrigation logic

- The soil reader discards one ADC conversion and averages **24 samples**, with a short **3 ms** gap between samples.
- Sensor updates run on a **2,500 ms** interval so the DHT22 is not polled too frequently.
- Default soil reference endpoints are **3300 (dry)** and **1080 (wet)**. These are starting estimates, not universal calibration values. Use `CAL DRY` and `CAL WET` in representative soil for a probe-specific scale.
- Automatic irrigation starts at or below **30%** soil moisture and stops at or above **80%**. Between those thresholds, the current automatic pump state is retained (hysteresis).
- A manual ON/OFF override lasts **10 seconds**, then local AUTO control resumes.
- The ESP32's irrigation loop runs locally. The website or PC bridge is optional; losing the browser connection must not be treated as a pump safety mechanism.
- The DHT22 temperature and humidity values are telemetry/context data; the controller's automatic irrigation decision is based on soil-moisture percentage.

## Pump-driver safety

GPIO25 is a logic-level control signal only. Never connect a pump or other motor directly to an ESP32 GPIO. Use an appropriately rated relay, MOSFET or motor-driver module and a separate pump power supply with suitable protection and a common reference ground.

The current sketch comments describe a one-direction L298N option: ENA jumper fitted, IN1 driven by GPIO25, IN2 held at GND, and the pump/load connected to OUT1/OUT2. Check the actual driver module and load requirements before wiring; do not assume an L298N board is suitable for every pump.

## Serial commands in the current sketch

Common commands include:

- `HELP`, `STATUS`, `PING`
- `AUTO ON`, `AUTO OFF`, `MODE:AUTO`, `MODE:MANUAL`
- `PUMP ON`, `PUMP OFF`, `motorToggle:1`, `motorToggle:0`
- `CAL DRY`, `CAL WET`, `CAL RESET`
- `soilMoistureThreshold:30<start>,80<stop>`

Use `STATUS` to inspect reported readings and controller state. The raw ADC values are not sent as ordinary telemetry.

## Scope

This document is a pin and code-behaviour reference, not a confirmation that the physical wiring has been tested. Verify the exact sensor breakout, supply voltage, relay/MOSFET module, pump current and common-ground arrangement on the actual hardware before powering the system.
