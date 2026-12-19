import express from "express";
import { assertPatientAccess } from "../auth/middleware.js";
import { DISCLAIMER } from "../config.js";
import {
  ApiError,
  asyncHandler,
  formatClockTime,
  parsePositiveInt,
  parseTimestampMs,
} from "./utils.js";

function mapPatientRow(row) {
  return {
    id: row.id,
    record: row.assigned_record ?? "",
    status: row.status,
    heartRate: row.heart_rate ?? 0,
    deviceId: row.device_id ?? "",
    lastAlertTime: formatClockTime(row.last_alert_at),
    lastAlertLabel: row.last_alert_label ?? null,
  };
}

function mapBatchRow(row) {
  return {
    id: Number(row.id),
    patientId: row.patient_id,
    deviceId: row.device_id,
    ts: Number(row.ts),
    fs: Number(row.fs),
    seq: Number(row.seq),
    t0: row.stream_t0 ?? null,
    streamId: row.stream_id ?? null,
    samples: Array.isArray(row.samples) ? row.samples : [],
  };
}

async function ensurePatientExists(pool, patientId) {
  const result = await pool.query("SELECT id FROM patients WHERE id = $1", [patientId]);
  if (result.rowCount === 0) {
    throw new ApiError(404, `Patient '${patientId}' not found`);
  }
}

const PATIENT_DETAIL_SQL = `
        SELECT
          p.id,
          p.assigned_record,
          p.status,
          p.heart_rate,
          p.last_alert_at,
          p.last_alert_label,
          d.id AS device_id
        FROM patients p
        LEFT JOIN LATERAL (
          SELECT id
          FROM devices
          WHERE patient_id = p.id
          ORDER BY last_seen_at DESC NULLS LAST, id ASC
          LIMIT 1
        ) d ON TRUE
        WHERE p.id = $1
        `;

export function createPatientsRouter(pool) {
  const router = express.Router();

  // GET /api/patients: every patient for a clinician; a patient account
  // sees only its own record (or none if it is not linked yet).
  router.get(
    "/",
    asyncHandler(async (req, res) => {
      if (req.user.role !== "clinician") {
        const rows = req.user.patientId
          ? (await pool.query(PATIENT_DETAIL_SQL, [req.user.patientId])).rows
          : [];
        return res.json({ patients: rows.map(mapPatientRow), disclaimer: DISCLAIMER });
      }

      const result = await pool.query(`
        SELECT
          p.id,
          p.assigned_record,
          p.status,
          p.heart_rate,
          p.last_alert_at,
          p.last_alert_label,
          d.id AS device_id
        FROM patients p
        LEFT JOIN LATERAL (
          SELECT id
          FROM devices
          WHERE patient_id = p.id
          ORDER BY last_seen_at DESC NULLS LAST, id ASC
          LIMIT 1
        ) d ON TRUE
        ORDER BY p.id ASC
      `);

      res.json({
        patients: result.rows.map(mapPatientRow),
        disclaimer: DISCLAIMER,
      });
    }),
  );

  // GET /api/patients/:id
  router.get(
    "/:id",
    asyncHandler(async (req, res) => {
      const patientId = req.params.id.trim();
      assertPatientAccess(req.user, patientId);
      const result = await pool.query(
        PATIENT_DETAIL_SQL,
        [patientId],
      );

      if (result.rowCount === 0) {
        throw new ApiError(404, `Patient '${patientId}' not found`);
      }

      res.json({
        patient: mapPatientRow(result.rows[0]),
        disclaimer: DISCLAIMER,
      });
    }),
  );

  // GET /api/patients/:id/ecg/latest?limit=20
  router.get(
    "/:id/ecg/latest",
    asyncHandler(async (req, res) => {
      const patientId = req.params.id.trim();
      assertPatientAccess(req.user, patientId);
      const limit = parsePositiveInt(req.query.limit, "limit", {
        defaultValue: 20,
        max: 200,
      });

      await ensurePatientExists(pool, patientId);

      const result = await pool.query(
        `
        SELECT id, patient_id, device_id, ts, fs, seq, stream_t0, stream_id, samples
        FROM (
          SELECT id, patient_id, device_id, ts, fs, seq, stream_t0, stream_id, samples
          FROM ecg_batches
          WHERE patient_id = $1
          ORDER BY ts DESC, id DESC
          LIMIT $2
        ) recent
        ORDER BY ts ASC, id ASC
        `,
        [patientId, limit],
      );

      res.json({
        patientId,
        batches: result.rows.map(mapBatchRow),
        disclaimer: DISCLAIMER,
      });
    }),
  );

  // GET /api/patients/:id/ecg/history?from=&to=&limit=
  router.get(
    "/:id/ecg/history",
    asyncHandler(async (req, res) => {
      const patientId = req.params.id.trim();
      assertPatientAccess(req.user, patientId);
      const fromTs = parseTimestampMs(req.query.from, "from");
      const toTs = parseTimestampMs(req.query.to, "to");
      const limit = parsePositiveInt(req.query.limit, "limit", {
        defaultValue: 100,
        max: 1000,
      });

      if (fromTs !== null && toTs !== null && fromTs > toTs) {
        throw new ApiError(400, "Invalid range: 'from' must be less than or equal to 'to'");
      }

      await ensurePatientExists(pool, patientId);

      const conditions = ["patient_id = $1"];
      const params = [patientId];

      if (fromTs !== null) {
        params.push(fromTs);
        conditions.push(`ts >= $${params.length}`);
      }
      if (toTs !== null) {
        params.push(toTs);
        conditions.push(`ts <= $${params.length}`);
      }
      params.push(limit);

      const result = await pool.query(
        `
        SELECT id, patient_id, device_id, ts, fs, seq, stream_t0, stream_id, samples
        FROM ecg_batches
        WHERE ${conditions.join(" AND ")}
        ORDER BY ts ASC, id ASC
        LIMIT $${params.length}
        `,
        params,
      );

      res.json({
        patientId,
        batches: result.rows.map(mapBatchRow),
        disclaimer: DISCLAIMER,
      });
    }),
  );

  return router;
}
