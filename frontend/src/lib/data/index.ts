// Data access for the whole app. Everything is simulated for now; to use the
// real API, replace the bodies of these functions and keep the signatures.
import type { User } from "@/lib/auth";
import { createBrowserStore } from "@/lib/auth/storage";
import {
  createAnalysisStore,
  type AnalysisStore,
  type NewAnalysis,
  type StoredAnalysis,
} from "./analyses";
import {
  BackendError,
  deleteAnalysisApi,
  fetchAnalysesApi,
  fetchAnalysisByIdApi,
  saveAnalysisApi,
} from "./backend";
import {
  createLiveAlertStore,
  type LiveAlertInput,
  type LiveAlertStore,
} from "./live-alerts";
import { scopeAlerts, scopeDevices, scopePatients } from "./scope";
import {
  baselineVitals,
  computeAlertStats,
  createEcgGenerator,
  mockAlerts,
  mockBrokerStatus,
  mockDevices,
  mockHeartRateTrend,
  mockPatients,
  nextVitals,
  type AlertItem,
  type AlertSource,
  type AlertStats,
  type BrokerStatus,
  type Device,
  type EcgGenerator,
  type LiveVitals,
  type Patient,
  type TrendPoint,
} from "@/lib/mock";

export type {
  AlertItem,
  AlertSource,
  AlertStats,
  BrokerStatus,
  Device,
  EcgGenerator,
  LiveVitals,
  Patient,
  TrendPoint,
};
export { ECG_SAMPLE_RATE } from "@/lib/mock";
export { HistoryStorageError } from "./analyses";
export type { NewAnalysis, StoredAnalysis, StoredSignal } from "./analyses";
export {
  acknowledgeAlertApi,
  BackendError,
  fetchAlerts,
  fetchBrokerStatus,
  fetchDevices,
  fetchLatestEcg,
  fetchPatient,
  fetchPatients,
  getBackendUrl,
  mapAlertItem,
  setDevicePairingApi,
  type EcgBatch,
} from "./backend";
export { mergeDeviceEvent, type DeviceEventPayload } from "./device-events";
export { SOURCE_LABELS, alertTitle, filterLiveAlerts, severityStatus } from "./live-alerts";
export type { LiveAlertInput } from "./live-alerts";

export function getPatients(): Patient[] {
  return mockPatients;
}

export function getDevices(): Device[] {
  return mockDevices;
}

export function getAlerts(): AlertItem[] {
  return mockAlerts;
}

export function getAlertStats(alerts: AlertItem[] = mockAlerts): AlertStats {
  return computeAlertStats(alerts);
}

export function getBrokerStatus(): BrokerStatus {
  return mockBrokerStatus;
}

export function getHeartRateTrend(): TrendPoint[] {
  return mockHeartRateTrend;
}

export function getInitialVitals(): LiveVitals {
  return baselineVitals;
}

export function readNextVitals(previous: LiveVitals): LiveVitals {
  return nextVitals(previous);
}

export function createEcgSource(bpm?: number): EcgGenerator {
  return createEcgGenerator(bpm);
}

/** Patients the account may see: all for a clinician, only their own for a patient. */
export function getPatientsFor(user: User): Patient[] {
  return scopePatients(user, mockPatients);
}

export function getDevicesFor(user: User): Device[] {
  return scopeDevices(user, mockDevices);
}

export function getAlertsFor(user: User): AlertItem[] {
  return scopeAlerts(user, [...liveAlerts().list(), ...mockAlerts]);
}

// Alerts raised by a live feed during this session. A real backend replaces
// these with its own alert stream; the pages only call the functions below.
let liveAlertStore: LiveAlertStore | null = null;

function liveAlerts(): LiveAlertStore {
  liveAlertStore ??= createLiveAlertStore();
  return liveAlertStore;
}

/** Adds an alert from a live feed. Returns null when it repeats a recent one. */
export function recordLiveAlert(input: LiveAlertInput): AlertItem | null {
  return liveAlerts().add(input);
}

/** Alerts raised by live feeds this session, newest first. */
export function getLiveAlerts(): AlertItem[] {
  return liveAlerts().list();
}

export function subscribeLiveAlerts(listener: () => void): () => void {
  return liveAlerts().subscribe(listener);
}

export function acknowledgeLiveAlert(id: string): void {
  liveAlerts().acknowledge(id);
}

export function acknowledgeAllLiveAlerts(): void {
  liveAlerts().acknowledgeAll();
}

// Analysis history. The calls are async so a real API can replace the
// browser storage behind them without changing the pages.
let analysisStore: AnalysisStore | null = null;

function history(): AnalysisStore {
  analysisStore ??= createAnalysisStore(createBrowserStore(localStorage));
  return analysisStore;
}

export async function listAnalyses(
  userId: string,
  patientId?: string | null,
): Promise<StoredAnalysis[]> {
  try {
    return await fetchAnalysesApi(userId, patientId);
  } catch (error) {
    if (error instanceof BackendError && error.unavailable) {
      return history().list(userId);
    }
    throw error;
  }
}

export async function getAnalysis(
  userId: string,
  id: string,
): Promise<StoredAnalysis | null> {
  try {
    return await fetchAnalysisByIdApi(userId, id);
  } catch (error) {
    if (error instanceof BackendError && error.unavailable) {
      return history().get(userId, id);
    }
    throw error;
  }
}

export async function saveAnalysis(
  userId: string,
  input: NewAnalysis,
  patientId?: string | null,
): Promise<StoredAnalysis> {
  try {
    return await saveAnalysisApi(userId, input, patientId);
  } catch (error) {
    if (error instanceof BackendError && error.unavailable) {
      return history().save(userId, input);
    }
    throw error;
  }
}

export async function deleteAnalysis(userId: string, id: string): Promise<void> {
  try {
    await deleteAnalysisApi(id);
  } catch (error) {
    if (!(error instanceof BackendError && error.unavailable)) throw error;
  }
  history().remove(userId, id);
}

export async function clearAnalyses(userId: string): Promise<void> {
  try {
    const items = await fetchAnalysesApi(userId);
    await Promise.all(items.map((item) => deleteAnalysisApi(item.id)));
  } catch (error) {
    if (!(error instanceof BackendError && error.unavailable)) throw error;
  }
  history().clear(userId);
}
