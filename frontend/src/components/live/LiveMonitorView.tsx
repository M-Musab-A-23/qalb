"use client";

import { useCallback, useMemo, useState } from "react";
import { useAuth } from "@/components/auth/AuthProvider";
import { ConnectedDevicesPanel } from "@/components/dashboard/ConnectedDevicesPanel";
import { HeartRateTrendCard } from "@/components/dashboard/HeartRateTrendCard";
import { NoDeviceCard } from "@/components/dashboard/NoDeviceCard";
import { RecentAlertsPanel } from "@/components/dashboard/RecentAlertsPanel";
import { RecentAnalysesCard } from "@/components/dashboard/RecentAnalysesCard";
import { Disclaimer } from "@/components/results/Disclaimer";
import { TopBar } from "@/components/shell/TopBar";
import { AlertBanner } from "@/components/ui/AlertBanner";
import { DeviceChip } from "@/components/ui/DeviceChip";
import {
  filterLiveAlerts,
  recordLiveAlert,
  type AlertSource,
  type Device,
  type Patient,
} from "@/lib/data";
import { useBackendAlerts, useDevices, usePatients } from "@/lib/hooks/useBackendData";
import { useLiveMonitor } from "@/lib/hooks/useLiveMonitor";
import { useRoster, type RosterSource } from "@/lib/hooks/useRoster";
import { configuredFeedMode } from "@/lib/live";
import {
  assignmentForPatient,
  DEFAULT_SPEED,
  replayAssignments,
} from "@/lib/live/config";
import { describeConnection, traceNote } from "@/lib/live/labels";
import type { FeedKind, LiveAlert, LiveSpeed } from "@/lib/live/types";
import { ConnectionBadge } from "./ConnectionBadge";
import { LiveHeartRate } from "./LiveHeartRate";
import { PatientRoster, type RosterRow } from "./PatientRoster";
import { ReplayControls, type MonitorMode } from "./ReplayControls";
import { RhythmChip } from "./RhythmChip";
import { SignalQuality } from "./SignalQuality";
import { TraceCard } from "./TraceCard";

const NO_ALERTS = "No alerts raised by the live feed yet.";

function pickDefaultPatientId(patients: Patient[], devices: Device[]): string | null {
  if (patients.length === 0) return null;
  const patientIds = new Set(patients.map((p) => p.id));

  const connected = devices.find(
    (d) => d.connected && d.patientId && patientIds.has(d.patientId),
  );
  if (connected) return connected.patientId;

  let mostRecent: Device | null = null;
  for (const device of devices) {
    if (!device.patientId || !patientIds.has(device.patientId)) continue;
    if (device.lastMessageSeconds === null) continue;
    if (
      mostRecent === null ||
      device.lastMessageSeconds < (mostRecent.lastMessageSeconds ?? Infinity)
    ) {
      mostRecent = device;
    }
  }
  if (mostRecent) return mostRecent.patientId;

  const withData = patients.find(
    (p) => p.heartRate > 0 || p.lastAlertTime !== null,
  );
  if (withData) return withData.id;

  return patients[0]?.id ?? null;
}

export function LiveMonitorView() {
  const { user } = useAuth();
  // The page sits behind AuthGate, so a user is always present here.
  if (!user) return null;
  return <Monitor user={user} />;
}

