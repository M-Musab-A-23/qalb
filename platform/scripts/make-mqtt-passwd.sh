#!/usr/bin/env sh
# Create platform/mosquitto/passwd with the three broker users
# (qalb_device, qalb_edge, qalb_backend). The file is git-ignored.
#
# mosquitto_passwd runs inside the eclipse-mosquitto image, so nothing needs
# to be installed locally except Docker. Passwords are read from these
# environment variables, or asked for when a variable is not set:
#   QALB_MQTT_DEVICE_PASSWORD, QALB_MQTT_EDGE_PASSWORD, QALB_MQTT_BACKEND_PASSWORD
#
# Usage: ./scripts/make-mqtt-passwd.sh   (from platform/, or any directory)
# Re-running replaces the file. Restart the broker afterwards:
#   docker compose restart mosquitto
set -eu

IMAGE="${MOSQUITTO_IMAGE:-eclipse-mosquitto:2}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
MOSQUITTO_DIR="$(cd "$SCRIPT_DIR/../mosquitto" && pwd)"
# Git Bash on Windows: give Docker a Windows path (D:/...) for the volume.
HOST_DIR="$( (cd "$MOSQUITTO_DIR" && pwd -W) 2>/dev/null || printf '%s' "$MOSQUITTO_DIR")"

ask() {
  # $1 = user name, $2 = name of the variable that may already hold the password
  eval "value=\${$2:-}"
  if [ -z "$value" ]; then
    printf 'Password for %s: ' "$1" >&2
    stty -echo 2>/dev/null || true
    read -r value
    stty echo 2>/dev/null || true
    printf '\n' >&2
  fi
  if [ -z "$value" ]; then
    echo "A password for $1 is required." >&2
    exit 1
  fi
  printf '%s' "$value"
}

DEVICE_PW="$(ask qalb_device QALB_MQTT_DEVICE_PASSWORD)"
EDGE_PW="$(ask qalb_edge QALB_MQTT_EDGE_PASSWORD)"
BACKEND_PW="$(ask qalb_backend QALB_MQTT_BACKEND_PASSWORD)"

if [ -d "$MOSQUITTO_DIR/passwd" ]; then
  echo "$MOSQUITTO_DIR/passwd is a directory (Docker creates one when the broker starts" >&2
  echo "before the password file exists). Remove it and run this script again." >&2
  exit 1
fi

# Passwords go to the container as environment variables, not command-line
# arguments, so they do not show up in the host's process list.
export DEVICE_PW EDGE_PW BACKEND_PW
MSYS_NO_PATHCONV=1 docker run --rm \
  -e DEVICE_PW \
  -e EDGE_PW \
  -e BACKEND_PW \
  -v "$HOST_DIR:/work" \
  "$IMAGE" sh -c '
    set -e
    rm -f /work/passwd
    touch /work/passwd
    chmod 0700 /work/passwd
    mosquitto_passwd -b /work/passwd qalb_device "$DEVICE_PW"
    mosquitto_passwd -b /work/passwd qalb_edge "$EDGE_PW"
    mosquitto_passwd -b /work/passwd qalb_backend "$BACKEND_PW"
    chown 1883:1883 /work/passwd 2>/dev/null || true
  '

echo "Wrote $MOSQUITTO_DIR/passwd (users: qalb_device, qalb_edge, qalb_backend)."
echo "Restart the broker to load it: docker compose restart mosquitto"
