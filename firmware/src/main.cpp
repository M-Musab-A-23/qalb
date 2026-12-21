#include <Arduino.h>
#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <sys/time.h>

#include "ecg_sample.h"

// Wi-Fi credentials for Wokwi Community virtual Wi-Fi
static const char* WIFI_SSID = "Wokwi-GUEST";
static const char* WIFI_PASSWORD = "";

// Public MQTT broker (no Wokwi Private IoT Gateway required)
static const char* MQTT_BROKER = "broker.hivemq.com";
static const uint16_t MQTT_PORT = 1883;
static const char* MQTT_TOPIC = "qalb/patient/P-0042/ecg";
// Optional broker credentials. Leave both empty to connect anonymously (as the
// public broker expects). Set them for a broker with authentication, such as
// the local Mosquitto in platform/ (user qalb_device).
static const char* MQTT_USERNAME = "";
static const char* MQTT_PASSWORD = "";

// Device & signal configuration
static const char* PATIENT_ID = "P-0042";
static const char* DEVICE_ID = "ESP32-01";
static const int SAMPLE_RATE_HZ = 360;
static const size_t BATCH_SIZE = 90;
static const unsigned long PUBLISH_INTERVAL_MS = 250;  // 90 samples / 250 ms = 360 Hz
static const unsigned long MQTT_RECONNECT_INTERVAL_MS = 3000;
static const unsigned long WIFI_CHECK_INTERVAL_MS = 5000;
static const int LED_PIN = 2;

WiFiClient wifiClient;
PubSubClient mqtt(wifiClient);

static unsigned long lastPublishMs = 0;
static unsigned long lastMqttAttemptMs = 0;
static unsigned long lastWifiCheckMs = 0;
static size_t sampleIndex = 0;
static uint32_t seq = 0;
static uint32_t bootId = 0;
static bool ledState = false;

/**
 * Returns current Unix epoch time in milliseconds if NTP is synced,
 * otherwise falls back to uptime milliseconds.
 */
static uint64_t currentTimestampMs() {
    struct timeval tv;
    if (gettimeofday(&tv, nullptr) == 0 && tv.tv_sec > 1700000000) {
        return (uint64_t)tv.tv_sec * 1000ULL + (uint64_t)(tv.tv_usec / 1000ULL);
    }
    return (uint64_t)millis();
}

static void connectWiFi() {
    Serial.print("[WiFi] Connecting to ");
    Serial.println(WIFI_SSID);

    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

    unsigned long startMs = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - startMs < 15000) {
        delay(250);
        Serial.print(".");
    }
    Serial.println();

    if (WiFi.status() == WL_CONNECTED) {
        Serial.print("[WiFi] Connected, IP: ");
        Serial.println(WiFi.localIP());

        configTime(0, 0, "pool.ntp.org", "time.nist.gov");
        Serial.println("[NTP] Time sync requested");
    } else {
        Serial.println("[WiFi] Initial connection timed out; will retry in loop");
    }
}

static void attemptMqttReconnect() {
    String clientId = String("qalb-esp32-01-") + String((uint32_t)ESP.getEfuseMac(), HEX);
    Serial.print("[MQTT] Connecting to ");
    Serial.print(MQTT_BROKER);
    Serial.print(":");
    Serial.print(MQTT_PORT);
    Serial.print(" as ");
    Serial.println(clientId);

    bool connected;
    if (MQTT_USERNAME[0] != '\0') {
        const char* password = MQTT_PASSWORD[0] != '\0' ? MQTT_PASSWORD : nullptr;
        connected = mqtt.connect(clientId.c_str(), MQTT_USERNAME, password);
    } else {
        connected = mqtt.connect(clientId.c_str());
    }

    if (connected) {
        Serial.print("[MQTT] Connected. Publishing to ");
        Serial.println(MQTT_TOPIC);
        digitalWrite(LED_PIN, HIGH);
    } else {
        Serial.print("[MQTT] Connection failed, rc=");
        Serial.println(mqtt.state());
        digitalWrite(LED_PIN, LOW);
    }
}

static void publishEcgBatch() {
    JsonDocument doc;
    doc["patient_id"] = PATIENT_ID;
    doc["device_id"] = DEVICE_ID;
    doc["ts"] = currentTimestampMs();
    doc["fs"] = SAMPLE_RATE_HZ;
    doc["seq"] = seq;
    doc["boot_id"] = bootId;

    JsonArray samples = doc["samples"].to<JsonArray>();
    for (size_t i = 0; i < BATCH_SIZE; i++) {
        float mv = pgm_read_float(&ECG_SAMPLES[sampleIndex]);
        samples.add(roundf(mv * 10000.0f) / 10000.0f);
        sampleIndex = (sampleIndex + 1) % ECG_SAMPLE_COUNT;
    }

    char payload[1536];
    size_t len = serializeJson(doc, payload, sizeof(payload));
    if (len == 0 || len >= sizeof(payload)) {
        Serial.println("[MQTT] ERROR: JSON serialization overflow");
        return;
    }

    bool ok = mqtt.publish(MQTT_TOPIC, payload, false);
    Serial.printf(
        "[MQTT] seq=%lu samples=%u bytes=%u status=%s\n",
        (unsigned long)seq,
        (unsigned int)BATCH_SIZE,
        (unsigned int)len,
        ok ? "OK" : "FAIL"
    );

    seq++;
    ledState = !ledState;
    digitalWrite(LED_PIN, ledState ? HIGH : LOW);
}

void setup() {
    pinMode(LED_PIN, OUTPUT);
    digitalWrite(LED_PIN, LOW);
    bootId = esp_random();

    Serial.begin(115200);
    delay(200);
    Serial.println();
    Serial.println("=== QALB ESP32 ECG Replay Firmware ===");
    Serial.printf("Patient: %s | Device: %s | Rate: %d Hz | Batch: %u\n",
                  PATIENT_ID, DEVICE_ID, SAMPLE_RATE_HZ, (unsigned int)BATCH_SIZE);

    connectWiFi();

    mqtt.setServer(MQTT_BROKER, MQTT_PORT);
    mqtt.setBufferSize(2048);

    lastPublishMs = millis();
}

void loop() {
    unsigned long now = millis();

    // Non-blocking Wi-Fi check
    if (WiFi.status() != WL_CONNECTED) {
        if (now - lastWifiCheckMs >= WIFI_CHECK_INTERVAL_MS) {
            lastWifiCheckMs = now;
            Serial.println("[WiFi] Disconnected, reconnecting...");
            WiFi.reconnect();
        }
        return;
    }

    // Non-blocking MQTT reconnect
    if (!mqtt.connected()) {
        if (now - lastMqttAttemptMs >= MQTT_RECONNECT_INTERVAL_MS) {
            lastMqttAttemptMs = now;
            attemptMqttReconnect();
        }
        return;
    }

    mqtt.loop();

    // Non-blocking 250 ms ECG batch replay (90 samples @ 360 Hz)
    if (now - lastPublishMs >= PUBLISH_INTERVAL_MS) {
        if (now - lastPublishMs > 1000) {
            lastPublishMs = now;
        } else {
            lastPublishMs += PUBLISH_INTERVAL_MS;
        }
        publishEcgBatch();
    }
}
