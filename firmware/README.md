# Firmware (Wokwi ESP32)

Simulated wearable that replays a 10-second real ECG recording (`360 Hz`, `mV`) from flash (`PROGMEM`) and publishes `90`-sample JSON batches every `250 ms` over MQTT to a public broker (`broker.hivemq.com:1883`).

## Project Files

- `platformio.ini` — PlatformIO `esp32dev` (Arduino) config with `PubSubClient` (`MQTT_MAX_PACKET_SIZE=2048`) and `ArduinoJson` v7.
- `src/main.cpp` — Non-blocking Wi-Fi (`Wokwi-GUEST`), NTP time sync, MQTT reconnect, and `250 ms` ECG batch publisher.
- `include/ecg_sample.h` — Generated `PROGMEM` waveform array (currently `10 s` / `3,600` samples from `data/raw/mitdb/233`, lead `MLII`, `1325s–1335s`, `360 Hz`, `mV`, matching the ventricular window in `ml/samples/sample_ventricular_233.csv`).
- `diagram.json` & `wokwi.toml` — Wokwi ESP32 DevKit v1 schematic + status LED on GPIO 2.

## Generate `include/ecg_sample.h`

Use `ml/generate_ecg_header.py` from the repository root to extract a segment from `data/raw/mitdb` (`360 Hz`) or `data/raw/chfdb` (`250 Hz -> 360 Hz`) and write `firmware/include/ecg_sample.h`:

```bash
# List available recordings in mitdb and chfdb
ml/.venv/bin/python ml/generate_ecg_header.py --list

# Regenerate the default demo window from MIT-BIH 233 (360 Hz, lead MLII, matches ml/samples/sample_ventricular_233.csv)
ml/.venv/bin/python ml/generate_ecg_header.py --dataset mitdb --record 233 --start 1325 --duration 10

# Generate from CHFDB (250 Hz resampled to 360 Hz, mV)
ml/.venv/bin/python ml/generate_ecg_header.py --dataset chfdb --record chf01 --start 60 --duration 10
```

Optional flags: `--lead <name>` (override default channel), `--clean` (apply baseline removal + `0.5–40 Hz` band-pass before export; leave off for raw replay since `edge/processor.py` cleans downstream), and `--output <path>`.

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
   cd firmware && ../edge/.venv/bin/pio run
   ```
   (If `pio` is on your `PATH`, `pio run` works identically.)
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
