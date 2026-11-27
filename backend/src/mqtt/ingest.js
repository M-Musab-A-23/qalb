/**
 * Persist a validated cleaned ECG batch to PostgreSQL.
 * Upserts patient & device metadata and inserts the batch with
 * ON CONFLICT (patient_id, device_id, seq) DO NOTHING.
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
      `INSERT INTO ecg_batches (patient_id, device_id, ts, fs, seq, samples)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (patient_id, device_id, seq) DO NOTHING
       RETURNING id`,
      [
        batch.patientId,
        batch.deviceId,
        batch.ts,
        batch.fs,
        batch.seq,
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
      sampleCount: batch.samples.length,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
