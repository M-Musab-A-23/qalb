import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { loadConfig } from "../src/config.js";
import { buildConnectOptions, startMqttSubscriber } from "../src/mqtt/subscriber.js";

function startWithCapturedOptions(extra = {}) {
  const calls = [];
  const fake = new EventEmitter();
  fake.subscribe = (_t, _o, cb) => cb?.(null);
  fake.end = (_f, _o, cb) => cb?.();
  const sub = startMqttSubscriber({
    brokerUrl: "mqtt://localhost:1883",
    topic: "qalb/patient/+/ecg/clean",
    pool: null,
    logger: { log() {}, warn() {}, error() {} },
    connectFn: (url, options) => {
      calls.push({ url, options });
      return fake;
    },
    ...extra,
  });
  return { sub, calls };
}

test("loadConfig leaves MQTT credentials unset by default", () => {
  const config = loadConfig({});
  assert.equal(config.mqttUsername, null);
  assert.equal(config.mqttPassword, null);
});

test("loadConfig reads MQTT_USERNAME and MQTT_PASSWORD; blank means unset", () => {
  const config = loadConfig({ MQTT_USERNAME: " qalb_backend ", MQTT_PASSWORD: "s3cret" });
  assert.equal(config.mqttUsername, "qalb_backend");
  assert.equal(config.mqttPassword, "s3cret");

  const blank = loadConfig({ MQTT_USERNAME: "  ", MQTT_PASSWORD: "" });
  assert.equal(blank.mqttUsername, null);
  assert.equal(blank.mqttPassword, null);
});

test("subscriber connects anonymously when no credentials are configured", async () => {
  const { sub, calls } = startWithCapturedOptions();
  await sub.close();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "mqtt://localhost:1883");
  assert.equal("username" in calls[0].options, false);
  assert.equal("password" in calls[0].options, false);
  assert.equal(calls[0].options.reconnectPeriod, 3000);
  assert.equal(calls[0].options.connectTimeout, 10_000);
});

test("subscriber passes username and password when configured", async () => {
  const { sub, calls } = startWithCapturedOptions({ username: "qalb_backend", password: "s3cret" });
  await sub.close();
  assert.equal(calls[0].options.username, "qalb_backend");
  assert.equal(calls[0].options.password, "s3cret");
});

test("buildConnectOptions ignores a password without a username", () => {
  const options = buildConnectOptions({ clientId: "c", password: "orphan" });
  assert.deepEqual(options, { clientId: "c", reconnectPeriod: 3000, connectTimeout: 10_000 });
});
