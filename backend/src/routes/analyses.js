import crypto from "node:crypto";
import express from "express";
import { DISCLAIMER } from "../config.js";
import { ApiError, asyncHandler, parsePositiveInt } from "./utils.js";

function mapAnalysisRow(row) {
  return {
    id: row.id,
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

export function createAnalysesRouter(pool) {
  const router = express.Router();

  // GET /api/analyses?patientId=&limit=
  router.get(
    "/",
    asyncHandler(async (req, res) => {
      const conditions = [];
      const params = [];

      if (req.query.patientId !== undefined && req.query.patientId !== "") {
        params.push(String(req.query.patientId).trim());
        conditions.push(`patient_id = $${params.length}`);
      }

      const limit = parsePositiveInt(req.query.limit, "limit", {
        defaultValue: 50,
        max: 200,
      });
      params.push(limit);

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      const result = await pool.query(
        `
        SELECT id, patient_id, file_name, result_json, signal_json, created_at
        FROM analyses
        ${whereClause}
        ORDER BY created_at DESC, id DESC
        LIMIT $${params.length}
        `,
        params,
      );

      res.json({
        analyses: result.rows.map(mapAnalysisRow),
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
        `
        SELECT id, patient_id, file_name, result_json, signal_json, created_at
        FROM analyses
        WHERE id = $1
        `,
        [analysisId],
      );

      if (result.rowCount === 0) {
        throw new ApiError(404, `Analysis '${analysisId}' not found`);
      }

      res.json({
        analysis: mapAnalysisRow(result.rows[0]),
        disclaimer: DISCLAIMER,
      });
    }),
  );

  // POST /api/analyses
  router.post(
    "/",
    asyncHandler(async (req, res) => {
      const payload = validateCreateAnalysisBody(req.body);

      if (payload.patientId !== null) {
        const patientCheck = await pool.query(
          "SELECT id FROM patients WHERE id = $1",
          [payload.patientId],
        );
        if (patientCheck.rowCount === 0) {
          throw new ApiError(404, `Patient '${payload.patientId}' not found`);
        }
      }

      let result;
      try {
        result = await pool.query(
          `
          INSERT INTO analyses (id, patient_id, file_name, result_json, signal_json)
          VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)
          RETURNING id, patient_id, file_name, result_json, signal_json, created_at
          `,
          [
            payload.id,
            payload.patientId,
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
        analysis: mapAnalysisRow(result.rows[0]),
        disclaimer: DISCLAIMER,
      });
    }),
  );

  // DELETE /api/analyses/:id
  router.delete(
    "/:id",
    asyncHandler(async (req, res) => {
      const analysisId = req.params.id.trim();
      const result = await pool.query(
        "DELETE FROM analyses WHERE id = $1 RETURNING id",
        [analysisId],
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
