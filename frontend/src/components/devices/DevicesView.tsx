"use client";

import Link from "next/link";
import { useAuth } from "@/components/auth/AuthProvider";
import { TopBar } from "@/components/shell/TopBar";
import { Button } from "@/components/ui/Button";
import { GlassCard } from "@/components/ui/GlassCard";
import type { ReactNode } from "react";
import type { Device } from "@/lib/data";
import { useBrokerStatus, useDevices, usePatients } from "@/lib/hooks/useBackendData";
import { BrokerPanel } from "./BrokerPanel";
import { DeviceCard } from "./DeviceCard";
import {
  PairDeviceControl,
  RegisterDeviceForm,
  UnpairDeviceButton,
} from "./PairingControls";

function DeviceGrid({
  devices,
  actions,
}: {
  devices: Device[];
  actions?: (device: Device) => ReactNode;
}) {
  return (
    <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
      {devices.map((device) => (
        <DeviceCard key={device.id} device={device} actions={actions?.(device)} />
      ))}
    </div>
  );
}

function SectionTitle({ children, hint }: { children: ReactNode; hint: string }) {
  return (
    <div className="flex flex-col gap-1">
      <h2 className="text-xl leading-7 font-semibold text-[var(--color-text-primary)]">
        {children}
      </h2>
      <p className="text-sm leading-5 text-[var(--color-text-secondary)]">{hint}</p>
    </div>
  );
}

export function DevicesView() {
  const { user } = useAuth();
  if (!user) return null;
  return <DevicesContent user={user} />;
}

function DevicesContent({
  user,
}: {
  user: NonNullable<ReturnType<typeof useAuth>["user"]>;
}) {
  const { devices, loading, error, isFallback, refresh } = useDevices(user);
  const { patients, refresh: refreshPatients } = usePatients(user);
  const isClinician = user.role === "clinician";
  const { broker } = useBrokerStatus({ enabled: isClinician });
  const paired = devices.filter((d) => d.patientId);
  const available = devices.filter((d) => !d.patientId);
  // Pairing needs the real backend; the offline roster is only a picture.
  const pairingDisabled = isFallback;
  const onPairingChanged = () => {
    refresh();
    refreshPatients();
  };

  return (
    <>
      <TopBar
        title="Devices"
        subtitle={
          isClinician
            ? isFallback
              ? "Simulated ESP32 nodes (backend offline)"
              : "ESP32 nodes publishing ECG over MQTT"
            : "The ECG device paired to your account"
        }
        actions={<Button onClick={refresh}>Refresh</Button>}
      />
      {error ? (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-glass)] px-4 py-2.5 text-sm text-[var(--color-text-secondary)]"
        >
          <span>{error}</span>
          <Button variant="secondary" onClick={refresh}>
            Retry
          </Button>
        </div>
      ) : null}
      {loading && devices.length === 0 ? (
        <p role="status" className="text-sm text-[var(--color-text-secondary)]">
          Loading devices...
        </p>
      ) : isClinician ? (
        <>
          {paired.length > 0 ? (
            <DeviceGrid
              devices={paired}
              actions={(device) => (
                <UnpairDeviceButton
                  deviceId={device.id}
                  disabled={pairingDisabled}
                  onChanged={onPairingChanged}
                />
              )}
            />
          ) : null}
          <SectionTitle hint="Devices that sent data or were registered but are not paired. Their data is not stored until you pair them.">
            Available devices
          </SectionTitle>
          {available.length > 0 ? (
            <DeviceGrid
              devices={available}
              actions={(device) => (
                <PairDeviceControl
                  deviceId={device.id}
                  patients={patients}
                  disabled={pairingDisabled}
                  onChanged={onPairingChanged}
                />
              )}
            />
          ) : (
            <p className="text-sm text-[var(--color-text-secondary)]">
              No unpaired devices. A new ESP32 appears here as soon as it publishes.
            </p>
          )}
          <GlassCard className="flex flex-col gap-3">
            <SectionTitle hint="Pair a device before it has ever connected.">
              Register a device
            </SectionTitle>
            <RegisterDeviceForm
              patients={patients}
              disabled={pairingDisabled}
              onChanged={onPairingChanged}
            />
          </GlassCard>
        </>
      ) : devices.length === 0 ? (
        <GlassCard className="flex max-w-[720px] flex-col items-start gap-3">
          <h2 className="text-xl leading-7 font-semibold text-[var(--color-text-primary)]">
            No device paired
          </h2>
          <p className="text-sm leading-5 text-[var(--color-text-secondary)]">
            You have no ECG device on this account yet.{" "}
            {user.patientId ? (
              <>
                Ask your clinician to pair one to Patient ID{" "}
                <span className="font-mono font-medium text-[var(--color-text-primary)]">
                  {user.patientId}
                </span>
                .
              </>
            ) : (
              "Ask your clinician to pair one."
            )}{" "}
            You can still{" "}
            <Link
              href="/analyze"
              className="font-medium text-[var(--color-brand-text)] underline underline-offset-2"
            >
              analyze an uploaded recording
            </Link>
            .
          </p>
        </GlassCard>
      ) : (
        <DeviceGrid devices={devices} />
      )}
      {isClinician ? <BrokerPanel broker={broker} /> : null}
    </>
  );
}
