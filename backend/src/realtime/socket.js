import { Server } from "socket.io";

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
 */
export function createSocketGateway(
  httpServer,
  { corsOrigin = "http://localhost:3000", logger = console } = {},
) {
  const io = new Server(httpServer, {
    cors: { origin: corsOrigin },
  });

  io.on("connection", (socket) => {
    logger.log(`[socket] Client connected: ${socket.id}`);

    const auth = socket.handshake.auth ?? {};
    const query = socket.handshake.query ?? {};
    const initialPatientId =
      typeof auth.patientId === "string"
        ? auth.patientId
        : typeof query.patientId === "string"
          ? query.patientId
          : null;

    if (initialPatientId && initialPatientId.trim()) {
      socket.join(`patient:${initialPatientId.trim()}`);
    }

    const role =
      typeof auth.role === "string"
        ? auth.role
        : typeof query.role === "string"
          ? query.role
          : null;

    if (role === "clinician") {
      socket.join("clinician:all");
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
