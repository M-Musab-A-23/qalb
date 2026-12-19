import crypto from "node:crypto";
import express from "express";
import { assertPatientAccess } from "../auth/middleware.js";
import { DISCLAIMER } from "../config.js";
import { ApiError, asyncHandler, parsePositiveInt } from "./utils.js";

const ANALYSIS_COLUMNS =
  "id, owner_id, patient_id, file_name, result_json, signal_json, created_at";

function mapAnalysisRow(row, user) {
  return {
    id: row.id,
    ownerId: row.owner_id ?? null,
    mine: Boolean(user) && row.owner_id === user.id,
    patientId: row.patient_id ?? null,
    fileName: row.file_name,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    result: row.result_json,
    signal: row.signal_json ?? null,
    signalUrl: null,
  };
}

function validateCreateAnalysisBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "Request body must be a JSON object");
  }

  if (typeof body.fileName !== "string" || body.fileName.trim() === "") {
    throw new ApiError(400, "Invalid fileName: expected a non-empty string");
  }

  if (!body.result || typeof body.result !== "object" || Array.isArray(body.result)) {
    throw new ApiError(400, "Invalid result: expected an analysis result object");
  }

  let patientId = null;
  if (body.patientId !== undefined && body.patientId !== null) {
    if (typeof body.patientId !== "string" || body.patientId.trim() === "") {
      throw new ApiError(400, "Invalid patientId: expected a non-empty string or null");
    }
    patientId = body.patientId.trim();
  }

  let signal = null;
  if (body.signal !== undefined && body.signal !== null) {
    if (
      typeof body.signal !== "object" ||
      Array.isArray(body.signal) ||
      typeof body.signal.fs !== "number" ||
      !Number.isFinite(body.signal.fs) ||
      body.signal.fs <= 0 ||
      !Array.isArray(body.signal.samples) ||
      !body.signal.samples.every((v) => typeof v === "number" && Number.isFinite(v))
    ) {
      throw new ApiError(
        400,
        "Invalid signal: expected { fs: positive number, samples: number[] } or null",
      );
    }
    signal = {
      fs: body.signal.fs,
      samples: body.signal.samples,
    };
  }

  const id =
    typeof body.id === "string" && body.id.trim() !== ""
      ? body.id.trim()
      : crypto.randomUUID();

  return {
    id,
    patientId,
    fileName: body.fileName.trim(),
    result: body.result,
    signal,
  };
}

/**
 * Whether the user may read this analysis: their own, or one about a patient
 * they can see (any patient for a clinician, their own record for a patient).
 */
function canRead(user, row) {
  if (row.owner_id && row.owner_id === user.id) return true;
  if (!row.patient_id) return false;
  if (user.role === "clinician") return true;
  return Boolean(user.patientId) && row.patient_id === user.patientId;
}

export function createAnalysesRouter(pool) {
  const router = express.Router();

  // GET /api/analyses?limit=           the caller's own analyses
  // GET /api/analyses?patientId=&limit= analyses about one patient, by anyone,
  //                                     for a user allowed to see that patient
  router.get(
    "/",
    asyncHandler(async (req, res) => {
      const limit = parsePositiveInt(req.query.limit, "limit", {
        defaultValue: 50,
        max: 200,
      });

      let where;
      let key;
      if (req.query.patientId !== undefined && req.query.patientId !== "") {
        key = String(req.query.patientId).trim();
        assertPatientAccess(req.user, key);
        where = "patient_id = $1";
      } else {
        key = req.user.id;
        where = "owner_id = $1";
      }

      const result = await pool.query(
        `
        SELECT ${ANALYSIS_COLUMNS}
        FROM analyses
        WHERE ${where}
        ORDER BY created_at DESC, id DESC
        LIMIT $2
        `,
        [key, limit],
      );

      res.json({
        analyses: result.rows.map((row) => mapAnalysisRow(row, req.user)),
        disclaimer: DISCLAIMER,
      });
    }),
  );

  // GET /api/analyses/:id
  router.get(
    "/:id",
    asyncHandler(async (req, res) => {
      const analysisId = req.params.id.trim();
      const result = await pool.query(
        `SELECT ${ANALYSIS_COLUMNS} FROM analyses WHERE id = $1`,
        [analysisId],
      );

      const row = result.rows[0];
      if (!row || !canRead(req.user, row)) {
        throw new ApiError(404, `Analysis '${analysisId}' not found`);
      }

      res.json({
        analysis: mapAnalysisRow(row, req.user),
        disclaimer: DISCLAIMER,
      });
    }),
  );

  // POST /api/analyses: the owner is always the caller. A patient's analyses
  // are always about their own record, whatever the body says.
  router.post(
    "/",
    asyncHandler(async (req, res) => {
      const payload = validateCreateAnalysisBody(req.body);
      const patientId =
        req.user.role === "clinician" ? payload.patientId : req.user.patientId;

      if (patientId !== null) {
        const patientCheck = await pool.query(
          "SELECT id FROM patients WHERE id = $1",
          [patientId],
        );
        if (patientCheck.rowCount === 0) {
          throw new ApiError(404, `Patient '${patientId}' not found`);
        }
      }

      let result;
      try {
        result = await pool.query(
          `
          INSERT INTO analyses (id, owner_id, patient_id, file_name, result_json, signal_json)
          VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
          RETURNING ${ANALYSIS_COLUMNS}
          `,
          [
            payload.id,
            req.user.id,
            patientId,
            payload.fileName,
            JSON.stringify(payload.result),
            payload.signal ? JSON.stringify(payload.signal) : null,
          ],
        );
      } catch (error) {
        if (error?.code === "23505") {
          throw new ApiError(409, `Analysis '${payload.id}' already exists`);
        }
        throw error;
      }

      res.status(201).json({
        analysis: mapAnalysisRow(result.rows[0], req.user),
        disclaimer: DISCLAIMER,
      });
    }),
  );

  // DELETE /api/analyses: clear the caller's own analyses in one call.
  router.delete(
    "/",
    asyncHandler(async (req, res) => {
      const result = await pool.query(
        "DELETE FROM analyses WHERE owner_id = $1",
        [req.user.id],
      );
      res.json({
        deleted: result.rowCount ?? 0,
        disclaimer: DISCLAIMER,
      });
    }),
  );

  // DELETE /api/analyses/:id: only the owner may delete.
  router.delete(
    "/:id",
    asyncHandler(async (req, res) => {
      const analysisId = req.params.id.trim();
      const result = await pool.query(
        "DELETE FROM analyses WHERE id = $1 AND owner_id = $2 RETURNING id",
        [analysisId, req.user.id],
      );

      if (result.rowCount === 0) {
        throw new ApiError(404, `Analysis '${analysisId}' not found`);
      }

      res.json({
        deleted: true,
        id: analysisId,
        disclaimer: DISCLAIMER,
      });
    }),
  );

  return router;
}
