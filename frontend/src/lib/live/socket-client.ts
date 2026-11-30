"use client";

import { io, type Socket } from "socket.io-client";
import { getBackendUrl } from "@/lib/data/backend";

let sharedSocket: Socket | null = null;
let sharedUrl: string | null = null;

/**
 * Returns a module-level Socket.IO v4 singleton for the backend URL so
 * StrictMode remounts and multiple hooks share one WebSocket connection.
 */
export function getSharedSocket(url: string = getBackendUrl()): Socket {
  if (sharedSocket && sharedUrl === url) {
    return sharedSocket;
  }
  if (sharedSocket) {
    sharedSocket.disconnect();
  }
  sharedUrl = url;
  sharedSocket = io(url, {
    autoConnect: false,
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 15000,
    transports: ["websocket", "polling"],
  });
  return sharedSocket;
}
