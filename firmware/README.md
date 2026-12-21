# Firmware (Wokwi ESP32)

Simulated wearable that replays a 10-second MIT-BIH record 233 ECG sample (`360 Hz`) from flash (`PROGMEM`) and publishes `90`-sample JSON batches every `250 ms` over MQTT to a public broker (`broker.hivemq.com:1883`).

## Project Files

- `platformio.ini` — PlatformIO `esp32dev` (Arduino) config with `PubSubClient` (`MQTT_MAX_PACKET_SIZE=2048`) and `ArduinoJson` v7.
- `src/main.cpp` — Non-blocking Wi-Fi (`Wokwi-GUEST`), NTP time sync, MQTT reconnect, and `250 ms` ECG batch publisher.
- `include/ecg_sample.h` — 3,600 samples (`10 s` @ `360 Hz`) extracted from `ml/samples/sample_ventricular_233.csv`.
- `diagram.json` & `wokwi.toml` — Wokwi ESP32 DevKit v1 schematic + status LED on GPIO 2.

## Payload Format

Topic: `qalb/patient/P-0042/ecg`

```json
{
  "patient_id": "P-0042",
  "device_id": "ESP32-01",
  "ts": 1730000000123,
  "fs": 360,
  "seq": 0,
  "samples": [-0.165, -0.175, ...]
}
```

## Build & Run

1. **Build with PlatformIO** (from `firmware/`):
   ```bash
   pio run
   ```
2. **Run in Wokwi (VS Code)**:
   - Install the **Wokwi Simulator** extension.
   - Open `firmware/diagram.json` and click **Start Simulation** (uses `.pio/build/esp32dev/firmware.bin` via `wokwi.toml`).
3. **Run in Wokwi Web** (https://wokwi.com):
   - Create an ESP32 project, paste `src/main.cpp` and `include/ecg_sample.h`, add `PubSubClient` and `ArduinoJson` to `libraries.txt`, and use `diagram.json`.
4. **Verify MQTT messages**:
   ```bash
   mosquitto_sub -h broker.hivemq.com -p 1883 -t "qalb/patient/P-0042/ecg" -v
   ```

## Broker credentials

`src/main.cpp` has `MQTT_USERNAME` and `MQTT_PASSWORD` next to `MQTT_BROKER`.
Both are empty by default and the device connects anonymously, which is what
the public broker expects. To publish to a broker with authentication, such as
the local Mosquitto in `platform/`, set them to the `qalb_device` user and the
password you gave it, and point `MQTT_BROKER` at an address the simulator can
reach (see "MQTT security" in the top-level README for the Wokwi options).
