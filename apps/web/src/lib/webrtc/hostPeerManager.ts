import {
  diffRemoteState,
  remoteCommandSchema,
  type RemoteCommand,
  type RemoteStateSnapshot,
  type WebRtcSignalPayload,
} from "@repo/shared";

const ICE_SERVERS: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];
const ICE_BATCH_DELAY_MS = 60;
const SNAPSHOT_COALESCE_MS = 40;

export type HostStatus = "idle" | "starting" | "hosting" | "error";

interface PeerEntry {
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  open: boolean;
  lastSnapshot: RemoteStateSnapshot | null;
  iceQueue: RTCIceCandidateInit[];
  iceFlushTimer: number | null;
}

export interface HostPeerCallbacks {
  buildSnapshot: () => RemoteStateSnapshot;
  onStatusChange: (status: HostStatus, error?: string | null) => void;
  onRoomCodeChange: (code: string | null) => void;
  onConnectedCountChange: (count: number) => void;
  onCommand: (cmd: RemoteCommand, clientId: string) => void;
  onLog: (summary: string) => void;
}

/** Manages the host WebRTC signaling lifecycle, peers, ICE batching, and delta snapshot broadcasts. */
export class HostPeerManager {
  private status: HostStatus = "idle";
  private roomCode: string | null = null;
  private hostToken: string | null = null;
  private es: EventSource | null = null;
  private startAbort: AbortController | null = null;
  private startTimer: number | null = null;
  private sseTimer: number | null = null;
  private broadcastTimer: number | null = null;
  private readonly peers = new Map<string, PeerEntry>();

  constructor(private readonly cb: HostPeerCallbacks) {}

  private setStatus(status: HostStatus, error: string | null = null) {
    this.status = status;
    this.cb.onStatusChange(status, error);
  }

  private clearStartTimers() {
    if (this.startTimer !== null) { window.clearTimeout(this.startTimer); this.startTimer = null; }
    if (this.sseTimer !== null) { window.clearTimeout(this.sseTimer); this.sseTimer = null; }
  }

  private syncConnectedCount() {
    let count = 0;
    for (const p of this.peers.values()) if (p.open) count++;
    this.cb.onConnectedCountChange(count);
  }

