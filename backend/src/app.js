import cors from "cors";
import express from "express";
import { createRequireAuth } from "./auth/middleware.js";
import { DISCLAIMER } from "./config.js";
import { checkDbHealth } from "./db/pool.js";
import { createAlertsRouter } from "./routes/alerts.js";
import { createAnalysesRouter } from "./routes/analyses.js";
import { createAuthRouter } from "./routes/auth.js";
import { createBrokerRouter } from "./routes/broker.js";
import { createDevicesRouter } from "./routes/devices.js";
import { createPatientsRouter } from "./routes/patients.js";
import { ApiError, sendError } from "./routes/utils.js";

export function createApp({
  pool,
  jwtSecret,
  corsOrigin = "http://localhost:3000",
  now = Date.now,
  realtime = null,
  brokerStatus = () => null,
}) {
  if (typeof jwtSecret !== "string" || jwtSecret.length === 0) {
    throw new Error("createApp: jwtSecret is required");
  }
  const app = express();
  const requireAuth = createRequireAuth(jwtSecret);

  app.use(cors({ origin: corsOrigin }));
  app.use(express.json({ limit: "2mb" }));

  app.get("/health", async (_req, res) => {
    try {
      const db = await checkDbHealth(pool);
      res.status(200).json({
        status: "ok",
        service: "qalb-backend",
        db,
        disclaimer: DISCLAIMER,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(503).json({
        status: "degraded",
        service: "qalb-backend",
        db: {
          connected: false,
          error: error instanceof Error ? error.message : "Database unavailable",
        },
        disclaimer: DISCLAIMER,
        timestamp: new Date().toISOString(),
      });
    }
  });

  // Public: sign in and register. Everything else under /api needs a token.
  app.use("/api/auth", createAuthRouter(pool, { jwtSecret, requireAuth }));
  app.use("/api", requireAuth);

  app.use("/api/patients", createPatientsRouter(pool));
  app.use("/api/alerts", createAlertsRouter(pool, { realtime }));
  app.use("/api/devices", createDevicesRouter(pool, { now, realtime }));
  app.use("/api/broker", createBrokerRouter(pool, { brokerStatus, now }));
  app.use("/api/analyses", createAnalysesRouter(pool));

  app.use((_req, res) => {
    sendError(res, 404, "Not found");
  });

  app.use((err, _req, res, _next) => {
    if (err instanceof ApiError) {
      return sendError(res, err.status, err.message);
    }
    if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
      return sendError(res, 400, "Invalid JSON payload");
    }
    if (err?.type === "entity.too.large" || err?.status === 413) {
      return sendError(res, 413, "Payload too large");
    }
    if (err?.code === "23505") {
      return sendError(res, 409, "Resource already exists");
    }
    const message = err instanceof Error ? err.message : "Internal server error";
    return sendError(res, 500, message);
  });

  return app;
}
