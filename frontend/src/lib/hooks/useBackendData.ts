"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { User } from "@/lib/auth";
import {
  acknowledgeAlertApi,
  acknowledgeAllLiveAlerts,
  acknowledgeLiveAlert,
  BackendError,
  fetchAlerts,
  fetchBrokerStatus,
  fetchDevices,
  fetchPatients,
  getAlertsFor,
  getBrokerStatus,
  getDevicesFor,
  getPatientsFor,
  mapAlertItem,
  mergeDeviceEvent,
  type AlertItem,
  type BrokerStatus,
  type Device,
  type DeviceEventPayload,
  type Patient,
} from "@/lib/data";
import { scopeAlerts, scopeDevices, scopePatients } from "@/lib/data/scope";
import { getSharedSocket } from "@/lib/live/socket-client";
import { useLiveAlerts } from "./useAlerts";

function subscribeSocketRoom(user: User) {
  const socket = getSharedSocket();
  const room =
    user.role === "clinician"
      ? "clinician:all"
      : user.patientId
        ? `patient:${user.patientId}`
        : null;

  const join = () => {
    if (room) socket.emit("subscribe", room);
  };

  if (socket.connected) {
    join();
  } else {
    socket.connect();
  }
  socket.on("connect", join);

  return {
    socket,
    cleanup: () => {
      socket.off("connect", join);
      if (room && socket.connected) {
        socket.emit("unsubscribe", room);
      }
    },
  };
}

