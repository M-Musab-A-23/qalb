import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import test from "node:test";
import { io as createClient } from "socket.io-client";
import { createApp } from "../src/app.js";
import { signAccessToken } from "../src/auth/tokens.js";
import { startMqttSubscriber } from "../src/mqtt/subscriber.js";
import { createSocketGateway } from "../src/realtime/socket.js";

const SECRET = "test-secret-test-secret-test-secret!!";
const tokens = {
  clinician: signAccessToken({ id: "demo-clinician", role: "clinician" }, SECRET),
  p42: signAccessToken({ id: "demo-patient", role: "patient", patientId: "P-0042" }, SECRET),
  p31: signAccessToken({ id: "user-31", role: "patient", patientId: "P-0031" }, SECRET),
};

function waitForEvent(emitter, event, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      emitter.off(event, onEvent);
      reject(new Error(`Timed out waiting for '${event}'`));
    }, timeoutMs);

    function onEvent(payload) {
      clearTimeout(timer);
      resolve(payload);
    }

    emitter.once(event, onEvent);
  });
}

async function withRealtimeServer(fn, { pool = null } = {}) {
  const httpServer = http.createServer();
  const logger = { log() {}, warn() {}, error() {} };
  const realtime = createSocketGateway(httpServer, { logger, jwtSecret: SECRET });
  if (pool) {
    const app = createApp({ pool, realtime, jwtSecret: SECRET });
    httpServer.on("request", app);
  }

  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const { port } = httpServer.address();
  const url = `http://127.0.0.1:${port}`;

  try {
    await fn({ url, realtime, httpServer, logger });
  } finally {
    await realtime.close();
    if (httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
  }
}

test("Socket.IO handles subscribe/unsubscribe, invalid targets, and graceful close", async () => {
  await withRealtimeServer(async ({ url, realtime }) => {
    const client = createClient(url, {
      transports: ["websocket"],
      auth: { token: tokens.clinician },
    });
    try {
      await waitForEvent(client, "connect");

      const okAck = await new Promise((resolve) => {
        client.emit("subscribe", { patientId: "P-0042" }, resolve);
      });
      assert.deepEqual(okAck, { ok: true, room: "patient:P-0042" });

      const badAck = await new Promise((resolve) => {
        client.emit("subscribe", { room: "arbitrary:room" }, resolve);
      });
      assert.equal(badAck.ok, false);
      assert.match(badAck.error, /invalid subscription/i);

      const errPromise = waitForEvent(client, "error");
      client.emit("subscribe", "");
      const errPayload = await errPromise;
      assert.match(errPayload.message, /invalid subscription/i);

      const unsubAck = await new Promise((resolve) => {
        client.emit("unsubscribe", { patientId: "P-0042" }, resolve);
      });
      assert.deepEqual(unsubAck, { ok: true, room: "patient:P-0042" });

      const disconnectPromise = waitForEvent(client, "disconnect");
      await realtime.close();
      await disconnectPromise;
    } finally {
      client.close();
    }
  });
});

test("MQTT persisted batches broadcast samples, device, and status; duplicates do not broadcast", async () => {
  const seenKeys = new Set();
  const fakePool = {
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql.includes("INSERT INTO ecg_batches")) {
            const key = `${params[0]}:${params[1]}:${params[4]}`;
            if (seenKeys.has(key)) {
              return { rowCount: 0, rows: [] };
            }
            seenKeys.add(key);
            return { rowCount: 1, rows: [{ id: 501 }] };
          }
          if (sql.includes("INSERT INTO devices")) {
            return { rowCount: 1, rows: [{ patient_id: "P-0042", last_seen_at: new Date() }] };
          }
          return { rowCount: 1, rows: [] };
        },
        release() {},
      };
    },
  };

  class FakeMqttClient extends EventEmitter {
    subscribe(_topic, _opts, cb) {
      cb?.(null);
    }
    end(_force, _opts, cb) {
      cb?.();
    }
  }

  const fakeMqtt = new FakeMqttClient();

  await withRealtimeServer(async ({ url, realtime, logger }) => {
    const mqttSub = startMqttSubscriber({
      brokerUrl: "mqtt://fake:1883",
      topic: "qalb/patient/+/ecg/clean",
      pool: fakePool,
      logger,
      connectFn: () => fakeMqtt,
      onBatchPersisted: (batch) => realtime.emitEcgBatch(batch),
    });

    const p42Client = createClient(url, {
      transports: ["websocket"],
      auth: { token: tokens.p42 },
    });
    const p31Client = createClient(url, {
      transports: ["websocket"],
      auth: { token: tokens.p31 },
    });
    const clinicianClient = createClient(url, {
      transports: ["websocket"],
      auth: { token: tokens.clinician },
    });

    try {
      await Promise.all([
        waitForEvent(p42Client, "connect"),
        waitForEvent(p31Client, "connect"),
        waitForEvent(clinicianClient, "connect"),
      ]);

      let p31SamplesCount = 0;
      p31Client.on("samples", () => {
        p31SamplesCount += 1;
      });

      let p42SamplesCount = 0;
      p42Client.on("samples", () => {
        p42SamplesCount += 1;
      });

      const samplesPromise = waitForEvent(p42Client, "samples");
      const devicePromise = waitForEvent(clinicianClient, "device");
      const statusPromise = waitForEvent(clinicianClient, "status");

      const payload = Buffer.from(
        JSON.stringify({
          patient_id: "P-0042",
          device_id: "ESP32-01",
          ts: 1730000000250,
          fs: 120,
          seq: 1,
          samples: [0.1, 0.25, -0.15],
        }),
      );

      fakeMqtt.emit("message", "qalb/patient/P-0042/ecg/clean", payload);

      const [samplesEvt, deviceEvt, statusEvt] = await Promise.all([
        samplesPromise,
        devicePromise,
        statusPromise,
      ]);

      assert.deepEqual(samplesEvt, {
        type: "samples",
        patientId: "P-0042",
        deviceId: "ESP32-01",
        batchId: 501,
        seq: 1,
        ts: 1730000000250,
        t0: null,
        streamId: null,
        fs: 120,
        values: [0.1, 0.25, -0.15],
      });
      assert.equal(deviceEvt.id, "ESP32-01");
      assert.equal(deviceEvt.connected, true);
      assert.equal(statusEvt.type, "status");
      assert.equal(statusEvt.state, "streaming");
      assert.equal(p31SamplesCount, 0);

      // Re-deliver duplicate batch (same patient_id, device_id, seq) -> must NOT broadcast
      fakeMqtt.emit("message", "qalb/patient/P-0042/ecg/clean", payload);
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(p42SamplesCount, 1);
    } finally {
      p42Client.close();
      p31Client.close();
      clinicianClient.close();
      await mqttSub.close();
    }
  });
});

