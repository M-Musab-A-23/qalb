// Shared fixtures for the auth, pairing and analysis-ownership tests.
import { signAccessToken } from "../../src/auth/tokens.js";

export const SECRET = "test-secret-test-secret-test-secret!!";
export const tokens = {
  clinician: signAccessToken({ id: "demo-clinician", role: "clinician" }, SECRET),
  p42: signAccessToken({ id: "demo-patient", role: "patient", patientId: "P-0042" }, SECRET),
  unlinked: signAccessToken({ id: "user-new", role: "patient", patientId: null }, SECRET),
};

export async function withServer(app, fn) {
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

export function call(baseUrl, path, { token, method = "GET", body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** A small in-memory database that understands the queries the routes send. */
export function createMemoryPool() {
  const db = {
    users: [],
    patients: [
      { id: "P-0042", assigned_record: "MIT-BIH record 233", status: "normal" },
      { id: "P-0031", assigned_record: "MIT-BIH record 100", status: "normal" },
    ],
    devices: [
      { id: "ESP32-01", patient_id: "P-0042", sample_rate: 120, last_seen_at: null },
      { id: "ESP32-04", patient_id: "P-0031", sample_rate: 120, last_seen_at: null },
      { id: "ESP32-99", patient_id: null, sample_rate: 120, last_seen_at: null },
    ],
    alerts: [
      { id: "a-42", patient_id: "P-0042", severity: "critical", acknowledged: false },
      { id: "a-31", patient_id: "P-0031", severity: "warning", acknowledged: false },
    ],
    analyses: [
      { id: "an-clin", owner_id: "demo-clinician", patient_id: null },
      { id: "an-clin-31", owner_id: "demo-clinician", patient_id: "P-0031" },
      { id: "an-p42", owner_id: "demo-patient", patient_id: "P-0042" },
    ],
  };

  const alertRow = (a) => ({
    device_id: null,
    alert_type: "x",
    confidence: null,
    title: "Alert",
    detail: "",
    note: "",
    source: "mqtt-edge",
    created_at: new Date("2026-12-01T00:00:00Z"),
    ...a,
  });
  const analysisRow = (a) => ({
    file_name: "f.csv",
    result_json: {},
    signal_json: null,
    created_at: new Date("2026-12-01T00:00:00Z"),
    ...a,
  });
  const userRow = (u) => ({
    ...u,
    device_id: db.devices.find((d) => u.patient_id && d.patient_id === u.patient_id)?.id ?? null,
  });
  const patientRow = (p) => ({
    ...p,
    device_id: db.devices.find((d) => d.patient_id === p.id)?.id ?? null,
  });

  let snapshot = null;

  async function query(sql, params = []) {
    const s = sql.replace(/\s+/g, " ").trim();
    if (s === "BEGIN") {
      snapshot = {
        users: db.users.map((u) => ({ ...u })),
        patients: db.patients.map((p) => ({ ...p })),
      };
      return { rows: [], rowCount: 0 };
    }
    if (s === "COMMIT") {
      snapshot = null;
      return { rows: [], rowCount: 0 };
    }
    if (s === "ROLLBACK") {
      if (snapshot) {
        db.users = snapshot.users;
        db.patients = snapshot.patients;
        snapshot = null;
      }
      return { rows: [], rowCount: 0 };
    }
    if (s.includes("INSERT INTO patients")) {
      if (db.patients.some((p) => p.id === params[0])) {
        return { rows: [], rowCount: 0 };
      }
      const row = {
        id: params[0],
        display_name: params[1] ?? params[0],
        assigned_record: null,
        status: "normal",
      };
      db.patients.push(row);
      return { rows: [{ id: row.id }], rowCount: 1 };
    }
    if (s.includes("INSERT INTO users")) {
      const patientId = params[4] ?? null;
      if (
        db.users.some(
          (u) =>
            u.email === params[1] ||
            (patientId !== null && u.patient_id === patientId),
        )
      ) {
        throw Object.assign(new Error("dup"), { code: "23505" });
      }
      db.users.push({
        id: params[0],
        email: params[1],
        name: params[2],
        role: "patient",
        password_hash: params[3],
        patient_id: patientId,
        demo: false,
        created_at: new Date(),
      });
      return { rows: [], rowCount: 1 };
    }
    if (s.includes("FROM users u")) {
      const field = s.includes("WHERE u.email = $1") ? "email" : "id";
      const rows = db.users.filter((u) => u[field] === params[0]).map(userRow);
      return { rows, rowCount: rows.length };
    }
    if (s.includes("FROM patients p")) {
      const rows = (s.includes("WHERE p.id = $1")
        ? db.patients.filter((p) => p.id === params[0])
        : db.patients
      ).map(patientRow);
      return { rows, rowCount: rows.length };
    }
    if (s.startsWith("SELECT id FROM patients WHERE id = $1")) {
      const rows = db.patients.filter((p) => p.id === params[0]).map((p) => ({ id: p.id }));
      return { rows, rowCount: rows.length };
    }
    if (s.includes("FROM ecg_batches")) return { rows: [], rowCount: 0 };
    if (s.includes("UPDATE alerts")) {
      const a = db.alerts.find(
        (x) => x.id === params[0] && (params.length < 2 || x.patient_id === params[1]),
      );
      if (!a) return { rows: [], rowCount: 0 };
      a.acknowledged = true;
      return { rows: [alertRow(a)], rowCount: 1 };
    }
    if (s.includes("FROM alerts")) {
      const rows = (s.includes("patient_id = $1")
        ? db.alerts.filter((a) => a.patient_id === params[0])
        : db.alerts
      ).map(alertRow);
      return { rows, rowCount: rows.length };
    }
    if (s.includes("UPDATE devices")) {
      const d = db.devices.find((x) => x.id === params[0]);
      if (!d) return { rows: [], rowCount: 0 };
      d.patient_id = null;
      return { rows: [d], rowCount: 1 };
    }
    if (s.includes("INSERT INTO devices")) {
      let d = db.devices.find((x) => x.id === params[0]);
      if (!d) {
        d = { id: params[0], sample_rate: 360, last_seen_at: null };
        db.devices.push(d);
      }
      d.patient_id = params[1];
      return { rows: [d], rowCount: 1 };
    }
    if (s.includes("FROM devices")) {
      const rows = s.includes("WHERE patient_id = $1")
        ? db.devices.filter((d) => d.patient_id === params[0])
        : db.devices;
      return { rows, rowCount: rows.length };
    }
    if (s.includes("INSERT INTO analyses")) {
      const row = analysisRow({ id: params[0], owner_id: params[1], patient_id: params[2] });
      db.analyses.unshift(row);
      return { rows: [row], rowCount: 1 };
    }
    if (s.includes("DELETE FROM analyses WHERE owner_id = $1")) {
      const before = db.analyses.length;
      db.analyses = db.analyses.filter((a) => a.owner_id !== params[0]);
      return { rows: [], rowCount: before - db.analyses.length };
    }
    if (s.includes("DELETE FROM analyses")) {
      const i = db.analyses.findIndex((a) => a.id === params[0] && a.owner_id === params[1]);
      if (i === -1) return { rows: [], rowCount: 0 };
      db.analyses.splice(i, 1);
      return { rows: [{ id: params[0] }], rowCount: 1 };
    }
    if (s.includes("FROM analyses WHERE id = $1")) {
      const rows = db.analyses.filter((a) => a.id === params[0]).map(analysisRow);
      return { rows, rowCount: rows.length };
    }
    if (s.includes("FROM analyses")) {
      const col = s.includes("owner_id = $1") ? "owner_id" : "patient_id";
      const rows = db.analyses.filter((a) => a[col] === params[0]).map(analysisRow);
      return { rows, rowCount: rows.length };
    }
    throw new Error(`Unexpected SQL: ${s}`);
  }

  return {
    db,
    query,
    async connect() {
      return { query, release() {} };
    },
  };
}


export function fakeClient(handler) {
  const queries = [];
  return {
    queries,
    async connect() {
      return {
        async query(sql, params = []) {
          queries.push({ sql, params });
          return handler(sql, params);
        },
        release() {},
      };
    },
  };
}

export function waitFor(emitter, event, ms = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${event}`)), ms);
    emitter.once(event, (v) => {
      clearTimeout(timer);
      resolve(v);
    });
  });
}

