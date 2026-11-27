import { createFallbackFeed } from "./fallback-feed";
import { createMockFeed } from "./mock-feed";
import { createReplayFeed } from "./replay-feed";
import { createSocketFeed } from "./socket-feed";
import type { FeedKind, LiveFeed } from "./types";

export * from "./types";
export { FALLBACK_MESSAGE } from "./fallback-feed";

/**
 * - `auto`: backend Socket.IO if available, otherwise ML replay, then simulated feed
 * - `socket`: backend Socket.IO only; an unreachable backend shows an unavailable state
 * - `replay`: replay only; an unreachable service shows an unavailable state
 * - `mock`: always the simulated feed
 */
export type LiveFeedMode = "auto" | "socket" | "replay" | "mock";

export function resolveFeedMode(value: string | undefined): LiveFeedMode {
  const text = value?.trim().toLowerCase();
  return text === "socket" || text === "replay" || text === "mock" ? text : "auto";
}

/** Reads NEXT_PUBLIC_LIVE_FEED, which the build inlines into the browser code. */
export function configuredFeedMode(): LiveFeedMode {
  return resolveFeedMode(process.env.NEXT_PUBLIC_LIVE_FEED);
}

export type CreateFeedOptions = {
  mode?: LiveFeedMode;
  /** Replacements for tests. */
  socket?: LiveFeed;
  replay?: LiveFeed;
  mock?: LiveFeed;
};

/**
 * The one place that decides where live data comes from. To use a real
 * backend feed, return it from here; the pages only use the LiveFeed interface.
 */
export function createLiveFeed(options: CreateFeedOptions = {}): LiveFeed {
  const mode = options.mode ?? configuredFeedMode();
  if (mode === "mock") return options.mock ?? createMockFeed();
  if (mode === "replay") return options.replay ?? createReplayFeed();
  if (mode === "socket") return options.socket ?? createSocketFeed();

  const replay = options.replay ?? createReplayFeed();
  const mock = options.mock ?? createMockFeed();
  if ((options.replay || options.mock) && !options.socket) {
    return createFallbackFeed(replay, mock);
  }
  const socket = options.socket ?? createSocketFeed();
  return createFallbackFeed(socket, createFallbackFeed(replay, mock));
}

export function feedLabel(kind: FeedKind): string {
  switch (kind) {
    case "socket":
      return "Live device";
    case "mock":
      return "Simulated feed";
    case "replay":
      return "Live replay";
  }
}
