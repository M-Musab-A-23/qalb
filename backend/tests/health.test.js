import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createApp } from "../src/app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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

test("GET /health returns 200 and disclaimer when PostgreSQL responds", async () => {
  const fakePool = {
    async query(sql) {
      assert.equal(sql, "SELECT 1");
      return { rows: [{ "?column?": 1 }], rowCount: 1 };
    },
  };
  const app = createApp({ pool: fakePool, jwtSecret: "test-secret-test-secret-test-secret!!" });

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "ok");
    assert.equal(body.service, "qalb-backend");
    assert.equal(body.db.connected, true);
    assert.equal(typeof body.db.latencyMs, "number");
    assert.match(body.disclaimer, /not a medical device/i);
  });
});

test("GET /health returns 503 degraded when PostgreSQL query fails", async () => {
  const failingPool = {
    async query() {
      throw new Error("ECONNREFUSED");
    },
  };
  const app = createApp({ pool: failingPool, jwtSecret: "test-secret-test-secret-test-secret!!" });

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.status, "degraded");
    assert.equal(body.db.connected, false);
    assert.equal(body.db.error, "ECONNREFUSED");
    assert.match(body.disclaimer, /not a medical device/i);
  });
});

test("001_init.sql defines core tables without per-sample ECG rows", async () => {
  const sqlPath = path.join(__dirname, "../src/db/migrations/001_init.sql");
  const sql = await fs.readFile(sqlPath, "utf8");
  for (const table of ["patients", "devices", "ecg_batches", "alerts", "analyses"]) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`));
  }
  assert.match(sql, /samples JSONB NOT NULL/);
});
