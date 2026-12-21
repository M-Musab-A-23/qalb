# Edge / fog layer

Python edge processor that subscribes to raw ECG batches from `qalb/patient/+/ecg` on the HiveMQ public broker (`broker.hivemq.com:1883`), validates and buffers 360 Hz samples, reuses `qalb_ml.preprocess` (`clean_signal`, `resample`) for baseline removal + 0.5–40 Hz band-pass filtering, downsamples to 120 Hz for dashboard visualization, and publishes to `qalb/patient/<patient_id>/ecg/clean`.

Each stream is buffered separately per `(device_id, patient_id)`: two devices
that claim the same patient never share a buffer, sequence tracking, boot ID or
ML window.

## Setup

```bash
cd edge
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## Run

```bash
python main.py
```

Optional environment variables:
- `MQTT_BROKER` (default: `broker.hivemq.com`)
- `MQTT_PORT` (default: `1883`)
- `MQTT_TOPIC` (default: `qalb/patient/+/ecg`)
- `MQTT_USERNAME`, `MQTT_PASSWORD` (default: unset, connect anonymously). Set
  them for a broker with authentication, such as the local Mosquitto in
  `platform/` (user `qalb_edge`).
- `LOG_LEVEL` (default: `INFO`)

## Test

```bash
pytest
```
