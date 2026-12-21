import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import test from "node:test";
import { io as createClient } from "socket.io-client";
import { createApp } from "../src/app.js";
import { persistCleanEcgBatch, persistMlResults } from "../src/mqtt/ingest.js";
import { startMqttSubscriber } from "../src/mqtt/subscriber.js";
import { createSocketGateway } from "../src/realtime/socket.js";
import {
  call,
  createMemoryPool,
  fakeClient,
  SECRET,
  tokens,
  waitFor,
  withServer,
} from "./helpers/fixtures.js";

// Device pairing: the database, not the MQTT message, decides which patient owns a device.

test("only clinicians can pair, register or unpair devices", async () => {
  const mem = createMemoryPool();
  const emitted = [];
  const realtime = { emitDeviceUpdated: (d) => emitted.push(d) };
  const app = createApp({ pool: mem, jwtSecret: SECRET, realtime });

  await withServer(app, async (base) => {
    const asPatient = await call(base, "/api/devices/ESP32-99/pairing", {
      token: tokens.p42,
      method: "PUT",
      body: { patientId: "P-0042" },
    });
    assert.equal(asPatient.status, 403);

    const pair = await call(base, "/api/devices/ESP32-99/pairing", {
      token: tokens.clinician,
      method: "PUT",
      body: { patientId: "P-0031" },
    });
    assert.equal(pair.status, 200);
    assert.equal((await pair.json()).device.patientId, "P-0031");
    assert.equal(emitted.at(-1).patientId, "P-0031");

    const register = await call(base, "/api/devices/ESP32-NEW/pairing", {
      token: tokens.clinician,
      method: "PUT",
      body: { patientId: "P-0042" },
    });
    assert.equal(register.status, 200);
    assert.ok(mem.db.devices.some((d) => d.id === "ESP32-NEW" && d.patient_id === "P-0042"));

    const unpair = await call(base, "/api/devices/ESP32-99/pairing", {
      token: tokens.clinician,
      method: "PUT",
      body: { patientId: null },
    });
    assert.equal((await unpair.json()).device.patientId, "");

    const badPatient = await call(base, "/api/devices/ESP32-99/pairing", {
      token: tokens.clinician,
      method: "PUT",
      body: { patientId: "P-9999" },
    });
    assert.equal(badPatient.status, 404);

    const badId = await call(base, "/api/devices/bad%20id!/pairing", {
      token: tokens.clinician,
      method: "PUT",
      body: { patientId: "P-0042" },
    });
    assert.equal(badId.status, 400);

    const tooLong = await call(base, `/api/devices/${"x".repeat(65)}/pairing`, {
      token: tokens.clinician,
      method: "PUT",
      body: { patientId: "P-0042" },
    });
    assert.equal(tooLong.status, 400);

    const unicodeId = await call(base, `/api/devices/${encodeURIComponent("ESP32-\u00e9")}/pairing`, {
      token: tokens.clinician,
      method: "PUT",
      body: { patientId: "P-0042" },
    });
    assert.equal(unicodeId.status, 400);

    const unknownUnpair = await call(base, "/api/devices/NOPE/pairing", {
      token: tokens.clinician,
      method: "PUT",
      body: { patientId: null },
    });
    assert.equal(unknownUnpair.status, 404);
  });
});
test("ECG from an unpaired device is not stored; a paired device uses the database patient", async () => {
  const batch = {
    patientId: "P-0042",
    deviceId: "ESP32-99",
    ts: 1,
    fs: 120,
    seq: 0,
    bootId: "b",
    samples: [0.1],
  };

  const unpairedPool = fakeClient((sql) =>
    sql.includes("INSERT INTO devices")
      ? { rowCount: 1, rows: [{ patient_id: null, last_seen_at: new Date() }] }
      : { rowCount: 0, rows: [] },
  );
  const unpaired = await persistCleanEcgBatch(unpairedPool, batch, "t");
  assert.equal(unpaired.unpaired, true);
  assert.equal(unpaired.inserted, false);
  assert.equal(unpairedPool.queries.some((q) => q.sql.includes("INSERT INTO ecg_batches")), false);
  assert.equal(unpairedPool.queries.some((q) => q.sql.includes("INSERT INTO patients")), false);
  const deviceUpsert = unpairedPool.queries.find((q) => q.sql.includes("INSERT INTO devices"));
  assert.doesNotMatch(deviceUpsert.sql, /patient_id\s*=\s*EXCLUDED/);

  const pairedPool = fakeClient((sql) => {
    if (sql.includes("INSERT INTO devices")) {
      return { rowCount: 1, rows: [{ patient_id: "P-0031", last_seen_at: new Date() }] };
    }
    if (sql.includes("INSERT INTO ecg_batches")) return { rowCount: 1, rows: [{ id: 9 }] };
    return { rowCount: 0, rows: [] };
  });
  const paired = await persistCleanEcgBatch(pairedPool, batch, "t");
  assert.equal(paired.patientId, "P-0031", "the message's P-0042 is ignored");
  const insert = pairedPool.queries.find((q) => q.sql.includes("INSERT INTO ecg_batches"));
  assert.equal(insert.params[0], "P-0031");
});

