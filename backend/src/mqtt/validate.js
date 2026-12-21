import { DEVICE_ID_PATTERN } from "./ids.js";

const MIN_FS = 50;
const MAX_FS = 5000;

export class MessageValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "MessageValidationError";
  }
}

/**
 * Validate a message's device_id against the same pattern the pairing route
 * uses, so a device that can publish can also be paired (and vice versa).
 */
function parseDeviceId(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new MessageValidationError("Missing or invalid 'device_id'");
  }
  const deviceId = value.trim();
  if (!DEVICE_ID_PATTERN.test(deviceId)) {
    throw new MessageValidationError(
      "Invalid 'device_id': use 1-64 letters, digits, '.', '_', ':' or '-'",
    );
  }
  return deviceId;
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

  const deviceId = parseDeviceId(data.device_id);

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

  let t0S = null;
  if (data.t0_s !== undefined && data.t0_s !== null) {
    if (!isFiniteNumber(data.t0_s) || data.t0_s < 0) {
      throw new MessageValidationError(`Invalid 't0_s': ${data.t0_s}`);
    }
    t0S = data.t0_s;
  }

  let streamId = null;
  if (data.stream_id !== undefined && data.stream_id !== null) {
    if (typeof data.stream_id !== "string" || !data.stream_id.trim()) {
      throw new MessageValidationError(`Invalid 'stream_id': ${data.stream_id}`);
    }
    streamId = data.stream_id.trim();
  }

  let bootId = "";
  if (data.boot_id !== undefined && data.boot_id !== null) {
    if (typeof data.boot_id === "boolean" || (typeof data.boot_id !== "string" && typeof data.boot_id !== "number")) {
      throw new MessageValidationError(`Invalid 'boot_id': ${data.boot_id}`);
    }
    bootId = String(data.boot_id).trim();
  }

  return {
    patientId: data.patient_id.trim(),
    deviceId,
    ts,
    fs: Math.round(data.fs),
    seq: data.seq,
    bootId,
    t0S,
    streamId,
    samples: data.samples,
  };
}

function parseJsonObject(payload) {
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
  return data;
}

/**
 * Decode and validate an ML results JSON message from `qalb/patient/+/ml/results`.
 */
export function parseMlResultsMessage(payload) {
  const data = parseJsonObject(payload);

  if (typeof data.patient_id !== "string" || !data.patient_id.trim()) {
    throw new MessageValidationError("Missing or invalid 'patient_id'");
  }
  const deviceId = parseDeviceId(data.device_id);

  let ts;
  if (data.ts === undefined || data.ts === null) {
    ts = Date.now();
  } else if (isFiniteNumber(data.ts) && data.ts >= 0) {
    ts = Math.trunc(data.ts);
  } else {
    throw new MessageValidationError(`Invalid 'ts': ${data.ts}`);
  }

  const rhythmObj =
    data.rhythm && typeof data.rhythm === "object" && !Array.isArray(data.rhythm)
      ? data.rhythm
      : {};
  const meanHrBpm = isFiniteNumber(rhythmObj.mean_hr_bpm) ? rhythmObj.mean_hr_bpm : null;
  const rhythm = typeof rhythmObj.rhythm === "string" ? rhythmObj.rhythm : null;
  const nBeats = Number.isInteger(rhythmObj.n_beats) ? rhythmObj.n_beats : null;
  const classCounts =
    rhythmObj.class_counts &&
    typeof rhythmObj.class_counts === "object" &&
    !Array.isArray(rhythmObj.class_counts)
      ? rhythmObj.class_counts
      : null;

  let qualityScore = null;
  if (isFiniteNumber(data.quality)) {
    qualityScore = data.quality;
  } else if (
    data.quality &&
    typeof data.quality === "object" &&
    !Array.isArray(data.quality) &&
    isFiniteNumber(data.quality.score)
  ) {
    qualityScore = data.quality.score;
  }

  const warnings = Array.isArray(data.warnings)
    ? data.warnings.filter((w) => typeof w === "string")
    : [];

  if (data.beats !== undefined && !Array.isArray(data.beats)) {
    throw new MessageValidationError("Invalid 'beats': expected an array");
  }
  const beats = [];
  for (const [idx, beat] of (data.beats ?? []).entries()) {
    if (!beat || typeof beat !== "object" || Array.isArray(beat)) {
      throw new MessageValidationError(`Invalid beat entry at index ${idx}`);
    }
    if (!isFiniteNumber(beat.time_s) || typeof beat.class !== "string" || !beat.class.trim()) {
      throw new MessageValidationError(`Malformed beat entry at index ${idx}`);
    }
    beats.push({
      sample: Number.isInteger(beat.sample) ? beat.sample : null,
      time_s: beat.time_s,
      class: beat.class.trim(),
      confidence: isFiniteNumber(beat.confidence) ? beat.confidence : 0,
    });
  }

  if (data.alerts !== undefined && !Array.isArray(data.alerts)) {
    throw new MessageValidationError("Invalid 'alerts': expected an array");
  }
  const alerts = [];
  for (const [idx, alert] of (data.alerts ?? []).entries()) {
    if (!alert || typeof alert !== "object" || Array.isArray(alert)) {
      throw new MessageValidationError(`Invalid alert entry at index ${idx}`);
    }
    if (
      typeof alert.type !== "string" ||
      !alert.type.trim() ||
      typeof alert.message !== "string" ||
      !alert.message.trim()
    ) {
      throw new MessageValidationError(`Malformed alert entry at index ${idx}`);
    }
    alerts.push({
      type: alert.type.trim(),
      severity: typeof alert.severity === "string" ? alert.severity.trim() : "low",
      confidence: isFiniteNumber(alert.confidence) ? alert.confidence : null,
      message: alert.message.trim(),
      startSample: Number.isInteger(alert.start_sample) ? alert.start_sample : null,
      endSample: Number.isInteger(alert.end_sample) ? alert.end_sample : null,
    });
  }

  const streamId =
    typeof data.stream_id === "string" && data.stream_id.trim()
      ? data.stream_id.trim()
      : null;

  return {
    patientId: data.patient_id.trim(),
    deviceId,
    ts,
    streamId,
    meanHrBpm,
    rhythm,
    nBeats,
    classCounts,
    qualityScore,
    warnings,
    beats,
    alerts,
  };
}
