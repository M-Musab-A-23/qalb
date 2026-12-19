import { ApiError, sendError } from "../routes/utils.js";
import { verifyAccessToken } from "./tokens.js";

/**
 * Express middleware: require a valid `Authorization: Bearer <token>` header.
 * Sets req.user = { id, role, patientId } from the verified token. The role
 * is never read from anything else the client sends.
 */
export function createRequireAuth(secret) {
  return (req, res, next) => {
    const header = req.get("authorization") ?? "";
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    if (!match) {
      return sendError(res, 401, "Authentication required");
    }
    try {
      req.user = verifyAccessToken(match[1], secret);
      return next();
    } catch {
      return sendError(res, 401, "Invalid or expired token");
    }
  };
}

export function requireClinician(req, res, next) {
  if (req.user?.role !== "clinician") {
    return sendError(res, 403, "Clinician access required");
  }
  return next();
}

/**
 * Throw the same 404 a missing patient would produce when the user may not
 * see this patient, so the response does not reveal that the record exists.
 */
export function assertPatientAccess(user, patientId) {
  if (user?.role === "clinician") return;
  if (!user?.patientId || user.patientId !== patientId) {
    throw new ApiError(404, `Patient '${patientId}' not found`);
  }
}

/** Socket.IO room a user may join. */
export function canJoinRoom(user, room) {
  if (!user || !room) return false;
  if (user.role === "clinician") return true;
  return Boolean(user.patientId) && room === `patient:${user.patientId}`;
}
