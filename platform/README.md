# Platform

`docker-compose.yml` runs the local services:

| Service | Image | Port | Notes |
|---|---|---|---|
| `mosquitto` | `eclipse-mosquitto:2` | `1883` (MQTT), `9001` (WebSockets) | Authentication required, per-user topic ACL |
| `postgres` | `postgres:16` | `5432` | User `qalb`, password `qalb`, database `qalb` (matches `backend/.env.example`), data in the `qalb-postgres-data` volume |

## MQTT users

The broker refuses anonymous clients (`mosquitto/mosquitto.conf`). Create the
password file before the first `docker compose up`:

```bash
./scripts/make-mqtt-passwd.sh        # Linux, macOS, WSL, Git Bash
```

```powershell
.\scripts\make-mqtt-passwd.ps1       # Windows PowerShell
```

The script asks for a password for each user (or reads
`QALB_MQTT_DEVICE_PASSWORD`, `QALB_MQTT_EDGE_PASSWORD` and
`QALB_MQTT_BACKEND_PASSWORD`) and runs `mosquitto_passwd` inside the
`eclipse-mosquitto` image to write `mosquitto/passwd`. That file is
git-ignored; never commit it. Re-run the script to change passwords, then
`docker compose restart mosquitto`.

| User | May publish | May subscribe |
|---|---|---|
| `qalb_device` | `qalb/patient/+/ecg` | nothing |
| `qalb_edge` | `qalb/patient/+/ecg/clean`, `qalb/patient/+/ml/results` | `qalb/patient/+/ecg` |
| `qalb_backend` | nothing | `qalb/patient/+/ecg/clean`, `qalb/patient/+/ml/results` |

The rules are in `mosquitto/acl`. If `docker compose up` reports that
`mosquitto/passwd` does not exist, run the script first.

## Start and stop

```bash
docker compose up -d       # start Mosquitto and PostgreSQL
docker compose ps          # check both are running (postgres reports healthy)
docker compose down        # stop (the database volume is kept)
```

Quick check with the Mosquitto clients inside the container:

```bash
# Refused: no credentials
docker exec qalb-mosquitto mosquitto_pub -t qalb/patient/P-0042/ecg -m test
# Allowed: the device user publishing raw ECG
docker exec qalb-mosquitto mosquitto_pub -u qalb_device -P '<password>' -t qalb/patient/P-0042/ecg -m test
```
