import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent,
} from "react";
import { useParams } from "react-router-dom";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronsDown,
  ChevronsUp,
  Code2,
  Eye,
  EyeOff,
  FastForward,
  FileCode2,
  Home,
  Maximize2,
  Megaphone,
  PanelLeft,
  Pause,
  Play,
  Presentation,
  Radio,
  RefreshCw,
  Send,
  SkipBack,
  SkipForward,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Wifi,
  WifiOff,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { RemoteCommand, RemoteStateSnapshot } from "@repo/shared";

const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

type ConnectionState = "disconnected" | "connecting" | "connected" | "error";
type RemoteTab = "slides" | "page" | "editor" | "resources";

function createClientId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `client-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function RemoteControlPage() {
  const { code: paramCode } = useParams<{ code?: string }>();
  const [roomInput, setRoomInput] = useState(paramCode ?? "");
  const [connState, setConnState] = useState<ConnectionState>("disconnected");
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<RemoteStateSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<RemoteTab>("page");
  const [bannerText, setBannerText] = useState("");
  const [slideUrlInput, setSlideUrlInput] = useState("");
  const [pointerActive, setPointerActive] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiMode, setAiMode] = useState<"insert" | "replace">("insert");

  const clientIdRef = useRef(createClientId());
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const activeCodeRef = useRef<string | null>(null);
  const lastPointerSentRef = useRef(0);

  const disconnect = useCallback(() => {
    const code = activeCodeRef.current;
    if (code) {
      void fetch(`/api/webrtc/rooms/${encodeURIComponent(code)}/signal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sender: "client",
          clientId: clientIdRef.current,
          kind: "client-leave",
        }),
      }).catch(() => {});
    }

    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
    if (dcRef.current) {
      try {
        dcRef.current.close();
      } catch {
        // ignore
      }
      dcRef.current = null;
    }
    if (pcRef.current) {
      try {
        pcRef.current.close();
      } catch {
        // ignore
      }
      pcRef.current = null;
    }
    activeCodeRef.current = null;
    setConnState("disconnected");
  }, []);

  const sendCommand = useCallback((cmd: RemoteCommand) => {
    const dc = dcRef.current;
    if (!dc || dc.readyState !== "open") return;
    try {
      dc.send(JSON.stringify(cmd));
    } catch {
      // ignore transient errors
    }
  }, []);

  const connectToRoom = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim().toUpperCase();
      if (!code) return;

      disconnect();
      setConnState("connecting");
      setError(null);

      try {
        const checkRes = await fetch(
          `/api/webrtc/rooms/${encodeURIComponent(code)}`
        );
        const info = (await checkRes.json()) as {
          exists: boolean;
          code: string;
        };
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
          kind: "answer" | "ice-candidate" | "client-join",
          payload?: unknown
        ) => {
          await fetch(
            `/api/webrtc/rooms/${encodeURIComponent(normalizedCode)}/signal`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                sender: "client",
                clientId,
                kind,
                payload,
              }),
            }
          );
        };

        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            void sendSignal("ice-candidate", ev.candidate.toJSON());
          }
        };

        pc.ondatachannel = (ev) => {
          const dc = ev.channel;
          dcRef.current = dc;
          dc.onopen = () => {
            setConnState("connected");
            setError(null);
            try {
              dc.send(JSON.stringify({ type: "request_state" }));
            } catch {
              // ignore
            }
          };
          dc.onclose = () => {
            setConnState("disconnected");
          };
          dc.onmessage = (msgEv) => {
            try {
              const data = JSON.parse(String(msgEv.data)) as RemoteStateSnapshot;
              if (data && data.type === "state_snapshot") {
                setSnapshot(data);
              }
            } catch {
              // ignore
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
          `/api/webrtc/rooms/${encodeURIComponent(
            normalizedCode
          )}/events?role=client&clientId=${encodeURIComponent(clientId)}`
        );
        esRef.current = es;

        es.addEventListener("connected", () => {
          void sendSignal("client-join");
        });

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
                disconnect();
                return;
              }
              if (env.sender !== "host") return;

              if (env.kind === "offer" && env.payload) {
                await pc.setRemoteDescription(
                  new RTCSessionDescription(
                    env.payload as RTCSessionDescriptionInit
                  )
                );
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);
                await sendSignal("answer", {
                  type: answer.type,
                  sdp: answer.sdp,
                });
              } else if (env.kind === "ice-candidate" && env.payload) {
                await pc.addIceCandidate(
                  new RTCIceCandidate(env.payload as RTCIceCandidateInit)
                );
              }
            } catch (err) {
              console.error("WebRTC client signaling error:", err);
            }
          })();
        });

        es.onerror = () => {
          if (es.readyState === EventSource.CLOSED) {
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

  // Auto-connect if room code is in URL
  useEffect(() => {
    if (paramCode) {
      void connectToRoom(paramCode);
    }
    return () => {
      disconnect();
    };
  }, [paramCode, connectToRoom, disconnect]);

  // Auto-switch remote tab when Host enters Slides or Editor
  useEffect(() => {
    if (!snapshot) return;
    if (snapshot.slides.active) {
      setActiveTab("slides");
    } else if (snapshot.editor.active) {
      setActiveTab("editor");
    }
  }, [snapshot?.slides.active, snapshot?.editor.active]);

  const handleConnectSubmit = (e: FormEvent) => {
    e.preventDefault();
    void connectToRoom(roomInput);
  };

  const handleBannerSubmit = (e: FormEvent) => {
    e.preventDefault();
    sendCommand({
      type: "banner",
      message: bannerText.trim() || null,
      tone: "highlight",
    });
  };

  const handleSlideUrlSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!slideUrlInput.trim()) return;
    sendCommand({
      type: "slides_load_url",
      url: slideUrlInput.trim(),
    });
    setSlideUrlInput("");
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!pointerActive) return;
    const now = performance.now();
    if (now - lastPointerSentRef.current < 30) return;
    lastPointerSentRef.current = now;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    sendCommand({ type: "slides_pointer", x, y });
  };

  const handlePointerEnd = () => {
    setPointerActive(false);
    sendCommand({ type: "slides_pointer", x: null, y: null });
  };

  const isConnected = connState === "connected";

  return (
    <div className="mx-auto max-w-md space-y-4 px-3 py-4 pb-12 sm:px-4">
      {/* Remote Header & Connection Card */}
      <div className="rounded-3xl border border-zinc-800 bg-zinc-900/90 p-4 shadow-2xl">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-700/60 bg-emerald-950/70 text-emerald-400">
              <Radio className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-sm font-bold text-zinc-100">
                WebRTC Remote Control
              </h1>
              <p className="text-[11px] text-zinc-400">
                Direct peer-to-peer controller
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
              isConnected
                ? "bg-emerald-950 text-emerald-300 ring-1 ring-emerald-700/70"
                : connState === "connecting"
                  ? "bg-amber-950 text-amber-300 ring-1 ring-amber-700/70"
                  : "bg-zinc-800 text-zinc-400"
            }`}
          >
            {isConnected ? (
              <Wifi className="h-3 w-3" />
            ) : (
              <WifiOff className="h-3 w-3" />
            )}
            {isConnected
              ? "P2P Live"
              : connState === "connecting"
                ? "Pairing..."
                : "Offline"}
          </span>
        </div>

        <form onSubmit={handleConnectSubmit} className="mt-3 flex gap-2">
          <input
            type="text"
            value={roomInput}
            onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
            placeholder="Room code (e.g. ABCD-1234)"
            className="min-w-0 flex-1 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-sm tracking-wider text-zinc-100 placeholder:font-sans placeholder:tracking-normal placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none"
          />
          {isConnected ? (
            <button
              type="button"
              onClick={disconnect}
              className="rounded-xl border border-red-900/70 bg-red-950/50 px-3.5 py-2 text-xs font-semibold text-red-300 hover:bg-red-950"
            >
              Disconnect
            </button>
          ) : (
            <button
              type="submit"
              disabled={!roomInput.trim() || connState === "connecting"}
              className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-40"
            >
              Connect
            </button>
          )}
        </form>

        {error && (
          <div className="mt-2.5 rounded-xl border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-300">
            {error}
          </div>
        )}

        {isConnected && snapshot && (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-zinc-800/80 bg-zinc-950/70 px-3 py-2 text-[11px] text-zinc-400">
            <span className="truncate font-mono text-zinc-200">
              {snapshot.pathname}
            </span>
            <span className="shrink-0 text-emerald-400">
              {snapshot.slides.active
                ? `Slide ${snapshot.slides.currentSlide}/${snapshot.slides.totalSlides || "?"}`
                : snapshot.editor.active
                  ? `Editor`
                  : `Zoom ${snapshot.zoomPercent}%`}
            </span>
          </div>
        )}
      </div>

      {/* Main Remote Shell */}
      <div
        className={`space-y-4 transition-opacity ${
          isConnected ? "opacity-100" : "pointer-events-none opacity-45"
        }`}
      >
        {/* Quick Navigation Bar */}
        <div className="rounded-3xl border border-zinc-800 bg-zinc-900/85 p-3">
          <div className="grid grid-cols-5 gap-1.5">
            <button
              type="button"
              onClick={() => sendCommand({ type: "history", action: "back" })}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl border border-zinc-800 bg-zinc-950 py-2.5 text-[10px] font-medium text-zinc-300 active:scale-95 hover:border-zinc-700"
            >
              <ArrowLeft className="h-4 w-4" />
              Back
            </button>
            <button
              type="button"
              onClick={() => sendCommand({ type: "navigate", path: "/" })}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl border border-zinc-800 bg-zinc-950 py-2.5 text-[10px] font-medium text-zinc-300 active:scale-95 hover:border-zinc-700"
            >
              <Home className="h-4 w-4 text-emerald-400" />
              Home
            </button>
            <button
              type="button"
              onClick={() => sendCommand({ type: "navigate", path: "/slides" })}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl border border-zinc-800 bg-zinc-950 py-2.5 text-[10px] font-medium text-zinc-300 active:scale-95 hover:border-zinc-700"
            >
              <Presentation className="h-4 w-4 text-amber-400" />
              Slides
            </button>
            <button
              type="button"
              onClick={() => sendCommand({ type: "navigate", path: "/editor" })}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl border border-zinc-800 bg-zinc-950 py-2.5 text-[10px] font-medium text-zinc-300 active:scale-95 hover:border-zinc-700"
            >
              <Code2 className="h-4 w-4 text-sky-400" />
              Editor
            </button>
            <button
              type="button"
              onClick={() => sendCommand({ type: "history", action: "forward" })}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl border border-zinc-800 bg-zinc-950 py-2.5 text-[10px] font-medium text-zinc-300 active:scale-95 hover:border-zinc-700"
            >
              <ArrowRight className="h-4 w-4" />
              Fwd
            </button>
          </div>

          {/* Day Switcher */}
          {snapshot && snapshot.days.length > 0 && (
            <div className="mt-2.5 flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  sendCommand({ type: "set_day", direction: "prev" })
                }
                className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-300 active:scale-95"
              >
                Prev Day
              </button>
              <select
                value={snapshot.activeDayNumber ?? ""}
                onChange={(e) =>
                  sendCommand({
                    type: "set_day",
                    dayNumber: Number(e.target.value),
                  })
                }
                className="min-w-0 flex-1 rounded-xl border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs font-medium text-zinc-100 focus:outline-none"
              >
                {snapshot.days.map((d) => (
                  <option key={d.id} value={d.dayNumber}>
                    Day {d.dayNumber} — {d.title}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() =>
                  sendCommand({ type: "set_day", direction: "next" })
                }
                className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-300 active:scale-95"
              >
                Next Day
              </button>
            </div>
          )}
        </div>

        {/* Mode Tabs */}
        <div className="grid grid-cols-4 gap-1 rounded-2xl border border-zinc-800 bg-zinc-900/90 p-1 text-xs font-medium">
          {(
            [
              ["slides", "Slides"],
              ["page", "Page"],
              ["editor", "Editor"],
              ["resources", "Items"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`rounded-xl py-2 transition ${
                activeTab === id
                  ? "bg-emerald-600 text-white shadow"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* SLIDES CLICKER TAB */}
        {activeTab === "slides" && (
          <div className="space-y-3 rounded-3xl border border-zinc-800 bg-zinc-900/85 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200">
                {snapshot?.slides.active
                  ? snapshot.slides.title || "Active Deck"
                  : "Google Slides Clicker"}
              </span>
              {snapshot?.slides.active && snapshot.slides.totalSlides > 0 && (
                <span className="rounded-full bg-emerald-950 px-2.5 py-0.5 font-mono text-xs font-bold text-emerald-300">
                  {snapshot.slides.currentSlide} / {snapshot.slides.totalSlides}
                </span>
              )}
            </div>

            {/* Giant Clicker Buttons */}
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => sendCommand({ type: "slides_prev" })}
                className="flex h-24 flex-col items-center justify-center gap-1.5 rounded-2xl border border-zinc-700 bg-zinc-950 text-zinc-100 shadow-inner transition active:scale-95 hover:bg-zinc-800"
              >
                <ArrowLeft className="h-7 w-7" />
                <span className="text-xs font-semibold uppercase tracking-wider">
                  Prev
                </span>
              </button>
              <button
                type="button"
                onClick={() => sendCommand({ type: "slides_next" })}
                className="flex h-24 flex-col items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 text-white shadow-lg transition active:scale-95 hover:bg-emerald-500"
              >
                <ArrowRight className="h-7 w-7" />
                <span className="text-xs font-semibold uppercase tracking-wider">
                  Next
                </span>
              </button>
            </div>

            {/* Slide Scrubber */}
            {snapshot?.slides.active && snapshot.slides.totalSlides > 1 && (
              <div className="space-y-1.5 rounded-2xl border border-zinc-800 bg-zinc-950/70 p-3">
                <input
                  type="range"
                  min={1}
                  max={snapshot.slides.totalSlides}
                  value={snapshot.slides.currentSlide}
                  onChange={(e) =>
                    sendCommand({
                      type: "slides_goto",
                      slide: Number(e.target.value),
                    })
                  }
                  className="h-2 w-full cursor-pointer accent-emerald-500"
                />
                <div className="flex justify-between font-mono text-[10px] text-zinc-500">
                  <span>Slide 1</span>
                  <span>Slide {snapshot.slides.totalSlides}</span>
                </div>
              </div>
            )}

            {/* Secondary Slide Controls */}
            <div className="grid grid-cols-4 gap-2">
              <button
                type="button"
                onClick={() => sendCommand({ type: "slides_first" })}
                className="flex flex-col items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-950 py-2.5 text-[10px] text-zinc-300 active:scale-95"
              >
                <SkipBack className="h-4 w-4" />
                First
              </button>
              <button
                type="button"
                onClick={() => sendCommand({ type: "slides_last" })}
                className="flex flex-col items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-950 py-2.5 text-[10px] text-zinc-300 active:scale-95"
              >
                <SkipForward className="h-4 w-4" />
                Last
              </button>
              <button
                type="button"
                onClick={() => sendCommand({ type: "slides_blackout" })}
                className={`flex flex-col items-center gap-1 rounded-xl border py-2.5 text-[10px] active:scale-95 ${
                  snapshot?.slides.blackout
                    ? "border-amber-600 bg-amber-950/70 text-amber-200"
                    : "border-zinc-800 bg-zinc-950 text-zinc-300"
                }`}
              >
                {snapshot?.slides.blackout ? (
                  <Eye className="h-4 w-4" />
                ) : (
                  <EyeOff className="h-4 w-4" />
                )}
                Blackout
              </button>
              <button
                type="button"
                onClick={() => sendCommand({ type: "slides_fullscreen" })}
                className="flex flex-col items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-950 py-2.5 text-[10px] text-zinc-300 active:scale-95"
              >
                <Maximize2 className="h-4 w-4" />
                Full
              </button>
            </div>

            {/* Laser Pointer Touchpad */}
            <div
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setPointerActive(true);
                const rect = e.currentTarget.getBoundingClientRect();
                const x = Math.min(
                  1,
                  Math.max(0, (e.clientX - rect.left) / rect.width)
                );
                const y = Math.min(
                  1,
                  Math.max(0, (e.clientY - rect.top) / rect.height)
                );
                sendCommand({ type: "slides_pointer", x, y });
              }}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerEnd}
              onPointerCancel={handlePointerEnd}
              className={`flex h-28 touch-none flex-col items-center justify-center rounded-2xl border border-dashed text-center select-none transition ${
                pointerActive
                  ? "border-red-500/80 bg-red-950/30 text-red-200"
                  : "border-zinc-700 bg-zinc-950/70 text-zinc-500"
              }`}
            >
              <span className="text-xs font-semibold">
                {pointerActive ? "Laser Active" : "Laser Pointer Pad"}
              </span>
              <span className="mt-0.5 text-[10px]">
                Touch & drag to point on the slide
              </span>
            </div>

            {/* Push any Google Slides URL */}
            <form onSubmit={handleSlideUrlSubmit} className="flex gap-1.5">
              <input
                type="text"
                value={slideUrlInput}
                onChange={(e) => setSlideUrlInput(e.target.value)}
                placeholder="Push Google Slides URL to screen..."
                className="min-w-0 flex-1 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-xl bg-amber-600 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-500"
              >
                Open
              </button>
            </form>
          </div>
        )}

        {/* PAGE & SCROLL CONTROL TAB */}
        {activeTab === "page" && (
          <div className="space-y-3 rounded-3xl border border-zinc-800 bg-zinc-900/85 p-4">
            {/* Scroll D-Pad */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() =>
                  sendCommand({ type: "scroll", direction: "up" })
                }
                className="flex h-16 items-center justify-center gap-2 rounded-2xl border border-zinc-700 bg-zinc-950 text-sm font-semibold text-zinc-100 active:scale-95"
              >
                <ArrowUp className="h-5 w-5 text-emerald-400" />
                Scroll Up
              </button>
              <button
                type="button"
                onClick={() =>
                  sendCommand({ type: "scroll", direction: "down" })
                }
                className="flex h-16 items-center justify-center gap-2 rounded-2xl border border-zinc-700 bg-zinc-950 text-sm font-semibold text-zinc-100 active:scale-95"
              >
                <ArrowDown className="h-5 w-5 text-emerald-400" />
                Scroll Down
              </button>
              <button
                type="button"
                onClick={() =>
                  sendCommand({ type: "scroll", direction: "top" })
                }
                className="flex items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950 py-2.5 text-xs font-medium text-zinc-300 active:scale-95"
              >
                <ChevronsUp className="h-4 w-4" />
                Top
              </button>
              <button
                type="button"
                onClick={() =>
                  sendCommand({ type: "scroll", direction: "bottom" })
                }
                className="flex items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950 py-2.5 text-xs font-medium text-zinc-300 active:scale-95"
              >
                <ChevronsDown className="h-4 w-4" />
                Bottom
              </button>
            </div>

            {/* Zoom & Sidebar */}
            <div className="grid grid-cols-4 gap-2">
              <button
                type="button"
                onClick={() => sendCommand({ type: "zoom", action: "out" })}
                className="flex flex-col items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-950 py-2.5 text-[10px] text-zinc-300 active:scale-95"
              >
                <ZoomOut className="h-4 w-4" />
                Zoom −
              </button>
              <button
                type="button"
                onClick={() => sendCommand({ type: "zoom", action: "reset" })}
                className="flex flex-col items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-950 py-2.5 font-mono text-[11px] font-semibold text-zinc-200 active:scale-95"
              >
                {snapshot?.zoomPercent ?? 100}%
              </button>
              <button
                type="button"
                onClick={() => sendCommand({ type: "zoom", action: "in" })}
                className="flex flex-col items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-950 py-2.5 text-[10px] text-zinc-300 active:scale-95"
              >
                <ZoomIn className="h-4 w-4" />
                Zoom +
              </button>
              <button
                type="button"
                onClick={() => sendCommand({ type: "toggle_sidebar" })}
                className="flex flex-col items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-950 py-2.5 text-[10px] text-zinc-300 active:scale-95"
              >
                <PanelLeft className="h-4 w-4" />
                Sidebar
              </button>
            </div>

            {/* Jump Sections */}
            <div className="flex flex-wrap gap-1.5">
              {(["challenges", "code", "projects"] as const).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() =>
                    sendCommand({ type: "jump_section", section: sec })
                  }
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-950 py-2 text-xs font-medium capitalize text-zinc-300 active:scale-95"
                >
                  #{sec}
                </button>
              ))}
              <button
                type="button"
                onClick={() =>
                  sendCommand({ type: "history", action: "reload" })
                }
                title="Reload host page"
                className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-zinc-300 active:scale-95"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* On-Screen Spotlight Banner */}
            <form onSubmit={handleBannerSubmit} className="space-y-2 border-t border-zinc-800 pt-3">
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span className="inline-flex items-center gap-1.5 font-medium text-zinc-300">
                  <Megaphone className="h-3.5 w-3.5 text-emerald-400" />
                  On-Screen Spotlight Message
                </span>
                {snapshot?.banner && (
                  <button
                    type="button"
                    onClick={() =>
                      sendCommand({ type: "banner", message: null })
                    }
                    className="text-[11px] text-amber-300 hover:underline"
                  >
                    Clear active
                  </button>
                )}
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={bannerText}
                  onChange={(e) => setBannerText(e.target.value)}
                  placeholder="Show a message on screen..."
                  className="min-w-0 flex-1 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              </div>
            </form>
          </div>
        )}

        {/* EDITOR CONTROL TAB */}
        {activeTab === "editor" && (
          <div className="space-y-3 rounded-3xl border border-zinc-800 bg-zinc-900/85 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200">
                {snapshot?.editor.projectTitle || "Project Editor Control"}
              </span>
              {!snapshot?.editor.active && (
                <button
                  type="button"
                  onClick={() =>
                    sendCommand({ type: "navigate", path: "/editor" })
                  }
                  className="rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                >
                  Open Editor
                </button>
              )}
            </div>

            {snapshot?.editor.projects && snapshot.editor.projects.length > 0 && (
              <select
                value={snapshot.editor.projectId ?? ""}
                onChange={(e) =>
                  sendCommand({
                    type: "editor_select_project",
                    projectId: e.target.value,
                  })
                }
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-100"
              >
                {snapshot.editor.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    Project: {p.title}
                  </option>
                ))}
              </select>
            )}

            {/* AI Live Coder Prompt Bar (streams at 120 WPM into Host Editor) */}
            <div className="space-y-2 rounded-2xl border border-zinc-800 bg-zinc-950/90 p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>AI Type (120 WPM)</span>
                </div>
                <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-[10px]">
                  <button
                    type="button"
                    onClick={() => setAiMode("insert")}
                    className={`rounded-md px-2 py-0.5 font-medium transition ${
                      aiMode === "insert"
                        ? "bg-emerald-600 text-white"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    At cursor
                  </button>
                  <button
                    type="button"
                    onClick={() => setAiMode("replace")}
                    className={`rounded-md px-2 py-0.5 font-medium transition ${
                      aiMode === "replace"
                        ? "bg-emerald-600 text-white"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    Replace
                  </button>
                </div>
              </div>

              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  const trimmed = aiPrompt.trim();
                  if (!trimmed || !snapshot?.editor.active) return;
                  sendCommand({
                    type: "editor_ai_prompt",
                    prompt: trimmed,
                    mode: aiMode,
                    wpm: 120,
                  });
                  setAiPrompt("");
                }}
                className="flex items-center gap-1.5"
              >
                <input
                  type="text"
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  disabled={!snapshot?.editor.active || !snapshot?.editor.activeFile}
                  placeholder={
                    snapshot?.editor.activeFile
                      ? `Prompt for ${snapshot.editor.activeFile}...`
                      : "Open a file in the editor first..."
                  }
                  className="min-w-0 flex-1 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={
                    !aiPrompt.trim() ||
                    !snapshot?.editor.active ||
                    !snapshot?.editor.activeFile
                  }
                  aria-label="Send AI prompt"
                  className="inline-flex shrink-0 items-center justify-center gap-1 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 active:scale-95 disabled:opacity-40"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              </form>

              {(snapshot?.editor.ai?.status === "streaming" ||
                snapshot?.editor.ai?.status === "paused") && (
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-300">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        snapshot.editor.ai.status === "streaming"
                          ? "animate-pulse bg-emerald-400"
                          : "bg-amber-400"
                      }`}
                    />
                    {snapshot.editor.ai.status === "streaming"
                      ? `Typing at ${snapshot.editor.ai.wpm} WPM...`
                      : "Paused"}
                  </span>
                  <div className="flex items-center gap-1">
                    {snapshot.editor.ai.status === "streaming" ? (
                      <button
                        type="button"
                        onClick={() => sendCommand({ type: "editor_ai_pause" })}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-200 active:scale-95"
                      >
                        <Pause className="h-3 w-3" />
                        Pause
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => sendCommand({ type: "editor_ai_resume" })}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-700 bg-emerald-950/70 px-2 py-1 text-[11px] font-medium text-emerald-200 active:scale-95"
                      >
                        <Play className="h-3 w-3" />
                        Resume
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => sendCommand({ type: "editor_ai_finish" })}
                      title="Flush remaining text immediately"
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-200 active:scale-95"
                    >
                      <FastForward className="h-3 w-3" />
                      Finish
                    </button>
                    <button
                      type="button"
                      onClick={() => sendCommand({ type: "editor_ai_stop" })}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-900/70 bg-red-950/60 px-2 py-1 text-[11px] font-medium text-red-200 active:scale-95"
                    >
                      <Square className="h-3 w-3" />
                      Stop
                    </button>
                  </div>
                </div>
              )}

              {snapshot?.editor.ai?.status === "error" &&
                snapshot.editor.ai.error && (
                  <p className="rounded-lg border border-red-900/60 bg-red-950/50 px-2.5 py-1.5 text-[11px] text-red-200">
                    {snapshot.editor.ai.error}
                  </p>
                )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => sendCommand({ type: "editor_run" })}
                className="flex items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 py-3 text-xs font-semibold text-white active:scale-95"
              >
                <Play className="h-4 w-4" />
                Run
              </button>
              <button
                type="button"
                onClick={() => sendCommand({ type: "editor_stop" })}
                className="flex items-center justify-center gap-1.5 rounded-2xl border border-red-900/70 bg-red-950/60 py-3 text-xs font-semibold text-red-200 active:scale-95"
              >
                <Square className="h-4 w-4" />
                Stop
              </button>
              <button
                type="button"
                onClick={() => sendCommand({ type: "editor_clear_console" })}
                className="flex items-center justify-center gap-1.5 rounded-2xl border border-zinc-700 bg-zinc-950 py-3 text-xs font-semibold text-zinc-200 active:scale-95"
              >
                <Trash2 className="h-4 w-4" />
                Clear
              </button>
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              {(["console", "preview", "api", "instructions"] as const).map(
                (tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() =>
                      sendCommand({ type: "editor_set_tab", tab })
                    }
                    className={`rounded-xl border py-2 text-[11px] font-medium capitalize ${
                      snapshot?.editor.rightTab === tab
                        ? "border-emerald-600 bg-emerald-950/70 text-emerald-200"
                        : "border-zinc-800 bg-zinc-950 text-zinc-400"
                    }`}
                  >
                    {tab}
                  </button>
                )
              )}
            </div>

            {snapshot?.editor.files && snapshot.editor.files.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                  <Terminal className="h-3.5 w-3.5" />
                  Switch Open File
                </div>
                <div className="max-h-44 space-y-1 overflow-y-auto">
                  {snapshot.editor.files.map((filePath) => (
                    <button
                      key={filePath}
                      type="button"
                      onClick={() =>
                        sendCommand({ type: "editor_open_file", path: filePath })
                      }
                      className={`flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left font-mono text-xs ${
                        snapshot.editor.activeFile === filePath
                          ? "border-emerald-600 bg-emerald-950/60 text-emerald-200"
                          : "border-zinc-800 bg-zinc-950 text-zinc-300"
                      }`}
                    >
                      <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      <span className="truncate">{filePath}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* DAY RESOURCES LAUNCHER TAB */}
        {activeTab === "resources" && (
          <div className="space-y-2 rounded-3xl border border-zinc-800 bg-zinc-900/85 p-4">
            <div className="text-xs font-semibold text-zinc-200">
              Day {snapshot?.activeDayNumber ?? "—"} Resources
            </div>
            {!snapshot?.dayResources?.length ? (
              <p className="py-4 text-center text-xs text-zinc-500">
                No resources available for the active day.
              </p>
            ) : (
              <div className="max-h-72 space-y-1.5 overflow-y-auto">
                {snapshot.dayResources.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      if (r.type === "CODE") {
                        sendCommand({
                          type: "navigate",
                          path: `/code/${r.id}`,
                        });
                      } else if (r.type === "ASSIGNMENT") {
                        sendCommand({
                          type: "navigate",
                          path: `/exercises/${r.id}`,
                        });
                      } else {
                        sendCommand({
                          type: "navigate",
                          path: `/resources/${r.id}`,
                        });
                      }
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-left transition active:scale-[0.99] hover:border-emerald-700"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-zinc-100">
                        {r.title}
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        {r.isSlides ? "Google Slides Deck" : r.type}
                      </div>
                    </div>
                    {r.isSlides ? (
                      <Presentation className="h-4 w-4 shrink-0 text-amber-400" />
                    ) : (
                      <ArrowRight className="h-4 w-4 shrink-0 text-zinc-500" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
