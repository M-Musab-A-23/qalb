import { fetchLatestEcg, getBackendUrl, type EcgBatch } from "@/lib/data/backend";
import { createFeedHub, subscriptions } from "./emitter";
import { getSharedSocket } from "./socket-client";
import type {
  FeedConnection,
  LiveAlert,
  LiveAlertSeverity,
  LiveBeats,
  LiveFeed,
  LiveTarget,
} from "./types";

export interface SocketLike {
  readonly connected: boolean;
  connect(): unknown;
  emit(event: string, ...args: unknown[]): unknown;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off(event: string, listener: (...args: unknown[]) => void): unknown;
}

export type SocketFeedOptions = {
  backendUrl?: string;
  unavailableAfter?: number;
  createSocket?: (url: string) => SocketLike;
  fetchLatest?: (patientId: string, limit?: number) => Promise<EcgBatch[]>;
};

const DEFAULT_PATIENT_ID = "P-0042";

function mapSeverity(raw: unknown): LiveAlertSeverity {
  if (raw === "high" || raw === "critical") return "high";
  if (raw === "medium" || raw === "warning") return "medium";
  return "low";
}

function normalizeAlert(raw: unknown, t: number): LiveAlert | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === "string" ? item.id : null;
  const message =
    typeof item.message === "string"
      ? item.message
      : typeof item.detail === "string"
        ? item.detail
        : typeof item.title === "string"
          ? item.title
          : null;
  if (!id || !message) return null;

  const alertType =
    typeof item.alertType === "string"
      ? item.alertType
      : typeof item.alert_type === "string"
        ? item.alert_type
        : typeof item.title === "string"
          ? item.title.toLowerCase().replace(/\s+/g, "_")
          : "rhythm_alert";

  return {
    type: "alert",
    id,
    alertType,
    severity: mapSeverity(item.severity),
    confidence: typeof item.confidence === "number" ? item.confidence : 0.85,
    message,
    t: typeof item.t === "number" ? item.t : t,
    endT: typeof item.endT === "number" ? item.endT : t,
    recordT: typeof item.recordT === "number" ? item.recordT : t,
  };
}

/**
 * Real-time LiveFeed backed by the Node.js backend's Socket.IO v4 gateway
 * and hydrated from `GET /api/patients/:id/ecg/latest`.
 */
