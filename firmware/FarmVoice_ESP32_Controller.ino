/***************************************************************
  FARM VOICE - STANDALONE ESP32 SOIL + PUMP CONTROLLER
  -----------------------------------------------------
  Target board : Original ESP32 DevKit V1 / ESP32-WROOM-32

  STANDALONE BEHAVIOUR:
    - ESP32 controls irrigation locally; no website, cloud or PC server is needed.
    - AUTO starts pump at/below 30% soil moisture and stops at/above 80%.
    - In the 30%-80% band, the current AUTO pump state is retained (hysteresis).
    - Manual override is available from USB Serial, Bluetooth SPP, or the onboard BOOT button.
    - Every manual ON/OFF override lasts exactly 10 seconds, then AUTO resumes locally.
    - At override expiry, the current soil percentage decides whether AUTO starts/stops the pump.
    - If the optional Farm Voice website connects over USB/Windows Bluetooth COM,
      the ESP32 streams telemetry and accepts website commands. Disconnecting the
      website does not stop or change the ESP32's local control loop.

  HARDWARE:
    Soil sensor AOUT -> GPIO34 (ADC1)
    DHT22 DATA       -> GPIO18
    LCD SDA/SCL      -> GPIO21 / GPIO22
    Pump driver IN   -> GPIO25 (active HIGH by default)
    BOOT button      -> GPIO0 (onboard button, short/long press)

  REQUIRED LIBRARIES:
    DHT22.h, LiquidCrystal_I2C.h, BluetoothSerial.h, Preferences.h

  IMPORTANT:
    Never connect a pump directly to GPIO25. Use a properly rated relay,
    MOSFET or motor driver, a separate pump supply and common ground.

  SOIL PERCENTAGE:
    Default references are 3300 (dry) and 1080 (wet), only starting estimates.
    Use CAL DRY then CAL WET for probe-specific calibration. Raw ADC values
    remain internal and are not displayed or transmitted.

  COMMANDS:
    HELP, STATUS, PING
    AUTO ON, AUTO OFF, MODE:AUTO, MODE:MANUAL
    PUMP ON, PUMP OFF, motorToggle:1, motorToggle:0 (10-second manual override)
    soilMoistureThreshold:30<start>,80<stop>
    CAL DRY, CAL WET, CAL RESET
***************************************************************/

#include <Arduino.h>
#include <Wire.h>
#include <DHT22.h>
#include <LiquidCrystal_I2C.h>
#include <BluetoothSerial.h>
#include <Preferences.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

// Bluetooth Classic SPP requires an original ESP32 target.
#if !defined(CONFIG_BT_ENABLED) || !defined(CONFIG_BLUEDROID_ENABLED)
  #error "Bluetooth is not enabled in this build. Select an original ESP32 board."
#endif
#if !defined(CONFIG_BT_SPP_ENABLED)
  #error "Bluetooth Classic SPP is unavailable on this target. Use ESP32-WROOM-32/DevKit V1."
#endif

// =============================================================
// 1. PIN CONFIGURATION
// =============================================================
static constexpr uint8_t SOIL_PIN = 34;       // ADC1, input only
static constexpr uint8_t DHT_PIN = 18;
static constexpr uint8_t LCD_SDA_PIN = 21;
static constexpr uint8_t LCD_SCL_PIN = 22;
static constexpr uint8_t PUMP_PIN = 25;        // Single relay/MOSFET control input
static constexpr uint8_t STATUS_LED_PIN = 2;   // Common ESP32 DevKit V1 onboard LED
static constexpr uint8_t LED_ACTIVE_LEVEL = HIGH;
static constexpr uint8_t LED_INACTIVE_LEVEL = (LED_ACTIVE_LEVEL == HIGH) ? LOW : HIGH;

// =============================================================
// 2. HARDWARE LOGIC SETTINGS - CHANGE ONLY IF YOUR MODULE NEEDS IT
// =============================================================
// Most logic-level MOSFET modules are active HIGH. Some relay boards
// are active LOW. If yours is active LOW, change PUMP_ACTIVE_LEVEL to LOW.
static constexpr uint8_t PUMP_ACTIVE_LEVEL = HIGH;
static constexpr uint8_t PUMP_INACTIVE_LEVEL = (PUMP_ACTIVE_LEVEL == HIGH) ? LOW : HIGH;

// I2C address on your earlier LCD setup was 0x27.
static constexpr uint8_t LCD_ADDRESS = 0x27;

// Bluetooth Classic device name shown by Windows after pairing.
static const char *BT_DEVICE_NAME = "ESP32_SOIL_MONITOR";

// =============================================================
// 3. DEFAULT SETTINGS
// =============================================================
// Default reference endpoints allow a percentage to be displayed and AUTO
// to operate immediately. CAL DRY + CAL WET replace these with your probe's
// measured endpoints for better accuracy. These are initial estimates, not
// universal sensor constants.
static constexpr int DEFAULT_DRY_RAW = 3300;
static constexpr int DEFAULT_WET_RAW = 1080;
static constexpr int DEFAULT_START_THRESHOLD = 30;
static constexpr int DEFAULT_STOP_THRESHOLD = 80;

// =============================================================
// 4. TIMING / LOCAL INPUT SETTINGS
// =============================================================
static constexpr uint32_t SENSOR_INTERVAL_MS = 2500UL;
static constexpr uint32_t LCD_REFRESH_MS = 250UL;
static constexpr uint32_t BOOT_SPLASH_MS = 3000UL;
static constexpr uint32_t LINK_CHECK_MS = 10000UL;
static constexpr uint32_t STARTUP_ANIMATION_MS = 180UL;
static constexpr uint32_t USB_ACTIVITY_TIMEOUT_MS = 15000UL;
static constexpr uint32_t LED_UPDATE_MS = 20UL;
static constexpr uint32_t BUTTON_DEBOUNCE_MS = 45UL;
static constexpr uint32_t BUTTON_LONG_PRESS_MS = 1500UL;
static constexpr uint32_t MANUAL_OVERRIDE_MS = 10000UL;
static constexpr uint32_t BUTTON_RELEASE_ARM_MS = 120UL;
static constexpr int MIN_CALIBRATION_SPAN = 200;
static constexpr uint8_t SOIL_SAMPLE_COUNT = 24;
static constexpr uint8_t SOIL_SAMPLE_DELAY_MS = 3;
static constexpr uint8_t BOOT_BUTTON_PIN = 0;

// =============================================================
// 5. OBJECTS
// =============================================================
DHT22 dht22(DHT_PIN);
LiquidCrystal_I2C lcd(LCD_ADDRESS, 16, 2);
BluetoothSerial SerialBT;
Preferences prefs;