  private async sendSignal(
    code: string,
    hostToken: string,
    clientId: string,
    kind: WebRtcSignalPayload["kind"],
    payload?: unknown
  ) {
    await fetch(`/api/webrtc/rooms/${encodeURIComponent(code)}/signal`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender: "host", hostToken, clientId, kind, payload }),
    });
  }

  sendSnapshotToClient(clientId: string, forceFull = true) {
    const peer = this.peers.get(clientId);
    if (peer) this.sendSnapshotToPeer(peer, this.cb.buildSnapshot(), forceFull);
  }

  private sendSnapshotToPeer(entry: PeerEntry, snapshot: RemoteStateSnapshot, forceFull: boolean) {
    if (!entry.dc || entry.dc.readyState !== "open") return;
    try {
      if (forceFull || !entry.lastSnapshot) {
        entry.dc.send(JSON.stringify(snapshot));
        entry.lastSnapshot = snapshot;
        return;
      }
      const patch = diffRemoteState(entry.lastSnapshot, snapshot);
      if (!patch) return;
      entry.dc.send(JSON.stringify(patch));
      entry.lastSnapshot = snapshot;
    } catch {
      // ignore transient send errors
    }
  }

  scheduleBroadcast(delayMs = SNAPSHOT_COALESCE_MS) {
    if (this.broadcastTimer !== null) return;
    this.broadcastTimer = window.setTimeout(() => {
      this.broadcastTimer = null;
      let hasOpen = false;
      for (const p of this.peers.values()) if (p.dc?.readyState === "open") { hasOpen = true; break; }
      if (!hasOpen) return;
      const snapshot = this.cb.buildSnapshot();
      for (const p of this.peers.values()) this.sendSnapshotToPeer(p, snapshot, false);
    }, delayMs);
  }

  private cleanupPeer(clientId: string) {
    const existing = this.peers.get(clientId);
    if (!existing) return;
    if (existing.iceFlushTimer !== null) window.clearTimeout(existing.iceFlushTimer);
    existing.iceQueue.length = 0;
    try { existing.dc?.close(); } catch { /* ignore */ }
    try { existing.pc.close(); } catch { /* ignore */ }
    this.peers.delete(clientId);
    this.syncConnectedCount();
  }

  private async createPeer(code: string, hostToken: string, clientId: string) {
    this.cleanupPeer(clientId);

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const dc = pc.createDataChannel("remote-control", { ordered: true });
    const entry: PeerEntry = { pc, dc, open: false, lastSnapshot: null, iceQueue: [], iceFlushTimer: null };
    this.peers.set(clientId, entry);

    const flushIce = () => {
      if (entry.iceFlushTimer !== null) { window.clearTimeout(entry.iceFlushTimer); entry.iceFlushTimer = null; }
      if (entry.iceQueue.length === 0) return;
      void this.sendSignal(code, hostToken, clientId, "ice-candidates", entry.iceQueue.splice(0));
    };

    pc.onicecandidate = (ev) => {
      if (entry.open || pc.connectionState === "connected") {
        entry.iceQueue.length = 0;
        if (entry.iceFlushTimer !== null) { window.clearTimeout(entry.iceFlushTimer); entry.iceFlushTimer = null; }
        return;
      }
      if (ev.candidate) {
        entry.iceQueue.push(ev.candidate.toJSON());
        if (entry.iceFlushTimer === null) {
          entry.iceFlushTimer = window.setTimeout(flushIce, ICE_BATCH_DELAY_MS);
        }
      } else {
        flushIce();
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed" || pc.connectionState === "disconnected") {
        entry.open = false;
        this.syncConnectedCount();
      }
    };

    dc.onopen = () => {
      entry.open = true;
      if (entry.iceFlushTimer !== null) { window.clearTimeout(entry.iceFlushTimer); entry.iceFlushTimer = null; }
      entry.iceQueue.length = 0;
      this.syncConnectedCount();
      this.cb.onLog(`Remote connected (${clientId.slice(0, 6)})`);
      this.sendSnapshotToPeer(entry, this.cb.buildSnapshot(), true);
    };

    dc.onclose = () => {
      entry.open = false;
      this.syncConnectedCount();
      this.cb.onLog(`Remote disconnected (${clientId.slice(0, 6)})`);
    };

    dc.onmessage = (ev) => {
      try {
        const parsed = remoteCommandSchema.safeParse(JSON.parse(String(ev.data)));
        if (parsed.success) this.cb.onCommand(parsed.data, clientId);
      } catch {
        // ignore malformed messages
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this.sendSignal(code, hostToken, clientId, "offer", { type: offer.type, sdp: offer.sdp });
  }

  async start(): Promise<void> {
    if (this.status === "starting" || this.status === "hosting") return;
    this.setStatus("starting", null);

    const abort = new AbortController();
    this.startAbort = abort;
    this.startTimer = window.setTimeout(() => abort.abort(), 10_000);

    try {
      const res = await fetch("/api/webrtc/rooms", { method: "POST", signal: abort.signal });
      if (!res.ok) throw new Error(`Failed to create room (${res.status})`);
      const data = (await res.json()) as { code: string; hostToken: string };
      if (this.startAbort !== abort) return; // stopped while creating

      this.roomCode = data.code;
      this.hostToken = data.hostToken;
      this.cb.onRoomCodeChange(data.code);

      const es = new EventSource(
        `/api/webrtc/rooms/${encodeURIComponent(data.code)}/events?role=host&hostToken=${encodeURIComponent(data.hostToken)}`
      );
      this.es = es;

      const markHosting = () => {
        if (this.status === "hosting" || this.es !== es) return;
        this.clearStartTimers();
        this.setStatus("hosting", null);
        this.cb.onLog(`Hosting room ${data.code}`);
      };

      this.sseTimer = window.setTimeout(() => {
        if (this.status !== "hosting" && this.es === es) {
          es.close();
          this.es = null;
          this.setStatus("error", "Timed out connecting to signaling server. Please retry.");
        }
      }, 10_000);

      es.onopen = markHosting;
      es.addEventListener("connected", markHosting);
      es.addEventListener("signal", (event) => {
        void this.handleSignalEvent(data.code, data.hostToken, (event as MessageEvent).data);
      });
      es.onerror = () => {
        if (this.status !== "hosting" || es.readyState === EventSource.CLOSED) {
          this.clearStartTimers();
          this.setStatus("error", "Signaling connection failed. Please retry.");
        }
      };
    } catch (err) {
      this.clearStartTimers();
      if (this.startAbort !== abort) return; // intentionally stopped
      const msg =
        err instanceof Error && err.name === "AbortError"
          ? "Request timed out while creating room. Please retry."
          : err instanceof Error
            ? err.message
            : "Failed to start host";
      this.setStatus("error", msg);
    }
  }

  private async handleSignalEvent(code: string, hostToken: string, raw: unknown) {
    try {
      const env = JSON.parse(String(raw)) as {
        sender: "host" | "client";
        clientId: string;
        kind: string;
        payload?: unknown;
      };
      if (env.sender !== "client") return;

      if (env.kind === "client-join") {
        await this.createPeer(code, hostToken, env.clientId);
      } else if (env.kind === "answer") {
        const peer = this.peers.get(env.clientId);
        if (peer && env.payload) {
          await peer.pc.setRemoteDescription(new RTCSessionDescription(env.payload as RTCSessionDescriptionInit));
        }
      } else if (env.kind === "ice-candidate") {
        const peer = this.peers.get(env.clientId);
        if (peer && env.payload) {
          await peer.pc.addIceCandidate(new RTCIceCandidate(env.payload as RTCIceCandidateInit));
        }
      } else if (env.kind === "ice-candidates") {
        const peer = this.peers.get(env.clientId);
        if (peer && Array.isArray(env.payload)) {
          for (const cand of env.payload as RTCIceCandidateInit[]) {
            if (cand) await peer.pc.addIceCandidate(new RTCIceCandidate(cand));
          }
        }
      } else if (env.kind === "client-leave") {
        this.cleanupPeer(env.clientId);
      }
    } catch (err) {
      console.error("WebRTC host signaling error:", err);
    }
  }

  async stop(): Promise<void> {
    const code = this.roomCode;
    const token = this.hostToken;

    this.startAbort?.abort();
    this.startAbort = null;
    this.clearStartTimers();

    if (this.broadcastTimer !== null) { window.clearTimeout(this.broadcastTimer); this.broadcastTimer = null; }
    if (this.es) { this.es.close(); this.es = null; }

    const closedMsg = JSON.stringify({ type: "room_closed" });
    for (const entry of this.peers.values()) {
      if (entry.dc?.readyState === "open") {
        try { entry.dc.send(closedMsg); } catch { /* ignore */ }
      }
    }
    for (const id of Array.from(this.peers.keys())) this.cleanupPeer(id);

    this.roomCode = null;
    this.hostToken = null;
    this.cb.onRoomCodeChange(null);
    this.cb.onConnectedCountChange(0);
    this.setStatus("idle", null);

    if (code && token) {
      try {
        await fetch(`/api/webrtc/rooms/${encodeURIComponent(code)}`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ hostToken: token }),
        });
      } catch {
        // ignore teardown errors
      }
    }
  }
}