test("PATCH /api/alerts/:id/acknowledge broadcasts alert:acknowledged to patient and clinician rooms", async () => {
  const fakePool = {
    async query(sql, params = []) {
      if (sql.includes("UPDATE alerts")) {
        return {
          rowCount: 1,
          rows: [
            {
              id: params[0],
              patient_id: "P-0042",
              device_id: "ESP32-01",
              alert_type: "ventricular_run",
              severity: "critical",
              confidence: 0.94,
              title: "Arrhythmia detected",
              detail: "VT pattern",
              note: "94% confidence",
              source: "mqtt-edge",
              acknowledged: true,
              created_at: new Date("2026-11-27T14:32:08.000Z"),
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    },
  };

  await withRealtimeServer(
    async ({ url }) => {
      const client = createClient(url, {
        transports: ["websocket"],
        auth: { token: tokens.clinician },
      });

      try {
        await waitForEvent(client, "connect");
        const ackEventPromise = waitForEvent(client, "alert:acknowledged");

        const res = await fetch(`${url}/api/alerts/a-1007/acknowledge`, {
          method: "PATCH",
          headers: { authorization: `Bearer ${tokens.clinician}` },
        });
        assert.equal(res.status, 200);

        const ackEvent = await ackEventPromise;
        assert.equal(ackEvent.alert.id, "a-1007");
        assert.equal(ackEvent.alert.acknowledged, true);
        assert.equal(ackEvent.alert.source, "mqtt-edge");
      } finally {
        client.close();
      }
    },
    { pool: fakePool },
  );
});

test("MQTT ml/results persists alerts and broadcasts status, beats, and alert to patient and clinician rooms", async () => {
  const fakePool = {
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql.includes("INSERT INTO alerts")) {
            return {
              rowCount: 1,
              rows: [
                {
                  id: params[0],
                  patient_id: params[1],
                  device_id: params[2],
                  alert_type: params[3],
                  severity: params[4],
                  confidence: params[5],
                  title: params[6],
                  detail: params[7],
                  note: params[8],
                  source: "mqtt-edge",
                  acknowledged: false,
                  created_at: new Date("2026-12-09T12:00:00.000Z"),
                },
              ],
            };
          }
          if (sql.includes("SELECT patient_id FROM devices")) {
            return { rowCount: 1, rows: [{ patient_id: "P-0042" }] };
          }
          return { rowCount: 1, rows: [] };
        },
        release() {},
      };
    },
  };

  class FakeMqttClient extends EventEmitter {
    subscriptions = [];
    subscribe(topic, _opts, cb) {
      this.subscriptions.push(topic);
      cb?.(null);
    }
    end(_force, _opts, cb) {
      cb?.();
    }
  }

  const fakeMqtt = new FakeMqttClient();

  await withRealtimeServer(async ({ url, realtime, logger }) => {
    const mqttSub = startMqttSubscriber({
      brokerUrl: "mqtt://fake:1883",
      topic: "qalb/patient/+/ecg/clean",
      mlResultsTopic: "qalb/patient/+/ml/results",
      pool: fakePool,
      logger,
      connectFn: () => fakeMqtt,
      onBatchPersisted: (batch) => realtime.emitEcgBatch(batch),
      onMlResultsPersisted: (res) => realtime.emitMlResults(res),
    });

    const p42Client = createClient(url, {
      transports: ["websocket"],
      auth: { token: tokens.p42 },
    });
    const p31Client = createClient(url, {
      transports: ["websocket"],
      auth: { token: tokens.p31 },
    });
    const clinicianClient = createClient(url, {
      transports: ["websocket"],
      auth: { token: tokens.clinician },
    });

    try {
      await Promise.all([
        waitForEvent(p42Client, "connect"),
        waitForEvent(p31Client, "connect"),
        waitForEvent(clinicianClient, "connect"),
      ]);
      fakeMqtt.emit("connect");
      assert.deepEqual(fakeMqtt.subscriptions, [
        "qalb/patient/+/ecg/clean",
        "qalb/patient/+/ml/results",
      ]);

      let p31AlertCount = 0;
      p31Client.on("alert", () => {
        p31AlertCount += 1;
      });

      const statusPromise = waitForEvent(p42Client, "status");
      const beatsPromise = waitForEvent(p42Client, "beats");
      const patientAlertPromise = waitForEvent(p42Client, "alert");
      const clinicianAlertPromise = waitForEvent(clinicianClient, "alert");

      const payload = Buffer.from(
        JSON.stringify({
          patient_id: "P-0042",
          device_id: "ESP32-01",
          ts: 1730000004000,
          rhythm: { n_beats: 4, mean_hr_bpm: 78.2, rhythm: "irregular" },
          quality: { score: 0.89 },
          beats: [{ sample: 360, time_s: 1.0, class: "V", confidence: 0.94 }],
          alerts: [
            {
              type: "ventricular_run",
              severity: "high",
              confidence: 0.94,
              message: "3 consecutive ventricular beats",
            },
          ],
          warnings: [],
        }),
      );

      fakeMqtt.emit("message", "qalb/patient/P-0042/ml/results", payload);

      const [statusEvt, beatsEvt, patientAlert, clinicianAlert] = await Promise.all([
        statusPromise,
        beatsPromise,
        patientAlertPromise,
        clinicianAlertPromise,
      ]);

      assert.equal(statusEvt.heartRate, 78);
      assert.equal(statusEvt.rhythm, "irregular");
      assert.equal(statusEvt.quality, 0.89);
      assert.equal(statusEvt.nBeats, 4);

      assert.deepEqual(beatsEvt.beats, [
        { t: 1.0, recordT: 1.0, cls: "V", confidence: 0.94 },
      ]);

      assert.equal(patientAlert.severity, "critical");
      assert.equal(patientAlert.title, "Ventricular Run");
      assert.equal(patientAlert.message, "3 consecutive ventricular beats");
      assert.equal(clinicianAlert.id, patientAlert.id);
      assert.equal(p31AlertCount, 0);
    } finally {
      p42Client.close();
      p31Client.close();
      clinicianClient.close();
      await mqttSub.close();
    }
  });
});