// =============================================================
// 6. PERSISTENT SETTINGS / LIVE SENSOR VALUES
// =============================================================
int dryRaw = DEFAULT_DRY_RAW;
int wetRaw = DEFAULT_WET_RAW;
int startThreshold = DEFAULT_START_THRESHOLD;
int stopThreshold = DEFAULT_STOP_THRESHOLD;
bool dryCaptured = false;
bool wetCaptured = false;
bool soilCalibrated = true;
// AUTO is stored locally in NVS and defaults ON. The website is optional.
bool autoEnabledPreference = true;
bool userCalibrationComplete = false;

int soilRaw = 0;
int soilPercent = -1; // -1 only when the sensor reading itself is invalid
float temperatureC = NAN;
float humidityPct = NAN;

bool soilOK = false;
bool dhtOK = false;
bool lcdReady = false;
bool btReady = false;

uint32_t soilErrorCount = 0;
uint32_t dhtErrorCount = 0;
uint32_t lastSensorAt = 0;
uint32_t lastLCDAt = 0;

// =============================================================
// 7. PUMP / CONTROL STATE
// =============================================================
enum ControlMode : uint8_t {
  CONTROL_MANUAL = 0,
  CONTROL_AUTO = 1
};

ControlMode controlMode = CONTROL_AUTO;
bool pumpOn = false;
bool pumpWasStartedByAuto = false;
// Manual ON/OFF is a temporary override. The ESP32 timer is local and keeps
// running even when USB, Bluetooth, the website or PC are disconnected.
bool manualOverrideActive = false;
uint32_t manualOverrideStartedAt = 0;
uint32_t pumpStartedAt = 0;
uint32_t totalPumpSeconds = 0;
uint32_t autoRunCount = 0;

// The onboard BOOT key provides standalone manual/AUTO control when no
// website, local bridge or serial terminal is connected.
bool bootButtonArmed = false;
bool bootButtonLastReading = HIGH;
bool bootButtonStableState = HIGH;
bool bootButtonLongActionDone = false;
uint32_t bootButtonLastChangeAt = 0;
uint32_t bootButtonPressedAt = 0;
uint32_t bootButtonReleasedAt = 0;

// The command buffers are separate so USB and Bluetooth input do not mix.
String usbCommandBuffer;
String bluetoothCommandBuffer;

// =============================================================
// 8A. STARTUP / LCD PAGE / LINK INDICATORS
// =============================================================
enum StartupStage : uint8_t {
  STARTUP_BOOT_SPLASH = 0,
  STARTUP_LINK_CHECK = 1,
  STARTUP_RUNNING = 2
};

StartupStage startupStage = STARTUP_BOOT_SPLASH;
uint32_t startupStageStartedAt = 0;
uint32_t lastStartupFrameAt = 0;
uint32_t lastLEDUpdateAt = 0;
uint32_t lastUSBActivityAt = 0;
bool usbSeenThisBoot = false;
bool statusLedOn = false;

// =============================================================
// 9. OUTPUT / EVENT HELPERS
// =============================================================
void serviceAutomaticWatering();
void serviceManualOverride();
void sendTelemetry();

void sendLine(const String &line) {
  Serial.println(line);
  if (btReady && SerialBT.hasClient()) {
    SerialBT.println(line);
  }
}

void sendEvent(const String &message) {
  // Keep the LCD HOME screen uncluttered and fixed.
  // Detailed diagnostics remain available on USB Serial and Bluetooth SPP.
  String escaped = message;
  escaped.replace("\\", "\\\\");
  escaped.replace("\"", "\\\"");
  escaped.replace("\r", " ");
  escaped.replace("\n", " ");
  sendLine(String("{\"type\":\"event\",\"message\":\"") + escaped + "\"}");
}

void writePumpOffImmediately() {
  digitalWrite(PUMP_PIN, PUMP_INACTIVE_LEVEL);
  pumpOn = false;
  pumpWasStartedByAuto = false;
}

// =============================================================
// 9A. LCD ICONS / TEXT HELPERS / STARTUP ANIMATIONS
// =============================================================
// Two custom 5x8 glyphs: compact Bluetooth rune and USB trident.
byte lcdBluetoothGlyph[8] = {
  B00100, B00110, B01010, B10010,
  B01010, B00110, B00100, B00000
};
byte lcdUSBGlyph[8] = {
  B00100, B00100, B10101, B01110,
  B00100, B00100, B01010, B00000
};

bool isBluetoothConnected() {
  return btReady && SerialBT.hasClient();
}

// Classic ESP32 UART hardware cannot reliably expose whether a USB-UART
// terminal is open. We therefore label USB as active only after recent RX
// traffic (e.g. a PING/STATUS command), rather than guessing from Serial.begin().
bool isUSBActive() {
  return usbSeenThisBoot &&
         static_cast<uint32_t>(millis() - lastUSBActivityAt) <= USB_ACTIVITY_TIMEOUT_MS;
}

void printLCDLine(uint8_t row, const char *text) {
  if (!lcdReady) return;
  lcd.setCursor(0, row);
  uint8_t count = 0;
  while (text[count] != '\0' && count < 16) {
    lcd.print(text[count]);
    ++count;
  }
  while (count < 16) {
    lcd.print(' ');
    ++count;
  }
}

void drawConnectionIcons(uint8_t row, bool bluetooth, bool usb) {
  if (!lcdReady) return;
  lcd.setCursor(14, row);
  if (bluetooth) lcd.print('B'); else lcd.print(' ');
  if (usb) lcd.write((uint8_t)1); else lcd.print(' ');
}

// HOME displays one link mark only: capital B for Bluetooth; otherwise USB glyph.
void drawHomeConnectionIcon(uint8_t row) {
  if (!lcdReady) return;
  lcd.setCursor(15, row);
  if (isBluetoothConnected()) {
    lcd.print('B');
  } else if (isUSBActive()) {
    lcd.write((uint8_t)1);
  } else {
    lcd.print(' ');
  }
}

void initializeLCDInterface() {
  if (!lcdReady) return;
  lcd.createChar(0, lcdBluetoothGlyph);
  lcd.createChar(1, lcdUSBGlyph);
  lcd.clear();
}

void drawBootSplash(uint32_t elapsed) {
  if (!lcdReady) return;
  const uint8_t width = 9;
  uint8_t filled = static_cast<uint8_t>((static_cast<uint64_t>(elapsed) * width) / BOOT_SPLASH_MS);
  if (filled > width) filled = width;

  char top[17] = "   FARM VOICE   ";
  char bottom[17] = "BOOT [         ]";
  for (uint8_t i = 0; i < width; ++i) {
    bottom[6 + i] = (i < filled) ? (char)255 : '.';
  }
  // A moving cursor creates motion while the progress bar fills.
  if (filled < width) bottom[6 + filled] = (elapsed / STARTUP_ANIMATION_MS) % 2 ? '>' : '*';
  printLCDLine(0, top);
  printLCDLine(1, bottom);
}

