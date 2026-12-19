"use client";

import { useState, type FormEvent } from "react";
import { FormError } from "@/components/auth/FormError";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { setDevicePairingApi, type Patient } from "@/lib/data";

const DEVICE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

function patientOptions(patients: Patient[]) {
  return [
    { value: "", label: "Choose a patient" },
    ...patients.map((p) => ({
      value: p.id,
      label: p.deviceId ? `${p.id} (has ${p.deviceId})` : p.id,
    })),
  ];
}

function errorMessage(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message ? caught.message : fallback;
}

/** Pair an available device to a patient. */
export function PairDeviceControl({
  deviceId,
  patients,
  disabled,
  onChanged,
}: {
  deviceId: string;
  patients: Patient[];
  disabled?: boolean;
  onChanged: () => void;
}) {
  const [patientId, setPatientId] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  async function pair() {
    if (!patientId) return;
    setPending(true);
    setError(undefined);
    try {
      await setDevicePairingApi(deviceId, patientId);
      onChanged();
    } catch (caught) {
      setError(errorMessage(caught, "The device could not be paired."));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-end gap-2">
        <Select
          className="flex-1"
          label="Pair with"
          value={patientId}
          disabled={disabled || pending}
          onChange={(event) => setPatientId(event.target.value)}
          options={patientOptions(patients)}
        />
        <Button size="s" disabled={disabled || pending || !patientId} onClick={() => void pair()}>
          {pending ? "Pairing" : "Pair"}
        </Button>
      </div>
      <FormError message={error} />
    </div>
  );
}

/** Unpair a paired device; its data stops being stored until it is paired again. */
export function UnpairDeviceButton({
  deviceId,
  disabled,
  onChanged,
}: {
  deviceId: string;
  disabled?: boolean;
  onChanged: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  async function unpair() {
    if (!window.confirm(`Unpair ${deviceId}? Its data will not be stored until it is paired again.`)) {
      return;
    }
    setPending(true);
    setError(undefined);
    try {
      await setDevicePairingApi(deviceId, null);
      onChanged();
    } catch (caught) {
      setError(errorMessage(caught, "The device could not be unpaired."));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="secondary"
        size="s"
        disabled={disabled || pending}
        onClick={() => void unpair()}
      >
        {pending ? "Unpairing" : "Unpair"}
      </Button>
      <FormError message={error} />
    </div>
  );
}

/** Register a device the server has not seen yet and pair it in one step. */
export function RegisterDeviceForm({
  patients,
  disabled,
  onChanged,
}: {
  patients: Patient[];
  disabled?: boolean;
  onChanged: () => void;
}) {
  const [deviceId, setDeviceId] = useState("");
  const [patientId, setPatientId] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  const trimmed = deviceId.trim();
  const idError =
    trimmed && !DEVICE_ID_PATTERN.test(trimmed)
      ? "Use 1-64 letters, digits, '.', '_', ':' or '-'"
      : undefined;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!trimmed || idError || !patientId) return;
    setPending(true);
    setError(undefined);
    try {
      await setDevicePairingApi(trimmed, patientId);
      setDeviceId("");
      setPatientId("");
      onChanged();
    } catch (caught) {
      setError(errorMessage(caught, "The device could not be registered."));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <Input
          className="min-w-[200px] flex-1"
          label="Device ID"
          placeholder="e.g. ESP32-07"
          value={deviceId}
          error={idError}
          disabled={disabled || pending}
          onChange={(event) => setDeviceId(event.target.value)}
        />
        <Select
          className="min-w-[200px] flex-1"
          label="Patient"
          value={patientId}
          disabled={disabled || pending}
          onChange={(event) => setPatientId(event.target.value)}
          options={patientOptions(patients)}
        />
        <Button type="submit" disabled={disabled || pending || !trimmed || !!idError || !patientId}>
          {pending ? "Registering" : "Register and pair"}
        </Button>
      </div>
      <FormError message={error} />
    </form>
  );
}
