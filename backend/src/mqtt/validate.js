const MIN_FS = 50;
const MAX_FS = 5000;

export class MessageValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "MessageValidationError";
  }
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Decode and validate a cleaned ECG JSON message from `qalb/patient/+/ecg/clean`.
 */
export function parseCleanEcgMessage(payload) {
  let data;
  try {
    const text = Buffer.isBuffer(payload) ? payload.toString("utf8") : String(payload);
    data = JSON.parse(text);
  } catch (error) {
    throw new MessageValidationError(`Invalid JSON payload: ${error.message}`);
  }

  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new MessageValidationError("Payload must be a JSON object");
  }

  if (typeof data.patient_id !== "string" || !data.patient_id.trim()) {
    throw new MessageValidationError("Missing or invalid 'patient_id'");
  }

  if (typeof data.device_id !== "string" || !data.device_id.trim()) {
    throw new MessageValidationError("Missing or invalid 'device_id'");
  }

  if (!isFiniteNumber(data.fs) || data.fs < MIN_FS || data.fs > MAX_FS) {
    throw new MessageValidationError(
      `Invalid 'fs': expected ${MIN_FS}..${MAX_FS}, got ${data.fs}`,
    );
  }

  if (!Number.isInteger(data.seq) || data.seq < 0) {
    throw new MessageValidationError(
      `Invalid 'seq': expected non-negative integer, got ${data.seq}`,
    );
  }

  let ts;
  if (data.ts === undefined || data.ts === null) {
    ts = Date.now();
  } else if (isFiniteNumber(data.ts) && data.ts >= 0) {
    ts = Math.trunc(data.ts);
  } else {
    throw new MessageValidationError(`Invalid 'ts': ${data.ts}`);
  }

  if (!Array.isArray(data.samples) || data.samples.length === 0) {
    throw new MessageValidationError("Missing or empty 'samples' array");
  }

  for (let i = 0; i < data.samples.length; i += 1) {
    if (!isFiniteNumber(data.samples[i])) {
      throw new MessageValidationError(
        `Non-finite sample at index ${i}: ${data.samples[i]}`,
      );
    }
  }

  return {
    patientId: data.patient_id.trim(),
    deviceId: data.device_id.trim(),
    ts,
    fs: Math.round(data.fs),
    seq: data.seq,
    samples: data.samples,
  };
}
