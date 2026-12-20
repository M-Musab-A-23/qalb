import crypto from "node:crypto";
import express from "express";
import { DISCLAIMER } from "../config.js";
import { hashPassword, verifyAgainstDummy, verifyPassword } from "../auth/password.js";
import { signAccessToken } from "../auth/tokens.js";
import { ApiError, asyncHandler } from "./utils.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 256;
const MAX_PATIENT_ID_ATTEMPTS = 20;

function generatePatientId(attempt = 0) {
  return attempt < 10
    ? `P-${crypto.randomInt(1000, 10000)}`
    : `P-${crypto.randomInt(100000, 1000000)}`;
}

// The user plus the device currently paired to their patient record.
export const USER_SELECT = `
  SELECT u.id, u.email, u.name, u.role, u.password_hash, u.patient_id, u.demo, u.created_at,
         d.id AS device_id
  FROM users u
  LEFT JOIN LATERAL (
    SELECT id FROM devices
    WHERE u.patient_id IS NOT NULL AND patient_id = u.patient_id
    ORDER BY last_seen_at DESC NULLS LAST, id ASC
    LIMIT 1
  ) d ON TRUE
`;

/** The public shape of an account, matching the frontend `User` type. */
export function mapUserRow(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    demo: Boolean(row.demo),
    patientId: row.patient_id ?? null,
    deviceId: row.device_id ?? null,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : new Date(row.created_at).toISOString(),
  };
}

class FieldError extends ApiError {
  constructor(fields) {
    super(400, "Check the highlighted fields.");
    this.fields = fields;
  }
}

function normaliseEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validateRegister(body) {
  const fields = {};
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const email = normaliseEmail(body?.email);
  const password = typeof body?.password === "string" ? body.password : "";

  if (!name) fields.name = "Enter your name";
  if (!email) fields.email = "Enter your email address";
  else if (!EMAIL_PATTERN.test(email)) fields.email = "Enter a valid email address";
  if (!password) fields.password = "Enter a password";
  else if (password.length < MIN_PASSWORD_LENGTH) fields.password = "Use at least 8 characters";
  else if (password.length > MAX_PASSWORD_LENGTH) fields.password = "Use at most 256 characters";

  if (Object.keys(fields).length > 0) throw new FieldError(fields);
  return { name, email, password };
}

export function createAuthRouter(pool, { jwtSecret, requireAuth }) {
  const router = express.Router();

  function issue(res, row, status = 200) {
    const user = mapUserRow(row);
    res.status(status).json({
      token: signAccessToken(user, jwtSecret),
      user,
      disclaimer: DISCLAIMER,
    });
  }

  function sendFieldError(res, error) {
    return res.status(400).json({
      error: error.message,
      fields: error.fields,
      disclaimer: DISCLAIMER,
    });
  }

  // POST /api/auth/register: self-registration always creates a patient
  // account linked to a newly created patient record; a role is never taken
  // from the body.
  router.post(
    "/register",
    asyncHandler(async (req, res) => {
      let input;
      try {
        input = validateRegister(req.body);
      } catch (error) {
        if (error instanceof FieldError) return sendFieldError(res, error);
        throw error;
      }

      const id = `user-${crypto.randomUUID()}`;
      const passwordHash = await hashPassword(input.password);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        let patientId = null;
        for (let attempt = 0; attempt < MAX_PATIENT_ID_ATTEMPTS; attempt += 1) {
          const inserted = await client.query(
            `INSERT INTO patients (id, display_name)
             VALUES ($1, $2)
             ON CONFLICT (id) DO NOTHING
             RETURNING id`,
            [generatePatientId(attempt), input.name],
          );
          if (inserted.rowCount > 0) {
            patientId = inserted.rows[0].id;
            break;
          }
        }
        if (!patientId) {
          throw new ApiError(500, "Could not allocate a unique patient ID.");
        }

        await client.query(
          `INSERT INTO users (id, email, name, role, password_hash, patient_id)
           VALUES ($1, $2, $3, 'patient', $4, $5)`,
          [id, input.email, input.name, passwordHash, patientId],
        );

        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        if (error?.code === "23505") {
          return res.status(409).json({
            error: "An account with this email already exists.",
            fields: { email: "An account with this email already exists" },
            disclaimer: DISCLAIMER,
          });
        }
        throw error;
      } finally {
        client.release();
      }

      const result = await pool.query(`${USER_SELECT} WHERE u.id = $1`, [id]);
      return issue(res, result.rows[0], 201);
    }),
  );

  // POST /api/auth/login
  router.post(
    "/login",
    asyncHandler(async (req, res) => {
      const email = normaliseEmail(req.body?.email);
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      if (!email || !password) {
        throw new ApiError(400, "Enter your email and password.");
      }

      const result = await pool.query(`${USER_SELECT} WHERE u.email = $1`, [email]);
      const row = result.rows[0];
      const ok = row
        ? await verifyPassword(password, row.password_hash)
        : await verifyAgainstDummy(password);
      if (!ok) {
        throw new ApiError(401, "Email or password is incorrect.");
      }
      return issue(res, row);
    }),
  );

  // GET /api/auth/me: the account behind the token, read fresh from the database.
  router.get(
    "/me",
    requireAuth,
    asyncHandler(async (req, res) => {
      const result = await pool.query(`${USER_SELECT} WHERE u.id = $1`, [req.user.id]);
      if (result.rowCount === 0) {
        throw new ApiError(401, "Account no longer exists");
      }
      res.json({ user: mapUserRow(result.rows[0]), disclaimer: DISCLAIMER });
    }),
  );

  return router;
}
