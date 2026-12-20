import type { Status } from "@/lib/status";
import { feedLabel } from "./index";
import type { FeedConnection } from "./types";

export type ConnectionLabel = {
  label: string;
  /** Maps onto the status colours; null is a neutral, non-status pill. */
  status: Status | null;
  /** One line that explains the state, or null when the label says it all. */
  hint: string | null;
};

export type ConnectionLabelContext = {
  deviceConnected?: boolean;
  record?: string;
};

/** The wording of the connection badge. */
export function describeConnection(
  connection: FeedConnection,
  paused: boolean,
  context?: ConnectionLabelContext,
): ConnectionLabel {
  if (paused) return { label: "Paused", status: null, hint: null };
  switch (connection.state) {
    case "live":
      if (connection.kind === "socket" && context?.deviceConnected === true) {
        return {
          label: "Live ESP32 · Streaming",
          status: "normal",
          hint: "Streaming real-time ECG from connected ESP32 device.",
        };
      }
      if (connection.kind === "socket" && context?.deviceConnected === false) {
        return {
          label: "Live ESP32 · Device Offline (showing historical data)",
          status: "warning",
          hint: "ESP32 device is offline. Showing stored historical ECG data.",
        };
      }
      if (connection.kind === "replay" && context?.record) {
        return {
          label: `MIT-BIH Replay · Record ${context.record}`,
          status: "normal",
          hint: `Replaying MIT-BIH record ${context.record} from the ML service.`,
        };
      }
      return {
        label: feedLabel(connection.kind),
        status: connection.kind === "mock" ? "warning" : "normal",
        hint:
          connection.kind === "mock"
            ? (connection.message ??
              "Simulated data, not from a device or a recording.")
            : connection.kind === "socket"
              ? "Streaming real-time ECG from connected device."
              : "Replaying a recorded MIT-BIH test patient.",
      };
    case "connecting":
      return { label: "Connecting", status: "warning", hint: null };
    case "reconnecting":
      return {
        label: "Reconnecting",
        status: "warning",
        hint: connection.message ?? "The live stream was interrupted.",
      };
    case "unavailable":
      return connection.kind === "socket"
        ? {
            label: "Backend not running",
            status: "critical",
            hint:
              "Start the backend server on port 4000. This page keeps retrying.",
          }
        : {
            label: "ML service not running",
            status: "critical",
            hint:
              "Start it with uvicorn api:app --port 8000 in the ml folder. This page keeps retrying.",
          };
    default:
      return { label: "Not connected", status: null, hint: null };
  }
}

/** The one-line note under the trace, which must say plainly when the data is simulated. */
export function traceNote(
  kind: FeedConnection["kind"],
  record: string,
  agreement: { agreed: number; compared: number },
  deviceConnected?: boolean,
): string {
  if (kind === "socket") {
    return deviceConnected === false
      ? "ESP32 device is offline. Showing latest stored 120 Hz ECG batches from PostgreSQL."
      : "Live 120 Hz cleaned ECG stream from the backend over Socket.IO.";
  }
  if (kind === "mock") {
    return "Simulated ECG made in the browser because the ML service is not running. It is not a recording and not a model result.";
  }
  const base = `Replay of MIT-BIH record ${record}, a held-out test patient. A marker shows the model's class; "(ref X)" means the annotation says X.`;
  return agreement.compared > 0
    ? `${base} The model matches the annotation on ${agreement.agreed} of ${agreement.compared} beats.`
    : base;
}

/** The subtitle under the page title. */
export function sourceSubtitle(
  kind: FeedConnection["kind"],
  record: string,
): string {
  if (kind === "socket") return "live device stream";
  return kind === "mock"
    ? "simulated ECG"
    : `replay of MIT-BIH record ${record}`;
}
