import { loadConfig } from "./config.js";
import { createApp } from "./app.js";
import { createPool } from "./db/pool.js";
import { startMqttSubscriber } from "./mqtt/subscriber.js";

const config = loadConfig();
const pool = createPool(config.databaseUrl);
const app = createApp({ pool, corsOrigin: config.corsOrigin });

const mqttSub = startMqttSubscriber({
  brokerUrl: config.mqttBrokerUrl,
  topic: config.mqttTopicEcgClean,
  pool,
});

const server = app.listen(config.port, () => {
  console.log(`[backend] Listening on http://localhost:${config.port}`);
});

async function shutdown(signal) {
  console.log(`[backend] Received ${signal}, shutting down...`);
  server.close(async () => {
    await mqttSub.close();
    await pool.end();
    process.exit(0);
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
