import { describe, expect, it } from "vitest";
import type { User } from "@/lib/auth";
import type { Device } from "@/lib/mock";
import { mergeDeviceEvent } from "./device-events";

const clinician: User = {
  id: "u-1",
  name: "Dr. Ali",
  email: "clinician@demo.qalb",
  role: "clinician",
  demo: true,
  patientId: null,
  deviceId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const patient: User = {
  id: "u-2",
  name: "Sara",
  email: "patient@demo.qalb",
  role: "patient",
  demo: true,
  patientId: "P-0042",
  deviceId: "ESP32-01",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const existing: Device = {
  id: "ESP32-01",
  patientId: "P-0042",
  connected: false,
  firmware: "1.4.2",
  signal: -50,
  lastMessageSeconds: 30,
  mqttTopic: "qalb/patient/P-0042/ecg/clean",
  sampleRate: 120,
};

describe("mergeDeviceEvent", () => {
  it("appends an unknown device for a clinician and flags refresh", () => {
    const result = mergeDeviceEvent(
      [existing],
      { id: "ESP32-99", patientId: "P-0099", connected: true, sampleRate: 120 },
      clinician,
    );
    expect(result.addedUnknown).toBe(true);
    expect(result.devices).toHaveLength(2);
    expect(result.devices[1]).toMatchObject({
      id: "ESP32-99",
      patientId: "P-0099",
      connected: true,
      firmware: "unknown",
    });
  });

  it("ignores an unknown device belonging to another patient", () => {
    const result = mergeDeviceEvent(
      [existing],
      { id: "ESP32-99", patientId: "P-0099", connected: true },
      patient,
    );
    expect(result.addedUnknown).toBe(false);
    expect(result.devices).toEqual([existing]);
  });

  it("replaces fallback mock devices when a real socket event arrives", () => {
    const result = mergeDeviceEvent(
      [existing],
      { id: "ESP32-99", patientId: "P-0042", connected: true },
      patient,
      { replaceOnFallback: true },
    );
    expect(result.addedUnknown).toBe(true);
    expect(result.devices.map((d) => d.id)).toEqual(["ESP32-99"]);
  });

  it("updates an existing device without flagging refresh", () => {
    const result = mergeDeviceEvent(
      [existing],
      { id: "ESP32-01", connected: true, lastMessageSeconds: 0, sampleRate: 120 },
      patient,
    );
    expect(result.addedUnknown).toBe(false);
    expect(result.devices[0]).toMatchObject({
      id: "ESP32-01",
      connected: true,
      lastMessageSeconds: 0,
    });
  });
});
