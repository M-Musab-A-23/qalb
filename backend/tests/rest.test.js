import assert from "node:assert/strict";
import test from "node:test";
import { createApp as createAppRaw } from "../src/app.js";
import { signAccessToken } from "../src/auth/tokens.js";

const SECRET = "test-secret-test-secret-test-secret!!";
const CLINICIAN = signAccessToken({ id: "demo-clinician", role: "clinician" }, SECRET);

function createApp(options) {
  return createAppRaw({ jwtSecret: SECRET, ...options });
}

/** fetch() with a Bearer token (the clinician unless another is given). */
function fetch(url, init = {}, token = CLINICIAN) {
  return globalThis.fetch(url, {
    ...init,
    headers: { ...(init.headers ?? {}), authorization: `Bearer ${token}` },
  });
}

async function withServer(app, fn) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const { port } = server.address();
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function createMockDbPool() {
  const patients = [
    {
      id: "P-0042",
      display_name: "P-0042",
      assigned_record: "MIT-BIH record 233",
      status: "critical",
      heart_rate: 156,
      last_alert_at: new Date("2026-11-27T14:32:08.000Z"),
      last_alert_label: "Arrhythmia detected",
    },
    {
      id: "P-0031",
      display_name: "P-0031",
      assigned_record: "MIT-BIH record 100",
      status: "normal",
      heart_rate: 68,
      last_alert_at: null,
      last_alert_label: null,
    },
  ];

  const devices = [
    {
      id: "ESP32-01",
      patient_id: "P-0042",
      firmware: "1.4.2",
      sample_rate: 120,
      mqtt_topic: "qalb/patient/P-0042/ecg/clean",
      connected: true,
      signal_dbm: -48,
      last_seen_at: new Date("2026-11-27T14:35:00.000Z"),
    },
    {
      id: "ESP32-04",
      patient_id: "P-0031",
      firmware: "1.4.0",
      sample_rate: 120,
      mqtt_topic: "qalb/patient/P-0031/ecg/clean",
      connected: true,
      signal_dbm: -72,
      last_seen_at: new Date("2026-11-27T14:34:00.000Z"),
    },
  ];

  const ecgBatches = [
    {
      id: 1,
      patient_id: "P-0042",
      device_id: "ESP32-01",
      ts: 1730000000000,
      fs: 120,
      seq: 0,
      samples: [-0.1, 0.2, 0.8],
    },
    {
      id: 2,
      patient_id: "P-0042",
      device_id: "ESP32-01",
      ts: 1730000000250,
      fs: 120,
      seq: 1,
      samples: [0.4, -0.2, 0.0],
    },
    {
      id: 3,
      patient_id: "P-0042",
      device_id: "ESP32-01",
      ts: 1730000000500,
      fs: 120,
      seq: 2,
      samples: [0.1, 0.3, 0.5],
    },
  ];

  const alerts = [
    {
      id: "a-1007",
      patient_id: "P-0042",
      device_id: "ESP32-01",
      alert_type: "ventricular_run",
      severity: "critical",
      confidence: 0.94,
      title: "Arrhythmia detected",
      detail: "Ventricular tachycardia pattern",
      note: "Confirmed by the model with 94% confidence",
      source: "mqtt-edge",
      acknowledged: false,
      created_at: new Date("2026-11-27T14:32:08.000Z"),
    },
    {
      id: "a-1004",
      patient_id: "P-0031",
      device_id: "ESP32-04",
      alert_type: "sinus",
      severity: "normal",
      confidence: 0.99,
      title: "Back to normal rhythm",
      detail: "Sinus rhythm restored",
      note: "Sinus rhythm restored",
      source: "mqtt-edge",
      acknowledged: true,
      created_at: new Date("2026-11-27T14:21:17.000Z"),
    },
  ];

  const analyses = [
    {
      id: "an-1",
      owner_id: "demo-clinician",
      patient_id: "P-0042",
      file_name: "sample_ventricular_233.csv",
      result_json: { schemaVersion: "1.0", rhythm: { nBeats: 12 } },
      signal_json: { fs: 360, samples: [0.1, 0.2] },
      created_at: new Date("2026-11-27T14:00:00.000Z"),
    },
  ];

  return {
    async query(sql, params = []) {
      if (sql.includes("FROM patients p") && sql.includes("WHERE p.id = $1")) {
        const patient = patients.find((p) => p.id === params[0]);
        if (!patient) return { rows: [], rowCount: 0 };
        const device = devices.find((d) => d.patient_id === patient.id);
        return {
          rows: [{ ...patient, device_id: device?.id ?? null }],
          rowCount: 1,
        };
      }

      if (sql.includes("FROM patients p")) {
        const rows = patients.map((p) => ({
          ...p,
          device_id: devices.find((d) => d.patient_id === p.id)?.id ?? null,
        }));
        return { rows, rowCount: rows.length };
      }

      if (sql === "SELECT id FROM patients WHERE id = $1") {
        const found = patients.find((p) => p.id === params[0]);
        return { rows: found ? [{ id: found.id }] : [], rowCount: found ? 1 : 0 };
      }

      if (sql.includes("FROM ecg_batches") && sql.includes("recent")) {
        const [patientId, limit] = params;
        const rows = ecgBatches
          .filter((b) => b.patient_id === patientId)
          .slice(-limit);
        return { rows, rowCount: rows.length };
      }

      if (sql.includes("FROM ecg_batches")) {
        const patientId = params[0];
        let rows = ecgBatches.filter((b) => b.patient_id === patientId);
        let idx = 1;
        if (sql.includes("ts >=")) {
          const fromTs = params[idx++];
          rows = rows.filter((b) => b.ts >= fromTs);
        }
        if (sql.includes("ts <=")) {
          const toTs = params[idx++];
          rows = rows.filter((b) => b.ts <= toTs);
        }
        const limit = params[idx];
        rows = rows.slice(0, limit);
        return { rows, rowCount: rows.length };
      }

      if (sql.includes("UPDATE alerts")) {
        const alert = alerts.find((a) => a.id === params[0]);
        if (!alert) return { rows: [], rowCount: 0 };
        alert.acknowledged = true;
        return { rows: [alert], rowCount: 1 };
      }

      if (sql.includes("FROM alerts")) {
        let rows = [...alerts];
        let idx = 0;
        if (sql.includes("patient_id =")) {
          const pid = params[idx++];
          rows = rows.filter((a) => a.patient_id === pid);
        }
        if (sql.includes("severity =")) {
          const sev = params[idx++];
          rows = rows.filter((a) => a.severity === sev);
        }
        if (sql.includes("acknowledged =")) {
          const ack = params[idx++];
          rows = rows.filter((a) => a.acknowledged === ack);
        }
        const limit = params[idx];
        rows = rows.slice(0, limit);
        return { rows, rowCount: rows.length };
      }

      if (sql.includes("FROM devices") && sql.includes("WHERE patient_id = $1")) {
        const rows = devices.filter((d) => d.patient_id === params[0]);
        return { rows, rowCount: rows.length };
      }

      if (sql.includes("FROM devices")) {
        return { rows: devices, rowCount: devices.length };
      }

      if (sql.includes("INSERT INTO analyses")) {
        const [id, ownerId, patientId, fileName, resultJson, signalJson] = params;
        if (analyses.some((a) => a.id === id)) {
          const err = new Error('duplicate key value violates unique constraint "analyses_pkey"');
          err.code = "23505";
          throw err;
        }
        const row = {
          id,
          owner_id: ownerId,
          patient_id: patientId,
          file_name: fileName,
          result_json: JSON.parse(resultJson),
          signal_json: signalJson ? JSON.parse(signalJson) : null,
          created_at: new Date("2026-11-27T14:40:00.000Z"),
        };
        analyses.unshift(row);
        return { rows: [row], rowCount: 1 };
      }

      if (sql.includes("DELETE FROM analyses WHERE owner_id = $1")) {
        const before = analyses.length;
        for (let i = analyses.length - 1; i >= 0; i -= 1) {
          if (analyses[i].owner_id === params[0]) analyses.splice(i, 1);
        }
        return { rows: [], rowCount: before - analyses.length };
      }

      if (sql.includes("DELETE FROM analyses")) {
        const index = analyses.findIndex(
          (a) => a.id === params[0] && a.owner_id === params[1],
        );
        if (index === -1) return { rows: [], rowCount: 0 };
        const [removed] = analyses.splice(index, 1);
        return { rows: [{ id: removed.id }], rowCount: 1 };
      }

      if (sql.includes("FROM analyses") && sql.includes("WHERE id = $1")) {
        const row = analyses.find((a) => a.id === params[0]);
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }

      if (sql.includes("FROM analyses")) {
        const [key, limit] = params;
        const column = sql.includes("owner_id = $1") ? "owner_id" : "patient_id";
        const rows = analyses.filter((a) => a[column] === key).slice(0, limit);
        return { rows, rowCount: rows.length };
      }

      throw new Error(`Unexpected SQL in mock pool: ${sql}`);
    },
  };
}

