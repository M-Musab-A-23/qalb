import assert from "node:assert/strict";
import test from "node:test";
import { CLEANUP_TABLES, cleanupDatabase } from "../src/db/cleanup.js";

function createMockPool(handler) {
  const queries = [];
  let released = false;

  return {
    queries,
    isReleased: () => released,
    async connect() {
      return {
        async query(sql, params = []) {
          queries.push({ sql, params });
          return handler(sql, params);
        },
        release() {
          released = true;
        },
      };
    },
  };
}

test("cleanupDatabase deletes leaf tables atomically and resets ecg_batches.id sequence", async () => {
  const rowCounts = {
    "DELETE FROM analyses": 3,
    "DELETE FROM ecg_batches": 42,
    "DELETE FROM alerts": 7,
  };

  const pool = createMockPool((sql) => ({
    rows: [],
    rowCount: rowCounts[sql] ?? 0,
  }));

  const result = await cleanupDatabase(pool);

  assert.deepEqual(CLEANUP_TABLES, ["analyses", "ecg_batches", "alerts"]);
  assert.deepEqual(result, {
    tables: ["analyses", "ecg_batches", "alerts"],
    deleted: {
      analyses: 3,
      ecg_batches: 42,
      alerts: 7,
    },
    resetSequences: ["ecg_batches.id"],
  });

  const sqls = pool.queries.map((q) => q.sql);
  assert.deepEqual(sqls, [
    "BEGIN",
    "DELETE FROM analyses",
    "DELETE FROM ecg_batches",
    "DELETE FROM alerts",
    "SELECT setval(pg_get_serial_sequence('ecg_batches', 'id'), 1, false)",
    "COMMIT",
  ]);

  const forbidden = /\b(patients|devices|users|schema_migrations|DROP|ALTER TABLE|TRUNCATE)\b/i;
  for (const sql of sqls) {
    assert.equal(forbidden.test(sql), false, `Unexpected SQL statement: ${sql}`);
  }

  assert.equal(pool.isReleased(), true);
});

test("cleanupDatabase rolls back and skips sequence reset when a delete fails", async () => {
  const failure = new Error("delete failed");
  const pool = createMockPool((sql) => {
    if (sql === "DELETE FROM ecg_batches") {
      throw failure;
    }
    return { rows: [], rowCount: 1 };
  });

  await assert.rejects(() => cleanupDatabase(pool), (err) => err === failure);

  const sqls = pool.queries.map((q) => q.sql);
  assert.deepEqual(sqls, [
    "BEGIN",
    "DELETE FROM analyses",
    "DELETE FROM ecg_batches",
    "ROLLBACK",
  ]);
  assert.equal(sqls.some((sql) => sql.includes("setval")), false);
  assert.equal(sqls.includes("COMMIT"), false);
  assert.equal(pool.isReleased(), true);
});
