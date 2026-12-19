import crypto from "node:crypto";
import { formatClockTime } from "../routes/utils.js";

/**
 * Persist a validated cleaned ECG batch to PostgreSQL.
 * Upserts patient & device metadata and inserts the batch with
 * ON CONFLICT (patient_id, device_id, boot_id, seq, ts) DO NOTHING.
 */
export async function persistCleanEcgBatch(pool, batch, mqttTopic = null) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    await client.query(
      `INSERT INTO patients (id, display_name)
       VALUES ($1, $1)
       ON CONFLICT (id) DO NOTHING`,
      [batch.patientId],
    );

    await client.query(
      `INSERT INTO devices (id, patient_id, sample_rate, mqtt_topic, connected, last_seen_at, updated_at)
       VALUES ($1, $2, $3, $4, TRUE, NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET
         patient_id = EXCLUDED.patient_id,
         sample_rate = EXCLUDED.sample_rate,
         mqtt_topic = COALESCE(EXCLUDED.mqtt_topic, devices.mqtt_topic),
         connected = TRUE,
         last_seen_at = NOW(),
         updated_at = NOW()`,
      [batch.deviceId, batch.patientId, batch.fs, mqttTopic],
    );

    const insertResult = await client.query(
      `INSERT INTO ecg_batches (patient_id, device_id, ts, fs, seq, boot_id, stream_t0, stream_id, samples)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
       ON CONFLICT (patient_id, device_id, boot_id, seq, ts) DO NOTHING
       RETURNING id`,
      [
        batch.patientId,
        batch.deviceId,
        batch.ts,
        batch.fs,
        batch.seq,
        batch.bootId ?? "",
        batch.t0S ?? null,
        batch.streamId ?? null,
        JSON.stringify(batch.samples),
      ],
    );

    await client.query("COMMIT");

    const inserted = insertResult.rowCount > 0;
    return {
      inserted,
      batchId: inserted ? insertResult.rows[0].id : null,
      patientId: batch.patientId,
      deviceId: batch.deviceId,
      seq: batch.seq,
      bootId: batch.bootId ?? "",
      sampleCount: batch.samples.length,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function mapMlSeverity(raw) {
  if (raw === "high" || raw === "critical") return "critical";
  if (raw === "medium" || raw === "warning") return "warning";
  return "normal";
}

export function formatAlertTitle(alertType) {
  return String(alertType ?? "rhythm_alert")
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

const SEVERITY_RANK = { normal: 0, warning: 1, critical: 2 };

/**
 * Persist an ML window result to PostgreSQL: updates patient status/heart_rate
 * and inserts any triggered alerts.
 */
export async function persistMlResults(pool, mlResult) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    let patientStatus = mlResult.rhythm === "irregular" ? "warning" : "normal";
    let topAlert = null;
    for (const alert of mlResult.alerts) {
      const mapped = mapMlSeverity(alert.severity);
      if (SEVERITY_RANK[mapped] > SEVERITY_RANK[patientStatus]) {
        patientStatus = mapped;
      }
      if (!topAlert || SEVERITY_RANK[mapped] > SEVERITY_RANK[topAlert.mappedSeverity]) {
        topAlert = { ...alert, mappedSeverity: mapped };
      }
    }

    const heartRate =
      mlResult.meanHrBpm !== null && mlResult.meanHrBpm !== undefined
        ? Math.round(mlResult.meanHrBpm)
        : null;
    const lastAlertAt = topAlert ? new Date(mlResult.ts) : null;
    const lastAlertLabel = topAlert ? formatAlertTitle(topAlert.type) : null;

    await client.query(
      `INSERT INTO patients (
         id, display_name, status, heart_rate, last_alert_at, last_alert_label, updated_at
       )
       VALUES ($1, $1, $2, $3, $4, $5, NOW())
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         heart_rate = COALESCE(EXCLUDED.heart_rate, patients.heart_rate),
         last_alert_at = COALESCE(EXCLUDED.last_alert_at, patients.last_alert_at),
         last_alert_label = COALESCE(EXCLUDED.last_alert_label, patients.last_alert_label),
         updated_at = NOW()`,
      [mlResult.patientId, patientStatus, heartRate, lastAlertAt, lastAlertLabel],
    );

    const persistedAlerts = [];
    for (const alert of mlResult.alerts) {
      const id = `ml-${crypto.randomUUID()}`;
      const severity = mapMlSeverity(alert.severity);
      const title = formatAlertTitle(alert.type);
      const note =
        alert.confidence !== null && alert.confidence !== undefined
          ? `${Math.round(alert.confidence * 100)}% confidence`
          : "";

      const inserted = await client.query(
        `INSERT INTO alerts (
           id, patient_id, device_id, alert_type, severity, confidence, title, detail, note, source
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'mqtt-edge')
         RETURNING id, patient_id, device_id, alert_type, severity, confidence, title, detail, note, source, acknowledged, created_at`,
        [
          id,
          mlResult.patientId,
          mlResult.deviceId,
          alert.type,
          severity,
          alert.confidence,
          title,
          alert.message,
          note,
        ],
      );

      const row = inserted.rows[0];
      const createdAt =
        row.created_at instanceof Date
          ? row.created_at.toISOString()
          : new Date(row.created_at).toISOString();
      persistedAlerts.push({
        id: row.id,
        patientId: row.patient_id,
        deviceId: row.device_id ?? "",
        alertType: row.alert_type,
        severity: row.severity,
        confidence: row.confidence,
        title: row.title,
        detail: row.detail ?? "",
        note: row.note ?? "",
        message: row.detail ?? row.title,
        source: row.source,
        createdAt,
        time: formatClockTime(row.created_at) ?? "00:00:00",
        acknowledged: Boolean(row.acknowledged),
      });
    }

    await client.query("COMMIT");

    return {
      patientId: mlResult.patientId,
      deviceId: mlResult.deviceId,
      ts: mlResult.ts,
      streamId: mlResult.streamId ?? null,
      heartRate,
      rhythm: mlResult.rhythm,
      quality: mlResult.qualityScore,
      nBeats: mlResult.nBeats,
      warnings: mlResult.warnings,
      beats: mlResult.beats,
      persistedAlerts,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