void drawLinkCheck(uint32_t elapsed) {
  if (!lcdReady) return;
  const uint32_t leftMs = (elapsed >= LINK_CHECK_MS) ? 0 : (LINK_CHECK_MS - elapsed);
  const uint8_t secondsLeft = static_cast<uint8_t>((leftMs + 999UL) / 1000UL);
  char top[17];
  snprintf(top, sizeof(top), "LINK CHECK %2us", secondsLeft);
  printLCDLine(0, top);

  const bool bt = isBluetoothConnected();
  const bool usb = isUSBActive();
  const uint8_t phase = static_cast<uint8_t>((elapsed / 1500UL) % 3UL);
  char bottom[17];
  if (phase == 0) {
    if (!btReady) snprintf(bottom, sizeof(bottom), "BT: INIT ERROR");
    else snprintf(bottom, sizeof(bottom), bt ? "BT: CONNECTED" : "BT: SCANNING...");
  } else if (phase == 1) {
    snprintf(bottom, sizeof(bottom), usb ? "USB: RX ACTIVE" : "USB: WAIT RX");
  } else {
    if (bt && usb) snprintf(bottom, sizeof(bottom), "BT+USB READY");
    else if (bt) snprintf(bottom, sizeof(bottom), "BT READY USB?");
    else if (usb) snprintf(bottom, sizeof(bottom), "USB READY BT?");
    else snprintf(bottom, sizeof(bottom), "WAIT FOR LINK");
  }
  printLCDLine(1, bottom);
  drawConnectionIcons(1, bt, usb);
}

void serviceStartupDisplay() {
  if (!lcdReady || startupStage == STARTUP_RUNNING) return;
  const uint32_t now = millis();
  if (static_cast<uint32_t>(now - lastStartupFrameAt) < STARTUP_ANIMATION_MS) return;
  lastStartupFrameAt = now;
  const uint32_t elapsed = static_cast<uint32_t>(now - startupStageStartedAt);

  if (startupStage == STARTUP_BOOT_SPLASH) {
    drawBootSplash(elapsed);
    if (elapsed >= BOOT_SPLASH_MS) {
      startupStage = STARTUP_LINK_CHECK;
      startupStageStartedAt = now;
      lastStartupFrameAt = 0;
      lcd.clear();
    }
    return;
  }

  if (startupStage == STARTUP_LINK_CHECK) {
    drawLinkCheck(elapsed);
    if (elapsed >= LINK_CHECK_MS) {
      startupStage = STARTUP_RUNNING;
      lcd.clear();
      lastLCDAt = 0;
    }
  }
}

// Bluetooth SPP = fast LED pulse; recent USB serial RX = medium pulse;
// no detected link = slow heartbeat. GPIO2 is the onboard LED on many
// DevKit V1 boards; verify your board's LED pin/polarity if behavior differs.
void serviceStatusLED() {
  const uint32_t now = millis();
  if (static_cast<uint32_t>(now - lastLEDUpdateAt) < LED_UPDATE_MS) return;
  lastLEDUpdateAt = now;

  const bool bt = isBluetoothConnected();
  const bool usb = isUSBActive();
  uint32_t period = 1400UL;
  uint32_t onTime = 90UL;
  if (bt) {
    period = 180UL;
    onTime = 55UL;
  } else if (usb) {
    period = 650UL;
    onTime = 110UL;
  }
  const bool ledOn = (now % period) < onTime;
  if (ledOn != statusLedOn) {
    statusLedOn = ledOn;
    digitalWrite(STATUS_LED_PIN, ledOn ? LED_ACTIVE_LEVEL : LED_INACTIVE_LEVEL);
  }
}

// =============================================================
// 10. SETTINGS STORAGE
// =============================================================
void saveCalibration() {
  prefs.putInt("dry", dryRaw);
  prefs.putInt("wet", wetRaw);
  prefs.putBool("dry_set", dryCaptured);
  prefs.putBool("wet_set", wetCaptured);
}

void saveThresholds() {
  prefs.putInt("start_v6", startThreshold);
  prefs.putInt("stop_v6", stopThreshold);
}

void loadSettings() {
  prefs.begin("farmvoice", false);

  dryRaw = prefs.getInt("dry", DEFAULT_DRY_RAW);
  wetRaw = prefs.getInt("wet", DEFAULT_WET_RAW);
  dryCaptured = prefs.getBool("dry_set", false);
  wetCaptured = prefs.getBool("wet_set", false);

  // A fresh threshold namespace restores the intended 30/80 behaviour, independent of older test settings.
  startThreshold = prefs.getInt("start_v6", DEFAULT_START_THRESHOLD);
  stopThreshold = prefs.getInt("stop_v6", DEFAULT_STOP_THRESHOLD);

  // Read only v7 control preferences. Earlier test/lock-era AUTO-OFF values
  // are intentionally ignored so this upgrade starts in AUTO by default.
  // There is no password lock, emergency-stop latch, or server dependency.
  autoEnabledPreference = prefs.getBool("auto_v7", true);

  if (dryRaw < 0 || dryRaw > 4095 || wetRaw < 0 || wetRaw > 4095 ||
      abs(dryRaw - wetRaw) <= MIN_CALIBRATION_SPAN) {
    dryRaw = DEFAULT_DRY_RAW;
    wetRaw = DEFAULT_WET_RAW;
    dryCaptured = false;
    wetCaptured = false;
  }

  startThreshold = constrain(startThreshold, 5, 90);
  stopThreshold = constrain(stopThreshold, 10, 100);

  soilCalibrated = abs(dryRaw - wetRaw) > MIN_CALIBRATION_SPAN;
  userCalibrationComplete = dryCaptured && wetCaptured && soilCalibrated;

  if (stopThreshold <= startThreshold + 4) {
    startThreshold = DEFAULT_START_THRESHOLD;
    stopThreshold = DEFAULT_STOP_THRESHOLD;
    saveThresholds();
  }
}

// =============================================================
// 11. PUMP STATE CONTROL
// =============================================================
bool soilSampleIsFresh() {
  return lastSensorAt != 0 &&
         static_cast<uint32_t>(millis() - lastSensorAt) <= SENSOR_INTERVAL_MS * 2UL;
}

