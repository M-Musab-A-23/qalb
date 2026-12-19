import mqtt from "mqtt";
import { persistCleanEcgBatch, persistMlResults } from "./ingest.js";
import {
  MessageValidationError,
  parseCleanEcgMessage,
  parseMlResultsMessage,
} from "./validate.js";

/**
 * Connect to MQTT broker, subscribe to cleaned ECG batches (and optionally ML results),
 * validate, and store in PostgreSQL.
 */
export function startMqttSubscriber({
  brokerUrl,
  topic,
  mlResultsTopic = null,
  pool,
  logger = console,
  connectFn = mqtt.connect,
  onBatchPersisted = null,
  onMlResultsPersisted = null,
}) {
  const client = connectFn(brokerUrl, {
    clientId: `qalb-backend-${process.pid}`,
    reconnectPeriod: 3000,
    connectTimeout: 10_000,
  });

  let connected = false;
  let lastMessageAt = null;
  let messageCount = 0;

  client.on("connect", () => {
    connected = true;
    logger.log(`[mqtt] Connected to ${brokerUrl}; subscribing to ${topic}`);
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

  client.on("message", async (receivedTopic, payload) => {
    lastMessageAt = new Date().toISOString();
    messageCount += 1;
    try {
      if (receivedTopic.endsWith("/ml/results")) {
        const mlResult = parseMlResultsMessage(payload);
        const persisted = await persistMlResults(pool, mlResult);
        logger.log(
          `[mqtt] Stored ML result patient=${persisted.patientId} hr=${persisted.heartRate} rhythm=${persisted.rhythm} alerts=${persisted.persistedAlerts.length}`,
        );
        if (typeof onMlResultsPersisted === "function") {
          onMlResultsPersisted(persisted);
        }
        return;
      }

      const batch = parseCleanEcgMessage(payload);
      const result = await persistCleanEcgBatch(pool, batch, receivedTopic);
      if (result.inserted) {
        logger.log(
          `[mqtt] Stored batch id=${result.batchId} patient=${result.patientId} device=${result.deviceId} seq=${result.seq} samples=${result.sampleCount}`,
        );
        if (typeof onBatchPersisted === "function") {
          onBatchPersisted({
            ...batch,
            batchId: result.batchId,
          });
        }
      } else {
        logger.log(
          `[mqtt] Skipped duplicate batch patient=${result.patientId} device=${result.deviceId} bootId=${result.bootId ?? ""} seq=${result.seq}`,
        );
      }
    } catch (error) {
      if (error instanceof MessageValidationError) {
        logger.warn(`[mqtt] Dropping invalid message on ${receivedTopic}: ${error.message}`);
      } else {
        logger.error(`[mqtt] Failed to process message on ${receivedTopic}: ${error.message}`);
      }
    }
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
    async close() {
      connected = false;
      await new Promise((resolve) => {
        client.end(false, {}, () => resolve());
      });
    },
  };
}
