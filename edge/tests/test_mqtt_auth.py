"""MQTT client credentials for the edge processor."""
from __future__ import annotations

from main import create_mqtt_client, read_mqtt_credentials


class TestMqttCredentials:
    def test_unset_means_anonymous(self) -> None:
        assert read_mqtt_credentials({}) == (None, None)
        assert read_mqtt_credentials({"MQTT_USERNAME": "  ", "MQTT_PASSWORD": "x"}) == (None, None)

    def test_reads_username_and_password(self) -> None:
        env = {"MQTT_USERNAME": " qalb_edge ", "MQTT_PASSWORD": "s3cret"}
        assert read_mqtt_credentials(env) == ("qalb_edge", "s3cret")
        assert read_mqtt_credentials({"MQTT_USERNAME": "qalb_edge"}) == ("qalb_edge", None)

    def test_client_without_credentials_is_anonymous(self) -> None:
        client, _ = create_mqtt_client(broker="localhost")
        assert client.username is None
        assert client.password is None

    def test_client_with_credentials(self) -> None:
        client, _ = create_mqtt_client(broker="localhost", username="qalb_edge", password="s3cret")
        assert client.username == "qalb_edge"
        assert client.password == "s3cret"
