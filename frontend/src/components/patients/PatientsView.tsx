"use client";

import { useState } from "react";
import { useAuth } from "@/components/auth/AuthProvider";
import { TopBar } from "@/components/shell/TopBar";
import { Button } from "@/components/ui/Button";
import { FilterTabs, type FilterOption } from "@/components/ui/FilterTabs";
import { usePatients } from "@/lib/hooks/useBackendData";
import type { Status } from "@/lib/status";
import { PatientsTable } from "./PatientsTable";

type Filter = "all" | Status;

export function PatientsView() {
  const { user } = useAuth();
  if (!user) return null;
  return <PatientsContent user={user} />;
}

function PatientsContent({
  user,
}: {
  user: NonNullable<ReturnType<typeof useAuth>["user"]>;
}) {
  const { patients, loading, error, isFallback, refresh } = usePatients(user);
  const [filter, setFilter] = useState<Filter>("all");

  const count = (status: Status) =>
    patients.filter((patient) => patient.status === status).length;

  const options: FilterOption<Filter>[] = [
    { id: "all", label: "All", count: patients.length },
    { id: "critical", label: "Critical", count: count("critical") },
    { id: "warning", label: "Warning", count: count("warning") },
    { id: "normal", label: "Normal", count: count("normal") },
  ];

  const visible =
    filter === "all"
      ? patients
      : patients.filter((patient) => patient.status === filter);

  return (
    <>
      <TopBar
        title="Patients"
        subtitle={
          isFallback
            ? `${patients.length} simulated patients (backend offline)`
            : `${patients.length} monitored ${patients.length === 1 ? "patient" : "patients"}`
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
      <FilterTabs
        label="Filter patients by status"
        options={options}
        value={filter}
        onChange={setFilter}
      />
      {loading && patients.length === 0 ? (
        <p role="status" className="text-sm text-[var(--color-text-secondary)]">
          Loading patients...
        </p>
      ) : (
        <PatientsTable patients={visible} />
      )}
    </>
  );
}
