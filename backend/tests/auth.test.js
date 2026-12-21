import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import jwt from "jsonwebtoken";
import { io as createClient } from "socket.io-client";
import { createApp } from "../src/app.js";
import { hashPassword, verifyPassword } from "../src/auth/password.js";
import { signAccessToken, verifyAccessToken } from "../src/auth/tokens.js";
import { createSocketGateway } from "../src/realtime/socket.js";
import { call, createMemoryPool, SECRET, tokens, waitFor, withServer } from "./helpers/fixtures.js";

// Accounts: server-side accounts, tokens on every route, per-patient scoping.

test("scrypt hashes verify only the right password and reject malformed hashes", async () => {
  const hash = await hashPassword("correct horse");
  assert.match(hash, /^scrypt\$16384\$8\$1\$/);
  assert.notEqual(hash, await hashPassword("correct horse"), "salted");
  assert.equal(await verifyPassword("correct horse", hash), true);
  assert.equal(await verifyPassword("wrong", hash), false);
  assert.equal(await verifyPassword("x", "plain-text"), false);
  assert.equal(await verifyPassword("x", null), false);
});

test("tokens signed with another key, tampered or expired are rejected", () => {
  const user = verifyAccessToken(tokens.p42, SECRET);
  assert.deepEqual(user, { id: "demo-patient", role: "patient", patientId: "P-0042" });

  const forged = jwt.sign({ role: "clinician" }, "attacker-key", { subject: "x" });
  assert.throws(() => verifyAccessToken(forged, SECRET));

  const unsigned = jwt.sign({ role: "clinician", sub: "x" }, null, { algorithm: "none" });
  assert.throws(() => verifyAccessToken(unsigned, SECRET));

  const expired = signAccessToken({ id: "x", role: "clinician" }, SECRET, { expiresIn: -10 });
  assert.throws(() => verifyAccessToken(expired, SECRET));
});

test("createApp refuses to start without a JWT secret", () => {
  assert.throws(() => createApp({ pool: {} }), /jwtSecret is required/);
});

test("every /api route except /api/auth needs a valid token; /health stays public", async () => {
  const { query } = createMemoryPool();
  const pool = { query: async (sql, params) => (sql === "SELECT 1" ? { rows: [] } : query(sql, params)) };
  const app = createApp({ pool, jwtSecret: SECRET });

  await withServer(app, async (base) => {
    assert.equal((await call(base, "/health")).status, 200);
    for (const path of ["/api/patients", "/api/alerts", "/api/devices", "/api/broker", "/api/analyses"]) {
      assert.equal((await call(base, path)).status, 401, path);
      assert.equal((await call(base, path, { token: "garbage" })).status, 401, path);
    }
    const forged = jwt.sign({ role: "clinician" }, "attacker-key", { subject: "x" });
    assert.equal((await call(base, "/api/patients", { token: forged })).status, 401);
  });
});

