import { describe, expect, it } from "vitest";
import { createSocketFeed, type SocketLike } from "./socket-feed";
import type { FeedConnection, LiveAlert, LiveSamples, LiveStatus } from "./types";

function fakeSocket() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const emitted: Array<{ event: string; args: unknown[] }> = [];
  let connected = false;

  const socket: SocketLike = {
    get connected() {
      return connected;
    },
    connect() {
      connected = true;
      for (const fn of listeners.get("connect") ?? []) fn();
    },
    emit(event, ...args) {
      emitted.push({ event, args });
    },
    on(event, listener) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
    },
    off(event, listener) {
      listeners.get(event)?.delete(listener);
    },
  };

  return {
    socket,
    emitted,
    trigger(event: string, ...args: unknown[]) {
      if (event === "disconnect") connected = false;
      if (event === "connect") connected = true;
      for (const fn of [...(listeners.get(event) ?? [])]) fn(...args);
    },
  };
}

describe("createSocketFeed", () => {
  it("hydrates initial batches, subscribes to patient room, and forwards matching events", async () => {
    const mock = fakeSocket();
    const samples: LiveSamples[] = [];
    const statuses: LiveStatus[] = [];
    const alerts: LiveAlert[] = [];
    const connections: FeedConnection[] = [];

    const feed = createSocketFeed({
      createSocket: () => mock.socket,
      fetchLatest: async () => [
        {
          id: 1,
          patientId: "P-0042",
          deviceId: "ESP32-01",
          ts: 1000,
          fs: 120,
          seq: 1,
          samples: [0.1, 0.2, 0.3],
        },
      ],
    });

    feed.onSamples((s) => samples.push(s));
    feed.onStatus((s) => statuses.push(s));
    feed.onAlert((a) => alerts.push(a));
    feed.onConnection((c) => connections.push(c));

    feed.connect({
      patientId: "P-0042",
      record: "233",
      speed: 1,
      offsetSeconds: 0,
    });

    await new Promise((r) => setTimeout(r, 0));

    expect(mock.emitted).toContainEqual({
      event: "subscribe",
      args: [{ patientId: "P-0042" }],
    });
    expect(feed.getConnection()).toMatchObject({ state: "live", kind: "socket" });
    expect(samples).toHaveLength(1);
    expect(samples[0].values).toEqual([0.1, 0.2, 0.3]);

    // Matching patient sample
    mock.trigger("samples", {
      patientId: "P-0042",
      seq: 2,
      fs: 120,
      values: [0.4, 0.5],
    });
    // Non-matching patient sample is ignored
    mock.trigger("samples", {
      patientId: "P-9999",
      seq: 9,
      fs: 120,
      values: [9.9],
    });
    expect(samples).toHaveLength(2);
    expect(samples[1].seq).toBe(2);

    mock.trigger("status", {
      patientId: "P-0042",
      heartRate: 74,
      rhythm: "regular",
      quality: 0.95,
    });
    expect(statuses[0]).toMatchObject({ heartRate: 74, rhythm: "regular" });

    mock.trigger("alert", {
      id: "al-1",
      patientId: "P-0042",
      severity: "critical",
      title: "Ventricular run",
      detail: "3 consecutive V beats",
    });
    expect(alerts[0]).toMatchObject({ id: "al-1", severity: "high" });

    feed.disconnect();
    expect(mock.emitted.at(-1)).toEqual({
      event: "unsubscribe",
      args: [{ patientId: "P-0042" }],
    });
    expect(feed.getConnection().state).toBe("idle");
  });

  it("reports reconnecting and unavailable on repeated connection errors", () => {
    const mock = fakeSocket();
    const feed = createSocketFeed({
      unavailableAfter: 2,
      createSocket: () => mock.socket,
      fetchLatest: async () => [],
    });

    feed.connect({ patientId: "P-0042", record: "233", speed: 1, offsetSeconds: 0 });
    mock.trigger("connect_error", new Error("ECONNREFUSED"));
    expect(feed.getConnection()).toMatchObject({
      state: "reconnecting",
      attempt: 1,
      message: "ECONNREFUSED",
    });

    mock.trigger("connect_error", new Error("ECONNREFUSED"));
    expect(feed.getConnection()).toMatchObject({
      state: "unavailable",
      attempt: 2,
    });

    mock.trigger("connect");
    expect(feed.getConnection()).toMatchObject({
      state: "live",
      attempt: 0,
      message: null,
    });
  });

  it("aligns samples and beats using edge t0 and streamId and drops mismatched stream beats", () => {
    const mock = fakeSocket();
    const samples: LiveSamples[] = [];
    const beats: Array<{ t: number; cls: string; confidence: number }> = [];

    const feed = createSocketFeed({
      createSocket: () => mock.socket,
      fetchLatest: async () => [],
    });

    feed.onSamples((s) => samples.push(s));
    feed.onBeats((b) => beats.push(...b.beats));
    feed.connect({ patientId: "P-0042", record: "233", speed: 1, offsetSeconds: 0 });

    mock.trigger("samples", {
      patientId: "P-0042",
      seq: 1,
      fs: 120,
      t0: 1000,
      streamId: "s-1",
      values: new Array(30).fill(0.1),
    });
    expect(samples[0].t).toBe(1000);

    // Duplicate/older batch on same streamId is skipped
    mock.trigger("samples", {
      patientId: "P-0042",
      seq: 0,
      fs: 120,
      t0: 999.75,
      streamId: "s-1",
      values: new Array(30).fill(0.1),
    });
    expect(samples).toHaveLength(1);

    // Beat from matching streamId aligns on the same clock
    mock.trigger("beats", {
      patientId: "P-0042",
      streamId: "s-1",
      beats: [{ t: 1000.1, cls: "N", confidence: 0.99 }],
    });
    // Beat from stale streamId is ignored
    mock.trigger("beats", {
      patientId: "P-0042",
      streamId: "old-stream",
      beats: [{ t: 5.0, cls: "V", confidence: 0.9 }],
    });
    expect(beats).toEqual([{ t: 1000.1, cls: "N", confidence: 0.99 }]);

    // New streamId resets the feed clock
    mock.trigger("samples", {
      patientId: "P-0042",
      seq: 0,
      fs: 120,
      t0: 0.5,
      streamId: "s-2",
      values: new Array(30).fill(0.2),
    });
    expect(samples).toHaveLength(2);
    expect(samples[1].t).toBe(0.5);
  });
});
