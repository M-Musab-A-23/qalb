import dotenv from "dotenv";

dotenv.config();

export const DISCLAIMER =
  "QALB is a research and monitoring prototype. It is not a medical device and must not be used for diagnosis or treatment decisions.";

export function loadConfig(env = process.env) {
  const port = Number.parseInt(env.BACKEND_PORT ?? "4000", 10);
  if (Number.isNaN(port) || port <= 0) {
    throw new Error(`Invalid BACKEND_PORT: ${env.BACKEND_PORT}`);
  }

  return {
    port,
    databaseUrl:
      env.DATABASE_URL ?? "postgresql://qalb:qalb@localhost:5432/qalb",
    corsOrigin: env.CORS_ORIGIN ?? "http://localhost:3000",
    mqttBrokerUrl: env.MQTT_BROKER_URL ?? "mqtt://broker.hivemq.com:1883",
    // Optional broker credentials. Unset (or empty) means connect anonymously.
    mqttUsername: env.MQTT_USERNAME?.trim() || null,
    mqttPassword: env.MQTT_PASSWORD || null,
    mqttTopicEcgClean:
      env.MQTT_TOPIC_ECG_CLEAN ?? "qalb/patient/+/ecg/clean",
    mqttTopicMlResults:
      env.MQTT_TOPIC_ML_RESULTS ?? "qalb/patient/+/ml/results",
    mlApiUrl: env.ML_API_URL ?? "http://localhost:8000",
    jwtSecret: env.JWT_SECRET?.trim() || null,
  };
}

/** The secret is required to run the server; refuse to start without it. */
export function requireJwtSecret(config) {
  if (!config.jwtSecret || config.jwtSecret.length < 32) {
    throw new Error(
      "JWT_SECRET must be set in backend/.env and be at least 32 characters. " +
        "Generate one with: node -e \"console.log(require('crypto').randomBytes(48).toString('base64'))\"",
    );
  }
  return config.jwtSecret;
}
