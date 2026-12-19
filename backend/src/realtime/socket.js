import { Server } from "socket.io";
import { canJoinRoom } from "../auth/middleware.js";
import { verifyAccessToken } from "../auth/tokens.js";

function resolveRoom(target) {
  if (typeof target === "string") {
    const trimmed = target.trim();
    if (trimmed === "clinician:all") return trimmed;
    if (trimmed.startsWith("patient:") && trimmed.slice("patient:".length).trim()) {
      return `patient:${trimmed.slice("patient:".length).trim()}`;
    }
    return null;
  }

  if (target && typeof target === "object" && !Array.isArray(target)) {
    if (typeof target.room === "string") {
      return resolveRoom(target.room);
    }
    if (typeof target.patientId === "string" && target.patientId.trim()) {
      return `patient:${target.patientId.trim()}`;
    }
  }

  return null;
}

/**
 * Attach a Socket.IO v4 real-time gateway to an existing Node HTTP server.
 * Every connection must present a valid access token in `auth.token`; the
 * role and patient come from the token, never from the handshake.
 */
export function createSocketGateway(
  httpServer,
  { corsOrigin = "http://localhost:3000", logger = console, jwtSecret } = {},
) {
  if (typeof jwtSecret !== "string" || jwtSecret.length === 0) {
    throw new Error("createSocketGateway: jwtSecret is required");
  }

  const io = new Server(httpServer, {
    cors: { origin: corsOrigin },
  });

  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== "string" || token.length === 0) {
      return next(new Error("unauthorized"));
    }
    try {
      socket.data.user = verifyAccessToken(token, jwtSecret);
      return next();
    } catch {
      return next(new Error("unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const user = socket.data.user;
    logger.log(`[socket] Client connected: ${socket.id} (${user.role} ${user.id})`);

    if (user.role === "clinician") {
      socket.join("clinician:all");
    } else if (user.patientId) {
      socket.join(`patient:${user.patientId}`);
    }

    socket.on("subscribe", (payload, ack) => {
      const room = resolveRoom(payload);
      if (!room) {
        const message = "Invalid subscription target";
        if (typeof ack === "function") {
          ack({ ok: false, error: message });
        } else {
          socket.emit("error", { message });
        }
        return;
      }

      if (!canJoinRoom(user, room)) {
        const message = "Not allowed to subscribe to this room";
        if (typeof ack === "function") {
          ack({ ok: false, error: message });
        } else {
          socket.emit("error", { message });
        }
        return;
      }

      socket.join(room);
      if (typeof ack === "function") {
        ack({ ok: true, room });
      }
    });

    socket.on("unsubscribe", (payload, ack) => {
      const room = resolveRoom(payload);
      if (!room) {
        const message = "Invalid subscription target";
        if (typeof ack === "function") {
          ack({ ok: false, error: message });
        } else {
          socket.emit("error", { message });
        }
        return;
      }

      socket.leave(room);
      if (typeof ack === "function") {
        ack({ ok: true, room });
      }
    });

    socket.on("error", (err) => {
      logger.error(`[socket] Client ${socket.id} error: ${err.message}`);
    });

    socket.on("disconnect", (reason) => {
      logger.log(`[socket] Client ${socket.id} disconnected (${reason})`);
    });
  });

  return {
    io,

    emitEcgBatch(batch) {
      if (!batch || !batch.patientId || !Array.isArray(batch.samples)) {
        return;
      }

      const room = `patient:${batch.patientId}`;
      io.to(room).emit("samples", {
        type: "samples",
        patientId: batch.patientId,
        deviceId: batch.deviceId,
        batchId: batch.batchId ?? null,
        seq: batch.seq,
        ts: batch.ts,
        t0: batch.t0S ?? null,
        streamId: batch.streamId ?? null,
        fs: batch.fs,
        values: batch.samples,
      });

      io.to(room).to("clinician:all").emit("device", {
        id: batch.deviceId,
        patientId: batch.patientId,
        connected: true,
        sampleRate: batch.fs,
        lastMessageSeconds: 0,
        lastSeenAt: new Date(batch.ts).toISOString(),
      });

      io.to(room).to("clinician:all").emit("status", {
        type: "status",
        state: "streaming",
        patientId: batch.patientId,
        deviceId: batch.deviceId,
        ts: batch.ts,
        heartRate: null,
        rhythm: null,
        quality: null,
        nBeats: null,
        warnings: [],
      });
    },

    /** A device that sent data but is not paired: only clinicians hear about it. */
    emitDeviceSeen(device) {
      if (!device || !device.id) return;
      io.to("clinician:all").emit("device", {
        id: device.id,
        patientId: "",
        connected: true,
        sampleRate: device.sampleRate,
        mqttTopic: device.mqttTopic ?? "",
        lastMessageSeconds: 0,
        lastSeenAt: device.lastSeenAt ?? new Date().toISOString(),
      });
    },

    /** A device was paired or unpaired from the UI. */
    emitDeviceUpdated(device) {
      if (!device || !device.id) return;
      let target = io.to("clinician:all");
      if (device.patientId) target = target.to(`patient:${device.patientId}`);
      target.emit("device", device);
    },

    emitAlert(alert) {
      if (!alert || !alert.patientId) {
        return;
      }
      io.to(`patient:${alert.patientId}`).to("clinician:all").emit("alert", alert);
    },

    emitMlResults(result) {
      if (!result || !result.patientId) {
        return;
      }

      const room = `patient:${result.patientId}`;
      io.to(room).to("clinician:all").emit("status", {
        type: "status",
        state: "streaming",
        patientId: result.patientId,
        deviceId: result.deviceId,
        ts: result.ts,
        heartRate: result.heartRate ?? null,
        rhythm: result.rhythm ?? null,
        quality: result.quality ?? null,
        nBeats: result.nBeats ?? null,
        warnings: Array.isArray(result.warnings) ? result.warnings : [],
      });

      if (Array.isArray(result.beats) && result.beats.length > 0) {
        io.to(room).emit("beats", {
          type: "beats",
          patientId: result.patientId,
          deviceId: result.deviceId,
          ts: result.ts,
          streamId: result.streamId ?? null,
          beats: result.beats.map((b) => ({
            t: b.time_s,
            recordT: b.time_s,
            cls: b.class,
            confidence: b.confidence,
          })),
        });
      }

      for (const alert of result.persistedAlerts ?? []) {
        this.emitAlert(alert);
      }
    },

    emitAlertAcknowledged(alert) {
      if (!alert || !alert.patientId) {
        return;
      }
      io.to(`patient:${alert.patientId}`)
        .to("clinician:all")
        .emit("alert:acknowledged", { alert });
    },

    async close() {
      await new Promise((resolve) => {
        io.close(() => resolve());
      });
    },
  };
}