test("GET /api/patients and GET /api/patients/:id return frontend-aligned patient records", async () => {
  const app = createApp({ pool: createMockDbPool() });

  await withServer(app, async (baseUrl) => {
    const listRes = await fetch(`${baseUrl}/api/patients`);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.match(listBody.disclaimer, /not a medical device/i);
    assert.equal(listBody.patients.length, 2);
    assert.deepEqual(listBody.patients[0], {
      id: "P-0042",
      record: "MIT-BIH record 233",
      status: "critical",
      heartRate: 156,
      deviceId: "ESP32-01",
      lastAlertTime: "14:32:08",
      lastAlertLabel: "Arrhythmia detected",
    });

    const detailRes = await fetch(`${baseUrl}/api/patients/P-0031`);
    assert.equal(detailRes.status, 200);
    const detailBody = await detailRes.json();
    assert.equal(detailBody.patient.id, "P-0031");
    assert.equal(detailBody.patient.lastAlertTime, null);

    const missingRes = await fetch(`${baseUrl}/api/patients/P-9999`);
    assert.equal(missingRes.status, 404);
    const missingBody = await missingRes.json();
    assert.match(missingBody.error, /not found/i);
  });
});

test("GET /api/patients/:id/ecg/latest and /history return batches and validate params", async () => {
  const app = createApp({ pool: createMockDbPool() });

  await withServer(app, async (baseUrl) => {
    const latestRes = await fetch(`${baseUrl}/api/patients/P-0042/ecg/latest?limit=2`);
    assert.equal(latestRes.status, 200);
    const latestBody = await latestRes.json();
    assert.equal(latestBody.patientId, "P-0042");
    assert.equal(latestBody.batches.length, 2);
    assert.equal(latestBody.batches[0].seq, 1);
    assert.equal(latestBody.batches[1].seq, 2);

    const historyRes = await fetch(
      `${baseUrl}/api/patients/P-0042/ecg/history?from=1730000000000&to=1730000000250`,
    );
    assert.equal(historyRes.status, 200);
    const historyBody = await historyRes.json();
    assert.equal(historyBody.batches.length, 2);
    assert.equal(historyBody.batches[0].seq, 0);

    const badLimit = await fetch(`${baseUrl}/api/patients/P-0042/ecg/latest?limit=0`);
    assert.equal(badLimit.status, 400);

    const badRange = await fetch(
      `${baseUrl}/api/patients/P-0042/ecg/history?from=2000&to=1000`,
    );
    assert.equal(badRange.status, 400);

    const missingPatient = await fetch(`${baseUrl}/api/patients/P-9999/ecg/latest`);
    assert.equal(missingPatient.status, 404);
  });
});

