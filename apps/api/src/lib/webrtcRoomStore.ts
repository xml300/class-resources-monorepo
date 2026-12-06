import crypto from "node:crypto";
import type { WebRtcSignalPayload } from "@repo/shared";

export interface SignalEnvelope {
  sender: "host" | "client";
  clientId: string;
  kind: WebRtcSignalPayload["kind"] | "room-closed";
  payload?: unknown;
  timestamp: number;
}

type SignalListener = (envelope: SignalEnvelope) => void;

interface RoomRecord {
  code: string;
  hostToken: string;
  createdAt: number;
  lastActivity: number;
  hostListeners: Set<SignalListener>;
  clientListeners: Map<string, Set<SignalListener>>;
  pendingForHost: SignalEnvelope[];
  pendingForClient: Map<string, SignalEnvelope[]>;
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const MAX_PENDING_PER_TARGET = 100;

function generateRoomCode(): string {
  const bytes = crypto.randomBytes(8);
  let raw = "";
  for (let i = 0; i < 8; i++) {
    raw += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function normalizeRoomCode(code: string): string {
  const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4, 8)}`;
  }
  return code.trim().toUpperCase();
}

export class WebRtcRoomStore {
  private readonly rooms = new Map<string, RoomRecord>();
  private readonly ttlMs: number;

  constructor(ttlMs = DEFAULT_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  cleanupExpired(now = Date.now()): number {
    let removed = 0;
    for (const [code, room] of this.rooms) {
      if (now - room.lastActivity > this.ttlMs) {
        this.closeRoom(code, room.hostToken);
        removed++;
      }
    }
    return removed;
  }

  createRoom(now = Date.now()): {
    code: string;
    hostToken: string;
    expiresAt: number;
  } {
    this.cleanupExpired(now);
    let code = generateRoomCode();
    while (this.rooms.has(code)) {
      code = generateRoomCode();
    }
    const hostToken = crypto.randomBytes(24).toString("hex");
    this.rooms.set(code, {
      code,
      hostToken,
      createdAt: now,
      lastActivity: now,
      hostListeners: new Set(),
      clientListeners: new Map(),
      pendingForHost: [],
      pendingForClient: new Map(),
    });
    return {
      code,
      hostToken,
      expiresAt: now + this.ttlMs,
    };
  }

  getRoomInfo(rawCode: string): {
    exists: boolean;
    code: string;
    activeClients: number;
  } {
    const code = normalizeRoomCode(rawCode);
    const room = this.rooms.get(code);
    if (!room) {
      return { exists: false, code, activeClients: 0 };
    }
    return {
      exists: true,
      code: room.code,
      activeClients: room.clientListeners.size,
    };
  }

  verifyHost(rawCode: string, hostToken: string | undefined): boolean {
    if (!hostToken) return false;
    const room = this.rooms.get(normalizeRoomCode(rawCode));
    return Boolean(room && room.hostToken === hostToken);
  }

  subscribeHost(
    rawCode: string,
    hostToken: string,
    listener: SignalListener
  ): (() => void) | null {
    const room = this.rooms.get(normalizeRoomCode(rawCode));
    if (!room || room.hostToken !== hostToken) return null;
    room.lastActivity = Date.now();
    room.hostListeners.add(listener);

    if (room.pendingForHost.length > 0) {
      const queued = room.pendingForHost.splice(0, room.pendingForHost.length);
      for (const item of queued) {
        listener(item);
      }
    }

    return () => {
      room.hostListeners.delete(listener);
    };
  }

  subscribeClient(
    rawCode: string,
    clientId: string,
    listener: SignalListener
  ): (() => void) | null {
    const room = this.rooms.get(normalizeRoomCode(rawCode));
    if (!room) return null;
    room.lastActivity = Date.now();

    let listeners = room.clientListeners.get(clientId);
    if (!listeners) {
      listeners = new Set();
      room.clientListeners.set(clientId, listeners);
    }
    listeners.add(listener);

    const queued = room.pendingForClient.get(clientId);
    if (queued && queued.length > 0) {
      room.pendingForClient.delete(clientId);
      for (const item of queued) {
        listener(item);
      }
    }

    return () => {
      const set = room.clientListeners.get(clientId);
      if (set) {
        set.delete(listener);
        if (set.size === 0) {
          room.clientListeners.delete(clientId);
        }
      }
    };
  }

  relaySignal(
    rawCode: string,
    signal: WebRtcSignalPayload
  ): { ok: true } | { ok: false; status: number; error: string } {
    const room = this.rooms.get(normalizeRoomCode(rawCode));
    if (!room) {
      return { ok: false, status: 404, error: "Room not found" };
    }
    if (signal.sender === "host" && signal.hostToken !== room.hostToken) {
      return { ok: false, status: 403, error: "Invalid host token" };
    }

    room.lastActivity = Date.now();
    const envelope: SignalEnvelope = {
      sender: signal.sender,
      clientId: signal.clientId,
      kind: signal.kind,
      payload: signal.payload,
      timestamp: Date.now(),
    };

    if (signal.sender === "client") {
      if (room.hostListeners.size > 0) {
        for (const listener of room.hostListeners) {
          listener(envelope);
        }
      } else {
        room.pendingForHost.push(envelope);
        if (room.pendingForHost.length > MAX_PENDING_PER_TARGET) {
          room.pendingForHost.shift();
        }
      }
    } else {
      const listeners = room.clientListeners.get(signal.clientId);
      if (listeners && listeners.size > 0) {
        for (const listener of listeners) {
          listener(envelope);
        }
      } else {
        const list = room.pendingForClient.get(signal.clientId) ?? [];
        list.push(envelope);
        if (list.length > MAX_PENDING_PER_TARGET) {
          list.shift();
        }
        room.pendingForClient.set(signal.clientId, list);
      }
    }

    return { ok: true };
  }

  closeRoom(rawCode: string, hostToken: string | undefined): boolean {
    const code = normalizeRoomCode(rawCode);
    const room = this.rooms.get(code);
    if (!room || !hostToken || room.hostToken !== hostToken) {
      return false;
    }

    const closedEnvelope: SignalEnvelope = {
      sender: "host",
      clientId: "*",
      kind: "room-closed",
      timestamp: Date.now(),
    };

    for (const listeners of room.clientListeners.values()) {
      for (const listener of listeners) {
        listener(closedEnvelope);
      }
    }

    this.rooms.delete(code);
    return true;
  }
}

export const webrtcRoomStore = new WebRtcRoomStore();
