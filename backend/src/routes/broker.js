import express from "express";
import { requireClinician } from "../auth/middleware.js";
import { DISCLAIMER } from "../config.js";
import { asyncHandler } from "./utils.js";

const DEVICE_OFFLINE_THRESHOLD_SECONDS = 15;

function detectTransport(brokerUrl) {
  if (!brokerUrl) return "TCP";
  try {
    const url = new URL(brokerUrl);
    if (url.protocol === "mqtts:" || url.protocol === "wss:") return "TLS";
    return "TCP (unencrypted)";
  } catch {
    return "TCP";
  }
}

export function createBrokerRouter(
  pool,
  { brokerStatus = () => null, now = Date.now } = {},
) {
  const router = express.Router();

  // GET /api/broker (clinicians only: exposes the broker URL and fleet counts)
  router.get(
    "/",
    requireClinician,
    asyncHandler(async (_req, res) => {
      const status = typeof brokerStatus === "function" ? brokerStatus() : null;
      const result = await pool.query(`
        SELECT id, last_seen_at
        FROM devices
      `);

      const nowMs = now();
      let connectedClients = 0;
      for (const row of result.rows) {
        if (!row.last_seen_at) continue;
        const seenMs = new Date(row.last_seen_at).getTime();
        if (!Number.isNaN(seenMs)) {
          const diffSeconds = Math.max(0, (nowMs - seenMs) / 1000);
          if (diffSeconds <= DEVICE_OFFLINE_THRESHOLD_SECONDS) {
            connectedClients += 1;
          }
        }
      }

      const brokerUrl = status?.brokerUrl ?? "";
      res.json({
        online: Boolean(status?.connected),
        brokerUrl,
        qos: 0,
        transport: detectTransport(brokerUrl),
        connectedClients,
        totalClients: result.rows.length,
        lastMessageAt: status?.lastMessageAt ?? null,
        messageCount: status?.messageCount ?? 0,
        disclaimer: DISCLAIMER,
      });
    }),
  );

  return router;
}
