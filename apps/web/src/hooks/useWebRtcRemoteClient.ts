import { useCallback, useEffect, useRef, useState } from "react";
import {
  applyRemoteStatePatch,
  type RemoteCommand,
  type RemoteHostMessage,
  type RemoteStateSnapshot,
} from "@repo/shared";

const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];
const ICE_BATCH_DELAY_MS = 60;
const KEEPALIVE_INTERVAL_MS = 15_000;
const DISCONNECT_GRACE_MS = 4_000;
const MAX_AUTO_RECONNECTS = 5;

export type ConnectionState = "disconnected" | "connecting" | "connected" | "error";

function createClientId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `client-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Manages the WebRTC remote-control client lifecycle: signaling SSE, ICE batching, DataChannel, keepalive, and auto-reconnect. */
export function useWebRtcRemoteClient(initialCode?: string) {
  const [roomInput, setRoomInput] = useState(initialCode ?? "");
  const [connState, setConnState] = useState<ConnectionState>("disconnected");
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<RemoteStateSnapshot | null>(null);

  const clientIdRef = useRef(createClientId());
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const activeCodeRef = useRef<string | null>(null);
  const lastRoomCodeRef = useRef<string | null>(null);
  const shouldAutoReconnectRef = useRef(false);
  const reconnectAttemptsRef = useRef(0);
  const connectGenRef = useRef(0);

  const iceFlushTimerRef = useRef<number | null>(null);
  const snapshotFallbackTimerRef = useRef<number | null>(null);
  const keepaliveTimerRef = useRef<number | null>(null);
  const disconnectGraceTimerRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    for (const ref of [iceFlushTimerRef, snapshotFallbackTimerRef, disconnectGraceTimerRef, reconnectTimerRef]) {
      if (ref.current !== null) {
        window.clearTimeout(ref.current);
        ref.current = null;
      }
    }
    if (keepaliveTimerRef.current !== null) {
      window.clearInterval(keepaliveTimerRef.current);
      keepaliveTimerRef.current = null;
    }
  }, []);

  const teardownTransport = useCallback(
    (notifyServer: boolean) => {
      const code = activeCodeRef.current;
      if (code && notifyServer) {
        void fetch(`/api/webrtc/rooms/${encodeURIComponent(code)}/signal`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sender: "client", clientId: clientIdRef.current, kind: "client-leave" }),
        }).catch(() => {});
      }

      clearTimers();
      if (esRef.current) { esRef.current.close(); esRef.current = null; }
      if (dcRef.current) {
        dcRef.current.onclose = null;
        dcRef.current.onmessage = null;
        dcRef.current.onopen = null;
        try { dcRef.current.close(); } catch { /* ignore */ }
        dcRef.current = null;
      }
      if (pcRef.current) {
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.onicecandidate = null;
        pcRef.current.ondatachannel = null;
        try { pcRef.current.close(); } catch { /* ignore */ }
        pcRef.current = null;
      }
      activeCodeRef.current = null;
    },
    [clearTimers]
  );

  const disconnect = useCallback(
    (options?: { notifyServer?: boolean }) => {
      connectGenRef.current += 1;
      shouldAutoReconnectRef.current = false;
      reconnectAttemptsRef.current = 0;
      teardownTransport(options?.notifyServer ?? true);
      setConnState("disconnected");
    },
    [teardownTransport]
  );

  const sendCommand = useCallback((cmd: RemoteCommand) => {
    const dc = dcRef.current;
    if (!dc || dc.readyState !== "open") return;
    try { dc.send(JSON.stringify(cmd)); } catch { /* ignore */ }
  }, []);

  const connectToRoomRef = useRef<(rawCode: string, isReconnect?: boolean) => Promise<void>>(async () => {});

  const scheduleReconnect = useCallback(() => {
    if (!shouldAutoReconnectRef.current || !lastRoomCodeRef.current) return;
    if (reconnectTimerRef.current !== null) return;
    if (reconnectAttemptsRef.current >= MAX_AUTO_RECONNECTS) {
      shouldAutoReconnectRef.current = false;
      setConnState("error");
      setError("Connection lost. Tap Connect to rejoin.");
      return;
    }

    const attempt = reconnectAttemptsRef.current;
    reconnectAttemptsRef.current = attempt + 1;
    const delay = Math.min(8_000, 1_000 * Math.pow(1.6, attempt));
    setConnState("connecting");

    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      if (shouldAutoReconnectRef.current && lastRoomCodeRef.current) {
        void connectToRoomRef.current(lastRoomCodeRef.current, true);
      }
    }, delay);
  }, []);

  const connectToRoom = useCallback(
    async (rawCode: string, isReconnect = false) => {
      const code = rawCode.trim().toUpperCase();
      if (!code) return;

      const myGen = ++connectGenRef.current;
      teardownTransport(!isReconnect);
      if (!isReconnect) {
        reconnectAttemptsRef.current = 0;
        setError(null);
      }
      shouldAutoReconnectRef.current = true;
      lastRoomCodeRef.current = code;
      setConnState("connecting");

      try {
        const checkRes = await fetch(`/api/webrtc/rooms/${encodeURIComponent(code)}`);
        if (connectGenRef.current !== myGen) return;
        const info = (await checkRes.json()) as { exists: boolean; code: string };
        if (connectGenRef.current !== myGen) return;
        if (!info.exists) {
          shouldAutoReconnectRef.current = false;
          setConnState("error");
          setError(`Room "${code}" was not found or has expired.`);
          return;
        }

        const normalizedCode = info.code;
        activeCodeRef.current = normalizedCode;
        lastRoomCodeRef.current = normalizedCode;
        setRoomInput(normalizedCode);

        const clientId = clientIdRef.current;
        const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
        pcRef.current = pc;

        const sendSignal = async (
          kind: "answer" | "ice-candidate" | "ice-candidates" | "client-join",
          payload?: unknown
        ) => {
          await fetch(`/api/webrtc/rooms/${encodeURIComponent(normalizedCode)}/signal`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sender: "client", clientId, kind, payload }),
          });
        };

        const iceQueue: RTCIceCandidateInit[] = [];
        const flushIce = () => {
          if (iceFlushTimerRef.current !== null) {
            window.clearTimeout(iceFlushTimerRef.current);
            iceFlushTimerRef.current = null;
          }
          if (iceQueue.length > 0) void sendSignal("ice-candidates", iceQueue.splice(0));
        };

        let remoteDescSet = false;
        const remoteIceQueue: RTCIceCandidateInit[] = [];
        const addRemoteCandidates = async (candidates: RTCIceCandidateInit[]) => {
          for (const cand of candidates) {
            if (!cand) continue;
            if (!remoteDescSet) {
              remoteIceQueue.push(cand);
            } else {
              try {
                await pc.addIceCandidate(new RTCIceCandidate(cand));
              } catch {
                // ignore stale candidate
              }
            }
          }
        };

        pc.onicecandidate = (ev) => {
          if (dcRef.current?.readyState === "open" || pc.connectionState === "connected") {
            iceQueue.length = 0;
            if (iceFlushTimerRef.current !== null) {
              window.clearTimeout(iceFlushTimerRef.current);
              iceFlushTimerRef.current = null;
            }
            return;
          }
          if (ev.candidate) {
            iceQueue.push(ev.candidate.toJSON());
            if (iceFlushTimerRef.current === null) {
              iceFlushTimerRef.current = window.setTimeout(flushIce, ICE_BATCH_DELAY_MS);
            }
          } else {
            flushIce();
          }
        };

        pc.ondatachannel = (ev) => {
          if (connectGenRef.current !== myGen) return;
          const dc = ev.channel;
          dcRef.current = dc;
          let receivedInitial = false;

          dc.onopen = () => {
            if (connectGenRef.current !== myGen) return;
            if (esRef.current) { esRef.current.close(); esRef.current = null; }
            if (iceFlushTimerRef.current !== null) {
              window.clearTimeout(iceFlushTimerRef.current);
              iceFlushTimerRef.current = null;
            }
            if (disconnectGraceTimerRef.current !== null) {
              window.clearTimeout(disconnectGraceTimerRef.current);
              disconnectGraceTimerRef.current = null;
            }
            iceQueue.length = 0;
            reconnectAttemptsRef.current = 0;
            setConnState("connected");
            setError(null);

            if (keepaliveTimerRef.current !== null) window.clearInterval(keepaliveTimerRef.current);
            keepaliveTimerRef.current = window.setInterval(() => {
              if (dc.readyState === "open") {
                try { dc.send('{"type":"ping"}'); } catch { /* ignore */ }
              }
            }, KEEPALIVE_INTERVAL_MS);

            snapshotFallbackTimerRef.current = window.setTimeout(() => {
              snapshotFallbackTimerRef.current = null;
              if (!receivedInitial && dc.readyState === "open") {
                try { dc.send(JSON.stringify({ type: "request_state" })); } catch { /* ignore */ }
              }
            }, 1500);
          };

          dc.onclose = () => {
            if (connectGenRef.current !== myGen) return;
            clearTimers();
            if (shouldAutoReconnectRef.current) {
              scheduleReconnect();
            } else {
              setConnState("disconnected");
            }
          };

          dc.onmessage = (msgEv) => {
            try {
              const data = JSON.parse(String(msgEv.data)) as RemoteHostMessage;
              if (!data || data.type === "pong") return;
              if (data.type === "state_snapshot") {
                receivedInitial = true;
                if (snapshotFallbackTimerRef.current !== null) {
                  window.clearTimeout(snapshotFallbackTimerRef.current);
                  snapshotFallbackTimerRef.current = null;
                }
                setSnapshot(data);
              } else if (data.type === "state_patch") {
                setSnapshot((prev) => (prev ? applyRemoteStatePatch(prev, data) : prev));
              } else if (data.type === "room_closed") {
                setError("Host ended the remote session.");
                disconnect({ notifyServer: false });
              }
            } catch {
              // ignore malformed messages
            }
          };
        };

        pc.onconnectionstatechange = () => {
          if (connectGenRef.current !== myGen) return;
          if (pc.connectionState === "connected") {
            if (disconnectGraceTimerRef.current !== null) {
              window.clearTimeout(disconnectGraceTimerRef.current);
              disconnectGraceTimerRef.current = null;
            }
            if (dcRef.current?.readyState === "open") {
              setConnState("connected");
              setError(null);
            }
          } else if (pc.connectionState === "disconnected") {
            // Transient state on mobile/Wi-Fi; allow brief recovery before reconnecting
            if (disconnectGraceTimerRef.current === null) {
              disconnectGraceTimerRef.current = window.setTimeout(() => {
                disconnectGraceTimerRef.current = null;
                if (connectGenRef.current !== myGen) return;
                if (pc.connectionState !== "connected" && shouldAutoReconnectRef.current) {
                  scheduleReconnect();
                }
              }, DISCONNECT_GRACE_MS);
            }
          } else if (pc.connectionState === "failed") {
            if (shouldAutoReconnectRef.current) {
              scheduleReconnect();
            } else {
              setConnState("error");
              setError("WebRTC P2P connection failed. Try reconnecting.");
            }
          }
        };

        const es = new EventSource(
          `/api/webrtc/rooms/${encodeURIComponent(normalizedCode)}/events?role=client&clientId=${encodeURIComponent(clientId)}`
        );
        esRef.current = es;

        es.addEventListener("connected", () => void sendSignal("client-join"));
        es.addEventListener("signal", (event) => {
          void (async () => {
            if (connectGenRef.current !== myGen) return;
            try {
              const env = JSON.parse((event as MessageEvent).data) as {
                sender: "host" | "client";
                kind: string;
                payload?: unknown;
              };
              if (env.kind === "room-closed") {
                setError("Host ended the remote session.");
                disconnect({ notifyServer: false });
                return;
              }
              if (env.sender !== "host") return;

              if (env.kind === "offer" && env.payload) {
                await pc.setRemoteDescription(new RTCSessionDescription(env.payload as RTCSessionDescriptionInit));
                remoteDescSet = true;
                if (remoteIceQueue.length > 0) {
                  await addRemoteCandidates(remoteIceQueue.splice(0));
                }
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);
                await sendSignal("answer", { type: answer.type, sdp: answer.sdp });
              } else if (env.kind === "ice-candidate" && env.payload) {
                await addRemoteCandidates([env.payload as RTCIceCandidateInit]);
              } else if (env.kind === "ice-candidates" && Array.isArray(env.payload)) {
                await addRemoteCandidates(env.payload as RTCIceCandidateInit[]);
              }
            } catch (err) {
              console.error("WebRTC client signaling error:", err);
            }
          })();
        });

        es.onerror = () => {
          if (connectGenRef.current !== myGen) return;
          if (esRef.current === es && dcRef.current?.readyState !== "open" && es.readyState === EventSource.CLOSED) {
            if (shouldAutoReconnectRef.current) {
              scheduleReconnect();
            } else {
              setConnState("error");
              setError("Signaling stream closed.");
            }
          }
        };
      } catch (err) {
        if (connectGenRef.current !== myGen) return;
        if (shouldAutoReconnectRef.current && isReconnect) {
          scheduleReconnect();
        } else {
          setConnState("error");
          setError(err instanceof Error ? err.message : "Connection failed");
        }
      }
    },
    [clearTimers, disconnect, scheduleReconnect, teardownTransport]
  );

  connectToRoomRef.current = connectToRoom;

  // Automatically recover when a mobile browser wakes from sleep or regains network
  useEffect(() => {
    const maybeResume = () => {
      if (document.visibilityState === "hidden") return;
      if (!shouldAutoReconnectRef.current || !lastRoomCodeRef.current) return;
      const dcOpen = dcRef.current?.readyState === "open";
      const pcHealthy = pcRef.current?.connectionState === "connected";
      if (!dcOpen || !pcHealthy) {
        reconnectAttemptsRef.current = 0;
        void connectToRoomRef.current(lastRoomCodeRef.current, true);
      }
    };
    document.addEventListener("visibilitychange", maybeResume);
    window.addEventListener("online", maybeResume);
    return () => {
      document.removeEventListener("visibilitychange", maybeResume);
      window.removeEventListener("online", maybeResume);
    };
  }, []);

  useEffect(() => {
    if (initialCode) void connectToRoom(initialCode);
    return () => disconnect();
  }, [initialCode, connectToRoom, disconnect]);

  return {
    roomInput,
    setRoomInput,
    connState,
    error,
    snapshot,
    connectToRoom,
    disconnect,
    sendCommand,
  };
}
