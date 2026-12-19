import express from "express";
import { requireClinician } from "../auth/middleware.js";
import { DISCLAIMER } from "../config.js";
import { ApiError, asyncHandler } from "./utils.js";

const DEVICE_OFFLINE_THRESHOLD_SECONDS = 15;
const DEVICE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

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
    // "" means the device is available: seen or registered but not paired.
    patientId: row.patient_id ?? "",
    connected,
    firmware: row.firmware ?? "unknown",
    signal: row.signal_dbm ?? 0,
    lastMessageSeconds,
    mqttTopic: row.mqtt_topic ?? "",
    sampleRate: Number(row.sample_rate ?? 0),
  };
}

function parsePairingBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !("patientId" in body)) {
    throw new ApiError(400, "Request body must be { patientId: string | null }");
  }
  if (body.patientId === null) return null;
  if (typeof body.patientId !== "string" || !body.patientId.trim()) {
    throw new ApiError(400, "Invalid patientId: expected a non-empty string or null");
  }
  return body.patientId.trim();
}

export function createDevicesRouter(pool, { now = Date.now, realtime = null } = {}) {
  const router = express.Router();

  // GET /api/devices: every device (paired and available) for a clinician;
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

  // PUT /api/devices/:id/pairing  { patientId: "P-0042" }  pairs (and registers
  // the device if it has never been seen); { patientId: null } unpairs it.
  router.put(
    "/:id/pairing",
    requireClinician,
    asyncHandler(async (req, res) => {
      const deviceId = req.params.id.trim();
      if (!DEVICE_ID_PATTERN.test(deviceId)) {
        throw new ApiError(
          400,
          "Invalid device id: use 1-64 letters, digits, '.', '_', ':' or '-'",
        );
      }
      const patientId = parsePairingBody(req.body);

      let result;
      if (patientId === null) {
        result = await pool.query(
          `UPDATE devices
           SET patient_id = NULL, paired_at = NULL, updated_at = NOW()
           WHERE id = $1
           RETURNING ${DEVICE_COLUMNS}`,
          [deviceId],
        );
        if (result.rowCount === 0) {
          throw new ApiError(404, `Device '${deviceId}' not found`);
        }
      } else {
        const patient = await pool.query("SELECT id FROM patients WHERE id = $1", [patientId]);
        if (patient.rowCount === 0) {
          throw new ApiError(404, `Patient '${patientId}' not found`);
        }
        result = await pool.query(
          `INSERT INTO devices (id, patient_id, paired_at, updated_at)
           VALUES ($1, $2, NOW(), NOW())
           ON CONFLICT (id) DO UPDATE SET
             patient_id = EXCLUDED.patient_id,
             paired_at = NOW(),
             updated_at = NOW()
           RETURNING ${DEVICE_COLUMNS}`,
          [deviceId, patientId],
        );
      }

      const device = mapDeviceRow(result.rows[0], now());
      realtime?.emitDeviceUpdated?.(device);
      res.json({ device, disclaimer: DISCLAIMER });
    }),
  );

  return router;
}
