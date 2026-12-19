import jwt from "jsonwebtoken";

const ALGORITHM = "HS256";
export const TOKEN_TTL = "12h";

/**
 * Issue a signed access token for a user row or user object.
 * The token carries only what authorization needs: id, role and linked patient.
 */
export function signAccessToken(user, secret, { expiresIn = TOKEN_TTL } = {}) {
  return jwt.sign(
    { role: user.role, patientId: user.patientId ?? null },
    secret,
    { algorithm: ALGORITHM, subject: user.id, expiresIn },
  );
}

/**
 * Verify a token and return the authenticated principal.
 * Throws if the token is missing, malformed, expired or signed with another key.
 */
export function verifyAccessToken(token, secret) {
  const payload = jwt.verify(token, secret, { algorithms: [ALGORITHM] });
  if (
    typeof payload !== "object" ||
    typeof payload.sub !== "string" ||
    (payload.role !== "clinician" && payload.role !== "patient")
  ) {
    throw new Error("Malformed token payload");
  }
  return {
    id: payload.sub,
    role: payload.role,
    patientId: typeof payload.patientId === "string" ? payload.patientId : null,
  };
}
