"use client";

import { useState } from "react";
import { useAuth } from "@/components/auth/AuthProvider";
import { TopBar } from "@/components/shell/TopBar";
import { Button } from "@/components/ui/Button";
import { FilterTabs, type FilterOption } from "@/components/ui/FilterTabs";
import { VitalsTile } from "@/components/ui/VitalsTile";
import { downloadText, toCsv } from "@/lib/csv";
import { getAlertStats, SOURCE_LABELS } from "@/lib/data";
import { useBackendAlerts } from "@/lib/hooks/useBackendData";
import { AlertsTable } from "./AlertsTable";

type Filter = "all" | "open" | "acknowledged";

const options: FilterOption<Filter>[] = [
  { id: "all", label: "All alerts" },
  { id: "open", label: "Open" },
  { id: "acknowledged", label: "Acknowledged" },
];

export function AlertsView() {
  const { user } = useAuth();
  if (!user) return null;
  return <AlertsContent user={user} />;
}

function AlertsContent({
  user,
}: {
  user: NonNullable<ReturnType<typeof useAuth>["user"]>;
}) {
  const { alerts, loading, error, acknowledge, acknowledgeAll, refresh } =
    useBackendAlerts(user);
  const [filter, setFilter] = useState<Filter>("all");
  const stats = getAlertStats(alerts);

  function exportCsv() {
    const csv = toCsv(
      ["Time", "Severity", "Patient", "Device", "Details", "Source", "Acknowledged"],
      alerts.map((alert) => [
        alert.time,
        alert.severity,
        alert.patientId,
        alert.deviceId,
        alert.detail,
        alert.source ? SOURCE_LABELS[alert.source] : "Backend",
        alert.acknowledged ? "yes" : "no",
      ]),
    );
    downloadText("qalb-alerts.csv", csv);
  }

  const visible = alerts.filter((alert) =>
    filter === "all"
      ? true
      : filter === "open"
        ? !alert.acknowledged
        : alert.acknowledged,
  );

  const isClinician = user.role === "clinician";

  return (
    <>
      <TopBar
        title="Alerts"
        subtitle={
          isClinician
            ? "Arrhythmia and rhythm alerts from every connected patient"
            : "Arrhythmia and rhythm alerts for your account"
        }
        actions={
          isClinician ? (
            <>
              <Button variant="secondary" onClick={exportCsv}>
                Export CSV
              </Button>
              <Button onClick={() => void acknowledgeAll()}>Acknowledge all</Button>
            </>
          ) : undefined
        }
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
      <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
        <VitalsTile
          glass
          label="Open critical alerts"
          value={stats.openCritical}
          status={stats.openCritical > 0 ? "critical" : "normal"}
          statusLabel={stats.openCritical > 0 ? "Needs action" : "All handled"}
        />
        <VitalsTile
          glass
          label="Open warnings"
          value={stats.openWarnings}
          status={stats.openWarnings > 0 ? "warning" : "normal"}
          statusLabel={stats.openWarnings > 0 ? "Review soon" : "All handled"}
        />
        <VitalsTile
          glass
          label="Acknowledged today"
          value={stats.acknowledgedToday}
          status="normal"
          statusLabel="All handled"
        />
      </div>
      <FilterTabs
        label="Filter alerts"
        options={options}
        value={filter}
        onChange={setFilter}
      />
      {loading && alerts.length === 0 ? (
        <p role="status" className="text-sm text-[var(--color-text-secondary)]">
          Loading alerts...
        </p>
      ) : (
        <AlertsTable alerts={visible} onAcknowledge={(id) => void acknowledge(id)} />
      )}
    </>
  );
}
