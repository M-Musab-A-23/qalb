import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runMigrations } from "../src/db/migrate.js";

/** A pool that records executed SQL and keeps schema_migrations in memory. */
function createMigrationPool() {
  const recorded = new Set();
  const executed = [];

  async function query(sql, params = []) {
    if (sql.includes("SELECT 1 FROM schema_migrations")) {
      return { rowCount: recorded.has(params[0]) ? 1 : 0, rows: [] };
    }
    if (sql.includes("INSERT INTO schema_migrations")) {
      recorded.add(params[0]);
      return { rowCount: 1, rows: [] };
    }
    if (sql.startsWith("-- migration")) {
      executed.push(sql.trim());
    }
    return { rowCount: 0, rows: [] };
  }

  return {
    recorded,
    executed,
    query,
    async connect() {
      return { query, release() {} };
    },
  };
}

async function makeMigrationsDir(files) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "qalb-migrations-"));
  for (const name of files) {
    await fs.writeFile(path.join(dir, name), `-- migration ${name}\n`);
  }
  return dir;
}

test("runMigrations accepts gaps in numbering and applies files in filename order", async (t) => {
  // Written out of order on disk, with 003, 004 and 006-009 missing.
  const dir = await makeMigrationsDir(["010_late.sql", "001_init.sql", "005_mid.sql", "002_next.sql"]);
  await fs.writeFile(path.join(dir, "README.md"), "not a migration\n");
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const pool = createMigrationPool();
  const applied = await runMigrations(pool, dir);

  const expected = ["001_init.sql", "002_next.sql", "005_mid.sql", "010_late.sql"];
  assert.deepEqual(applied, expected);
  assert.deepEqual(
    pool.executed,
    expected.map((name) => `-- migration ${name}`),
  );
  assert.deepEqual([...pool.recorded].sort(), expected);

  // Running again applies nothing.
  assert.deepEqual(await runMigrations(pool, dir), []);
});

test("the shipped migrations have gaps and all of them are applied", async () => {
  const pool = createMigrationPool();
  const applied = await runMigrations(pool);
  const numbers = applied.map((name) => Number.parseInt(name, 10));
  assert.ok(numbers.length > 0);
  assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b));
  assert.ok(numbers.includes(2) && numbers.includes(5) && !numbers.includes(3));
});
