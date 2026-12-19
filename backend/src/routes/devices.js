import express from "express";
import { DISCLAIMER } from "../config.js";
import { asyncHandler } from "./utils.js";

const DEVICE_OFFLINE_THRESHOLD_SECONDS = 15;

const DEVICE_COLUMNS = `
  id,
  patient_id,
  firmware,
  sample_rate,
  mqtt_topic,
  connected,
  signal_dbm,
  last_seen_at
`;

export function mapDeviceRow(row, nowMs) {
  let lastMessageSeconds = null;
  let connected = false;

  if (row.last_seen_at) {
    const seenMs = new Date(row.last_seen_at).getTime();
    if (!Number.isNaN(seenMs)) {
      const diffSeconds = Math.max(0, Math.round((nowMs - seenMs) / 100) / 10);
      lastMessageSeconds = diffSeconds;
      connected = diffSeconds <= DEVICE_OFFLINE_THRESHOLD_SECONDS;
    }
  }

  return {
    id: row.id,
    patientId: row.patient_id ?? "",
    connected,
    firmware: row.firmware ?? "unknown",
    signal: row.signal_dbm ?? 0,
    lastMessageSeconds,
    mqttTopic: row.mqtt_topic ?? "",
    sampleRate: Number(row.sample_rate ?? 0),
  };
}

export function createDevicesRouter(pool, { now = Date.now } = {}) {
  const router = express.Router();

  // GET /api/devices: every device for a clinician;
  // a patient sees only the devices paired to their own record.
  router.get(
    "/",
    asyncHandler(async (req, res) => {
      let result;
      if (req.user.role === "clinician") {
        result = await pool.query(`SELECT ${DEVICE_COLUMNS} FROM devices ORDER BY id ASC`);
      } else if (req.user.patientId) {
        result = await pool.query(
          `SELECT ${DEVICE_COLUMNS} FROM devices WHERE patient_id = $1 ORDER BY id ASC`,
          [req.user.patientId],
        );
      } else {
        result = { rows: [] };
      }

      const nowMs = now();
      res.json({
        devices: result.rows.map((row) => mapDeviceRow(row, nowMs)),
        disclaimer: DISCLAIMER,
      });
    }),
  );

  return router;
}
