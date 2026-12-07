import { useCallback, useEffect, useRef, useState } from "react";
import {
  applyRemoteStatePatch,
  type RemoteCommand,
  type RemoteHostMessage,
  type RemoteStateSnapshot,
} from "@repo/shared";

const ICE_SERVERS: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];
const ICE_BATCH_DELAY_MS = 60;

export type ConnectionState = "disconnected" | "connecting" | "connected" | "error";

function createClientId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `client-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Manages the WebRTC remote-control client lifecycle: signaling SSE, ICE batching, DataChannel, and state patches. */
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
  const iceFlushTimerRef = useRef<number | null>(null);
  const snapshotFallbackTimerRef = useRef<number | null>(null);

  const clearTimers = () => {
    if (iceFlushTimerRef.current !== null) {
      window.clearTimeout(iceFlushTimerRef.current);
      iceFlushTimerRef.current = null;
    }
    if (snapshotFallbackTimerRef.current !== null) {
      window.clearTimeout(snapshotFallbackTimerRef.current);
      snapshotFallbackTimerRef.current = null;
    }
  };

  const disconnect = useCallback((options?: { notifyServer?: boolean }) => {
    const code = activeCodeRef.current;
    if (code && (options?.notifyServer ?? true)) {
      void fetch(`/api/webrtc/rooms/${encodeURIComponent(code)}/signal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sender: "client", clientId: clientIdRef.current, kind: "client-leave" }),
      }).catch(() => {});
    }

    clearTimers();
    if (esRef.current) { esRef.current.close(); esRef.current = null; }
    if (dcRef.current) { try { dcRef.current.close(); } catch { /* ignore */ } dcRef.current = null; }
    if (pcRef.current) { try { pcRef.current.close(); } catch { /* ignore */ } pcRef.current = null; }
    activeCodeRef.current = null;
    setConnState("disconnected");
  }, []);

  const sendCommand = useCallback((cmd: RemoteCommand) => {
    const dc = dcRef.current;
    if (!dc || dc.readyState !== "open") return;
    try { dc.send(JSON.stringify(cmd)); } catch { /* ignore */ }
  }, []);

  const connectToRoom = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim().toUpperCase();
      if (!code) return;

      disconnect();
      setConnState("connecting");
      setError(null);

      try {
        const checkRes = await fetch(`/api/webrtc/rooms/${encodeURIComponent(code)}`);
        const info = (await checkRes.json()) as { exists: boolean; code: string };
        if (!info.exists) {
          setConnState("error");
          setError(`Room "${code}" was not found or has expired.`);
          return;
        }

        const normalizedCode = info.code;
        activeCodeRef.current = normalizedCode;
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
          const dc = ev.channel;
          dcRef.current = dc;
          let receivedInitial = false;

          dc.onopen = () => {
            if (esRef.current) { esRef.current.close(); esRef.current = null; }
            if (iceFlushTimerRef.current !== null) {
              window.clearTimeout(iceFlushTimerRef.current);
              iceFlushTimerRef.current = null;
            }
            iceQueue.length = 0;
            setConnState("connected");
            setError(null);

            snapshotFallbackTimerRef.current = window.setTimeout(() => {
              snapshotFallbackTimerRef.current = null;
              if (!receivedInitial && dc.readyState === "open") {
                try { dc.send(JSON.stringify({ type: "request_state" })); } catch { /* ignore */ }
              }
            }, 1500);
          };

          dc.onclose = () => {
            clearTimers();
            setConnState("disconnected");
          };

          dc.onmessage = (msgEv) => {
            try {
              const data = JSON.parse(String(msgEv.data)) as RemoteHostMessage;
              if (!data) return;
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
          if (pc.connectionState === "failed") {
            setConnState("error");
            setError("WebRTC P2P connection failed. Try reconnecting.");
          } else if (pc.connectionState === "disconnected") {
            setConnState("disconnected");
          }
        };

        const es = new EventSource(
          `/api/webrtc/rooms/${encodeURIComponent(normalizedCode)}/events?role=client&clientId=${encodeURIComponent(clientId)}`
        );
        esRef.current = es;

        es.addEventListener("connected", () => void sendSignal("client-join"));
        es.addEventListener("signal", (event) => {
          void (async () => {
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
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);
                await sendSignal("answer", { type: answer.type, sdp: answer.sdp });
              } else if (env.kind === "ice-candidate" && env.payload) {
                await pc.addIceCandidate(new RTCIceCandidate(env.payload as RTCIceCandidateInit));
              } else if (env.kind === "ice-candidates" && Array.isArray(env.payload)) {
                for (const cand of env.payload as RTCIceCandidateInit[]) {
                  if (cand) await pc.addIceCandidate(new RTCIceCandidate(cand));
                }
              }
            } catch (err) {
              console.error("WebRTC client signaling error:", err);
            }
          })();
        });

        es.onerror = () => {
          if (esRef.current === es && dcRef.current?.readyState !== "open" && es.readyState === EventSource.CLOSED) {
            setConnState("error");
            setError("Signaling stream closed.");
          }
        };
      } catch (err) {
        setConnState("error");
        setError(err instanceof Error ? err.message : "Connection failed");
      }
    },
    [disconnect]
  );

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
