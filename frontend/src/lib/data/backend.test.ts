import { describe, expect, it } from "vitest";
import { offlineDemoResult } from "@/lib/analysis/demo";
import {
  acknowledgeAlertApi,
  BackendError,
  deleteAnalysisApi,
  fetchAlerts,
  fetchAnalysesApi,
  fetchDevices,
  fetchLatestEcg,
  fetchPatients,
  saveAnalysisApi,
} from "./backend";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("backend REST client", () => {
  it("fetches patients, devices, alerts, and latest ECG batches", async () => {
    const patients = [
      {
        id: "P-0042",
        record: "233",
        status: "normal",
        heartRate: 72,
        deviceId: "ESP32-01",
        lastAlertTime: null,
        lastAlertLabel: null,
      },
    ];
    const devices = [
      {
        id: "ESP32-01",
        patientId: "P-0042",
        connected: true,
        firmware: "1.0.0",
        signal: -54,
        lastMessageSeconds: 0.4,
        mqttTopic: "qalb/patient/P-0042/ecg",
        sampleRate: 120,
      },
    ];
    const alerts = [
      {
        id: "a-1",
        severity: "warning",
        title: "Ventricular couplet",
        patientId: "P-0042",
        detail: "Two consecutive V beats",
        note: "From edge",
        deviceId: "ESP32-01",
        time: "12:00:00",
        acknowledged: false,
      },
    ];
    const batches = [
      {
        id: 1,
        patientId: "P-0042",
        deviceId: "ESP32-01",
        ts: 1730000000000,
        fs: 120,
        seq: 0,
        samples: [0.1, 0.2],
      },
    ];

    expect(await fetchPatients(async () => jsonResponse({ patients }))).toEqual(
      patients,
    );
    expect(await fetchDevices(async () => jsonResponse({ devices }))).toEqual(
      devices,
    );
    expect(await fetchAlerts({}, async () => jsonResponse({ alerts }))).toEqual(
      alerts,
    );
    expect(
      await fetchLatestEcg("P-0042", 10, async () => jsonResponse({ batches })),
    ).toEqual(batches);
  });

  it("acknowledges alerts and manages analyses", async () => {
    const acked = {
      id: "a-1",
      severity: "warning",
      title: "Ventricular couplet",
      patientId: "P-0042",
      detail: "Two consecutive V beats",
      note: "",
      deviceId: "ESP32-01",
      time: "12:00:00",
      acknowledged: true,
    };
    expect(
      await acknowledgeAlertApi("a-1", async () => jsonResponse({ alert: acked })),
    ).toEqual(acked);

    const analysisRow = {
      id: "an-1",
      ownerId: "u-1",
      mine: true,
      patientId: "P-0042",
      fileName: "sample.csv",
      createdAt: "2026-01-01T00:00:00.000Z",
      result: offlineDemoResult("normal"),
      signal: { fs: 360, samples: [0.1, 0.2] },
      signalUrl: null,
    };
    const saved = await saveAnalysisApi(
      "u-1",
      {
        fileName: "sample.csv",
        result: analysisRow.result,
        signal: analysisRow.signal,
      },
      "P-0042",
      async () => jsonResponse({ analysis: analysisRow }, 201),
    );
    expect(saved.id).toBe("an-1");
    // userId is the owning account, never the patient the analysis is about.
    expect(saved.userId).toBe("u-1");

    const listed = await fetchAnalysesApi("u-1", null, async () =>
      jsonResponse({ analyses: [{ ...analysisRow, ownerId: "someone-else" }] }),
    );
    expect(listed[0].userId).toBe("someone-else");

    await expect(
      deleteAnalysisApi("an-1", async () => jsonResponse({ error: "Not found" }, 404)),
    ).resolves.toBeUndefined();
  });

  it("marks network failures as unavailable and HTTP errors with status", async () => {
    await expect(
      fetchPatients(async () => {
        throw new TypeError("Failed to fetch");
      }),
    ).rejects.toMatchObject({
      name: "BackendError",
      unavailable: true,
    });

    await expect(
      fetchPatients(async () => jsonResponse({ error: "Bad request" }, 400)),
    ).rejects.toMatchObject({
      name: "BackendError",
      status: 400,
      unavailable: false,
      message: "Bad request",
    });

    const err = new BackendError("Down", { unavailable: true });
    expect(err.unavailable).toBe(true);
  });
});
