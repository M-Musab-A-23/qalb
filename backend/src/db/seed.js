import { fileURLToPath } from "node:url";
import { hashPassword } from "../auth/password.js";
import { loadConfig } from "../config.js";
import { runMigrations } from "./migrate.js";
import { createPool } from "./pool.js";

/**
 * Demo data. Patient/device pairs match frontend/src/lib/live/config.ts
 * (replayAssignments) and the accounts match frontend/src/lib/auth/demo.ts,
 * so the demo sign-in buttons and the live roster line up with the database.
 * Keep the three in step if you change one.
 */
export const DEMO_PATIENTS = [
  { id: "P-0042", deviceId: "ESP32-01", record: "233" },
  { id: "P-0017", deviceId: "ESP32-02", record: "200" },
  { id: "P-0023", deviceId: "ESP32-03", record: "123" },
  { id: "P-0031", deviceId: "ESP32-04", record: "100" },
  { id: "P-0058", deviceId: "ESP32-05", record: "221" },
  { id: "P-0064", deviceId: "ESP32-06", record: "105" },
];

export const DEMO_USERS = [
  {
    id: "demo-clinician",
    name: "Dr. Amina Rahman",
    email: "clinician@demo.qalb",
    password: "demo-clinician-2025",
    role: "clinician",
    patientId: null,
  },
  {
    id: "demo-patient",
    name: "Demo Patient",
    email: "patient@demo.qalb",
    password: "demo-patient-2025",
    role: "patient",
    patientId: "P-0042",
  },
];

/**
 * Insert the demo data. Safe to run any number of times:
 * - existing patients and users are never changed;
 * - a demo device is created if missing, and paired to its demo patient only
 *   if it is currently unpaired, so a pairing made in the UI is never undone.
 */
export async function seed(pool) {
  const client = await pool.connect();
  const counts = { patients: 0, devices: 0, devicesPaired: 0, users: 0 };
  try {
    await client.query("BEGIN");

    for (const p of DEMO_PATIENTS) {
      const r = await client.query(
        `INSERT INTO patients (id, display_name, assigned_record)
         VALUES ($1, $1, $2)
         ON CONFLICT (id) DO NOTHING`,
        [p.id, `MIT-BIH record ${p.record}`],
      );
      counts.patients += r.rowCount;
    }

    for (const p of DEMO_PATIENTS) {
      const r = await client.query(
        `INSERT INTO devices (id, patient_id, sample_rate, mqtt_topic, paired_at)
         VALUES ($1, $2, 120, $3, NOW())
         ON CONFLICT (id) DO UPDATE SET
           patient_id = EXCLUDED.patient_id,
           paired_at = NOW(),
           updated_at = NOW()
         WHERE devices.patient_id IS NULL
         RETURNING (xmax = 0) AS created`,
        [p.deviceId, p.id, `qalb/patient/${p.id}/ecg/clean`],
      );
      if (r.rowCount > 0) {
        if (r.rows[0].created) counts.devices += 1;
        else counts.devicesPaired += 1;
      }
    }

    for (const u of DEMO_USERS) {
      const r = await client.query(
        `INSERT INTO users (id, email, name, role, password_hash, patient_id, demo)
         VALUES ($1, $2, $3, $4, $5, $6, TRUE)
         ON CONFLICT DO NOTHING`,
        [u.id, u.email, u.name, u.role, await hashPassword(u.password), u.patientId],
      );
      counts.users += r.rowCount;
    }

    await client.query("COMMIT");
    return counts;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  try {
    const applied = await runMigrations(pool);
    if (applied.length > 0) {
      console.log(`[seed] Applied migrations first: ${applied.join(", ")}`);
    }
    const c = await seed(pool);
    console.log(
      `[seed] Added ${c.patients} patients, ${c.devices} devices, ${c.users} users; ` +
        `re-paired ${c.devicesPaired} unpaired demo devices. Existing rows were left alone.`,
    );
    console.log("[seed] Demo sign-in: clinician@demo.qalb / patient@demo.qalb (see frontend/src/lib/auth/demo.ts)");
  } finally {
    await pool.end();
  }
}
