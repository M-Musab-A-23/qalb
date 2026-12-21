import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DEVICE_ID_PATTERN } from "../src/mqtt/ids.js";
import { persistCleanEcgBatch, persistMlResults } from "../src/mqtt/ingest.js";
import {
  MessageValidationError,
  parseCleanEcgMessage,
  parseMlResultsMessage,
} from "../src/mqtt/validate.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("parseCleanEcgMessage accepts a valid 120 Hz edge payload", () => {
  const payload = JSON.stringify({
    patient_id: "P-0042",
    device_id: "ESP32-01",
    ts: 1730000000123,
    fs: 120,
    seq: 42,
    samples: [-0.12, 0.05, 0.84],
  });

  const parsed = parseCleanEcgMessage(Buffer.from(payload));
  assert.deepEqual(parsed, {
    patientId: "P-0042",
    deviceId: "ESP32-01",
    ts: 1730000000123,
    fs: 120,
    seq: 42,
    bootId: "",
    t0S: null,
    streamId: null,
    samples: [-0.12, 0.05, 0.84],
  });
});

test("parseCleanEcgMessage accepts optional boot_id, t0_s, and stream_id", () => {
  const payload = JSON.stringify({
    patient_id: "P-0042",
    device_id: "ESP32-01",
    ts: 1730000000123,
    fs: 120,
    seq: 0,
    boot_id: 987654,
    t0_s: 12.5,
    stream_id: "abcd1234",
    samples: [0.1, 0.2],
  });

  const parsed = parseCleanEcgMessage(payload);
  assert.equal(parsed.bootId, "987654");
  assert.equal(parsed.t0S, 12.5);
  assert.equal(parsed.streamId, "abcd1234");
});

test("parseCleanEcgMessage rejects malformed or invalid payloads", () => {
  assert.throws(() => parseCleanEcgMessage("{not json"), MessageValidationError);
  assert.throws(
    () =>
      parseCleanEcgMessage(
        JSON.stringify({ patient_id: "", device_id: "ESP32-01", fs: 120, seq: 0, samples: [0.1] }),
      ),
    MessageValidationError,
  );
  assert.throws(
    () =>
      parseCleanEcgMessage(
        JSON.stringify({ patient_id: "P-0042", device_id: "ESP32-01", fs: 10, seq: 0, samples: [0.1] }),
      ),
    MessageValidationError,
  );
  assert.throws(
    () =>
      parseCleanEcgMessage(
        JSON.stringify({ patient_id: "P-0042", device_id: "ESP32-01", fs: 120, seq: -1, samples: [0.1] }),
      ),
    MessageValidationError,
  );
  assert.throws(
    () =>
      parseCleanEcgMessage(
        JSON.stringify({ patient_id: "P-0042", device_id: "ESP32-01", fs: 120, seq: 0, samples: [] }),
      ),
    MessageValidationError,
  );
});

