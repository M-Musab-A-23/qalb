import { DISCLAIMER } from "../config.js";

/**
 * Custom HTTP error carrying status code for clean API error responses.
 */
export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/**
 * Wrap an async Express route handler so rejected promises reach error middleware.
 */
export function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/**
 * Parse an optional positive integer query parameter within [1, max].
 */
export function parsePositiveInt(raw, name, { defaultValue, max }) {
  if (raw === undefined || raw === "") {
    return defaultValue;
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    throw new ApiError(400, `Invalid ${name}: expected a positive integer`);
  }
  const value = Number.parseInt(str, 10);
  if (value < 1 || value > max) {
    throw new ApiError(400, `Invalid ${name}: must be between 1 and ${max}`);
  }
  return value;
}

/**
 * Parse an optional non-negative integer timestamp (ms) query parameter.
 */
export function parseTimestampMs(raw, name) {
  if (raw === undefined || raw === "") {
    return null;
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    throw new ApiError(400, `Invalid ${name}: expected a non-negative integer timestamp (ms)`);
  }
  const value = Number.parseInt(str, 10);
  if (!Number.isSafeInteger(value)) {
    throw new ApiError(400, `Invalid ${name}: timestamp out of safe integer range`);
  }
  return value;
}

/**
 * Format a Date or ISO timestamp string as HH:MM:SS (UTC) for frontend display.
 */
export function formatClockTime(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(11, 19);
}

/**
 * Send a consistent JSON error payload including the safety disclaimer.
 */
export function sendError(res, status, message) {
  return res.status(status).json({
    error: message,
    disclaimer: DISCLAIMER,
  });
}
