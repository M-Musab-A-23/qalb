import cors from "cors";
import express from "express";
import { DISCLAIMER } from "./config.js";
import { checkDbHealth } from "./db/pool.js";

export function createApp({ pool, corsOrigin = "http://localhost:3000" }) {
  const app = express();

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

  app.use((_req, res) => {
    res.status(404).json({
      error: "Not found",
      disclaimer: DISCLAIMER,
    });
  });

  return app;
}