test("persistCleanEcgBatch deduplicates identical messages and allows seq reuse after reboot", async () => {
  const seenKeys = new Set();
  const queries = [];
  const fakePool = {
    async connect() {
      return {
        async query(sql, params = []) {
          queries.push(sql);
          if (sql.includes("INSERT INTO ecg_batches")) {
            // params: patient_id, device_id, ts, fs, seq, boot_id, stream_t0, stream_id, samples
            const key = `${params[0]}:${params[1]}:${params[5]}:${params[4]}:${params[2]}`;
            if (seenKeys.has(key)) {
              return { rowCount: 0, rows: [] };
            }
            seenKeys.add(key);
            return { rowCount: 1, rows: [{ id: seenKeys.size + 100 }] };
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

  const batch = {
    patientId: "P-0042",
    deviceId: "ESP32-01",
    ts: 1730000000123,
    fs: 120,
    seq: 7,
    bootId: "boot-1",
    t0S: 1.75,
    streamId: "stream-a",
    samples: [0.1, 0.2, 0.3],
  };

  const first = await persistCleanEcgBatch(fakePool, batch, "qalb/patient/P-0042/ecg/clean");
  assert.equal(first.inserted, true);
  assert.equal(first.batchId, 101);

  const duplicate = await persistCleanEcgBatch(fakePool, batch, "qalb/patient/P-0042/ecg/clean");
  assert.equal(duplicate.inserted, false);
  assert.equal(duplicate.batchId, null);

  const afterReboot = await persistCleanEcgBatch(
    fakePool,
    { ...batch, bootId: "boot-2", ts: 1730000005000 },
    "qalb/patient/P-0042/ecg/clean",
  );
  assert.equal(afterReboot.inserted, true);
  assert.equal(afterReboot.bootId, "boot-2");
  assert.ok(
    queries.some((q) => q.includes("ON CONFLICT (patient_id, device_id, boot_id, seq, ts) DO NOTHING")),
  );
});

test("002_ecg_batches_unique.sql defines unique constraint on (patient_id, device_id, seq)", async () => {
  const sqlPath = path.join(__dirname, "../src/db/migrations/002_ecg_batches_unique.sql");
  const sql = await fs.readFile(sqlPath, "utf8");
  assert.match(sql, /UNIQUE\s*\(\s*patient_id\s*,\s*device_id\s*,\s*seq\s*\)/i);
});

test("parseMlResultsMessage accepts a valid ML results payload and rejects malformed ones", () => {
  const payload = JSON.stringify({
    patient_id: "P-0042",
    device_id: "ESP32-01",
    ts: 1730000004000,
    rhythm: { n_beats: 5, mean_hr_bpm: 74.6, rhythm: "irregular", class_counts: { N: 3, V: 2 } },
    quality: { score: 0.91 },
    beats: [{ sample: 180, time_s: 0.5, class: "V", confidence: 0.93 }],
    alerts: [
      {
        type: "ventricular_couplet",
        severity: "high",
        confidence: 0.93,
        message: "Ventricular couplet detected",
        start_sample: 100,
        end_sample: 400,
      },
    ],
    warnings: ["Minor baseline drift"],
  });

  const parsed = parseMlResultsMessage(Buffer.from(payload));
  assert.equal(parsed.patientId, "P-0042");
  assert.equal(parsed.deviceId, "ESP32-01");
  assert.equal(parsed.meanHrBpm, 74.6);
  assert.equal(parsed.rhythm, "irregular");
  assert.equal(parsed.qualityScore, 0.91);
  assert.equal(parsed.beats.length, 1);
  assert.equal(parsed.alerts[0].type, "ventricular_couplet");

  assert.throws(() => parseMlResultsMessage("{bad json"), MessageValidationError);
  assert.throws(
    () => parseMlResultsMessage(JSON.stringify({ patient_id: "", device_id: "ESP32-01" })),
    MessageValidationError,
  );
  assert.throws(
    () =>
      parseMlResultsMessage(
        JSON.stringify({
          patient_id: "P-0042",
          device_id: "ESP32-01",
          alerts: [{ type: "x" }],
        }),
      ),
    MessageValidationError,
  );
});

test("persistMlResults updates patient heart_rate/status and inserts mapped alerts", async () => {
  const queries = [];
  const fakePool = {
    async connect() {
      return {
        async query(sql, params = []) {
          queries.push({ sql, params });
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

  const persisted = await persistMlResults(fakePool, {
    patientId: "P-0042",
    deviceId: "ESP32-01",
    ts: 1730000004000,
    meanHrBpm: 74.6,
    rhythm: "irregular",
    nBeats: 5,
    classCounts: { N: 3, V: 2 },
    qualityScore: 0.91,
    warnings: [],
    beats: [{ sample: 180, time_s: 0.5, class: "V", confidence: 0.93 }],
    alerts: [
      {
        type: "ventricular_couplet",
        severity: "high",
        confidence: 0.93,
        message: "Ventricular couplet detected",
        startSample: 100,
        endSample: 400,
      },
    ],
  });

  const patientUpsert = queries.find((q) => q.sql.includes("UPDATE patients"));
  assert.ok(patientUpsert);
  assert.equal(patientUpsert.params[0], "P-0042");
  assert.equal(patientUpsert.params[1], "critical");
  assert.equal(patientUpsert.params[2], 75);
  assert.equal(patientUpsert.params[4], "Ventricular Couplet");

  assert.equal(persisted.heartRate, 75);
  assert.equal(persisted.persistedAlerts.length, 1);
  assert.equal(persisted.persistedAlerts[0].severity, "critical");
  assert.equal(persisted.persistedAlerts[0].title, "Ventricular Couplet");
  assert.equal(persisted.persistedAlerts[0].note, "93% confidence");
  assert.equal(persisted.persistedAlerts[0].source, "mqtt-edge");
  assert.equal(typeof persisted.persistedAlerts[0].createdAt, "string");
});

test("MQTT validators enforce the shared device id pattern", () => {
  const cleanPayload = (deviceId) =>
    JSON.stringify({ patient_id: "P-0042", device_id: deviceId, fs: 120, seq: 0, samples: [0.1] });
  const mlPayload = (deviceId) => JSON.stringify({ patient_id: "P-0042", device_id: deviceId });

  for (const valid of ["ESP32-01", "dev.1_a:b-c", "x".repeat(64)]) {
    assert.equal(parseCleanEcgMessage(cleanPayload(valid)).deviceId, valid);
    assert.equal(parseMlResultsMessage(mlPayload(valid)).deviceId, valid);
    assert.equal(DEVICE_ID_PATTERN.test(valid), true);
  }

  for (const invalid of ["ESP32 01", "ESP32-\u00e9", "\u5fc3\u96fb\u56f3", "x".repeat(65), "", "   ", 42, null]) {
    assert.throws(() => parseCleanEcgMessage(cleanPayload(invalid)), MessageValidationError);
    assert.throws(() => parseMlResultsMessage(mlPayload(invalid)), MessageValidationError);
    if (typeof invalid === "string") {
      assert.equal(DEVICE_ID_PATTERN.test(invalid.trim()), false);
    }
  }
});
