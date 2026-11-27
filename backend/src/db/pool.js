import pg from "pg";

const { Pool } = pg;

export function createPool(connectionString) {
  const pool = new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  pool.on("error", (err) => {
    console.error(`[db] Unexpected pool error: ${err.message}`);
  });

  return pool;
}

export async function checkDbHealth(pool) {
  const start = Date.now();
  await pool.query("SELECT 1");
  return {
    connected: true,
    latencyMs: Date.now() - start,
  };
}
