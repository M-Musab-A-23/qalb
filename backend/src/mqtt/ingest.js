import crypto from "node:crypto";
import { formatClockTime } from "../routes/utils.js";

/**
 * Persist a validated cleaned ECG batch to PostgreSQL.
 *
 * The device row is upserted (so unknown devices show up as "available"), but
 * the patient comes from the database pairing, never from the message. Batches
 * from a device that is not paired are not stored.
 * Duplicates are skipped with ON CONFLICT (patient_id, device_id, boot_id, seq, ts).
 */
export async function persistCleanEcgBatch(pool, batch, mqttTopic = null) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const deviceResult = await client.query(
      `INSERT INTO devices (id, sample_rate, mqtt_topic, connected, last_seen_at, updated_at)
       VALUES ($1, $2, $3, TRUE, NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET
         sample_rate = EXCLUDED.sample_rate,
         mqtt_topic = COALESCE(EXCLUDED.mqtt_topic, devices.mqtt_topic),
         connected = TRUE,
         last_seen_at = NOW(),
         updated_at = NOW()
       RETURNING patient_id, last_seen_at`,
      [batch.deviceId, batch.fs, mqttTopic],
    );
    const pairedPatientId = deviceResult.rows[0]?.patient_id ?? null;
    const lastSeenAt = deviceResult.rows[0]?.last_seen_at ?? new Date();

    const base = {
      deviceId: batch.deviceId,
      claimedPatientId: batch.patientId,
      seq: batch.seq,
      bootId: batch.bootId ?? "",
      sampleCount: batch.samples.length,
      lastSeenAt:
        lastSeenAt instanceof Date ? lastSeenAt.toISOString() : String(lastSeenAt),
    };

    if (pairedPatientId === null) {
      await client.query("COMMIT");
      return { ...base, inserted: false, unpaired: true, batchId: null, patientId: null };
    }

    const insertResult = await client.query(
      `INSERT INTO ecg_batches (patient_id, device_id, ts, fs, seq, boot_id, stream_t0, stream_id, samples)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
       ON CONFLICT (patient_id, device_id, boot_id, seq, ts) DO NOTHING
       RETURNING id`,
      [
        pairedPatientId,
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
      ...base,
      inserted,
      unpaired: false,
      batchId: inserted ? insertResult.rows[0].id : null,
      patientId: pairedPatientId,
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

    // Alerts and vitals go to the patient the device is paired to in the
    // database. Results from an unknown or unpaired device are dropped.
    const pairing = await client.query(
      "SELECT patient_id FROM devices WHERE id = $1",
      [mlResult.deviceId],
    );
    const patientId = pairing.rows[0]?.patient_id ?? null;
    if (patientId === null) {
      await client.query("COMMIT");
      return null;
    }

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
      `UPDATE patients SET
         status = $2,
         heart_rate = COALESCE($3, heart_rate),
         last_alert_at = COALESCE($4, last_alert_at),
         last_alert_label = COALESCE($5, last_alert_label),
         updated_at = NOW()
       WHERE id = $1`,
      [patientId, patientStatus, heartRate, lastAlertAt, lastAlertLabel],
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
          patientId,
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
      patientId,
      claimedPatientId: mlResult.patientId,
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
