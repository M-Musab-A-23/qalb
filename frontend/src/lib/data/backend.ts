import { notifyUnauthorized, readToken } from "@/lib/auth/token";
import type { NewAnalysis, StoredAnalysis } from "./analyses";
import type { AlertItem, BrokerStatus, Device, Patient } from "@/lib/mock";

export const DEFAULT_BACKEND_URL = "http://localhost:4000";
const REQUEST_TIMEOUT_MS = 8000;

export function getBackendUrl(): string {
  const configured = process.env.NEXT_PUBLIC_BACKEND_URL?.trim();
  const base = configured || DEFAULT_BACKEND_URL;
  return base.replace(/\/+$/, "");
}

export class BackendError extends Error {
  readonly status: number | null;
  readonly unavailable: boolean;

  constructor(
    message: string,
    options: { status?: number | null; unavailable?: boolean } = {},
  ) {
    super(message);
    this.name = "BackendError";
    this.status = options.status ?? null;
    this.unavailable = options.unavailable ?? false;
  }
}

export type EcgBatch = {
  id: number;
  patientId: string;
  deviceId: string;
  ts: number;
  fs: number;
  seq: number;
  t0?: number | null;
  streamId?: string | null;
  samples: number[];
};

function formatLocalClock(iso: string | undefined, fallback: string): string {
  if (!iso) return fallback;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return fallback;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function mapAlertItem(alert: AlertItem): AlertItem {
  return {
    ...alert,
    time: formatLocalClock(alert.createdAt, alert.time),
  };
}

export type BackendAnalysisRecord = {
  id: string;
  /** Account that saved the analysis. */
  ownerId: string | null;
  /** True when the signed-in account owns it (and so may delete it). */
  mine?: boolean;
  patientId: string | null;
  fileName: string;
  createdAt: string;
  result: StoredAnalysis["result"];
  signal: StoredAnalysis["signal"];
  signalUrl: string | null;
};

function mapAnalysisRecord(
  row: BackendAnalysisRecord,
  fallbackUserId = "",
): StoredAnalysis {
  return {
    id: row.id,
    userId: row.ownerId ?? fallbackUserId,
    fileName: row.fileName,
    createdAt: row.createdAt,
    result: row.result,
    signal: row.signal ?? null,
    signalUrl: row.signalUrl ?? null,
  };
}

function authHeader(): Record<string, string> {
  const token = readToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function requestJson<T>(
  path: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const url = `${getBackendUrl()}${path}`;
  const controller = init.signal ? null : new AbortController();
  const timer = controller
    ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    : null;

  try {
    const response = await fetchImpl(url, {
      ...init,
      cache: "no-store",
      signal: init.signal ?? controller?.signal,
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...authHeader(),
        ...init.headers,
      },
    });

    if (response.status === 401) notifyUnauthorized();

    if (!response.ok) {
      let message = `Backend request failed with status ${response.status}`;
      try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body.error === "string" && body.error.trim()) {
          message = body.error;
        }
      } catch {
        // Ignore non-JSON error bodies.
      }
      throw new BackendError(message, {
        status: response.status,
        unavailable: response.status >= 502,
      });
    }

    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof BackendError) throw error;
    throw new BackendError("Backend service is unreachable.", {
      unavailable: true,
    });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export async function fetchPatients(fetchImpl?: typeof fetch): Promise<Patient[]> {
  const data = await requestJson<{ patients: Patient[] }>("/api/patients", {}, fetchImpl);
  return data.patients;
}

export async function fetchPatient(
  id: string,
  fetchImpl?: typeof fetch,
): Promise<Patient> {
  const data = await requestJson<{ patient: Patient }>(
    `/api/patients/${encodeURIComponent(id)}`,
    {},
    fetchImpl,
  );
  return data.patient;
}

export async function fetchLatestEcg(
  patientId: string,
  limit = 20,
  fetchImpl?: typeof fetch,
): Promise<EcgBatch[]> {
  const data = await requestJson<{ batches: EcgBatch[] }>(
    `/api/patients/${encodeURIComponent(patientId)}/ecg/latest?limit=${limit}`,
    {},
    fetchImpl,
  );
  return data.batches;
}

