import { useEffect, useRef, useState, type FormEvent, type PointerEvent } from "react";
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
  FilePlus,
  FolderPlus,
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
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { RemoteCommand } from "@repo/shared";
import { useWebRtcRemoteClient } from "../hooks/useWebRtcRemoteClient";

const POINTER_THROTTLE_MS = 50;
const POINTER_MIN_DELTA = 0.004;
const quantizeCoord = (val: number) => Math.round(Math.min(1, Math.max(0, val)) * 1000) / 1000;

type RemoteTab = "slides" | "page" | "editor" | "resources";

const QUICK_NAV: Array<{ label: string; Icon: typeof Home; iconCls?: string; cmd: RemoteCommand }> = [
  { label: "Back", Icon: ArrowLeft, cmd: { type: "history", action: "back" } },
  { label: "Home", Icon: Home, iconCls: "text-emerald-400", cmd: { type: "navigate", path: "/" } },
  { label: "Slides", Icon: Presentation, iconCls: "text-amber-400", cmd: { type: "navigate", path: "/slides" } },
  { label: "Editor", Icon: Code2, iconCls: "text-sky-400", cmd: { type: "navigate", path: "/editor" } },
  { label: "Fwd", Icon: ArrowRight, cmd: { type: "history", action: "forward" } },
];

