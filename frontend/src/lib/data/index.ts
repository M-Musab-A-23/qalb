// Data access for the whole app. Everything is simulated for now; to use the
// real API, replace the bodies of these functions and keep the signatures.
import type { User } from "@/lib/auth";
import type { NewAnalysis, StoredAnalysis } from "./analyses";
import {
  clearAnalysesApi,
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

// Analysis history lives on the backend, owned by the signed-in account.
// There is no browser-storage fallback: without the backend nobody can be
// signed in, and a local copy would not be tied to a verified account.

/**
 * The signed-in account's own analyses, or, with patientId, the analyses about
 * that patient by anyone (the backend returns 404 if the account may not see it).
 */
export async function listAnalyses(
  userId: string,
  patientId?: string | null,
): Promise<StoredAnalysis[]> {
  return fetchAnalysesApi(userId, patientId);
}

export async function getAnalysis(
  userId: string,
  id: string,
): Promise<StoredAnalysis | null> {
  return fetchAnalysisByIdApi(userId, id);
}

export async function saveAnalysis(
  userId: string,
  input: NewAnalysis,
  patientId?: string | null,
): Promise<StoredAnalysis> {
  return saveAnalysisApi(userId, input, patientId);
}

export async function deleteAnalysis(id: string): Promise<void> {
  await deleteAnalysisApi(id);
}

/** Removes only the signed-in account's analyses. */
export async function clearAnalyses(): Promise<void> {
  await clearAnalysesApi();
}
