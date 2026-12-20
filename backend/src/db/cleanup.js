import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../config.js";
import { createPool } from "./pool.js";

/**
 * Inspected schema relationships (migrations 001–009):
 * - analyses: PK id TEXT; FKs patient_id -> patients(id) ON DELETE SET NULL,
 *   owner_id -> users(id) ON DELETE CASCADE. No sequence. Leaf table.
 * - ecg_batches: PK id BIGSERIAL (sequence ecg_batches_id_seq);
 *   FK patient_id -> patients(id) ON DELETE CASCADE. Leaf table.
 * - alerts: PK id TEXT; FK patient_id -> patients(id) ON DELETE CASCADE.
 *   No sequence. Leaf table.
 *
 * All three tables are independent leaves and can be cleared without
 * affecting schema_migrations, patients, devices, or users.
 */
export const CLEANUP_TABLES = ["analyses", "ecg_batches", "alerts"];

export async function cleanupDatabase(pool) {
  const client = await pool.connect();
  const deleted = {};

  try {
    await client.query("BEGIN");

    for (const table of CLEANUP_TABLES) {
      const result = await client.query(`DELETE FROM ${table}`);
      deleted[table] = result.rowCount ?? 0;
    }

    await client.query(
      "SELECT setval(pg_get_serial_sequence('ecg_batches', 'id'), 1, false)",
    );

    await client.query("COMMIT");

    return {
      tables: [...CLEANUP_TABLES],
      deleted,
      resetSequences: ["ecg_batches.id"],
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  try {
    const result = await cleanupDatabase(pool);
    const summary = result.tables
      .map((table) => `${table} (${result.deleted[table]} rows)`)
      .join(", ");
    console.log(`[cleanup] Cleared tables: ${summary}.`);
    console.log(
      `[cleanup] Reset sequence: ${result.resetSequences.join(", ")} (next id = 1).`,
    );
    console.log(
      "[cleanup] Preserved schema, migrations, patients, devices, and users.",
    );
  } finally {
    await pool.end();
  }
}