bool startPump(bool automaticRun) {
  if (pumpOn) return true;

  if (automaticRun) {
    if (!soilSampleIsFresh() || !soilOK || soilPercent < 0 || !soilCalibrated) {
      sendEvent("AUTO waiting: soil percentage is not valid yet");
      return false;
    }
    if (!autoEnabledPreference || controlMode != CONTROL_AUTO || soilPercent > startThreshold) {
      return false;
    }
  }

  digitalWrite(PUMP_PIN, PUMP_ACTIVE_LEVEL);
  pumpOn = true;
  pumpWasStartedByAuto = automaticRun;
  pumpStartedAt = millis();

  if (automaticRun) {
    autoRunCount++;
    sendEvent(String("AUTO: pump ON at soil ") + soilPercent + "% (start <= " + startThreshold + "%)");
  } else {
    sendEvent("MANUAL OVERRIDE: pump ON for 10 seconds; AUTO will resume automatically");
  }
  return true;
}

void stopPump(const char *reason) {
  digitalWrite(PUMP_PIN, PUMP_INACTIVE_LEVEL);
  const bool wasRunning = pumpOn;
  if (wasRunning) {
    totalPumpSeconds += static_cast<uint32_t>(millis() - pumpStartedAt) / 1000UL;
  }
  pumpOn = false;
  pumpWasStartedByAuto = false;
  if (wasRunning) sendEvent(String("Pump STOPPED: ") + reason);
}

void enterAutomaticMode(const char *source = "command") {
  manualOverrideActive = false;
  manualOverrideStartedAt = 0;
  autoEnabledPreference = true;
  prefs.putBool("auto_v7", true);
  controlMode = CONTROL_AUTO;
  if (pumpOn && !pumpWasStartedByAuto) stopPump("AUTO mode selected");
  sendEvent(String("AUTO MODE ENABLED by ") + source + ": ON <= " + startThreshold + "%, OFF >= " + stopThreshold + "%");
  serviceAutomaticWatering();
  sendTelemetry();
}

void enterManualMode(bool stopOutput, const char *source = "command") {
  manualOverrideActive = false;
  manualOverrideStartedAt = 0;
  autoEnabledPreference = false;
  prefs.putBool("auto_v7", false);
  controlMode = CONTROL_MANUAL;
  if (stopOutput) stopPump("MANUAL mode selected");
  sendEvent(String("MANUAL MODE selected by ") + source);
  sendTelemetry();
}

void setManualPump(bool turnOn) {
  // A new manual command restarts the full 10-second override window.
  manualOverrideActive = true;
  manualOverrideStartedAt = millis();
  autoEnabledPreference = true;          // AUTO is armed to resume after override.
  prefs.putBool("auto_v7", true);       // Never persist a manual override as AUTO OFF.
  controlMode = CONTROL_MANUAL;

  if (turnOn) {
    if (pumpOn) {
      pumpWasStartedByAuto = false;
      sendEvent("MANUAL OVERRIDE: pump already ON; AUTO resumes in 10 seconds");
    } else {
      startPump(false);
    }
  } else {
    stopPump("10-second manual OFF override");
    sendEvent("MANUAL OVERRIDE: pump OFF for 10 seconds; AUTO will then resume");
  }
  sendTelemetry();
}

void serviceManualOverride() {
  if (!manualOverrideActive) return;
  const uint32_t elapsed = static_cast<uint32_t>(millis() - manualOverrideStartedAt);
  if (elapsed < MANUAL_OVERRIDE_MS) return;

  manualOverrideActive = false;
  manualOverrideStartedAt = 0;
  autoEnabledPreference = true;
  prefs.putBool("auto_v7", true);
  controlMode = CONTROL_AUTO;
  sendEvent("10-second manual override finished; AUTO resumed locally without website/server");

  // The current soil percentage immediately decides the next pump state:
  // <= start starts it, >= stop stops it, and the hysteresis band retains it.
  serviceAutomaticWatering();
  sendTelemetry();
}

// BOOT key standalone mapping (no PC/website required):
// short press = 10-second manual ON/OFF override; long press = immediate AUTO.
void serviceBootButton() {
  const uint32_t now = millis();
  const bool reading = digitalRead(BOOT_BUTTON_PIN);

  // Do not interpret a button held during reset/boot as a command. GPIO0 is
  // also the ESP32 download-mode strap, so it must be released after boot.
  if (!bootButtonArmed) {
    if (reading == HIGH) {
      if (bootButtonReleasedAt == 0) bootButtonReleasedAt = now;
      if (static_cast<uint32_t>(now - bootButtonReleasedAt) >= BUTTON_RELEASE_ARM_MS) {
        bootButtonArmed = true;
        bootButtonStableState = HIGH;
        bootButtonLastReading = HIGH;
      }
    } else {
      bootButtonReleasedAt = 0;
    }
    return;
  }

  if (reading != bootButtonLastReading) {
    bootButtonLastReading = reading;
    bootButtonLastChangeAt = now;
  }

  if (static_cast<uint32_t>(now - bootButtonLastChangeAt) >= BUTTON_DEBOUNCE_MS &&
      reading != bootButtonStableState) {
    bootButtonStableState = reading;
    if (bootButtonStableState == LOW) {
      bootButtonPressedAt = now;
      bootButtonLongActionDone = false;
    } else if (!bootButtonLongActionDone) {
      // A short press creates a 10-second local override. AUTO resumes
      // automatically after the timer even if no website/PC is connected.
      setManualPump(!pumpOn);
    }
  }

  if (bootButtonStableState == LOW && !bootButtonLongActionDone &&
      bootButtonPressedAt != 0 &&
      static_cast<uint32_t>(now - bootButtonPressedAt) >= BUTTON_LONG_PRESS_MS) {
    bootButtonLongActionDone = true;
    enterAutomaticMode("BOOT long press");
  }
}

// =============================================================
// 12. SOIL SENSOR ACQUISITION / CALIBRATION
// =============================================================
int readSoilADC() {
  // Discard one conversion after sensor settling, then average 24 samples.
  // This is a short sampling delay only; the main loop remains millis-driven.
  (void)analogRead(SOIL_PIN);
  uint32_t total = 0;

  for (uint8_t i = 0; i < SOIL_SAMPLE_COUNT; ++i) {
    total += analogRead(SOIL_PIN);
    delay(SOIL_SAMPLE_DELAY_MS);
  }

  return static_cast<int>(total / SOIL_SAMPLE_COUNT);
}

void updateCalibrationValidity() {
  // A reference pair is usable if the endpoints are sufficiently separated.
  // dryCaptured/wetCaptured identify personalised calibration; default values
  // remain usable until the user captures their own endpoints.
  soilCalibrated = (dryRaw >= 0 && dryRaw <= 4095 &&
                    wetRaw >= 0 && wetRaw <= 4095 &&
                    abs(dryRaw - wetRaw) > MIN_CALIBRATION_SPAN);
  userCalibrationComplete = dryCaptured && wetCaptured && soilCalibrated;
}