export function usePatients(user: User) {
  const [patients, setPatients] = useState<Patient[]>(() => getPatientsFor(user));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isFallback, setIsFallback] = useState(false);
  const [version, setVersion] = useState(0);
  const requestedPatientIds = useRef<Set<string>>(new Set());

  const refresh = useCallback(() => {
    setLoading(true);
    setVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    let active = true;
    void fetchPatients()
      .then((list) => {
        if (!active) return;
        setPatients(scopePatients(user, list));
        setError(null);
        setIsFallback(false);
      })
      .catch((caught) => {
        if (!active) return;
        setPatients(getPatientsFor(user));
        setIsFallback(true);
        setError(
          caught instanceof BackendError && caught.unavailable
            ? "Backend is offline. Showing demo patient roster."
            : "Could not load patients from backend.",
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user, version]);

  useEffect(() => {
    const { socket, cleanup } = subscribeSocketRoom(user);
    const onStatus = (payload: unknown) => {
      if (!payload || typeof payload !== "object") return;
      const msg = payload as Record<string, unknown>;
      const patientId = typeof msg.patientId === "string" ? msg.patientId : null;
      const heartRate = typeof msg.heartRate === "number" ? msg.heartRate : null;
      if (!patientId || heartRate === null) return;
      setPatients((prev) => {
        const exists = prev.some((p) => p.id === patientId);
        if (!exists) {
          if (user.role === "clinician" && !requestedPatientIds.current.has(patientId)) {
            requestedPatientIds.current.add(patientId);
            setVersion((v) => v + 1);
          }
          return prev;
        }
        return prev.map((p) => (p.id === patientId ? { ...p, heartRate } : p));
      });
    };
    const onAlert = (payload: unknown) => {
      if (!payload || typeof payload !== "object") return;
      const msg = payload as Partial<AlertItem>;
      if (!msg.patientId) return;
      setPatients((prev) =>
        prev.map((p) =>
          p.id === msg.patientId
            ? {
                ...p,
                status: msg.severity ?? p.status,
                lastAlertTime: msg.time ?? p.lastAlertTime,
                lastAlertLabel: msg.title ?? p.lastAlertLabel,
              }
            : p,
        ),
      );
    };
    socket.on("status", onStatus);
    socket.on("alert", onAlert);
    return () => {
      socket.off("status", onStatus);
      socket.off("alert", onAlert);
      cleanup();
    };
  }, [user]);

  return { patients, loading, error, isFallback, refresh };
}

export function useDevices(user: User) {
  const [devices, setDevices] = useState<Device[]>(() => getDevicesFor(user));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isFallback, setIsFallback] = useState(false);
  const [version, setVersion] = useState(0);
  const requestedDeviceIds = useRef<Set<string>>(new Set());
  const lastSeenMap = useRef<Map<string, number>>(new Map());
  const isFallbackRef = useRef(isFallback);

  useEffect(() => {
    isFallbackRef.current = isFallback;
  }, [isFallback]);

  const refresh = useCallback(() => {
    setLoading(true);
    setVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    let active = true;
    void fetchDevices()
      .then((list) => {
        if (!active) return;
        setDevices(scopeDevices(user, list));
        setError(null);
        setIsFallback(false);
      })
      .catch((caught) => {
        if (!active) return;
        setDevices(getDevicesFor(user));
        setIsFallback(true);
        setError(
          caught instanceof BackendError && caught.unavailable
            ? "Backend is offline. Showing demo device roster."
            : "Could not load devices from backend.",
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user, version]);

  useEffect(() => {
    const { socket, cleanup } = subscribeSocketRoom(user);
    const onDevice = (payload: unknown) => {
      if (!payload || typeof payload !== "object") return;
      const msg = payload as DeviceEventPayload;
      if (!msg.id) return;
      const seenMs = msg.lastSeenAt ? new Date(msg.lastSeenAt).getTime() : Date.now();
      if (!Number.isNaN(seenMs)) {
        lastSeenMap.current.set(msg.id, seenMs);
      }
      const wasFallback = isFallbackRef.current;
      let shouldRefresh = false;
      setDevices((prev) => {
        const result = mergeDeviceEvent(prev, msg, user, {
          replaceOnFallback: wasFallback,
        });
        if (result.addedUnknown && !requestedDeviceIds.current.has(msg.id!)) {
          requestedDeviceIds.current.add(msg.id!);
          shouldRefresh = true;
        }
        return result.devices;
      });
      if (wasFallback) {
        isFallbackRef.current = false;
        setIsFallback(false);
        shouldRefresh = true;
      }
      if (shouldRefresh) {
        setVersion((v) => v + 1);
      }
    };
    socket.on("device", onDevice);

    const timer = setInterval(() => {
      const nowMs = Date.now();
      setDevices((prev) => {
        let changed = false;
        const next = prev.map((d) => {
          const seenAt = lastSeenMap.current.get(d.id);
          if (seenAt !== undefined && d.connected && nowMs - seenAt > 15_000) {
            changed = true;
            return { ...d, connected: false };
          }
          return d;
        });
        return changed ? next : prev;
      });
    }, 5000);

    return () => {
      clearInterval(timer);
      socket.off("device", onDevice);
      cleanup();
    };
  }, [user]);

  return { devices, loading, error, isFallback, refresh };
}

/**
 * Poll GET /api/broker. The route is clinician-only, so callers pass
 * `enabled: false` for other roles and no request is sent.
 */
export function useBrokerStatus({
  enabled = true,
  pollIntervalMs = 5000,
}: { enabled?: boolean; pollIntervalMs?: number } = {}) {
  const [broker, setBroker] = useState<BrokerStatus>(() => getBrokerStatus());
  const [isFallback, setIsFallback] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;

    const load = () => {
      void fetchBrokerStatus()
        .then((status) => {
          if (!active) return;
          setBroker(status);
          setIsFallback(false);
        })
        .catch(() => {
          if (!active) return;
          setBroker(getBrokerStatus());
          setIsFallback(true);
        });
    };

    load();
    const timer = setInterval(load, pollIntervalMs);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [enabled, pollIntervalMs]);

  return { broker, isFallback };
}

export function useBackendAlerts(user: User) {
  const [remoteAlerts, setRemoteAlerts] = useState<AlertItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isFallback, setIsFallback] = useState(false);
  const [version, setVersion] = useState(0);
  const live = useLiveAlerts();

  const refresh = useCallback(() => {
    setLoading(true);
    setVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    let active = true;
    void fetchAlerts({
      patientId: user.role === "patient" ? (user.patientId ?? undefined) : undefined,
    })
      .then((list) => {
        if (!active) return;
        setRemoteAlerts(scopeAlerts(user, list));
        setError(null);
        setIsFallback(false);
      })
      .catch((caught) => {
        if (!active) return;
        setRemoteAlerts(getAlertsFor(user));
        setIsFallback(true);
        setError(
          caught instanceof BackendError && caught.unavailable
            ? "Backend is offline. Showing demo alerts."
            : "Could not load alerts from backend.",
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user, version]);

  useEffect(() => {
    const { socket, cleanup } = subscribeSocketRoom(user);
    const onAlert = (payload: unknown) => {
      if (!payload || typeof payload !== "object") return;
      const item = payload as AlertItem;
      if (!item.id || !item.patientId) return;
      if (user.role === "patient" && item.patientId !== user.patientId) return;
      const normalized = mapAlertItem(item);
      setRemoteAlerts((prev) =>
        prev.some((a) => a.id === normalized.id) ? prev : [normalized, ...prev],
      );
    };
    const onAcknowledged = (payload: unknown) => {
      if (!payload || typeof payload !== "object") return;
      const { alert } = payload as { alert?: AlertItem };
      if (!alert?.id) return;
      setRemoteAlerts((prev) =>
        prev.map((a) => (a.id === alert.id ? { ...a, acknowledged: true } : a)),
      );
    };
    socket.on("alert", onAlert);
    socket.on("alert:acknowledged", onAcknowledged);
    return () => {
      socket.off("alert", onAlert);
      socket.off("alert:acknowledged", onAcknowledged);
      cleanup();
    };
  }, [user]);

  const alerts = useMemo(() => {
    const seen = new Set(remoteAlerts.map((a) => a.id));
    const scopedLive = scopeAlerts(user, live).filter((a) => !seen.has(a.id));
    return [...scopedLive, ...remoteAlerts];
  }, [user, live, remoteAlerts]);

  const acknowledge = useCallback(
    async (id: string) => {
      if (live.some((a) => a.id === id)) {
        acknowledgeLiveAlert(id);
        return;
      }
      setRemoteAlerts((prev) =>
        prev.map((a) => (a.id === id ? { ...a, acknowledged: true } : a)),
      );
      if (isFallback) return;
      try {
        await acknowledgeAlertApi(id);
      } catch {
        setRemoteAlerts((prev) =>
          prev.map((a) => (a.id === id ? { ...a, acknowledged: false } : a)),
        );
      }
    },
    [live, isFallback],
  );

  const acknowledgeAll = useCallback(async () => {
    acknowledgeAllLiveAlerts();
    const unacked = remoteAlerts.filter((a) => !a.acknowledged);
    setRemoteAlerts((prev) => prev.map((a) => ({ ...a, acknowledged: true })));
    if (isFallback || unacked.length === 0) return;
    await Promise.allSettled(unacked.map((a) => acknowledgeAlertApi(a.id)));
  }, [remoteAlerts, isFallback]);

  return { alerts, loading, error, isFallback, acknowledge, acknowledgeAll, refresh };
}