function Monitor({ user }: { user: NonNullable<ReturnType<typeof useAuth>["user"]> }) {
  const isClinician = user.role === "clinician";
  const { patients } = usePatients(user);
  const { devices } = useDevices(user);
  const { alerts, acknowledge } = useBackendAlerts(user);
  const hasStream = isClinician || devices.length > 0;

  const [mode, setMode] = useState<MonitorMode>(() =>
    configuredFeedMode() === "replay" ? "replay" : "socket",
  );
  const [openId, setOpenId] = useState<string | null>(null);
  const [override, setOverride] = useState<{ patientId: string; record: string } | null>(null);
  const [speed, setSpeed] = useState<LiveSpeed>(DEFAULT_SPEED);
  const [paused, setPaused] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>([]);

  const activeMode: MonitorMode = isClinician ? mode : "socket";

  // A patient only ever sees their own stream; a clinician opens any patient.
  const activeId = isClinician
    ? (openId ?? pickDefaultPatientId(patients, devices))
    : (user.patientId ?? patients[0]?.id ?? null);
  const activePatient = patients.find((p) => p.id === activeId) ?? null;
  const assignment = assignmentForPatient(activeId) ?? replayAssignments[0];
  const picked = override?.patientId === activeId ? override.record : null;
  const record = picked ?? assignment.record;
  const offsetSeconds = picked ? 0 : assignment.offsetSeconds;
  const activeDevice = devices.find((d) => d.patientId === activeId) ?? null;
  const activeDeviceConnected = activeDevice?.connected ?? false;
  const deviceId = activeDevice?.id ?? assignment.deviceId;

  const sourceOf = (kind: FeedKind): AlertSource => {
    if (kind === "socket") return "live-socket";
    return kind === "mock" ? "simulated" : "live-replay";
  };

  const onAlert = useCallback(
    (alert: LiveAlert, kind: FeedKind) => {
      if (kind === "socket") return;
      if (!activeId) return;
      recordLiveAlert({
        patientId: activeId,
        deviceId,
        record,
        alert,
        source: sourceOf(kind),
      });
    },
    [activeId, deviceId, record],
  );

  const monitor = useLiveMonitor({
    mode: activeMode,
    patientId: activeId ?? undefined,
    record,
    speed,
    offsetSeconds,
    paused: paused || !hasStream,
    onAlert,
  });

  const rosterSources: RosterSource[] = useMemo(
    () =>
      isClinician
        ? patients.map((patient) => {
            const mapped = assignmentForPatient(patient.id);
            const device: Device | undefined = devices.find((d) => d.patientId === patient.id);
            return {
              patientId: patient.id,
              deviceId: patient.deviceId || device?.id || "",
              record: mapped?.record ?? "100",
              offsetSeconds: mapped?.offsetSeconds ?? 0,
              online: device?.connected ?? false,
            };
          })
        : [],
    [isClinician, patients, devices],
  );

  const roster = useRoster(
    rosterSources,
    activeId,
    (source, alert, kind) => {
      if (kind === "socket") return;
      recordLiveAlert({
        patientId: source.patientId,
        deviceId: source.deviceId,
        record: source.record,
        alert,
        source: sourceOf(kind),
      });
    },
    "socket",
  );

  if (!hasStream) {
    return (
      <>
        <TopBar title="Live monitoring" subtitle={`Welcome, ${user.name}`} />
        <NoDeviceCard patientId={user.patientId} />
        <RecentAnalysesCard userId={user.id} className="max-w-[720px]" />
      </>
    );
  }

  const { state, connection, trace } = monitor;
  const { hint } = describeConnection(
    connection,
    paused,
    activeMode === "socket" ? { deviceConnected: activeDeviceConnected } : { record },
  );

  const banner = alerts.find(
    (alert) =>
      alert.severity === "critical" && !alert.acknowledged && !dismissed.includes(alert.id),
  );
  const liveForPatient = filterLiveAlerts(alerts, activeId).filter((alert) =>
    activeMode === "replay"
      ? alert.source === "live-replay" || alert.source === "simulated"
      : alert.source === "mqtt-edge" || alert.source === "live-socket",
  );

  const rows: RosterRow[] = rosterSources.map((source) => {
    const active = source.patientId === activeId;
    const entry = roster[source.patientId];
    const patient = patients.find((p) => p.id === source.patientId);
    return {
      patientId: source.patientId,
      deviceId: source.deviceId,
      record: active ? record : source.record,
      online: source.online,
      lastHeartRate: patient && patient.heartRate > 0 ? patient.heartRate : null,
      state: active ? state : (entry?.state ?? { ...state, heartRate: null, alerts: [] }),
      connection: active ? connection : (entry?.connection ?? null),
    };
  });

  const displayedHeartRate =
    activeMode === "replay"
      ? state.heartRate
      : (state.heartRate ??
        (activePatient && activePatient.heartRate > 0 ? activePatient.heartRate : null));

  const subtitle =
    activeMode === "replay"
      ? `MIT-BIH Replay · Record ${record}`
      : isClinician
        ? `Patient ${activeId} · ${activeDeviceConnected ? "Live ESP32 · Streaming" : "Live ESP32 · Device Offline (showing historical data)"}`
        : `Your device ${deviceId} · ${activeDeviceConnected ? "Live ESP32 · Streaming" : "Live ESP32 · Device Offline (showing historical data)"}`;

  return (
    <>
      <TopBar
        search={isClinician}
        title="Live monitoring"
        subtitle={subtitle}
        actions={
          activeMode === "socket" ? (
            <>
              <DeviceChip name={deviceId} connected={activeDeviceConnected} />
              <ConnectionBadge
                connection={connection}
                paused={paused}
                deviceConnected={activeDeviceConnected}
              />
            </>
          ) : (
            <ConnectionBadge connection={connection} paused={paused} record={record} />
          )
        }
      />
      {banner ? (
        <AlertBanner
          severity="critical"
          title={banner.title}
          description={`Patient ${banner.patientId} · ${banner.detail.toLowerCase()}, ${banner.time}`}
          onAcknowledge={() => {
            setDismissed((ids) => [...ids, banner.id]);
            void acknowledge(banner.id);
          }}
        />
      ) : null}
      <ReplayControls
        mode={activeMode}
        onMode={(next) => {
          setMode(next);
          setPaused(false);
        }}
        modePicker={isClinician}
        paused={paused}
        onTogglePause={() => setPaused((p) => !p)}
        speed={speed}
        onSpeed={setSpeed}
        record={record}
        onRecord={(next) => activeId && setOverride({ patientId: activeId, record: next })}
        recordPicker={isClinician}
      />
      {hint &&
      (connection.state !== "live" ||
        connection.kind === "mock" ||
        (activeMode === "socket" && !activeDeviceConnected)) ? (
        <p role="status" className="text-sm leading-5 text-[var(--color-text-secondary)]">
          {hint}
        </p>
      ) : null}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <TraceCard
          trace={trace}
          speed={activeMode === "replay" ? speed : 1}
          title="ECG · Lead II"
          badge={
            <ConnectionBadge
              connection={connection}
              paused={paused}
              deviceConnected={activeMode === "socket" ? activeDeviceConnected : undefined}
              record={activeMode === "replay" ? record : undefined}
            />
          }
          counts={state.counts}
          note={traceNote(
            connection.kind,
            record,
            state,
            activeMode === "socket" ? activeDeviceConnected : undefined,
          )}
        />
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-3 xl:grid-cols-1">
          <LiveHeartRate heartRate={displayedHeartRate} />
          <RhythmChip rhythm={state.rhythm} />
          <SignalQuality quality={state.quality} />
        </div>
      </div>
      <div className="flex flex-col gap-6 xl:flex-row">
        <RecentAlertsPanel
          alerts={liveForPatient}
          title="Live alerts"
          limit={6}
          emptyText={NO_ALERTS}
          className="min-w-0 flex-1"
        />
        {isClinician ? (
          <PatientRoster
            rows={rows}
            activeId={activeId}
            onOpen={(id) => {
              setOpenId(id);
              setPaused(false);
            }}
            className="flex-[1.4]"
          />
        ) : (
          <ConnectedDevicesPanel devices={devices} className="xl:w-[360px] xl:shrink-0" />
        )}
      </div>
      <div className="flex flex-col gap-6 xl:flex-row">
        <HeartRateTrendCard className="min-w-0 flex-1" />
        {isClinician ? (
          <ConnectedDevicesPanel devices={devices} className="xl:w-[360px] xl:shrink-0" />
        ) : null}
      </div>
      <Disclaimer />
      <RecentAnalysesCard userId={user.id} />
    </>
  );
}