void readSoilSensor() {
  soilRaw = readSoilADC();
  lastSensorAt = millis();

  // ADC rail checks detect suspicious wiring/power conditions. They do not
  // prove physical probe connection, but a rail value is unsafe for AUTO.
  soilOK = (soilRaw > 5 && soilRaw < 4090);
  if (!soilOK) {
    soilErrorCount++;
    soilPercent = -1;
    if (pumpOn && pumpWasStartedByAuto) {
      stopPump("soil sensor signal invalid; AUTO remains enabled and waits for a valid sample");
    }
    return;
  }

  updateCalibrationValidity();
  if (!soilCalibrated) {
    soilPercent = -1;
    if (pumpOn && pumpWasStartedByAuto) {
      stopPump("soil percentage scale invalid; AUTO remains enabled and waits for calibration");
    }
    return;
  }

  // Convert ADC to relative moisture percentage. This supports either sensor
  // polarity. The LCD displays this percentage, never the raw ADC number.
  const long numerator = static_cast<long>(soilRaw - dryRaw) * 100L;
  const long denominator = static_cast<long>(wetRaw - dryRaw);
  if (denominator == 0) {
    soilPercent = -1;
    soilCalibrated = false;
    return;
  }
  soilPercent = constrain(static_cast<int>(numerator / denominator), 0, 100);
}

void readDHTSensor() {
  const float newTemperature = dht22.getTemperature();
  const float newHumidity = dht22.getHumidity();
  const int errorCode = static_cast<int>(dht22.getLastError());

  dhtOK = (errorCode == static_cast<int>(dht22.OK) &&
           !isnan(newTemperature) && !isnan(newHumidity) &&
           newTemperature >= -40.0f && newTemperature <= 80.0f &&
           newHumidity >= 0.0f && newHumidity <= 100.0f);

  if (!dhtOK) {
    dhtErrorCount++;
    temperatureC = NAN;
    humidityPct = NAN;
    return;
  }

  temperatureC = newTemperature;
  humidityPct = newHumidity;
}

void captureDryCalibration() {
  const int sample = readSoilADC();
  if (sample <= 5 || sample >= 4090 || (wetCaptured && abs(sample - wetRaw) <= MIN_CALIBRATION_SPAN)) {
    sendEvent("CAL DRY rejected: use dry representative soil; dry and wet references must differ by more than 200 counts");
    return;
  }

  dryRaw = sample;
  dryCaptured = true;
  updateCalibrationValidity();
  saveCalibration();

  sendEvent(soilCalibrated ? "Dry reference saved. Percentage scale remains active; now capture CAL WET for personalised calibration."
                           : "Dry reference saved. Now place the probe in thoroughly watered soil and send CAL WET.");
}

void captureWetCalibration() {
  const int sample = readSoilADC();
  if (!dryCaptured) {
    sendEvent("CAL WET rejected: capture CAL DRY first");
    return;
  }
  if (sample <= 5 || sample >= 4090 || abs(sample - dryRaw) <= MIN_CALIBRATION_SPAN) {
    sendEvent("CAL WET rejected: dry and wet references must differ by more than 200 counts");
    return;
  }

  wetRaw = sample;
  wetCaptured = true;
  updateCalibrationValidity();
  saveCalibration();

  if (soilCalibrated) {
    enterAutomaticMode("successful soil calibration");
    sendEvent("Wet reference saved. Personal calibration READY. AUTO uses soil percentage only.");
  } else {
    sendEvent("Wet reference saved, but the soil percentage scale is invalid.");
  }
}

void resetCalibration() {
  // Reset to the configured initial reference scale, so percentage display
  // and AUTO are available immediately after the next valid sensor sample.
  dryRaw = DEFAULT_DRY_RAW;
  wetRaw = DEFAULT_WET_RAW;
  dryCaptured = false;
  wetCaptured = false;
  updateCalibrationValidity();
  soilPercent = -1; // replaced by percentage on the next ADC sample
  saveCalibration();

  enterAutomaticMode("calibration reset");
  sendEvent("Calibration reset to default percentage scale. AUTO uses 30/80%; calibrate for best accuracy.");
}

// =============================================================
// 13. AUTOMATIC IRRIGATION LOGIC
// =============================================================
void serviceAutomaticWatering() {
  if (!autoEnabledPreference || controlMode != CONTROL_AUTO || manualOverrideActive) return;

  // AUTO requires a fresh valid soil percentage. When the sensor becomes
  // invalid, turn the pump OFF rather than continue an unmeasured run.
  if (!soilSampleIsFresh() || !soilOK || !soilCalibrated || soilPercent < 0) {
    if (pumpOn) stopPump("soil percentage unavailable; AUTO remains armed and waits");
    return;
  }

  // Hysteresis: start <= START, stop >= STOP. In between, retain the current
  // pump state. A pump left ON by the 10-second manual override becomes
  // AUTO-managed at expiry, so it will also stop at the wet threshold.
  if (pumpOn) {
    if (soilPercent >= stopThreshold) {
      stopPump("soil reached STOP threshold");
      sendEvent(String("AUTO: target reached at ") + soilPercent + "%; pump OFF");
    } else {
      pumpWasStartedByAuto = true;
    }
    return;
  }

  if (soilPercent <= startThreshold) {
    startPump(true);
  }
}

// =============================================================
// 14. LCD DISPLAY - ONE PERMANENT HOME SCREEN
// =============================================================
bool detectLCD() {
  Wire.beginTransmission(LCD_ADDRESS);
  return Wire.endTransmission() == 0;
}

void updateLCD() {
  // Permanent HOME screen: no page switching, no raw ADC, no scrolling.
  if (!lcdReady || startupStage != STARTUP_RUNNING) return;

  const bool blinkPhase = ((millis() / 500UL) % 2UL) == 0UL;
  char row0[17] = {0};
  char row1[17] = {0};

  // Row 1: humidity and temperature only.
  if (dhtOK) {
    snprintf(row0, sizeof(row0), "H:%3.0f%% T:%4.1fC", humidityPct, temperatureC);
  } else if (blinkPhase) {
    snprintf(row0, sizeof(row0), "H:ERR T:ERR");
  } else {
    snprintf(row0, sizeof(row0), "H:--- T:---");
  }

  // Row 2: calibrated/estimated percentage + pump state. The configured
  // 3300/1080 default reference scale provides % from the first valid ADC read.
  const char *pumpText = pumpOn ? (blinkPhase ? "ON " : "   ") : "OFF";
  if (!soilOK || soilPercent < 0 || !soilCalibrated) {
    snprintf(row1, sizeof(row1), blinkPhase ? "S:ERR P:%s" : "S:--- P:%s", pumpText);
  } else {
    snprintf(row1, sizeof(row1), "S:%3d%% P:%s", soilPercent, pumpText);
  }

  printLCDLine(0, row0);
  printLCDLine(1, row1);
  drawHomeConnectionIcon(1);
}

