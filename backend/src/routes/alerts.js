import express from "express";
import { assertPatientAccess } from "../auth/middleware.js";
import { DISCLAIMER } from "../config.js";
import {
  ApiError,
  asyncHandler,
  formatClockTime,
  parsePositiveInt,
} from "./utils.js";

const VALID_SEVERITIES = new Set(["normal", "warning", "critical"]);

function mapAlertRow(row) {
  const createdAt =
    row.created_at instanceof Date
      ? row.created_at.toISOString()
      : new Date(row.created_at).toISOString();
  return {
    id: row.id,
    alertType: row.alert_type,
    severity: row.severity,
    confidence: row.confidence,
    title: row.title,
    patientId: row.patient_id,
    detail: row.detail ?? "",
    note: row.note ?? "",
    deviceId: row.device_id ?? "",
    source: row.source,
    createdAt,
    time: formatClockTime(row.created_at) ?? "00:00:00",
    acknowledged: Boolean(row.acknowledged),
  };
}

export function createAlertsRouter(pool, { realtime = null } = {}) {
  const router = express.Router();

  // GET /api/alerts?patientId=&severity=&acknowledged=&limit=
  router.get(
    "/",
    asyncHandler(async (req, res) => {
      const conditions = [];
      const params = [];

      let patientFilter =
        req.query.patientId !== undefined && req.query.patientId !== ""
          ? String(req.query.patientId).trim()
          : null;
      if (req.user.role !== "clinician") {
        // A patient only ever sees alerts for their own record.
        if (patientFilter !== null) assertPatientAccess(req.user, patientFilter);
        if (!req.user.patientId) {
          return res.json({ alerts: [], disclaimer: DISCLAIMER });
        }
        patientFilter = req.user.patientId;
      }
      if (patientFilter !== null) {
        params.push(patientFilter);
        conditions.push(`patient_id = $${params.length}`);
      }

      if (req.query.severity !== undefined && req.query.severity !== "") {
        const severity = String(req.query.severity).trim();
        if (!VALID_SEVERITIES.has(severity)) {
          throw new ApiError(400, "Invalid severity: expected normal, warning, or critical");
        }
        params.push(severity);
        conditions.push(`severity = $${params.length}`);
      }

      if (req.query.acknowledged !== undefined && req.query.acknowledged !== "") {
        const raw = String(req.query.acknowledged).trim().toLowerCase();
        if (raw !== "true" && raw !== "false") {
          throw new ApiError(400, "Invalid acknowledged: expected true or false");
        }
        params.push(raw === "true");
        conditions.push(`acknowledged = $${params.length}`);
      }

      const limit = parsePositiveInt(req.query.limit, "limit", {
        defaultValue: 100,
        max: 500,
      });
      params.push(limit);

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      const result = await pool.query(
        `
        SELECT
          id,
          patient_id,
          device_id,
          alert_type,
          severity,
          confidence,
          title,
          detail,
          note,
          source,
          acknowledged,
          created_at
        FROM alerts
        ${whereClause}
        ORDER BY created_at DESC, id DESC
        LIMIT $${params.length}
        `,
        params,
      );

      res.json({
        alerts: result.rows.map(mapAlertRow),
        disclaimer: DISCLAIMER,
      });
    }),
  );

  // PATCH /api/alerts/:id/acknowledge
  router.patch(
    "/:id/acknowledge",
    asyncHandler(async (req, res) => {
      const alertId = req.params.id.trim();
      const isClinician = req.user.role === "clinician";
      if (!isClinician && !req.user.patientId) {
        throw new ApiError(404, `Alert '${alertId}' not found`);
      }
      const result = await pool.query(
        `
        UPDATE alerts
        SET acknowledged = TRUE
        WHERE id = $1${isClinician ? "" : " AND patient_id = $2"}
        RETURNING
          id,
          patient_id,
          device_id,
          alert_type,
          severity,
          confidence,
          title,
          detail,
          note,
          source,
          acknowledged,
          created_at
        `,
        isClinician ? [alertId] : [alertId, req.user.patientId],
      );

      if (result.rowCount === 0) {
        throw new ApiError(404, `Alert '${alertId}' not found`);
      }

      const alert = mapAlertRow(result.rows[0]);
      realtime?.emitAlertAcknowledged?.(alert);

      res.json({
        alert,
        disclaimer: DISCLAIMER,
      });
    }),
  );

  return router;
}
