import mqtt from "mqtt";
import { persistCleanEcgBatch, persistMlResults } from "./ingest.js";
import { createKeyedQueue } from "./queue.js";
import {
  MessageValidationError,
  parseCleanEcgMessage,
  parseMlResultsMessage,
} from "./validate.js";

/**
 * Options for mqtt.connect(). Credentials are added only when a username is
 * set, so without MQTT_USERNAME the client connects anonymously as before.
 */
export function buildConnectOptions({ clientId, username = null, password = null }) {
  const options = {
    clientId,
    reconnectPeriod: 3000,
    connectTimeout: 10_000,
  };
  if (username) {
    options.username = username;
    if (password) {
      options.password = password;
    }
  }
  return options;
}

/**
 * Connect to MQTT broker, subscribe to cleaned ECG batches (and optionally ML results),
 * validate, and store in PostgreSQL.
 */
export function startMqttSubscriber({
  brokerUrl,
  username = null,
  password = null,
  topic,
  mlResultsTopic = null,
  pool,
  logger = console,
  connectFn = mqtt.connect,
  onBatchPersisted = null,
  onMlResultsPersisted = null,
  onDeviceSeen = null,
}) {
  const client = connectFn(
    brokerUrl,
    buildConnectOptions({ clientId: `qalb-backend-${process.pid}`, username, password }),
  );

  let connected = false;
  // Log pairing problems once per device instead of on every batch.
  const warnedDevices = new Set();
  function warnOnce(key, message) {
    if (warnedDevices.has(key)) return;
    warnedDevices.add(key);
    logger.warn(message);
  }
  let lastMessageAt = null;
  let messageCount = 0;

  client.on("connect", () => {
    connected = true;
    logger.log(
      `[mqtt] Connected to ${brokerUrl} ${username ? `as ${username}` : "anonymously"}; subscribing to ${topic}`,
    );
    client.subscribe(topic, { qos: 0 }, (err) => {
      if (err) {
        logger.error(`[mqtt] Subscribe error for ${topic}: ${err.message}`);
      }
    });
    if (mlResultsTopic) {
      logger.log(`[mqtt] Subscribing to ${mlResultsTopic}`);
      client.subscribe(mlResultsTopic, { qos: 0 }, (err) => {
        if (err) {
          logger.error(`[mqtt] Subscribe error for ${mlResultsTopic}: ${err.message}`);
        }
      });
    }
  });

  client.on("reconnect", () => {
    logger.log(`[mqtt] Reconnecting to ${brokerUrl}...`);
  });

  client.on("close", () => {
    connected = false;
  });

  client.on("offline", () => {
    connected = false;
  });

  client.on("error", (err) => {
    connected = false;
    logger.error(`[mqtt] Client error: ${err.message}`);
  });

  // Messages from one device are handled one at a time, in arrival order, so
  // batches are stored and broadcast in the order the device sent them.
  // Different devices are still processed in parallel.
  const deviceQueue = createKeyedQueue({
    onError: (error, deviceId) => {
      logger.error(`[mqtt] Failed to process message from device ${deviceId}: ${error.message}`);
    },
  });

  async function handleMlResults(mlResult) {
    const persisted = await persistMlResults(pool, mlResult);
    if (persisted === null) {
      warnOnce(
        `ml-unpaired:${mlResult.deviceId}`,
        `[mqtt] Ignoring ML results from unpaired device ${mlResult.deviceId}`,
      );
      return;
    }
    logger.log(
      `[mqtt] Stored ML result patient=${persisted.patientId} hr=${persisted.heartRate} rhythm=${persisted.rhythm} alerts=${persisted.persistedAlerts.length}`,
    );
    if (typeof onMlResultsPersisted === "function") {
      onMlResultsPersisted(persisted);
    }
  }

  async function handleCleanEcg(batch, receivedTopic) {
    const result = await persistCleanEcgBatch(pool, batch, receivedTopic);
    if (result.unpaired) {
      warnOnce(
        `unpaired:${result.deviceId}`,
        `[mqtt] Device ${result.deviceId} is not paired to a patient; its data is not stored ` +
          `(message claimed patient ${result.claimedPatientId}). Pair it from the Devices page.`,
      );
      if (typeof onDeviceSeen === "function") {
        onDeviceSeen({
          id: result.deviceId,
          sampleRate: batch.fs,
          mqttTopic: receivedTopic,
          lastSeenAt: result.lastSeenAt,
        });
      }
      return;
    }
    warnedDevices.delete(`unpaired:${result.deviceId}`);
    warnedDevices.delete(`ml-unpaired:${result.deviceId}`);
    if (result.claimedPatientId !== result.patientId) {
      warnOnce(
        `mismatch:${result.deviceId}:${result.patientId}`,
        `[mqtt] Device ${result.deviceId} claims patient ${result.claimedPatientId} but is paired ` +
          `to ${result.patientId}; using the pairing.`,
      );
    }
    if (result.inserted) {
      logger.log(
        `[mqtt] Stored batch id=${result.batchId} patient=${result.patientId} device=${result.deviceId} seq=${result.seq} samples=${result.sampleCount}`,
      );
      if (typeof onBatchPersisted === "function") {
        onBatchPersisted({
          ...batch,
          patientId: result.patientId,
          batchId: result.batchId,
        });
      }
    } else {
      logger.log(
        `[mqtt] Skipped duplicate batch patient=${result.patientId} device=${result.deviceId} bootId=${result.bootId ?? ""} seq=${result.seq}`,
      );
    }
  }

  client.on("message", (receivedTopic, payload) => {
    lastMessageAt = new Date().toISOString();
    messageCount += 1;
    let deviceId;
    let task;
    try {
      if (receivedTopic.endsWith("/ml/results")) {
        const mlResult = parseMlResultsMessage(payload);
        deviceId = mlResult.deviceId;
        task = () => handleMlResults(mlResult);
      } else {
        const batch = parseCleanEcgMessage(payload);
        deviceId = batch.deviceId;
        task = () => handleCleanEcg(batch, receivedTopic);
      }
    } catch (error) {
      if (error instanceof MessageValidationError) {
        logger.warn(`[mqtt] Dropping invalid message on ${receivedTopic}: ${error.message}`);
      } else {
        logger.error(`[mqtt] Failed to process message on ${receivedTopic}: ${error.message}`);
      }
      return;
    }
    deviceQueue.push(deviceId, task);
  });

  return {
    client,
    status() {
      return {
        connected,
        brokerUrl,
        lastMessageAt,
        messageCount,
      };
    },
    /** Resolves once every message received so far has been processed. */
    idle() {
      return deviceQueue.idle();
    },
    async close() {
      connected = false;
      await new Promise((resolve) => {
        client.end(false, {}, () => resolve());
      });
      // Let messages that already arrived finish before the pool is closed.
      await deviceQueue.idle();
    },
  };
}