const char *automaticBlockReason() {
  static char reason[72];
  if (manualOverrideActive) {
    const uint32_t elapsed = static_cast<uint32_t>(millis() - manualOverrideStartedAt);
    const uint32_t remainingMs = (elapsed >= MANUAL_OVERRIDE_MS) ? 0UL : (MANUAL_OVERRIDE_MS - elapsed);
    snprintf(reason, sizeof(reason), "MANUAL OVERRIDE - AUTO IN %lu SEC",
             static_cast<unsigned long>((remainingMs + 999UL) / 1000UL));
    return reason;
  }
  if (!autoEnabledPreference || controlMode != CONTROL_AUTO) return "MANUAL MODE SELECTED";
  if (!soilSampleIsFresh() || !soilOK || !soilCalibrated || soilPercent < 0) return "WAITING FOR VALID SOIL PERCENTAGE";
  if (pumpOn) {
    if (soilPercent >= stopThreshold) return "WET THRESHOLD REACHED";
    return "AUTO IRRIGATING";
  }
  if (soilPercent <= startThreshold) return "DRY THRESHOLD - STARTING PUMP";
  return "MONITORING SOIL - WAITING FOR START THRESHOLD";
}

// =============================================================
// 15. JSON TELEMETRY (website is an optional observer/controller)
// =============================================================
void sendTelemetry() {
  char payload[720];
  const bool effectiveAuto = autoEnabledPreference && controlMode == CONTROL_AUTO && !manualOverrideActive;
  const char *modeName = manualOverrideActive ? "MANUAL OVERRIDE" : (effectiveAuto ? "AUTO" : "MANUAL");
  const uint32_t elapsedOverride = manualOverrideActive ? static_cast<uint32_t>(millis() - manualOverrideStartedAt) : MANUAL_OVERRIDE_MS;
  const uint32_t overrideRemainingMs = manualOverrideActive && elapsedOverride < MANUAL_OVERRIDE_MS ? (MANUAL_OVERRIDE_MS - elapsedOverride) : 0UL;

  snprintf(payload, sizeof(payload),
    "{\"type\":\"telemetry\",\"soil_moisture\":%d,\"soil_ok\":%s,"
    "\"soil_calibrated\":%s,\"user_calibrated\":%s,"
    "\"temperature\":%.1f,\"humidity\":%.1f,\"dht_ok\":%s,"
    "\"pump_state\":%s,\"pump_is_automatic\":%s,\"auto_mode\":%s,"
    "\"control_mode\":\"%s\",\"auto_enabled\":%s,\"manual_override_active\":%s,"
    "\"manual_override_remaining_ms\":%lu,\"auto_block_reason\":\"%s\","
    "\"threshold\":%d,\"start_threshold\":%d,\"stop_threshold\":%d,"
    "\"total_pump_seconds\":%lu,\"auto_runs\":%lu,"
    "\"bt_connected\":%s,\"usb_active\":%s}",
    soilPercent,
    soilOK ? "true" : "false",
    soilCalibrated ? "true" : "false",
    userCalibrationComplete ? "true" : "false",
    dhtOK ? temperatureC : 0.0f,
    dhtOK ? humidityPct : 0.0f,
    dhtOK ? "true" : "false",
    pumpOn ? "true" : "false",
    (pumpOn && pumpWasStartedByAuto) ? "true" : "false",
    effectiveAuto ? "true" : "false",
    modeName,
    autoEnabledPreference ? "true" : "false",
    manualOverrideActive ? "true" : "false",
    static_cast<unsigned long>(overrideRemainingMs),
    automaticBlockReason(),
    startThreshold, startThreshold, stopThreshold,
    static_cast<unsigned long>(totalPumpSeconds),
    static_cast<unsigned long>(autoRunCount),
    isBluetoothConnected() ? "true" : "false",
    isUSBActive() ? "true" : "false");

  sendLine(payload);
}

void sendStatus() {
  sendLine("========== FARM VOICE STATUS ==========");
  sendLine(String("Soil sensor: ") + (soilOK ? "OK" : "ERROR"));
  if (soilOK && soilPercent >= 0) sendLine(String("Soil moisture: ") + soilPercent + "%");
  else sendLine("Soil moisture: unavailable - check GPIO34 sensor wiring");
  sendLine(String("Scale: ") + (userCalibrationComplete ? "USER CALIBRATED" : "DEFAULT 3300/1080 SCALE - calibrate for accuracy"));
  sendLine(String("DHT22: ") + (dhtOK ? "OK" : "ERROR"));
  if (dhtOK) {
    sendLine(String("Temperature: ") + String(temperatureC, 1) + " C");
    sendLine(String("Humidity: ") + String(humidityPct, 1) + "%");
  }
  sendLine(String("Pump: ") + (pumpOn ? "ON" : "OFF"));
  sendLine(String("Control mode: ") + (manualOverrideActive ? "MANUAL OVERRIDE" : (controlMode == CONTROL_AUTO ? "AUTO" : "MANUAL")));
  sendLine(String("AUTO enabled/armed: ") + (autoEnabledPreference ? "YES" : "NO"));
  if (manualOverrideActive) {
    const uint32_t elapsed = static_cast<uint32_t>(millis() - manualOverrideStartedAt);
    const uint32_t remainingMs = elapsed < MANUAL_OVERRIDE_MS ? MANUAL_OVERRIDE_MS - elapsed : 0UL;
    sendLine(String("Manual override remaining: ") + static_cast<unsigned long>((remainingMs + 999UL) / 1000UL) + " seconds");
  }
  sendLine(String("Thresholds: START <= ") + startThreshold + "%, STOP >= " + stopThreshold + "%");
  sendLine(String("AUTO status: ") + automaticBlockReason());
  sendLine("Irrigation decision uses soil moisture percentage only; DHT is display data");
  sendLine(String("Soil/DHT errors: ") + String(static_cast<unsigned long>(soilErrorCount)) + "/" + String(static_cast<unsigned long>(dhtErrorCount)));
  sendLine("=======================================");
  sendTelemetry();
}