export function RemoteControlPage() {
  const { code: paramCode } = useParams<{ code?: string }>();
  const { roomInput, setRoomInput, connState, error, snapshot, connectToRoom, disconnect, sendCommand } =
    useWebRtcRemoteClient(paramCode);

  const [activeTab, setActiveTab] = useState<RemoteTab>("page");
  const [bannerText, setBannerText] = useState("");
  const [slideUrlInput, setSlideUrlInput] = useState("");
  const [pointerActive, setPointerActive] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [agentLiveType, setAgentLiveType] = useState(true);
  const [remoteCommandInput, setRemoteCommandInput] = useState("");
  const [creatingKind, setCreatingKind] = useState<"file" | "folder" | null>(null);
  const [newPathInput, setNewPathInput] = useState("");
  const agentChatEndRef = useRef<HTMLDivElement | null>(null);
  const lastPointerSentRef = useRef(0);
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!snapshot) return;
    if (snapshot.slides.active) setActiveTab("slides");
    else if (snapshot.editor.active) setActiveTab("editor");
  }, [snapshot?.slides.active, snapshot?.editor.active]);

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!pointerActive) return;
    const now = performance.now();
    if (now - lastPointerSentRef.current < POINTER_THROTTLE_MS) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = quantizeCoord((e.clientX - rect.left) / rect.width);
    const y = quantizeCoord((e.clientY - rect.top) / rect.height);
    const prev = lastPointerPosRef.current;
    if (prev && Math.abs(x - prev.x) < POINTER_MIN_DELTA && Math.abs(y - prev.y) < POINTER_MIN_DELTA) return;
    lastPointerSentRef.current = now;
    lastPointerPosRef.current = { x, y };
    sendCommand({ type: "slides_pointer", x, y });
  };

  const handlePointerEnd = () => {
    setPointerActive(false);
    lastPointerPosRef.current = null;
    sendCommand({ type: "slides_pointer", x: null, y: null });
  };

  const isConnected = connState === "connected";
  const agent = snapshot?.editor.agent;

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col bg-zinc-950 px-4 py-4 pb-10">
      <header className="flex items-center justify-between gap-2 border-b border-zinc-800/80 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-950/90 text-emerald-400">
            <Radio className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-sm font-semibold text-zinc-100">Remote Control</h1>
            {isConnected && snapshot ? (
              <p className="max-w-[13rem] truncate font-mono text-[11px] text-zinc-400">{snapshot.pathname}</p>
            ) : (
              <p className="text-[11px] text-zinc-500">Peer-to-peer presenter remote</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
              isConnected ? "bg-emerald-950/90 text-emerald-300" : connState === "connecting" ? "bg-amber-950/90 text-amber-300" : "bg-zinc-900 text-zinc-400"
            }`}
          >
            {isConnected ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
            {isConnected ? "Live" : connState === "connecting" ? "Pairing..." : "Offline"}
          </span>
          {isConnected && (
            <button type="button" onClick={() => disconnect()} className="rounded-lg bg-red-950/60 px-2.5 py-1 text-[11px] font-semibold text-red-300 transition hover:bg-red-950">
              Exit
            </button>
          )}
        </div>
      </header>

      {!isConnected ? (
        <div className="flex flex-1 flex-col justify-center py-10">
          <div className="space-y-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-zinc-100">Connect to Host Screen</h2>
              <p className="text-xs leading-relaxed text-zinc-400">
                Click <span className="font-medium text-zinc-200">Remote</span> in the top bar of the host screen, start a session, and enter the 6-character room code below.
              </p>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); void connectToRoom(roomInput); }} className="space-y-2.5">
              <input
                type="text"
                value={roomInput}
                onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
                maxLength={12}
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                placeholder="6-char room code (e.g. A1B2C3)"
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900/80 px-3.5 py-3 font-mono text-sm tracking-widest text-zinc-100 placeholder:font-sans placeholder:tracking-normal placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!roomInput.trim() || connState === "connecting"}
                className="w-full rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white transition hover:bg-emerald-500 active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
              >
                {connState === "connecting" ? "Connecting..." : "Connect"}
              </button>
            </form>
            {error && <div className="rounded-xl border border-red-900/60 bg-red-950/40 px-3 py-2.5 text-xs text-red-300">{error}</div>}
          </div>
        </div>
      ) : (
        <div className="mt-3 space-y-4">
          <div className="space-y-2">
            <div className="grid grid-cols-5 gap-1.5">
              {QUICK_NAV.map(({ label, Icon, iconCls, cmd }) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => sendCommand(cmd)}
                  className="flex flex-col items-center justify-center gap-1 rounded-xl bg-zinc-900 py-2.5 text-[10px] font-medium text-zinc-300 transition active:scale-95 hover:bg-zinc-800"
                >
                  <Icon className={`h-4 w-4 ${iconCls ?? ""}`} />
                  {label}
                </button>
              ))}
            </div>

            {snapshot && snapshot.days.length > 0 && (
              <div className="flex items-center gap-1.5">
                <button type="button" onClick={() => sendCommand({ type: "set_day", direction: "prev" })} className="rounded-lg bg-zinc-900 px-2.5 py-2 text-xs font-medium text-zinc-300 active:scale-95">Prev</button>
                <select
                  value={snapshot.activeDayNumber ?? ""}
                  onChange={(e) => sendCommand({ type: "set_day", dayNumber: Number(e.target.value) })}
                  className="min-w-0 flex-1 rounded-lg bg-zinc-900 px-2.5 py-2 text-xs font-medium text-zinc-100 focus:outline-none"
                >
                  {snapshot.days.map((d) => <option key={d.id} value={d.dayNumber}>Day {d.dayNumber} — {d.title}</option>)}
                </select>
                <button type="button" onClick={() => sendCommand({ type: "set_day", direction: "next" })} className="rounded-lg bg-zinc-900 px-2.5 py-2 text-xs font-medium text-zinc-300 active:scale-95">Next</button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-4 gap-1 rounded-xl bg-zinc-900 p-1 text-xs font-medium">
            {(["slides", "page", "editor", "resources"] as const).map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`rounded-lg py-2 capitalize transition ${activeTab === id ? "bg-emerald-600 text-white" : "text-zinc-400 hover:text-zinc-200"}`}
              >
                {id}
              </button>
            ))}
          </div>

          {activeTab === "slides" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-200">
                  {snapshot?.slides.active ? snapshot.slides.title || "Active Deck" : "Google Slides Clicker"}
                </span>
                {snapshot?.slides.active && snapshot.slides.totalSlides > 0 && (
                  <span className="rounded-full bg-emerald-950 px-2.5 py-0.5 font-mono text-xs font-bold text-emerald-300">
                    {snapshot.slides.currentSlide} / {snapshot.slides.totalSlides}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button type="button" onClick={() => sendCommand({ type: "slides_prev" })} className="flex h-24 flex-col items-center justify-center gap-1.5 rounded-2xl border border-zinc-700 bg-zinc-950 text-zinc-100 shadow-inner transition active:scale-95 hover:bg-zinc-800">
                  <ArrowLeft className="h-7 w-7" />
                  <span className="text-xs font-semibold uppercase tracking-wider">Prev</span>
                </button>
                <button type="button" onClick={() => sendCommand({ type: "slides_next" })} className="flex h-24 flex-col items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 text-white shadow-lg transition active:scale-95 hover:bg-emerald-500">
                  <ArrowRight className="h-7 w-7" />
                  <span className="text-xs font-semibold uppercase tracking-wider">Next</span>
                </button>
              </div>

              {snapshot?.slides.active && snapshot.slides.totalSlides > 1 && (
                <div className="space-y-1.5 rounded-2xl border border-zinc-800 bg-zinc-950/70 p-3">
                  <input
                    type="range"
                    min={1}
                    max={snapshot.slides.totalSlides}
                    value={snapshot.slides.currentSlide}
                    onChange={(e) => sendCommand({ type: "slides_goto", slide: Number(e.target.value) })}
                    className="h-2 w-full cursor-pointer accent-emerald-500"
                  />
                  <div className="flex justify-between font-mono text-[10px] text-zinc-500">
                    <span>Slide 1</span>
                    <span>Slide {snapshot.slides.totalSlides}</span>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-4 gap-2">
                {(
                  [
                    { label: "First", Icon: SkipBack, cmd: { type: "slides_first" } as RemoteCommand, active: false },
                    { label: "Last", Icon: SkipForward, cmd: { type: "slides_last" } as RemoteCommand, active: false },
                    { label: "Blackout", Icon: snapshot?.slides.blackout ? Eye : EyeOff, cmd: { type: "slides_blackout" } as RemoteCommand, active: Boolean(snapshot?.slides.blackout) },
                    { label: "Full", Icon: Maximize2, cmd: { type: "slides_fullscreen" } as RemoteCommand, active: false },
                  ] as const
                ).map(({ label, Icon, cmd, active }) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => sendCommand(cmd)}
                    className={`flex flex-col items-center gap-1 rounded-xl border py-2.5 text-[10px] active:scale-95 ${
                      active ? "border-amber-600 bg-amber-950/70 text-amber-200" : "border-zinc-800 bg-zinc-950 text-zinc-300"
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {label}
                  </button>
                ))}
              </div>

              <div
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setPointerActive(true);
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = quantizeCoord((e.clientX - rect.left) / rect.width);
                  const y = quantizeCoord((e.clientY - rect.top) / rect.height);
                  lastPointerSentRef.current = performance.now();
                  lastPointerPosRef.current = { x, y };
                  sendCommand({ type: "slides_pointer", x, y });
                }}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerEnd}
                onPointerCancel={handlePointerEnd}
                className={`flex h-28 touch-none flex-col items-center justify-center rounded-2xl border border-dashed text-center select-none transition ${
                  pointerActive ? "border-red-500/80 bg-red-950/30 text-red-200" : "border-zinc-700 bg-zinc-950/70 text-zinc-500"
                }`}
              >
                <span className="text-xs font-semibold">{pointerActive ? "Laser Active" : "Laser Pointer Pad"}</span>
                <span className="mt-0.5 text-[10px]">Touch &amp; drag to point on the slide</span>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!slideUrlInput.trim()) return;
                  sendCommand({ type: "slides_load_url", url: slideUrlInput.trim() });
                  setSlideUrlInput("");
                }}
                className="flex gap-1.5"
              >
                <input
                  type="text"
                  value={slideUrlInput}
                  onChange={(e) => setSlideUrlInput(e.target.value)}
                  placeholder="Push Google Slides URL to screen..."
                  className="min-w-0 flex-1 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none"
                />
                <button type="submit" className="rounded-xl bg-amber-600 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-500">Open</button>
              </form>
            </div>
          )}

          {activeTab === "page" && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => sendCommand({ type: "scroll", direction: "up" })} className="flex h-14 items-center justify-center gap-2 rounded-xl bg-zinc-900 text-sm font-semibold text-zinc-100 active:scale-95">
                  <ArrowUp className="h-5 w-5 text-emerald-400" />Scroll Up
                </button>
                <button type="button" onClick={() => sendCommand({ type: "scroll", direction: "down" })} className="flex h-14 items-center justify-center gap-2 rounded-xl bg-zinc-900 text-sm font-semibold text-zinc-100 active:scale-95">
                  <ArrowDown className="h-5 w-5 text-emerald-400" />Scroll Down
                </button>
                <button type="button" onClick={() => sendCommand({ type: "scroll", direction: "top" })} className="flex items-center justify-center gap-1.5 rounded-xl bg-zinc-900 py-2.5 text-xs font-medium text-zinc-300 active:scale-95">
                  <ChevronsUp className="h-4 w-4" />Top
                </button>
                <button type="button" onClick={() => sendCommand({ type: "scroll", direction: "bottom" })} className="flex items-center justify-center gap-1.5 rounded-xl bg-zinc-900 py-2.5 text-xs font-medium text-zinc-300 active:scale-95">
                  <ChevronsDown className="h-4 w-4" />Bottom
                </button>
              </div>

              <div className="grid grid-cols-4 gap-1.5">
                <button type="button" onClick={() => sendCommand({ type: "zoom", action: "out" })} className="flex flex-col items-center justify-center gap-1 rounded-xl bg-zinc-900 py-2.5 text-[10px] text-zinc-300 active:scale-95">
                  <ZoomOut className="h-4 w-4" />Zoom −
                </button>
                <button type="button" onClick={() => sendCommand({ type: "zoom", action: "reset" })} className="flex flex-col items-center justify-center gap-0.5 rounded-xl bg-zinc-900 py-2.5 text-zinc-200 active:scale-95">
                  <span className="font-mono text-xs font-semibold leading-none">{snapshot?.zoomPercent ?? 100}%</span>
                  <span className="text-[10px] text-zinc-500">Reset</span>
                </button>
                <button type="button" onClick={() => sendCommand({ type: "zoom", action: "in" })} className="flex flex-col items-center justify-center gap-1 rounded-xl bg-zinc-900 py-2.5 text-[10px] text-zinc-300 active:scale-95">
                  <ZoomIn className="h-4 w-4" />Zoom +
                </button>
                <button type="button" onClick={() => sendCommand({ type: "toggle_sidebar" })} className="flex flex-col items-center justify-center gap-1 rounded-xl bg-zinc-900 py-2.5 text-[10px] text-zinc-300 active:scale-95">
                  <PanelLeft className="h-4 w-4" />Sidebar
                </button>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {(["challenges", "code", "projects"] as const).map((sec) => (
                  <button key={sec} type="button" onClick={() => sendCommand({ type: "jump_section", section: sec })} className="rounded-xl bg-zinc-900 py-2 text-xs font-medium capitalize text-zinc-300 active:scale-95">
                    #{sec}
                  </button>
                ))}
              </div>

              <button type="button" onClick={() => sendCommand({ type: "history", action: "reload" })} className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-zinc-900 py-2 text-xs font-medium text-zinc-300 active:scale-95">
                <RefreshCw className="h-3.5 w-3.5" />Reload Host Page
              </button>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  sendCommand({ type: "banner", message: bannerText.trim() || null, tone: "highlight" });
                }}
                className="space-y-2 border-t border-zinc-800/80 pt-3"
              >
                <div className="flex items-center justify-between text-xs text-zinc-400">
                  <span className="inline-flex items-center gap-1.5 font-medium text-zinc-300">
                    <Megaphone className="h-3.5 w-3.5 text-emerald-400" />Spotlight Banner
                  </span>
                  {snapshot?.banner && (
                    <button type="button" onClick={() => sendCommand({ type: "banner", message: null })} className="text-[11px] text-amber-300 hover:underline">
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
                    className="min-w-0 flex-1 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none"
                  />
                  <button type="submit" className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500">
                    <Send className="h-3.5 w-3.5" />
                  </button>
                </div>
              </form>
            </div>
          )}

          {activeTab === "editor" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-200">{snapshot?.editor.projectTitle || "Project Editor Control"}</span>
                {!snapshot?.editor.active && (
                  <button type="button" onClick={() => sendCommand({ type: "navigate", path: "/editor" })} className="rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white">
                    Open Editor
                  </button>
                )}
              </div>

              {snapshot?.editor.projects && snapshot.editor.projects.length > 0 && (
                <select
                  value={snapshot.editor.projectId ?? ""}
                  onChange={(e) => sendCommand({ type: "editor_select_project", projectId: e.target.value })}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-100"
                >
                  {snapshot.editor.projects.map((p) => <option key={p.id} value={p.id}>Project: {p.title}</option>)}
                </select>
              )}

              <div className="space-y-2.5 rounded-2xl border border-zinc-800 bg-zinc-950/90 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300">
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>AI Agent</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-[10px]">
                      {([true, false] as const).map((live) => (
                        <button
                          key={String(live)}
                          type="button"
                          onClick={() => setAgentLiveType(live)}
                          className={`rounded-md px-2 py-0.5 font-medium transition ${agentLiveType === live ? "bg-emerald-600 text-white" : "text-zinc-400 hover:text-zinc-200"}`}
                        >
                          {live ? "Live 200" : "Instant"}
                        </button>
                      ))}
                    </div>
                    {(agent?.messages?.length ?? 0) > 0 && (
                      <button type="button" onClick={() => sendCommand({ type: "editor_agent_clear" })} className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[10px] font-medium text-zinc-400 hover:text-zinc-200">
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                {(agent?.messages?.length ?? 0) > 0 && (
                  <div className="max-h-60 space-y-2 overflow-y-auto pr-0.5">
                    {agent?.messages.map((msg) => (
                      <div key={msg.id} className={`flex flex-col gap-1 ${msg.role === "user" ? "items-end" : "items-start"}`}>
                        {msg.role === "user" ? (
                          <div className="max-w-[88%] rounded-2xl rounded-br-sm bg-emerald-900/70 px-3 py-1.5 text-xs text-emerald-50">{msg.text}</div>
                        ) : (
                          <div className="w-full space-y-1.5 rounded-2xl rounded-bl-sm border border-zinc-800/90 bg-zinc-900/80 px-2.5 py-2 text-xs text-zinc-200">
                            {msg.steps && msg.steps.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {msg.steps.map((step) => (
                                  <span
                                    key={step.id}
                                    title={step.detail || step.label}
                                    className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10px] ${
                                      step.status === "running" ? "bg-emerald-950/90 text-emerald-300" : step.status === "error" ? "bg-red-950/80 text-red-300" : "bg-zinc-800/90 text-zinc-300"
                                    }`}
                                  >
                                    <span className={`h-1.5 w-1.5 rounded-full ${step.status === "running" ? "animate-pulse bg-emerald-400" : step.status === "error" ? "bg-red-400" : "bg-emerald-500"}`} />
                                    <span className="max-w-[14rem] truncate">{step.label}</span>
                                  </span>
                                ))}
                              </div>
                            )}
                            {msg.text && <p className="leading-relaxed whitespace-pre-wrap text-zinc-200">{msg.text}</p>}
                          </div>
                        )}
                      </div>
                    ))}
                    <div ref={agentChatEndRef} />
                  </div>
                )}

                {agent && agent.status !== "idle" && agent.status !== "error" && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-emerald-300">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${agent.status === "paused" ? "bg-amber-400" : "animate-pulse bg-emerald-400"}`} />
                      <span className="truncate">{agent.status === "paused" ? "Paused" : agent.activeStep || "Working..."}</span>
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      {agent.status === "typing" && (
                        <button type="button" onClick={() => sendCommand({ type: "editor_ai_pause" })} className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-200 active:scale-95">
                          <Pause className="h-3 w-3" />Pause
                        </button>
                      )}
                      {agent.status === "paused" && (
                        <button type="button" onClick={() => sendCommand({ type: "editor_ai_resume" })} className="inline-flex items-center gap-1 rounded-lg border border-emerald-700 bg-emerald-950/70 px-2 py-1 text-[11px] font-medium text-emerald-200 active:scale-95">
                          <Play className="h-3 w-3" />Resume
                        </button>
                      )}
                      {(agent.status === "typing" || agent.status === "paused") && (
                        <button type="button" onClick={() => sendCommand({ type: "editor_ai_finish" })} className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-200 active:scale-95">
                          <FastForward className="h-3 w-3" />Finish
                        </button>
                      )}
                      <button type="button" onClick={() => sendCommand({ type: "editor_agent_stop" })} className="inline-flex items-center gap-1 rounded-lg border border-red-900/70 bg-red-950/60 px-2 py-1 text-[11px] font-medium text-red-200 active:scale-95">
                        <Square className="h-3 w-3" />Stop
                      </button>
                    </div>
                  </div>
                )}

                {agent?.status === "error" && agent.error && (
                  <p className="rounded-lg border border-red-900/60 bg-red-950/50 px-2.5 py-1.5 text-[11px] text-red-200">{agent.error}</p>
                )}

                <form
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    const trimmed = aiPrompt.trim();
                    if (!trimmed || !snapshot?.editor.active) return;
                    sendCommand({ type: "editor_agent_chat", message: trimmed, liveType: agentLiveType, wpm: 200 });
                    setAiPrompt("");
                    window.setTimeout(() => agentChatEndRef.current?.scrollIntoView({ behavior: "smooth" }), 120);
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    disabled={!snapshot?.editor.active}
                    placeholder="Chat to edit files, add modules, or run commands..."
                    className="min-w-0 flex-1 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none disabled:opacity-50"
                  />
                  <button type="submit" disabled={!aiPrompt.trim() || !snapshot?.editor.active} aria-label="Send message to AI agent" className="inline-flex shrink-0 items-center justify-center rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 active:scale-95 disabled:opacity-40">
                    <Send className="h-3.5 w-3.5" />
                  </button>
                </form>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <button type="button" onClick={() => sendCommand({ type: "editor_run" })} className="flex items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 py-3 text-xs font-semibold text-white active:scale-95">
                  <Play className="h-4 w-4" />Run
                </button>
                <button type="button" onClick={() => sendCommand({ type: "editor_stop" })} className="flex items-center justify-center gap-1.5 rounded-2xl border border-red-900/70 bg-red-950/60 py-3 text-xs font-semibold text-red-200 active:scale-95">
                  <Square className="h-4 w-4" />Stop
                </button>
                <button type="button" onClick={() => sendCommand({ type: "editor_clear_console" })} className="flex items-center justify-center gap-1.5 rounded-2xl border border-zinc-700 bg-zinc-950 py-3 text-xs font-semibold text-zinc-200 active:scale-95">
                  <Trash2 className="h-4 w-4" />Clear
                </button>
              </div>

              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  const cmd = remoteCommandInput.trim();
                  if (!cmd || !snapshot?.editor.active) return;
                  sendCommand({ type: "editor_run_command", command: cmd });
                  setRemoteCommandInput("");
                }}
                className="flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950 px-2.5 py-1.5"
              >
                <span className="font-mono text-xs font-semibold text-emerald-400">$</span>
                <input
                  type="text"
                  value={remoteCommandInput}
                  onChange={(e) => setRemoteCommandInput(e.target.value)}
                  disabled={!snapshot?.editor.active}
                  placeholder="Run terminal command (e.g. npm install express)..."
                  className="min-w-0 flex-1 bg-transparent font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none disabled:opacity-50"
                />
                <button type="submit" disabled={!remoteCommandInput.trim() || !snapshot?.editor.active} className="shrink-0 rounded-lg bg-zinc-800 px-2.5 py-1 text-[11px] font-semibold text-zinc-100 transition hover:bg-emerald-700 active:scale-95 disabled:opacity-40">
                  Run
                </button>
              </form>

              <div className="grid grid-cols-4 gap-1.5">
                {(["console", "preview", "api", "instructions"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => sendCommand({ type: "editor_set_tab", tab })}
                    className={`rounded-xl border py-2 text-[11px] font-medium capitalize ${
                      snapshot?.editor.rightTab === tab ? "border-emerald-600 bg-emerald-950/70 text-emerald-200" : "border-zinc-800 bg-zinc-950 text-zinc-400"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                    <Terminal className="h-3.5 w-3.5" />
                    <span>Files</span>
                  </div>
                  <div className="flex items-center gap-1">
                    {(
                      [
                        { kind: "file", label: "File", Icon: FilePlus, activeCls: "border-emerald-600 bg-emerald-950/70 text-emerald-200", iconCls: "text-emerald-400" },
                        { kind: "folder", label: "Folder", Icon: FolderPlus, activeCls: "border-amber-600 bg-amber-950/70 text-amber-200", iconCls: "text-amber-400" },
                      ] as const
                    ).map(({ kind, label, Icon, activeCls, iconCls }) => (
                      <button
                        key={kind}
                        type="button"
                        disabled={!snapshot?.editor.active}
                        onClick={() => { setCreatingKind((p) => (p === kind ? null : kind)); setNewPathInput(""); }}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition disabled:opacity-40 ${
                          creatingKind === kind ? activeCls : "border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700"
                        }`}
                      >
                        <Icon className={`h-3 w-3 ${iconCls}`} />
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {creatingKind && (
                  <form
                    onSubmit={(e: FormEvent) => {
                      e.preventDefault();
                      const trimmed = newPathInput.trim();
                      if (!trimmed || !snapshot?.editor.active) return;
                      sendCommand(creatingKind === "file" ? { type: "editor_create_file", path: trimmed } : { type: "editor_create_folder", path: trimmed });
                      setNewPathInput("");
                      setCreatingKind(null);
                    }}
                    className="flex items-center gap-1.5"
                  >
                    <input
                      type="text"
                      autoFocus
                      value={newPathInput}
                      onChange={(e) => setNewPathInput(e.target.value)}
                      placeholder={creatingKind === "file" ? "e.g. src/utils.js" : "e.g. src/routes"}
                      className="min-w-0 flex-1 rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none"
                    />
                    <button type="submit" disabled={!newPathInput.trim()} className="shrink-0 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-40">Add</button>
                    <button type="button" onClick={() => { setCreatingKind(null); setNewPathInput(""); }} aria-label="Cancel" className="shrink-0 rounded-xl border border-zinc-800 bg-zinc-950 p-1.5 text-zinc-400 hover:text-zinc-200">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </form>
                )}

                {snapshot?.editor.files && snapshot.editor.files.length > 0 && (
                  <div className="max-h-44 space-y-1 overflow-y-auto">
                    {snapshot.editor.files.map((filePath) => (
                      <button
                        key={filePath}
                        type="button"
                        onClick={() => sendCommand({ type: "editor_open_file", path: filePath })}
                        className={`flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left font-mono text-xs ${
                          snapshot.editor.activeFile === filePath ? "border-emerald-600 bg-emerald-950/60 text-emerald-200" : "border-zinc-800 bg-zinc-950 text-zinc-300"
                        }`}
                      >
                        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                        <span className="truncate">{filePath}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === "resources" && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-zinc-400">Day {snapshot?.activeDayNumber ?? "—"} Resources</div>
              {!snapshot?.dayResources?.length ? (
                <p className="py-6 text-center text-xs text-zinc-500">No resources available for the active day.</p>
              ) : (
                <div className="max-h-80 divide-y divide-zinc-800/70 overflow-y-auto border-t border-zinc-800/70">
                  {snapshot.dayResources.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() =>
                        sendCommand({
                          type: "navigate",
                          path: r.type === "CODE" ? `/code/${r.id}` : r.type === "ASSIGNMENT" ? `/exercises/${r.id}` : `/resources/${r.id}`,
                        })
                      }
                      className="flex w-full items-center justify-between gap-2 py-2.5 text-left transition active:scale-[0.99] hover:text-emerald-300"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-zinc-100">{r.title}</div>
                        <div className="text-[10px] text-zinc-500">{r.isSlides ? "Google Slides Deck" : r.type}</div>
                      </div>
                      {r.isSlides ? <Presentation className="h-4 w-4 shrink-0 text-amber-400" /> : <ArrowRight className="h-4 w-4 shrink-0 text-zinc-500" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
