"""MQTT entrypoint for the QALB Python edge processor."""
from __future__ import annotations

import logging
import os
import signal
import sys
import time
from collections.abc import Mapping

import paho.mqtt.client as mqtt
from dotenv import load_dotenv

load_dotenv()

from ml_client import create_ml_infer_fn
from processor import EdgeProcessor, MessageValidationError

DEFAULT_BROKER = "broker.hivemq.com"
DEFAULT_PORT = 1883
DEFAULT_TOPIC = "qalb/patient/+/ecg"
DEFAULT_ML_API_URL = "http://localhost:8000"

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("qalb.edge.mqtt")


def create_mqtt_client(
    broker: str = DEFAULT_BROKER,
    port: int = DEFAULT_PORT,
    subscribe_topic: str = DEFAULT_TOPIC,
    ml_api_url: str | None = None,
    username: str | None = None,
    password: str | None = None,
) -> tuple[mqtt.Client, EdgeProcessor]:
    """Create and wire a paho-mqtt v2 client with an EdgeProcessor.

    Credentials are set only when ``username`` is given; otherwise the client
    connects anonymously.
    """
    client = mqtt.Client(
        callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
        client_id=f"qalb-edge-{os.getpid()}",
    )
    client.reconnect_delay_set(min_delay=1, max_delay=30)
    if username:
        client.username_pw_set(username, password or None)

    def publish_clean(topic: str, payload: str) -> None:
        info = client.publish(topic, payload, qos=0)
        if info.rc != mqtt.MQTT_ERR_SUCCESS:
            logger.warning("[MQTT] Publish failed (rc=%s) on %s", info.rc, topic)

    ml_infer_fn = create_ml_infer_fn(ml_api_url) if ml_api_url else None
    processor = EdgeProcessor(publish_fn=publish_clean, ml_infer_fn=ml_infer_fn)

    def on_connect(c: mqtt.Client, _userdata, _flags, reason_code, _properties) -> None:
        if reason_code == 0:
            logger.info("[MQTT] Connected to %s:%d; subscribing to %s", broker, port, subscribe_topic)
            c.subscribe(subscribe_topic, qos=0)
        else:
            logger.error("[MQTT] Connection refused: %s", reason_code)

    def on_disconnect(_c: mqtt.Client, _userdata, _flags, reason_code, _properties) -> None:
        if reason_code != 0:
            logger.warning("[MQTT] Unexpected disconnect (rc=%s); paho will reconnect", reason_code)
        else:
            logger.info("[MQTT] Disconnected cleanly")

    def on_message(_c: mqtt.Client, _userdata, msg: mqtt.MQTTMessage) -> None:
        try:
            result = processor.process_message(msg.payload)
            if result is not None:
                logger.info(
                    "[EDGE] patient=%s seq=%d in_topic=%s -> published %d samples @ %d Hz",
                    result["patient_id"],
                    result["seq"],
                    msg.topic,
                    len(result["samples"]),
                    result["fs"],
                )
        except MessageValidationError as exc:
            logger.warning("[EDGE] Dropping invalid message on %s: %s", msg.topic, exc)
        except Exception:
            logger.exception("[EDGE] Unexpected error processing message on %s", msg.topic)

    client.on_connect = on_connect
    client.on_disconnect = on_disconnect
    client.on_message = on_message
    return client, processor


def read_mqtt_credentials(env: Mapping[str, str] = os.environ) -> tuple[str | None, str | None]:
    """Optional MQTT_USERNAME / MQTT_PASSWORD; unset or blank means anonymous."""
    username = (env.get("MQTT_USERNAME") or "").strip() or None
    password = env.get("MQTT_PASSWORD") or None
    if username is None:
        return None, None
    return username, password


def main() -> None:
    broker = os.getenv("MQTT_BROKER", DEFAULT_BROKER)
    port = int(os.getenv("MQTT_PORT", str(DEFAULT_PORT)))
    topic = os.getenv("MQTT_TOPIC", DEFAULT_TOPIC)
    ml_enabled = os.getenv("ML_ENABLED", "true").strip().lower() not in {"0", "false", "no"}
    ml_api_url = os.getenv("ML_API_URL", DEFAULT_ML_API_URL).strip() if ml_enabled else None
    username, password = read_mqtt_credentials()

    if ml_api_url:
        logger.info("[EDGE] Live ML forwarding enabled -> %s/analyze-samples", ml_api_url.rstrip("/"))
    else:
        logger.info("[EDGE] Live ML forwarding disabled")

    client, _ = create_mqtt_client(
        broker=broker,
        port=port,
        subscribe_topic=topic,
        ml_api_url=ml_api_url or None,
        username=username,
        password=password,
    )

    def _shutdown(signum, _frame) -> None:
        logger.info("[EDGE] Received signal %s, shutting down...", signum)
        client.disconnect()
        sys.exit(0)

    signal.signal(signal.SIGINT, _shutdown)
    signal.signal(signal.SIGTERM, _shutdown)

    while True:
        try:
            logger.info(
                "[MQTT] Connecting to %s:%d %s...",
                broker,
                port,
                f"as {username} " if username else "anonymously ",
            )
            client.connect(broker, port, keepalive=60)
            client.loop_forever()
            break
        except KeyboardInterrupt:
            _shutdown(signal.SIGINT, None)
        except Exception as exc:
            logger.error("[MQTT] Connection error (%s); retrying in 5s...", exc)
            time.sleep(5)


if __name__ == "__main__":
    main()