export async function fetchDevices(fetchImpl?: typeof fetch): Promise<Device[]> {
  const data = await requestJson<{ devices: Device[] }>("/api/devices", {}, fetchImpl);
  return data.devices;
}

export async function fetchBrokerStatus(
  fetchImpl?: typeof fetch,
): Promise<BrokerStatus> {
  return requestJson<BrokerStatus>("/api/broker", {}, fetchImpl);
}

export async function fetchAlerts(
  params: { patientId?: string; limit?: number } = {},
  fetchImpl?: typeof fetch,
): Promise<AlertItem[]> {
  const query = new URLSearchParams();
  if (params.patientId) query.set("patientId", params.patientId);
  if (params.limit !== undefined) query.set("limit", String(params.limit));
  const suffix = query.toString() ? `?${query.toString()}` : "";
  const data = await requestJson<{ alerts: AlertItem[] }>(
    `/api/alerts${suffix}`,
    {},
    fetchImpl,
  );
  return data.alerts.map(mapAlertItem);
}

export async function acknowledgeAlertApi(
  id: string,
  fetchImpl?: typeof fetch,
): Promise<AlertItem> {
  const data = await requestJson<{ alert: AlertItem }>(
    `/api/alerts/${encodeURIComponent(id)}/acknowledge`,
    { method: "PATCH" },
    fetchImpl,
  );
  return mapAlertItem(data.alert);
}

export async function fetchAnalysesApi(
  userId: string,
  patientId?: string | null,
  fetchImpl?: typeof fetch,
): Promise<StoredAnalysis[]> {
  const query = new URLSearchParams();
  if (patientId) query.set("patientId", patientId);
  const suffix = query.toString() ? `?${query.toString()}` : "";
  const data = await requestJson<{ analyses: BackendAnalysisRecord[] }>(
    `/api/analyses${suffix}`,
    {},
    fetchImpl,
  );
  return data.analyses.map((row) => mapAnalysisRecord(row, userId));
}

export async function fetchAnalysisByIdApi(
  userId: string,
  id: string,
  fetchImpl?: typeof fetch,
): Promise<StoredAnalysis | null> {
  try {
    const data = await requestJson<{ analysis: BackendAnalysisRecord }>(
      `/api/analyses/${encodeURIComponent(id)}`,
      {},
      fetchImpl,
    );
    return mapAnalysisRecord(data.analysis, userId);
  } catch (error) {
    if (error instanceof BackendError && error.status === 404) return null;
    throw error;
  }
}

export async function saveAnalysisApi(
  userId: string,
  input: NewAnalysis,
  patientId?: string | null,
  fetchImpl?: typeof fetch,
): Promise<StoredAnalysis> {
  const data = await requestJson<{ analysis: BackendAnalysisRecord }>(
    "/api/analyses",
    {
      method: "POST",
      body: JSON.stringify({
        fileName: input.fileName,
        patientId: patientId ?? null,
        result: input.result,
        signal: input.signal,
      }),
    },
    fetchImpl,
  );
  return mapAnalysisRecord(data.analysis, userId);
}

export async function deleteAnalysisApi(
  id: string,
  fetchImpl?: typeof fetch,
): Promise<void> {
  try {
    await requestJson<{ deleted: boolean }>(
      `/api/analyses/${encodeURIComponent(id)}`,
      { method: "DELETE" },
      fetchImpl,
    );
  } catch (error) {
    if (error instanceof BackendError && error.status === 404) return;
    throw error;
  }
}

/** Deletes every analysis the signed-in account owns, in one call. */
export async function clearAnalysesApi(fetchImpl?: typeof fetch): Promise<number> {
  const data = await requestJson<{ deleted: number }>(
    "/api/analyses",
    { method: "DELETE" },
    fetchImpl,
  );
  return data.deleted;
}

/**
 * Pairs a device to a patient (registering it if the server has never seen
 * it), or unpairs it with patientId null. Clinicians only.
 */
export async function setDevicePairingApi(
  deviceId: string,
  patientId: string | null,
  fetchImpl?: typeof fetch,
): Promise<Device> {
  const data = await requestJson<{ device: Device }>(
    `/api/devices/${encodeURIComponent(deviceId)}/pairing`,
    { method: "PUT", body: JSON.stringify({ patientId }) },
    fetchImpl,
  );
  return data.device;
}