test("GET /api/alerts and PATCH /api/alerts/:id/acknowledge handle filters and updates", async () => {
  const app = createApp({ pool: createMockDbPool() });

  await withServer(app, async (baseUrl) => {
    const filteredRes = await fetch(`${baseUrl}/api/alerts?severity=critical&acknowledged=false`);
    assert.equal(filteredRes.status, 200);
    const filteredBody = await filteredRes.json();
    assert.equal(filteredBody.alerts.length, 1);
    assert.equal(filteredBody.alerts[0].id, "a-1007");
    assert.equal(filteredBody.alerts[0].time, "14:32:08");

    const badSeverity = await fetch(`${baseUrl}/api/alerts?severity=unknown`);
    assert.equal(badSeverity.status, 400);

    const ackRes = await fetch(`${baseUrl}/api/alerts/a-1007/acknowledge`, {
      method: "PATCH",
    });
    assert.equal(ackRes.status, 200);
    const ackBody = await ackRes.json();
    assert.equal(ackBody.alert.acknowledged, true);

    const missingAck = await fetch(`${baseUrl}/api/alerts/a-9999/acknowledge`, {
      method: "PATCH",
    });
    assert.equal(missingAck.status, 404);
  });
});

test("GET /api/devices computes connected and lastMessageSeconds from last_seen_at", async () => {
  const fixedNow = new Date("2026-11-27T14:35:05.000Z").getTime();
  const app = createApp({ pool: createMockDbPool(), now: () => fixedNow });

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/devices`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.devices.length, 2);

    assert.deepEqual(body.devices[0], {
      id: "ESP32-01",
      patientId: "P-0042",
      connected: true,
      firmware: "1.4.2",
      signal: -48,
      lastMessageSeconds: 5,
      mqttTopic: "qalb/patient/P-0042/ecg/clean",
      sampleRate: 120,
    });

    assert.equal(body.devices[1].id, "ESP32-04");
    assert.equal(body.devices[1].connected, false);
    assert.equal(body.devices[1].lastMessageSeconds, 65);
  });
});

test("GET/POST/DELETE /api/analyses persist and validate analysis results", async () => {
  const app = createApp({ pool: createMockDbPool() });

  await withServer(app, async (baseUrl) => {
    const listRes = await fetch(`${baseUrl}/api/analyses?patientId=P-0042`);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.analyses.length, 1);
    assert.equal(listBody.analyses[0].id, "an-1");
    assert.equal(listBody.analyses[0].mine, true);

    const createRes = await fetch(`${baseUrl}/api/analyses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        patientId: "P-0031",
        fileName: "sample_normal_100.csv",
        result: { schemaVersion: "1.0", rhythm: { nBeats: 8 } },
        signal: { fs: 360, samples: [0.0, 0.1, -0.05] },
      }),
    });
    assert.equal(createRes.status, 201);
    const createBody = await createRes.json();
    assert.equal(createBody.analysis.fileName, "sample_normal_100.csv");
    assert.equal(createBody.analysis.patientId, "P-0031");
    const createdId = createBody.analysis.id;

    const getRes = await fetch(`${baseUrl}/api/analyses/${createdId}`);
    assert.equal(getRes.status, 200);

    const badCreate = await fetch(`${baseUrl}/api/analyses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fileName: "", result: {} }),
    });
    assert.equal(badCreate.status, 400);

    const badJson = await fetch(`${baseUrl}/api/analyses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad json",
    });
    assert.equal(badJson.status, 400);

    const missingPatient = await fetch(`${baseUrl}/api/analyses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        patientId: "P-9999",
        fileName: "test.csv",
        result: { schemaVersion: "1.0" },
      }),
    });
    assert.equal(missingPatient.status, 404);

    const delRes = await fetch(`${baseUrl}/api/analyses/${createdId}`, {
      method: "DELETE",
    });
    assert.equal(delRes.status, 200);
    const delBody = await delRes.json();
    assert.equal(delBody.deleted, true);

    const afterDel = await fetch(`${baseUrl}/api/analyses/${createdId}`);
    assert.equal(afterDel.status, 404);
  });
});

test("POST /api/analyses maps duplicate key (23505) to 409 and oversized payload to 413", async () => {
  const app = createApp({ pool: createMockDbPool() });

  await withServer(app, async (baseUrl) => {
    const dupRes = await fetch(`${baseUrl}/api/analyses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "an-1",
        fileName: "dup.csv",
        result: { schemaVersion: "1.0" },
      }),
    });
    assert.equal(dupRes.status, 409);
    const dupBody = await dupRes.json();
    assert.match(dupBody.error, /already exists/i);
    assert.match(dupBody.disclaimer, /not a medical device/i);

    const bigPayload = JSON.stringify({
      fileName: "huge.csv",
      result: { pad: "x".repeat(2_200_000) },
    });
    const largeRes = await fetch(`${baseUrl}/api/analyses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bigPayload,
    });
    assert.equal(largeRes.status, 413);
    const largeBody = await largeRes.json();
    assert.match(largeBody.error, /too large/i);
    assert.match(largeBody.disclaimer, /not a medical device/i);
  });
});

test("GET /api/alerts returns mqtt-edge source along with alert metadata", async () => {
  const pool = {
    async query() {
      return {
        rows: [
          {
            id: "a-edge",
            patient_id: "P-0042",
            device_id: "ESP32-01",
            alert_type: "ventricular_run",
            severity: "critical",
            confidence: 0.9,
            title: "Edge alert",
            detail: "Detail",
            note: "Note",
            source: "mqtt-edge",
            acknowledged: false,
            created_at: new Date("2026-11-27T14:32:08.000Z"),
          },
          {
            id: "a-replay",
            patient_id: "P-0042",
            device_id: "ESP32-01",
            alert_type: "fast_rate",
            severity: "warning",
            confidence: 0.85,
            title: "Replay alert",
            detail: "Detail",
            note: "Note",
            source: "live-replay",
            acknowledged: false,
            created_at: new Date("2026-11-27T14:33:08.000Z"),
          },
        ],
        rowCount: 2,
      };
    },
  };
  const app = createApp({ pool });

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/alerts`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.alerts[0].source, "mqtt-edge");
    assert.equal(body.alerts[0].alertType, "ventricular_run");
    assert.equal(body.alerts[0].confidence, 0.9);
    assert.equal(body.alerts[0].createdAt, "2026-11-27T14:32:08.000Z");
    assert.equal(body.alerts[1].source, "live-replay");
  });
});

