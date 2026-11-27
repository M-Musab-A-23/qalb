"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { User } from "@/lib/auth";
import {
  acknowledgeAlertApi,
  acknowledgeAllLiveAlerts,
  acknowledgeLiveAlert,
  BackendError,
  fetchAlerts,
  fetchDevices,
  fetchPatients,
  getAlertsFor,
  getDevicesFor,
  getPatientsFor,
  type AlertItem,
  type Device,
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
      setPatients((prev) =>
        prev.map((p) => (p.id === patientId ? { ...p, heartRate } : p)),
      );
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
      const msg = payload as Partial<Device>;
      if (!msg.id) return;
      setDevices((prev) => {
        const exists = prev.some((d) => d.id === msg.id);
        if (!exists) return prev;
        return prev.map((d) =>
          d.id === msg.id
            ? {
                ...d,
                connected: msg.connected ?? d.connected,
                sampleRate: msg.sampleRate ?? d.sampleRate,
                lastMessageSeconds:
                  msg.lastMessageSeconds !== undefined
                    ? msg.lastMessageSeconds
                    : d.lastMessageSeconds,
              }
            : d,
        );
      });
    };
    socket.on("device", onDevice);
    return () => {
      socket.off("device", onDevice);
      cleanup();
    };
  }, [user]);

  return { devices, loading, error, isFallback, refresh };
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
      setRemoteAlerts((prev) =>
        prev.some((a) => a.id === item.id) ? prev : [item, ...prev],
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