void applyThresholds(int startValue, int stopValue) {
  if (startValue < 5 || startValue > 90 || stopValue < 10 || stopValue > 100) {
    sendEvent("Threshold rejected: START must be 5-90 and STOP must be 10-100");
    return;
  }
  if (stopValue <= startValue + 4) {
    sendEvent("Threshold rejected: STOP must be at least 5 percentage points above START");
    return;
  }

  startThreshold = startValue;
  stopThreshold = stopValue;
  saveThresholds();
  sendEvent(String("Thresholds saved: START <= ") + startThreshold + "%, STOP >= " + stopThreshold + "%");
  serviceAutomaticWatering();
  sendTelemetry();
}

void processCommand(String rawCommand) {
  rawCommand.trim();
  if (rawCommand.length() == 0) return;

  String cmd = rawCommand;
  cmd.toUpperCase();

  if (cmd == "HELP") {
    sendLine("COMMANDS: STATUS | PING | HELP");
    sendLine("AUTO ON / MODE:AUTO = autonomous soil-percentage control");
    sendLine("AUTO OFF / MODE:MANUAL = select manual mode");
    sendLine("PUMP ON / PUMP OFF = 10-second manual override; AUTO resumes automatically");
    sendLine("motorToggle:1 / motorToggle:0 = manual ON / OFF");
    sendLine("soilMoistureThreshold:30<start>,80<stop>");
    sendLine("CAL DRY | CAL WET | CAL RESET");
    sendLine("BOOT short press = 10-second manual override; BOOT long press = immediate AUTO");
    return;
  }

  if (cmd == "STATUS") { sendStatus(); return; }
  if (cmd == "PING") { sendLine("PONG FARM_VOICE"); sendTelemetry(); return; }

  if (cmd == "MODE:AUTO" || cmd == "AUTO ON") {
    enterAutomaticMode("serial/website");
    return;
  }

  if (cmd == "MODE:MANUAL" || cmd == "AUTO OFF") {
    enterManualMode(true, "serial/website");
    return;
  }

  if (cmd == "MOTORTOGGLE:1" || cmd == "PUMP ON") {
    setManualPump(true);
    return;
  }

  if (cmd == "MOTORTOGGLE:0" || cmd == "PUMP OFF") {
    setManualPump(false);
    return;
  }

  // Accept old PUMP ON 1..15 shortcut strings from older dashboards, but
  // all manual pump requests use a fixed 10-second override.
  if (cmd.startsWith("PUMP ON ")) {
    const long legacySeconds = cmd.substring(8).toInt();
    if (legacySeconds < 1 || legacySeconds > 15) {
      sendEvent("Use PUMP ON or PUMP OFF; manual override is fixed at 10 seconds");
      return;
    }
    setManualPump(true);
    sendEvent("Manual override started for 10 seconds; AUTO resumes automatically");
    return;
  }

  if (cmd.startsWith("MOTORTOGGLE:")) {
    String tail = cmd.substring(String("MOTORTOGGLE:").length());
    const int firstComma = tail.indexOf(',');
    String motorValueText = (firstComma >= 0) ? tail.substring(0, firstComma) : tail;
    const int value = motorValueText.toInt();
    if (value != 0 && value != 1) {
      sendEvent("motorToggle expects 0 or 1");
      return;
    }
    if (firstComma >= 0) {
      String remainder = tail.substring(firstComma + 1);
      remainder.trim();
      if (!remainder.startsWith("SOILMOISTURETHRESHOLD:")) {
        sendEvent("Combined format: motorToggle:1,soilMoistureThreshold:30<start>,80<stop>");
        return;
      }
      String values = remainder.substring(String("SOILMOISTURETHRESHOLD:").length());
      const int comma = values.indexOf(',');
      if (comma < 0) { sendEvent("Use soilMoistureThreshold:30<start>,80<stop>"); return; }
      const int newStart = values.substring(0, comma).toInt();
      const int newStop = values.substring(comma + 1).toInt();
      if (newStart < 5 || newStart > 90 || newStop < 10 || newStop > 100 || newStop <= newStart + 4) {
        sendEvent("Thresholds rejected: START 5-90 and STOP 10-100, with at least a 5 point gap");
        return;
      }
      applyThresholds(newStart, newStop);
    }
    setManualPump(value == 1);
    return;
  }

  if (cmd.startsWith("SOILMOISTURETHRESHOLD:")) {
    String values = cmd.substring(String("SOILMOISTURETHRESHOLD:").length());
    const int comma = values.indexOf(',');
    if (comma < 0) { sendEvent("Use soilMoistureThreshold:30<start>,80<stop>"); return; }
    const int startValue = values.substring(0, comma).toInt();
    const int stopValue = values.substring(comma + 1).toInt();
    applyThresholds(startValue, stopValue);
    return;
  }

  if (cmd.startsWith("SET THRESHOLD ")) {
    const int value = cmd.substring(String("SET THRESHOLD ").length()).toInt();
    applyThresholds(value, stopThreshold);
    return;
  }

  if (cmd == "CAL DRY") {
    if (pumpOn) { sendEvent("Calibration blocked: turn pump OFF first"); return; }
    captureDryCalibration();
    return;
  }
  if (cmd == "CAL WET") {
    if (pumpOn) { sendEvent("Calibration blocked: turn pump OFF first"); return; }
    captureWetCalibration();
    return;
  }
  if (cmd == "CAL RESET" || cmd == "RESET") {
    if (pumpOn) stopPump("calibration reset");
    resetCalibration();
    return;
  }

  sendEvent("Unknown command. Send HELP for valid commands.");
}

// =============================================================
// 17. NON-BLOCKING SERIAL INPUT
// =============================================================
void pollSerialInput(Stream &port, String &buffer) {
  while (port.available() > 0) {
    const char c = static_cast<char>(port.read());
    if (&port == static_cast<Stream *>(&Serial)) {
      usbSeenThisBoot = true;
      lastUSBActivityAt = millis();
    }

    if (c == '\r' || c == '\n') {
      if (buffer.length() > 0) {
        processCommand(buffer);
        buffer = "";
      }
    } else if (c >= 32 && c <= 126) {
      if (buffer.length() < 100) {
        buffer += c;
      } else {
        buffer = "";
        sendEvent("Command too long; buffer cleared");
      }
    }
  }
}