test("GET /api/broker reports real subscriber status and connected device counts", async () => {
  const fixedNow = new Date("2026-11-27T14:35:05.000Z").getTime();
  const app = createApp({
    pool: createMockDbPool(),
    now: () => fixedNow,
    brokerStatus: () => ({
      connected: true,
      brokerUrl: "mqtt://broker.hivemq.com:1883",
      lastMessageAt: "2026-11-27T14:35:00.000Z",
      messageCount: 42,
    }),
  });

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/broker`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.online, true);
    assert.equal(body.brokerUrl, "mqtt://broker.hivemq.com:1883");
    assert.equal(body.qos, 0);
    assert.equal(body.transport, "TCP (unencrypted)");
    assert.equal(body.connectedClients, 1);
    assert.equal(body.totalClients, 2);
    assert.equal(body.lastMessageAt, "2026-11-27T14:35:00.000Z");
    assert.equal(body.messageCount, 42);
  });
});

test("GET /api/broker is clinician-only: a patient gets 403", async () => {
  const patientToken = signAccessToken(
    { id: "demo-patient", role: "patient", patientId: "P-0042" },
    SECRET,
  );
  let brokerStatusCalls = 0;
  const app = createApp({
    pool: createMockDbPool(),
    brokerStatus: () => {
      brokerStatusCalls += 1;
      return { connected: true, brokerUrl: "mqtt://localhost:1883" };
    },
  });

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/broker`, {}, patientToken);
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.brokerUrl, undefined);
    assert.equal(brokerStatusCalls, 0);
  });
});

test("GET /api/devices returns lastMessageSeconds: null when last_seen_at is NULL", async () => {
  const pool = {
    async query() {
      return {
        rows: [
          {
            id: "ESP32-99",
            patient_id: null,
            firmware: "1.0.0",
            sample_rate: 360,
            mqtt_topic: null,
            connected: false,
            signal_dbm: null,
            last_seen_at: null,
          },
        ],
        rowCount: 1,
      };
    },
  };
  const app = createApp({ pool });

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/devices`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.devices[0].connected, false);
    assert.equal(body.devices[0].lastMessageSeconds, null);
  });
});
