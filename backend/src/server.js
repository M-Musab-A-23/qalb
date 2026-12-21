import http from "node:http";
import { loadConfig, requireJwtSecret } from "./config.js";
import { createApp } from "./app.js";
import { createPool } from "./db/pool.js";
import { startMqttSubscriber } from "./mqtt/subscriber.js";
import { createSocketGateway } from "./realtime/socket.js";

const config = loadConfig();
const jwtSecret = requireJwtSecret(config);
const pool = createPool(config.databaseUrl);
const httpServer = http.createServer();
const realtime = createSocketGateway(httpServer, {
  corsOrigin: config.corsOrigin,
  jwtSecret,
});
let mqttSub = null;
const app = createApp({
  pool,
  jwtSecret,
  corsOrigin: config.corsOrigin,
  realtime,
  brokerStatus: () => mqttSub?.status() ?? null,
});

httpServer.on("request", app);

mqttSub = startMqttSubscriber({
  brokerUrl: config.mqttBrokerUrl,
  username: config.mqttUsername,
  password: config.mqttPassword,
  topic: config.mqttTopicEcgClean,
  mlResultsTopic: config.mqttTopicMlResults,
  pool,
  onBatchPersisted: (persisted) => realtime.emitEcgBatch(persisted),
  onMlResultsPersisted: (persisted) => realtime.emitMlResults(persisted),
  onDeviceSeen: (device) => realtime.emitDeviceSeen(device),
});

httpServer.listen(config.port, () => {
  console.log(`[backend] Listening on http://localhost:${config.port}`);
});

let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[backend] Received ${signal}, shutting down...`);
  httpServer.close(async () => {
    await mqttSub.close();
    await realtime.close();
    await pool.end();
    process.exit(0);
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