test("register, login and /me use the database; self-registration is always a patient", async () => {
  const mem = createMemoryPool();
  const app = createApp({ pool: mem, jwtSecret: SECRET });

  await withServer(app, async (base) => {
    const bad = await call(base, "/api/auth/register", {
      method: "POST",
      body: { name: "", email: "nope", password: "short" },
    });
    assert.equal(bad.status, 400);
    const badBody = await bad.json();
    assert.ok(badBody.fields.name && badBody.fields.email && badBody.fields.password);

    const patientsBefore = mem.db.patients.length;
    const reg = await call(base, "/api/auth/register", {
      method: "POST",
      body: { name: "Sara", email: "Sara@Example.com", password: "long-enough", role: "clinician" },
    });
    assert.equal(reg.status, 201);
    const regBody = await reg.json();
    assert.equal(regBody.user.role, "patient", "role from the body is ignored");
    assert.equal(regBody.user.email, "sara@example.com");
    assert.match(regBody.user.patientId, /^P-\d{4,}$/);
    assert.equal(mem.db.patients.length, patientsBefore + 1);
    assert.ok(
      mem.db.patients.some((p) => p.id === regBody.user.patientId && p.display_name === "Sara"),
    );
    assert.equal(mem.db.users[0].patient_id, regBody.user.patientId);
    assert.equal(verifyAccessToken(regBody.token, SECRET).patientId, regBody.user.patientId);
    assert.ok(!("password_hash" in regBody.user));
    assert.match(mem.db.users[0].password_hash, /^scrypt\$/);

    const dup = await call(base, "/api/auth/register", {
      method: "POST",
      body: { name: "Sara", email: "sara@example.com", password: "long-enough" },
    });
    assert.equal(dup.status, 409);
    assert.equal(mem.db.patients.length, patientsBefore + 1, "duplicate email rolls back patient row");

    const reg2 = await call(base, "/api/auth/register", {
      method: "POST",
      body: { name: "Omar", email: "omar@example.com", password: "long-enough" },
    });
    assert.equal(reg2.status, 201);
    const reg2Body = await reg2.json();
    assert.match(reg2Body.user.patientId, /^P-\d{4,}$/);
    assert.notEqual(reg2Body.user.patientId, regBody.user.patientId);

    const wrong = await call(base, "/api/auth/login", {
      method: "POST",
      body: { email: "sara@example.com", password: "wrong-password" },
    });
    assert.equal(wrong.status, 401);
    const unknown = await call(base, "/api/auth/login", {
      method: "POST",
      body: { email: "ghost@example.com", password: "wrong-password" },
    });
    assert.equal(unknown.status, 401);
    assert.deepEqual((await unknown.json()).error, (await wrong.json()).error);

    const login = await call(base, "/api/auth/login", {
      method: "POST",
      body: { email: " SARA@example.com ", password: "long-enough" },
    });
    assert.equal(login.status, 200);
    const loginBody = await login.json();
    const { token } = loginBody;
    assert.equal(loginBody.user.patientId, regBody.user.patientId);

    const me = await call(base, "/api/auth/me", { token });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.patientId, regBody.user.patientId);
    assert.equal((await call(base, "/api/auth/me")).status, 401);

    const ownPatients = await (await call(base, "/api/patients", { token })).json();
    assert.deepEqual(ownPatients.patients.map((p) => p.id), [regBody.user.patientId]);
    assert.equal((await call(base, "/api/patients/P-0042", { token })).status, 404);

    const clinicianPatients = await (
      await call(base, "/api/patients", { token: tokens.clinician })
    ).json();
    assert.ok(clinicianPatients.patients.some((p) => p.id === "P-0042"));
    assert.ok(clinicianPatients.patients.some((p) => p.id === regBody.user.patientId));

    const pair = await call(base, "/api/devices/ESP32-99/pairing", {
      token: tokens.clinician,
      method: "PUT",
      body: { patientId: regBody.user.patientId },
    });
    assert.equal(pair.status, 200);
    assert.equal((await pair.json()).device.patientId, regBody.user.patientId);

    const patientDevices = await (await call(base, "/api/devices", { token })).json();
    assert.deepEqual(patientDevices.devices.map((d) => d.id), ["ESP32-99"]);
    const mePaired = await (await call(base, "/api/auth/me", { token })).json();
    assert.equal(mePaired.user.deviceId, "ESP32-99");
  });
});

