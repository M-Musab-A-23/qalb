"use client";

import Link from "next/link";
import { useAuth } from "@/components/auth/AuthProvider";
import { TopBar } from "@/components/shell/TopBar";
import { Button } from "@/components/ui/Button";
import { GlassCard } from "@/components/ui/GlassCard";
import { getBrokerStatus } from "@/lib/data";
import { useDevices } from "@/lib/hooks/useBackendData";
import { BrokerPanel } from "./BrokerPanel";
import { DeviceCard } from "./DeviceCard";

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
  const isClinician = user.role === "clinician";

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
      ) : devices.length === 0 ? (
        <GlassCard className="flex max-w-[720px] flex-col items-start gap-3">
          <h2 className="text-xl leading-7 font-semibold text-[var(--color-text-primary)]">
            No device paired
          </h2>
          <p className="text-sm leading-5 text-[var(--color-text-secondary)]">
            You have no ECG device on this account yet. You can still{" "}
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
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {devices.map((device) => (
            <DeviceCard key={device.id} device={device} />
          ))}
        </div>
      )}
      {isClinician ? <BrokerPanel broker={getBrokerStatus()} /> : null}
    </>
  );
}
