"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import { RollingTrace } from "@/lib/live/buffer";
import { configuredFeedMode, createLiveFeed, type LiveFeedMode } from "@/lib/live";
import {
  initialMonitorState,
  reduceMonitor,
  type MonitorState,
} from "@/lib/live/state";
import type {
  FeedConnection,
  FeedKind,
  LiveAlert,
  LiveSpeed,
} from "@/lib/live/types";

/** Seconds of signal kept for the scrolling trace. */
export const TRACE_SECONDS = 12;
const TRACE_FS = 120;

export type MonitorOptions = {
  mode?: LiveFeedMode;
  patientId?: string;
  record: string;
  speed: LiveSpeed;
  /** Where the replay starts in the record, in seconds. */
  offsetSeconds: number;
  /** While true no connection is open; resuming continues from where it stopped. */
  paused: boolean;
  /** Called for every alert the feed raises, with the kind of feed it came from. */
  onAlert?: (alert: LiveAlert, kind: FeedKind) => void;
};

export type Monitor = {
  connection: FeedConnection;
  state: MonitorState;
  /** Rolling samples and beat markers for the trace. Read it from an animation frame. */
  trace: RollingTrace;
};

type Action =
  | { type: "reset" }
  | { type: "event"; event: Parameters<typeof reduceMonitor>[1] };

function reducer(state: MonitorState, action: Action): MonitorState {
  return action.type === "reset"
    ? initialMonitorState()
    : reduceMonitor(state, action.event);
}

const IDLE: FeedConnection = {
  state: "idle",
  kind: "replay",
  attempt: 0,
  message: null,
};

/**
 * Connects a live feed for the given record and keeps the monitor state and
 * the trace buffer up to date. Sample blocks go straight into the buffer
 * without re-rendering; beats, alerts and status update the cards.
 */
export function useLiveMonitor(options: MonitorOptions): Monitor {
  const { patientId, record, speed, offsetSeconds, paused } = options;
  const effectiveMode: LiveFeedMode = options.mode ?? configuredFeedMode();
  const isSocketOnly = effectiveMode === "socket";
  const feedRecord = isSocketOnly ? "" : record;
  const feedSpeed: LiveSpeed = isSocketOnly ? 1 : speed;
  const feedOffset = isSocketOnly ? 0 : offsetSeconds;

  const [trace] = useState(() => new RollingTrace(TRACE_SECONDS, TRACE_FS));
  const [state, dispatch] = useReducer(reducer, undefined, initialMonitorState);
  const [connection, setConnection] = useState<FeedConnection>(IDLE);
  const onAlert = useRef(options.onAlert);
  const position = useRef<{
    mode: LiveFeedMode;
    patientId?: string;
    record: string;
    seconds: number;
  } | null>(null);

  useEffect(() => {
    onAlert.current = options.onAlert;
  });

  useEffect(() => {
    if (paused) return;
    const feed = createLiveFeed({ mode: effectiveMode });
    // Continue from where a pause stopped, when it is the same mode, patient, and record.
    const resume =
      position.current?.mode === effectiveMode &&
      position.current?.patientId === patientId &&
      position.current?.record === feedRecord
        ? position.current.seconds
        : null;
    const startAt = resume ?? feedOffset;
    if (resume === null) {
      trace.reset();
      dispatch({ type: "reset" });
    }

    const off = [
      feed.onConnection(setConnection),
      feed.onSamples((event) => {
        trace.setRate(event.fs);
        trace.pushSamples(event.t, event.values);
        position.current = {
          mode: effectiveMode,
          patientId,
          record: feedRecord,
          seconds: event.recordT + event.values.length / event.fs,
        };
      }),
      feed.onBeats((event) => {
        for (const beat of event.beats) {
          trace.pushBeat({ t: beat.t, cls: beat.cls, groundTruth: beat.groundTruth });
        }
        dispatch({ type: "event", event });
      }),
      feed.onAlert((event) => {
        dispatch({ type: "event", event });
        onAlert.current?.(event, feed.getConnection().kind);
      }),
      feed.onStatus((event) => dispatch({ type: "event", event })),
    ];

    feed.connect({ patientId, record: feedRecord, speed: feedSpeed, offsetSeconds: startAt });
    return () => {
      off.forEach((unsubscribe) => unsubscribe());
      feed.disconnect();
    };
  }, [effectiveMode, patientId, feedRecord, feedSpeed, feedOffset, paused, trace]);

  const pausedKind: FeedKind =
    effectiveMode === "replay"
      ? "replay"
      : effectiveMode === "mock"
        ? "mock"
        : "socket";

  return {
    connection: paused ? { ...IDLE, kind: pausedKind } : connection,
    state,
    trace,
  };
}