test("a patient sees only their own patient, alerts and devices; others look like 404", async () => {
  const mem = createMemoryPool();
  const app = createApp({ pool: mem, jwtSecret: SECRET });
  const t = tokens.p42;

  await withServer(app, async (base) => {
    const list = await (await call(base, "/api/patients", { token: t })).json();
    assert.deepEqual(list.patients.map((p) => p.id), ["P-0042"]);

    const other = await call(base, "/api/patients/P-0031", { token: t });
    const missing = await call(base, "/api/patients/P-9999", { token: tokens.clinician });
    assert.equal(other.status, 404);
    assert.equal(missing.status, 404);
    assert.match((await other.json()).error, /Patient 'P-0031' not found/);

    assert.equal((await call(base, "/api/patients/P-0031/ecg/latest", { token: t })).status, 404);
    assert.equal((await call(base, "/api/patients/P-0031/ecg/history", { token: t })).status, 404);
    assert.equal((await call(base, "/api/patients/P-0042/ecg/latest", { token: t })).status, 200);

    const alerts = await (await call(base, "/api/alerts", { token: t })).json();
    assert.deepEqual(alerts.alerts.map((a) => a.id), ["a-42"]);
    assert.equal((await call(base, "/api/alerts?patientId=P-0031", { token: t })).status, 404);
    assert.equal(
      (await call(base, "/api/alerts/a-31/acknowledge", { token: t, method: "PATCH" })).status,
      404,
    );
    assert.equal(mem.db.alerts[1].acknowledged, false);
    assert.equal(
      (await call(base, "/api/alerts/a-42/acknowledge", { token: t, method: "PATCH" })).status,
      200,
    );

    const devices = await (await call(base, "/api/devices", { token: t })).json();
    assert.deepEqual(devices.devices.map((d) => d.id), ["ESP32-01"]);

    const clinicianDevices = await (await call(base, "/api/devices", { token: tokens.clinician })).json();
    assert.equal(clinicianDevices.devices.length, 3);
    assert.equal(clinicianDevices.devices.find((d) => d.id === "ESP32-99").patientId, "");

    const unlinked = await (await call(base, "/api/patients", { token: tokens.unlinked })).json();
    assert.deepEqual(unlinked.patients, []);
    const unlinkedAlerts = await (await call(base, "/api/alerts", { token: tokens.unlinked })).json();
    assert.deepEqual(unlinkedAlerts.alerts, []);
  });
});
test("Socket.IO rejects missing or forged tokens and ignores a claimed role", async () => {
  const httpServer = http.createServer();
  const logger = { log() {}, warn() {}, error() {} };
  const realtime = createSocketGateway(httpServer, { logger, jwtSecret: SECRET });
  await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${httpServer.address().port}`;
  const clients = [];
  const open = (auth) => {
    const c = createClient(url, { transports: ["websocket"], auth, reconnection: false });
    clients.push(c);
    return c;
  };

  try {
    const noToken = open({ role: "clinician" });
    assert.equal((await waitFor(noToken, "connect_error")).message, "unauthorized");

    const forged = open({ token: jwt.sign({ role: "clinician" }, "attacker", { subject: "x" }) });
    assert.equal((await waitFor(forged, "connect_error")).message, "unauthorized");

    // A patient who also claims role: clinician does not get clinician data.
    const patient = open({ token: tokens.p42, role: "clinician" });
    await waitFor(patient, "connect");
    const denied = await new Promise((r) => patient.emit("subscribe", "patient:P-0031", r));
    assert.equal(denied.ok, false);
    const deniedAll = await new Promise((r) => patient.emit("subscribe", "clinician:all", r));
    assert.equal(deniedAll.ok, false);
    const own = await new Promise((r) => patient.emit("subscribe", { patientId: "P-0042" }, r));
    assert.equal(own.ok, true);

    let patientGotOther = false;
    patient.on("alert", () => {
      patientGotOther = true;
    });
    const clinician = open({ token: tokens.clinician });
    await waitFor(clinician, "connect");
    const clinicianAlert = waitFor(clinician, "alert");
    realtime.emitAlert({ id: "x", patientId: "P-0031" });
    await clinicianAlert;
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(patientGotOther, false);

  } finally {
    for (const c of clients) c.close();
    await realtime.close();
    if (httpServer.listening) await new Promise((r) => httpServer.close(r));
  }
});