export function createSocketFeed(options: SocketFeedOptions = {}): LiveFeed {
  const {
    backendUrl = getBackendUrl(),
    unavailableAfter = 2,
    createSocket = (url) => getSharedSocket(url),
    fetchLatest = (patientId, limit = 20) => fetchLatestEcg(patientId, limit),
  } = options;

  const hub = createFeedHub();
  let connection: FeedConnection = {
    state: "idle",
    kind: "socket",
    attempt: 0,
    message: null,
  };
  let active = false;
  let currentPatientId: string | null = null;
  let currentRecord = "";
  let currentStreamId: string | null = null;
  let streamTime = 0;
  let generation = 0;
  let socket: SocketLike | null = null;
  let cleanupListeners: (() => void) | null = null;

  function setConnection(next: Partial<FeedConnection>) {
    const merged = { ...connection, ...next };
    const changed =
      merged.state !== connection.state ||
      merged.attempt !== connection.attempt ||
      merged.message !== connection.message;
    connection = merged;
    if (changed) hub.connection.emit(connection);
  }

  function detach() {
    cleanupListeners?.();
    cleanupListeners = null;
    if (socket && currentPatientId) {
      socket.emit("unsubscribe", { patientId: currentPatientId });
    }
    currentPatientId = null;
  }

  function emitSamplesBatch(
    seq: number,
    fs: number,
    values: number[],
    t0?: number | null,
    streamId?: string | null,
  ) {
    if (values.length === 0 || fs <= 0) return;

    const hasStreamId = typeof streamId === "string" && streamId.length > 0;
    const hasT0 = typeof t0 === "number" && Number.isFinite(t0) && t0 >= 0;

    if (hasStreamId && streamId !== currentStreamId) {
      currentStreamId = streamId;
      streamTime = hasT0 ? t0 : 0;
    } else if (hasT0 && (!hasStreamId || streamId === currentStreamId)) {
      if (t0 < streamTime - 1e-6) {
        return;
      }
    }

    const t = hasT0 ? t0 : streamTime;
    streamTime = t + values.length / fs;
    hub.samples.emit({
      type: "samples",
      seq,
      t,
      recordT: t,
      fs,
      values,
    });
  }

  async function hydrate(patientId: string, mine: number) {
    try {
      const batches = await fetchLatest(patientId, 20);
      if (!active || mine !== generation) return;
      for (const batch of batches) {
        emitSamplesBatch(batch.seq, batch.fs, batch.samples, batch.t0, batch.streamId);
      }
    } catch {
      // Backend may be offline or patient may not exist yet; Socket.IO handles status.
    }
  }

  function attach(target: LiveTarget, mine: number) {
    const patientId = target.patientId ?? DEFAULT_PATIENT_ID;
    currentPatientId = patientId;
    currentRecord = target.record;
    currentStreamId = null;
    streamTime = 0;

    const sock = socket ?? createSocket(backendUrl);
    socket = sock;

    const subscribeRoom = () => {
      if (!active || mine !== generation) return;
      sock.emit("subscribe", { patientId });
    };

    const onConnect = () => {
      if (!active || mine !== generation) return;
      subscribeRoom();
      setConnection({ state: "live", attempt: 0, message: null });
    };

    const onDisconnect = (reason: unknown) => {
      if (!active || mine !== generation) return;
      const attempt = connection.attempt + 1;
      setConnection({
        state: attempt >= unavailableAfter ? "unavailable" : "reconnecting",
        attempt,
        message:
          typeof reason === "string" && reason
            ? `Real-time connection lost (${reason}).`
            : "Real-time connection lost.",
      });
    };

    const onConnectError = (err: unknown) => {
      if (!active || mine !== generation) return;
      const attempt = connection.attempt + 1;
      const detail =
        err instanceof Error && err.message
          ? err.message
          : "The backend Socket.IO server could not be reached.";
      setConnection({
        state: attempt >= unavailableAfter ? "unavailable" : "reconnecting",
        attempt,
        message: detail,
      });
    };

    const onSamples = (payload: unknown) => {
      if (!active || mine !== generation || !payload || typeof payload !== "object") {
        return;
      }
      const msg = payload as Record<string, unknown>;
      if (typeof msg.patientId === "string" && msg.patientId !== patientId) return;
      if (!Array.isArray(msg.values)) return;
      const fs = typeof msg.fs === "number" && msg.fs > 0 ? msg.fs : 120;
      const seq = typeof msg.seq === "number" ? msg.seq : 0;
      const t0 = typeof msg.t0 === "number" ? msg.t0 : null;
      const streamId = typeof msg.streamId === "string" ? msg.streamId : null;
      const values = msg.values.filter((v): v is number => typeof v === "number");
      emitSamplesBatch(seq, fs, values, t0, streamId);
    };

    const onStatus = (payload: unknown) => {
      if (!active || mine !== generation || !payload || typeof payload !== "object") {
        return;
      }
      const msg = payload as Record<string, unknown>;
      if (typeof msg.patientId === "string" && msg.patientId !== patientId) return;
      hub.status.emit({
        type: "status",
        state:
          msg.state === "started" || msg.state === "loop" ? msg.state : "streaming",
        record: typeof msg.record === "string" ? msg.record : currentRecord,
        speed: typeof msg.speed === "number" ? msg.speed : 1,
        t: streamTime,
        recordT: streamTime,
        loop: typeof msg.loop === "number" ? msg.loop : 0,
        heartRate: typeof msg.heartRate === "number" ? msg.heartRate : null,
        rhythm: typeof msg.rhythm === "string" ? msg.rhythm : null,
        quality: typeof msg.quality === "number" ? msg.quality : null,
        nBeats: typeof msg.nBeats === "number" ? msg.nBeats : null,
        warnings: Array.isArray(msg.warnings)
          ? msg.warnings.filter((w): w is string => typeof w === "string")
          : [],
      });
    };

    const onBeats = (payload: unknown) => {
      if (!active || mine !== generation || !payload || typeof payload !== "object") {
        return;
      }
      const msg = payload as Record<string, unknown>;
      if (typeof msg.patientId === "string" && msg.patientId !== patientId) return;
      if (
        typeof msg.streamId === "string" &&
        currentStreamId !== null &&
        msg.streamId !== currentStreamId
      ) {
        return;
      }
      if (Array.isArray(msg.beats)) {
        hub.beats.emit({ type: "beats", beats: msg.beats as LiveBeats["beats"] });
      }
    };

    const onAlert = (payload: unknown) => {
      if (!active || mine !== generation || !payload || typeof payload !== "object") {
        return;
      }
      const msg = payload as Record<string, unknown>;
      if (typeof msg.patientId === "string" && msg.patientId !== patientId) return;
      const alert = normalizeAlert(msg, streamTime);
      if (alert) hub.alerts.emit(alert);
    };

    sock.on("connect", onConnect);
    sock.on("disconnect", onDisconnect);
    sock.on("connect_error", onConnectError);
    sock.on("samples", onSamples);
    sock.on("status", onStatus);
    sock.on("beats", onBeats);
    sock.on("alert", onAlert);

    cleanupListeners = () => {
      sock.off("connect", onConnect);
      sock.off("disconnect", onDisconnect);
      sock.off("connect_error", onConnectError);
      sock.off("samples", onSamples);
      sock.off("status", onStatus);
      sock.off("beats", onBeats);
      sock.off("alert", onAlert);
    };

    if (target.samples !== false) {
      void hydrate(patientId, mine);
    }

    if (sock.connected) {
      onConnect();
    } else {
      sock.connect();
    }
  }

  return {
    connect(target) {
      detach();
      generation += 1;
      active = true;
      setConnection({ state: "connecting", attempt: 0, message: null });
      attach(target, generation);
    },
    disconnect() {
      active = false;
      generation += 1;
      detach();
      setConnection({ state: "idle", attempt: 0, message: null });
    },
    ...subscriptions(hub),
    getConnection: () => connection,
  };
}
