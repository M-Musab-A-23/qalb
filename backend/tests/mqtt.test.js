import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { persistCleanEcgBatch } from "../src/mqtt/ingest.js";
import { MessageValidationError, parseCleanEcgMessage } from "../src/mqtt/validate.js";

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
    samples: [-0.12, 0.05, 0.84],
  });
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

test("persistCleanEcgBatch upserts patient/device and skips duplicate (patient_id, device_id, seq)", async () => {
  const seenKeys = new Set();
  const queries = [];
  const fakePool = {
    async connect() {
      return {
        async query(sql, params = []) {
          queries.push(sql);
          if (sql.includes("INSERT INTO ecg_batches")) {
            const key = `${params[0]}:${params[1]}:${params[4]}`;
            if (seenKeys.has(key)) {
              return { rowCount: 0, rows: [] };
            }
            seenKeys.add(key);
            return { rowCount: 1, rows: [{ id: 101 }] };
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
    samples: [0.1, 0.2, 0.3],
  };

  const first = await persistCleanEcgBatch(fakePool, batch, "qalb/patient/P-0042/ecg/clean");
  assert.equal(first.inserted, true);
  assert.equal(first.batchId, 101);

  const duplicate = await persistCleanEcgBatch(fakePool, batch, "qalb/patient/P-0042/ecg/clean");
  assert.equal(duplicate.inserted, false);
  assert.equal(duplicate.batchId, null);
  assert.ok(queries.some((q) => q.includes("ON CONFLICT (patient_id, device_id, seq) DO NOTHING")));
});

test("002_ecg_batches_unique.sql defines unique constraint on (patient_id, device_id, seq)", async () => {
  const sqlPath = path.join(__dirname, "../src/db/migrations/002_ecg_batches_unique.sql");
  const sql = await fs.readFile(sqlPath, "utf8");
  assert.match(sql, /UNIQUE\s*\(\s*patient_id\s*,\s*device_id\s*,\s*seq\s*\)/i);
});
