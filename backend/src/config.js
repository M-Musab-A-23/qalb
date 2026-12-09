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
    mqttTopicEcgClean:
      env.MQTT_TOPIC_ECG_CLEAN ?? "qalb/patient/+/ecg/clean",
    mqttTopicMlResults:
      env.MQTT_TOPIC_ML_RESULTS ?? "qalb/patient/+/ml/results",
    mlApiUrl: env.ML_API_URL ?? "http://localhost:8000",
  };
}