// =============================================================
// 18. WEBSITE / SERIAL COMMAND INPUT
// =============================================================
// =============================================================
// 19. SETUP
// =============================================================
void setup() {
  // Establish pump OFF before serial, sensors, LCD, or Bluetooth startup.
  digitalWrite(PUMP_PIN, PUMP_INACTIVE_LEVEL);
  pinMode(PUMP_PIN, OUTPUT);
  digitalWrite(PUMP_PIN, PUMP_INACTIVE_LEVEL);
  pumpOn = false;

  // GPIO0 is the onboard BOOT key. It is armed only after being released
  // following reset, preventing a held flash-mode button from becoming a command.
  pinMode(BOOT_BUTTON_PIN, INPUT_PULLUP);
  bootButtonLastReading = digitalRead(BOOT_BUTTON_PIN);
  bootButtonStableState = bootButtonLastReading;
  bootButtonArmed = (bootButtonLastReading == HIGH);
  bootButtonReleasedAt = bootButtonArmed ? millis() : 0;

  // GPIO2 is the onboard status LED on many DevKit V1 boards. Configure it
  // after reset/boot; do not attach an external load to this strapping pin.
  pinMode(STATUS_LED_PIN, OUTPUT);
  digitalWrite(STATUS_LED_PIN, LED_INACTIVE_LEVEL);

  Serial.begin(115200);
  delay(300); // Allow USB serial to enumerate; not used in the control loop.
  Serial.println();
  Serial.println("========================================");
  Serial.println(" FARM VOICE ESP32 CONTROLLER");
  Serial.println("========================================");

  loadSettings();
  // AUTO is restored locally from NVS and defaults ON on first boot.
  // The controller is autonomous: no website, cloud service, password lock,
  // emergency-stop latch or PC connection is part of the irrigation loop.
  controlMode = (soilCalibrated && autoEnabledPreference) ? CONTROL_AUTO : CONTROL_MANUAL;

  // ADC1 on GPIO34 works alongside Bluetooth Classic.
  analogReadResolution(12);
  analogSetPinAttenuation(SOIL_PIN, ADC_11db);

  // I2C LCD.
  Wire.begin(LCD_SDA_PIN, LCD_SCL_PIN);
  Wire.setClock(100000);
  lcdReady = detectLCD();

  if (lcdReady) {
    lcd.init();
    lcd.backlight();
    initializeLCDInterface();
    lcd.setCursor(0, 0);
    lcd.print("FARM VOICE");
    lcd.setCursor(0, 1);
    lcd.print("Booting...");
  } else {
    Serial.println("WARNING: LCD not found at address 0x27. Check SDA/SCL and contrast.");
  }

  // Start DHT22. Readings are taken later at SENSOR_INTERVAL_MS.
  // Bluetooth Classic SPP for Windows COM bridge / Android Classic terminal.
  btReady = SerialBT.begin(BT_DEVICE_NAME);
  if (btReady) {
    Serial.println("Bluetooth Classic SPP: READY");
    Serial.print("Bluetooth name: ");
    Serial.println(BT_DEVICE_NAME);
  } else {
    Serial.println("ERROR: Bluetooth Classic could not start");
  }

  Serial.println("Pump GPIO25: OFF at startup");
  Serial.println("Soil GPIO34 | DHT22 GPIO18 | LCD SDA21/SCL22");
  Serial.println((soilCalibrated && autoEnabledPreference)
                   ? "AUTO: ARMED locally; no website/server connection required"
                   : "MANUAL mode selected; send AUTO ON or long-press BOOT for AUTO");
  Serial.println("Manual PUMP ON/OFF is a 10-second override; AUTO then resumes automatically");
  Serial.println("AUTO OFF explicitly disables automatic irrigation; AUTO ON re-enables it");
  Serial.println("BOOT short press = 10-second manual override; BOOT long press = immediate AUTO");
  Serial.println("LCD: 3s boot + 10s link check, then ONE permanent HOME screen (no page switching)");
  Serial.println("LED: fast blink=Bluetooth connected; medium blink=recent USB serial RX");
  Serial.println("USB indicator requires RX traffic: send PING (USB-UART does not expose reliable DTR status)");
  Serial.println("Soil display: percentage from first valid read using default 3300/1080 references");
  Serial.println("For better accuracy: AUTO OFF, CAL DRY in dry soil, then CAL WET in wet soil");
  Serial.println("Default thresholds: pump ON <= 30%, pump OFF >= 80%; soil percentage only");
  Serial.println("DHT temperature/humidity do not affect automatic watering");
  Serial.println("No software password lock, emergency-stop latch or run-time cooldown");
  Serial.println("Manual pump override: exactly 10 seconds, then AUTO resumes locally");
  Serial.println("AUTO has no server dependency and runs until soil reaches the wet threshold or AUTO OFF is sent");
  Serial.println("Send HELP for commands.");

  // Start the non-blocking LCD sequence after hardware initialization.
  startupStage = STARTUP_BOOT_SPLASH;
  startupStageStartedAt = millis();
  lastStartupFrameAt = 0;
  lastLEDUpdateAt = 0;
  usbSeenThisBoot = false;
  lastUSBActivityAt = 0;

  // Make first sensor sample occur immediately in loop().
  lastSensorAt = millis() - SENSOR_INTERVAL_MS;
  lastLCDAt = 0;
}

// =============================================================
// 20. MAIN LOOP - NO LONG BLOCKING DELAYS
// =============================================================
void loop() {
  // 1) Read commands from USB Serial Monitor and Bluetooth SPP.
  pollSerialInput(Serial, usbCommandBuffer);
  if (btReady) pollSerialInput(SerialBT, bluetoothCommandBuffer);

  // Local BOOT button works even when the website/PC is disconnected.
  serviceBootButton();

  // The manual override timer is local to this ESP32 loop; it never depends
  // on website messages, bridge keepalives, USB or Bluetooth connectivity.
  serviceManualOverride();

  const uint32_t now = millis();

  // 3) Sensor update cadence. DHT22 should not be polled too frequently.
  if (static_cast<uint32_t>(now - lastSensorAt) >= SENSOR_INTERVAL_MS) {
    readSoilSensor();
    readDHTSensor();
    lastSensorAt = millis();

    // 4) Apply automatic threshold control using the new sensor sample.
    serviceAutomaticWatering();

    // 5) Send structured live data to the Farm Voice serial bridge.
    sendTelemetry();
  }

  // 7) Give startup splash / link diagnostic priority over normal LCD pages.
  serviceStartupDisplay();

  // 8) Refresh the same HOME screen; the display never changes to another page.
  if (startupStage == STARTUP_RUNNING &&
      static_cast<uint32_t>(millis() - lastLCDAt) >= LCD_REFRESH_MS) {
    lastLCDAt = millis();
    updateLCD();
  }

  // Re-evaluate AUTO every loop. The website connection is not part of this loop.
  serviceAutomaticWatering();

  // 10) Update onboard LED heartbeat without blocking the control loop.
  serviceStatusLED();

  // Tiny scheduler yield; not a long sensor/control delay.
  delay(2);
}