test("ML results go to the paired patient and are dropped for unpaired devices", async () => {
  const ml = {
    patientId: "P-0042",
    deviceId: "ESP32-99",
    ts: 1,
    meanHrBpm: 70,
    rhythm: "regular",
    alerts: [{ type: "fast_rate", severity: "high", confidence: 0.9, message: "Fast" }],
    beats: [],
    warnings: [],
  };

  const unpairedPool = fakeClient((sql) =>
    sql.includes("SELECT patient_id FROM devices")
      ? { rowCount: 1, rows: [{ patient_id: null }] }
      : { rowCount: 0, rows: [] },
  );
  assert.equal(await persistMlResults(unpairedPool, ml), null);
  assert.equal(unpairedPool.queries.some((q) => q.sql.includes("INSERT INTO alerts")), false);

  const pairedPool = fakeClient((sql, params) => {
    if (sql.includes("SELECT patient_id FROM devices")) {
      return { rowCount: 1, rows: [{ patient_id: "P-0031" }] };
    }
    if (sql.includes("INSERT INTO alerts")) {
      return {
        rowCount: 1,
        rows: [{ id: params[0], patient_id: params[1], severity: params[4], title: "t", created_at: new Date() }],
      };
    }
    return { rowCount: 1, rows: [] };
  });
  const result = await persistMlResults(pairedPool, ml);
  assert.equal(result.patientId, "P-0031");
  assert.equal(result.persistedAlerts[0].patientId, "P-0031");
});
test("unpaired devices are announced to clinicians only", async () => {
  const httpServer = http.createServer();
  const logger = { log() {}, warn() {}, error() {} };
  const realtime = createSocketGateway(httpServer, { logger, jwtSecret: SECRET });
  await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${httpServer.address().port}`;
  const open = (token) => createClient(url, { transports: ["websocket"], auth: { token }, reconnection: false });
  const patient = open(tokens.p42);
  const clinician = open(tokens.clinician);
  try {
    await Promise.all([waitFor(patient, "connect"), waitFor(clinician, "connect")]);
    // Unpaired devices are announced to clinicians only.
    let patientSawDevice = false;
    patient.on("device", () => {
      patientSawDevice = true;
    });
    const deviceEvt = waitFor(clinician, "device");
    realtime.emitDeviceSeen({ id: "ESP32-99", sampleRate: 120 });
    assert.equal((await deviceEvt).patientId, "");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(patientSawDevice, false);
  } finally {
    patient.close();
    clinician.close();
    await realtime.close();
    if (httpServer.listening) await new Promise((r) => httpServer.close(r));
  }
});

test("subscriber reports unpaired devices once and announces them via onDeviceSeen", async () => {
  class FakeMqtt extends EventEmitter {
    subscribe(_t, _o, cb) {
      cb?.(null);
    }
    end(_f, _o, cb) {
      cb?.();
    }
  }
  const mqtt = new FakeMqtt();
  const warnings = [];
  const seen = [];
  const pool = fakeClient((sql) =>
    sql.includes("INSERT INTO devices")
      ? { rowCount: 1, rows: [{ patient_id: null, last_seen_at: new Date() }] }
      : { rowCount: 0, rows: [] },
  );
  const sub = startMqttSubscriber({
    brokerUrl: "mqtt://fake",
    topic: "t",
    pool,
    logger: { log() {}, error() {}, warn: (m) => warnings.push(m) },
    connectFn: () => mqtt,
    onBatchPersisted: () => assert.fail("must not broadcast unpaired data"),
    onDeviceSeen: (d) => seen.push(d),
  });
  const msg = Buffer.from(
    JSON.stringify({ patient_id: "P-0042", device_id: "ESP32-99", fs: 120, seq: 0, samples: [0.1] }),
  );
  mqtt.emit("message", "qalb/patient/P-0042/ecg/clean", msg);
  mqtt.emit("message", "qalb/patient/P-0042/ecg/clean", msg);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(seen.length, 2);
  assert.equal(seen[0].id, "ESP32-99");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /not paired/);
  await sub.close();
});
