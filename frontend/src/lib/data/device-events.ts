import type { User } from "@/lib/auth";
import type { Device } from "@/lib/mock";

export type DeviceEventPayload = Partial<Device> & {
  lastSeenAt?: string;
};

/**
 * Merge a live Socket.IO `device` event into the current device list.
 * Unknown in-scope devices are appended immediately and flagged for REST refresh.
 */
export function mergeDeviceEvent(
  prev: Device[],
  msg: DeviceEventPayload,
  user: User,
  options: { replaceOnFallback?: boolean } = {},
): { devices: Device[]; addedUnknown: boolean } {
  if (!msg.id) return { devices: prev, addedUnknown: false };

  const inScope =
    user.role === "clinician" ||
    (user.patientId !== null && msg.patientId === user.patientId);

  const base = options.replaceOnFallback ? [] : prev;
  const exists = base.some((d) => d.id === msg.id);

  if (!exists) {
    if (!inScope) return { devices: base, addedUnknown: false };
    const created: Device = {
      id: msg.id,
      patientId: msg.patientId ?? "",
      connected: msg.connected ?? true,
      firmware: msg.firmware ?? "unknown",
      signal: msg.signal ?? 0,
      lastMessageSeconds: msg.lastMessageSeconds ?? 0,
      mqttTopic: msg.mqttTopic ?? "",
      sampleRate: msg.sampleRate ?? 0,
    };
    return { devices: [...base, created], addedUnknown: true };
  }

  return {
    devices: base.map((d) =>
      d.id === msg.id
        ? {
            ...d,
            patientId: msg.patientId ?? d.patientId,
            connected: msg.connected ?? d.connected,
            sampleRate: msg.sampleRate ?? d.sampleRate,
            lastMessageSeconds:
              msg.lastMessageSeconds !== undefined
                ? msg.lastMessageSeconds
                : d.lastMessageSeconds,
          }
        : d,
    ),
    addedUnknown: false,
  };
}
