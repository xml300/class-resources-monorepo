import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  isGoogleSlidesUrl,
  remoteCommandSchema,
  type RemoteCommand,
  type RemoteEditorState,
  type RemoteSlideState,
  type RemoteStateSnapshot,
  type WebRtcSignalPayload,
} from "@repo/shared";
import { useDays } from "./DaysContext";

const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

export interface SlidesRemoteController {
  getState: () => RemoteSlideState;
  next: () => void;
  prev: () => void;
  goto: (slide: number) => void;
  first: () => void;
  last: () => void;
  setBlackout: (enabled?: boolean) => void;
  toggleFullscreen: () => void;
  setPointer: (x: number | null, y: number | null) => void;
  loadUrl?: (url: string, title?: string) => void;
}

export interface EditorRemoteController {
  getState: () => RemoteEditorState;
  selectProject?: (projectId: string) => void;
  openFile: (path: string) => void;
  createFile?: (path: string) => void;
  createFolder?: (path: string) => void;
  run: () => void;
  runCommand?: (command: string) => void;
  stop: () => void;
  clearConsole: () => void;
  setTab: (tab: "instructions" | "console" | "preview" | "api") => void;
  aiPrompt?: (prompt: string, mode?: "insert" | "replace", wpm?: number) => void;
  aiPause?: () => void;
  aiResume?: () => void;
  aiStop?: () => void;
  aiFinish?: () => void;
  agentChat?: (message: string, liveType?: boolean, wpm?: number) => void;
  agentClear?: () => void;
  agentStop?: () => void;
}

export interface HostLogEntry {
  id: string;
  time: number;
  summary: string;
}

type HostStatus = "idle" | "starting" | "hosting" | "error";

interface WebRtcHostContextValue {
  status: HostStatus;
  roomCode: string | null;
  connectedClients: number;
  error: string | null;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  startHosting: () => Promise<void>;
  stopHosting: () => Promise<void>;
  zoomPercent: number;
  setZoomPercent: (pct: number) => void;
  banner: { message: string; tone: "info" | "highlight" | "warning" } | null;
  clearBanner: () => void;
  recentLogs: HostLogEntry[];
  registerSlidesController: (ctrl: SlidesRemoteController | null) => void;
  notifySlidesStateChanged: () => void;
  registerEditorController: (ctrl: EditorRemoteController | null) => void;
  notifyEditorStateChanged: () => void;
}

const DEFAULT_SLIDE_STATE: RemoteSlideState = {
  active: false,
  presentationId: null,
  title: "",
  currentSlide: 1,
  totalSlides: 0,
  blackout: false,
  mode: "pdf",
};

const DEFAULT_EDITOR_STATE: RemoteEditorState = {
  active: false,
  projectId: null,
  projectTitle: null,
  projects: [],
  files: [],
  activeFile: null,
  phase: "idle",
  rightTab: "console",
  ai: {
    status: "idle",
    wpm: 200,
    error: null,
  },
  agent: {
    status: "idle",
    liveType: true,
    wpm: 200,
    activeStep: null,
    error: null,
    messages: [],
  },
};

const WebRtcHostContext = createContext<WebRtcHostContextValue | null>(null);

export function useWebRtcHost() {
  const ctx = useContext(WebRtcHostContext);
  if (!ctx) {
    throw new Error("useWebRtcHost must be used inside WebRtcHostProvider");
  }
  return ctx;
}

interface PeerEntry {
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  open: boolean;
}

export function WebRtcHostProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { days, activeDay, setActiveDayNumber } = useDays();

  const [status, setStatus] = useState<HostStatus>("idle");
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [connectedClients, setConnectedClients] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [zoomPercent, setZoomPercent] = useState(100);
  const [banner, setBanner] = useState<{
    message: string;
    tone: "info" | "highlight" | "warning";
  } | null>(null);
  const [recentLogs, setRecentLogs] = useState<HostLogEntry[]>([]);

  const hostTokenRef = useRef<string | null>(null);
  const roomCodeRef = useRef<string | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const peersRef = useRef<Map<string, PeerEntry>>(new Map());
  const slidesCtrlRef = useRef<SlidesRemoteController | null>(null);
  const editorCtrlRef = useRef<EditorRemoteController | null>(null);

  // Keep latest reactive values in refs for command handler / snapshot builder
  const latestRef = useRef({
    pathname: location.pathname,
    days,
    activeDay,
    zoomPercent,
    banner,
    navigate,
    setActiveDayNumber,
  });
  latestRef.current = {
    pathname: location.pathname,
    days,
    activeDay,
    zoomPercent,
    banner,
    navigate,
    setActiveDayNumber,
  };

  const pushLog = useCallback((summary: string) => {
    setRecentLogs((prev) => [
      { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, time: Date.now(), summary },
      ...prev.slice(0, 14),
    ]);
  }, []);

  const syncConnectedCount = useCallback(() => {
    let count = 0;
    for (const entry of peersRef.current.values()) {
      if (entry.open) count++;
    }
    setConnectedClients(count);
  }, []);

  const buildSnapshot = useCallback((): RemoteStateSnapshot => {
    const cur = latestRef.current;
    const slidesState = slidesCtrlRef.current?.getState() ?? DEFAULT_SLIDE_STATE;
    const editorState = editorCtrlRef.current?.getState() ?? DEFAULT_EDITOR_STATE;

    return {
      type: "state_snapshot",
      pathname: cur.pathname,
      title: document.title || "Class Resources",
      zoomPercent: cur.zoomPercent,
      banner: cur.banner,
      activeDayNumber: cur.activeDay?.dayNumber ?? null,
      days: cur.days.map((d) => ({
        id: d.id,
        dayNumber: d.dayNumber,
        title: d.title,
        isLocked: d.isLocked,
      })),
      dayResources: (cur.activeDay?.resources ?? []).map((r) => ({
        id: r.id,
        title: r.title,
        type: r.type,
        isSlides: r.type === "SLIDES" || isGoogleSlidesUrl(r.url),
        url: r.url,
      })),
      slides: slidesState,
      editor: editorState,
      updatedAt: Date.now(),
    };
  }, []);

  const broadcastSnapshot = useCallback(() => {
    const snapshot = buildSnapshot();
    const raw = JSON.stringify(snapshot);
    for (const entry of peersRef.current.values()) {
      if (entry.dc && entry.dc.readyState === "open") {
        try {
          entry.dc.send(raw);
        } catch {
          // ignore transient send errors
        }
      }
    }
  }, [buildSnapshot]);

  const sendSignal = useCallback(
    async (
      code: string,
      hostToken: string,
      clientId: string,
      kind: WebRtcSignalPayload["kind"],
      payload?: unknown
    ) => {
      await fetch(`/api/webrtc/rooms/${encodeURIComponent(code)}/signal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sender: "host",
          hostToken,
          clientId,
          kind,
          payload,
        }),
      });
    },
    []
  );

  const executeCommand = useCallback(
    (cmd: RemoteCommand) => {
      const cur = latestRef.current;

      switch (cmd.type) {
        case "navigate": {
          if (cmd.path.startsWith("/")) {
            cur.navigate(cmd.path);
            pushLog(`Navigate → ${cmd.path}`);
          }
          break;
        }
        case "set_day": {
          if (cmd.dayNumber !== undefined) {
            cur.setActiveDayNumber(cmd.dayNumber);
            pushLog(`Switch to Day ${cmd.dayNumber}`);
          } else if (cmd.direction && cur.days.length > 0 && cur.activeDay) {
            const idx = cur.days.findIndex((d) => d.id === cur.activeDay?.id);
            const target =
              cmd.direction === "prev"
                ? cur.days[idx - 1]
                : cur.days[idx + 1];
            if (target) {
              cur.setActiveDayNumber(target.dayNumber);
              pushLog(`Switch to Day ${target.dayNumber}`);
            }
          }
          break;
        }
        case "history": {
          if (cmd.action === "back") {
            cur.navigate(-1);
            pushLog("History ← Back");
          } else if (cmd.action === "forward") {
            cur.navigate(1);
            pushLog("History → Forward");
          } else if (cmd.action === "reload") {
            window.location.reload();
          }
          break;
        }
        case "jump_section": {
          if (cmd.section === "top") {
            window.scrollTo({ top: 0, behavior: "smooth" });
          } else {
            const id = `section-${cmd.section}`;
            const el = document.getElementById(id);
            if (el) {
              el.scrollIntoView({ behavior: "smooth", block: "start" });
            } else {
              cur.navigate(`/#${id}`);
            }
          }
          pushLog(`Jump → ${cmd.section}`);
          break;
        }
        case "scroll": {
          const step = cmd.amount ?? Math.round(window.innerHeight * 0.65);
          if (cmd.direction === "top") {
            window.scrollTo({ top: 0, behavior: "smooth" });
          } else if (cmd.direction === "bottom") {
            window.scrollTo({
              top: document.documentElement.scrollHeight,
              behavior: "smooth",
            });
          } else if (cmd.direction === "up") {
            window.scrollBy({ top: -step, behavior: "smooth" });
          } else {
            window.scrollBy({ top: step, behavior: "smooth" });
          }
          break;
        }
        case "zoom": {
          setZoomPercent((prev) => {
            if (cmd.action === "reset") return 100;
            if (cmd.action === "in") return Math.min(150, prev + 10);
            return Math.max(70, prev - 10);
          });
          pushLog(`Zoom ${cmd.action}`);
          break;
        }
        case "toggle_sidebar": {
          window.dispatchEvent(new CustomEvent("remote:toggle-sidebar"));
          pushLog("Toggle sidebar");
          break;
        }
        case "banner": {
          if (!cmd.message || !cmd.message.trim()) {
            setBanner(null);
            pushLog("Cleared spotlight banner");
          } else {
            setBanner({
              message: cmd.message.trim(),
              tone: cmd.tone ?? "highlight",
            });
            pushLog(`Banner: "${cmd.message.trim().slice(0, 40)}"`);
          }
          break;
        }
        case "slides_next": {
          slidesCtrlRef.current?.next();
          pushLog("Slides → Next");
          break;
        }
        case "slides_prev": {
          slidesCtrlRef.current?.prev();
          pushLog("Slides ← Prev");
          break;
        }
        case "slides_goto": {
          slidesCtrlRef.current?.goto(cmd.slide);
          pushLog(`Slides → #${cmd.slide}`);
          break;
        }
        case "slides_first": {
          slidesCtrlRef.current?.first();
          pushLog("Slides → First");
          break;
        }
        case "slides_last": {
          slidesCtrlRef.current?.last();
          pushLog("Slides → Last");
          break;
        }
        case "slides_blackout": {
          slidesCtrlRef.current?.setBlackout(cmd.enabled);
          pushLog("Slides → Toggle blackout");
          break;
        }
        case "slides_fullscreen": {
          slidesCtrlRef.current?.toggleFullscreen();
          pushLog("Slides → Toggle fullscreen");
          break;
        }
        case "slides_pointer": {
          slidesCtrlRef.current?.setPointer(cmd.x, cmd.y);
          break;
        }
        case "slides_load_url": {
          if (slidesCtrlRef.current?.loadUrl) {
            slidesCtrlRef.current.loadUrl(cmd.url, cmd.title);
          } else {
            const qs = new URLSearchParams({ url: cmd.url });
            if (cmd.title) qs.set("title", cmd.title);
            cur.navigate(`/slides?${qs.toString()}`);
          }
          pushLog("Slides → Load deck");
          break;
        }
        case "editor_select_project": {
          if (editorCtrlRef.current?.selectProject) {
            editorCtrlRef.current.selectProject(cmd.projectId);
          } else {
            cur.navigate(`/editor/${encodeURIComponent(cmd.projectId)}`);
          }
          pushLog(`Editor → Project ${cmd.projectId}`);
          break;
        }
        case "editor_open_file": {
          editorCtrlRef.current?.openFile(cmd.path);
          pushLog(`Editor → Open ${cmd.path}`);
          break;
        }
        case "editor_run": {
          editorCtrlRef.current?.run();
          pushLog("Editor → Run project");
          break;
        }
        case "editor_stop": {
          editorCtrlRef.current?.stop();
          pushLog("Editor → Stop project");
          break;
        }
        case "editor_clear_console": {
          editorCtrlRef.current?.clearConsole();
          pushLog("Editor → Clear console");
          break;
        }
        case "editor_set_tab": {
          editorCtrlRef.current?.setTab(cmd.tab);
          pushLog(`Editor → Tab ${cmd.tab}`);
          break;
        }
        case "editor_ai_prompt": {
          editorCtrlRef.current?.aiPrompt?.(cmd.prompt, cmd.mode, cmd.wpm);
          pushLog("Editor → AI stream");
          break;
        }
        case "editor_ai_pause": {
          editorCtrlRef.current?.aiPause?.();
          pushLog("Editor → AI pause");
          break;
        }
        case "editor_ai_resume": {
          editorCtrlRef.current?.aiResume?.();
          pushLog("Editor → AI resume");
          break;
        }
        case "editor_ai_stop": {
          editorCtrlRef.current?.aiStop?.();
          pushLog("Editor → AI stop");
          break;
        }
        case "editor_ai_finish": {
          editorCtrlRef.current?.aiFinish?.();
          pushLog("Editor → AI finish");
          break;
        }
        case "editor_create_file": {
          editorCtrlRef.current?.createFile?.(cmd.path);
          pushLog(`Editor → New file ${cmd.path}`);
          break;
        }
        case "editor_create_folder": {
          editorCtrlRef.current?.createFolder?.(cmd.path);
          pushLog(`Editor → New folder ${cmd.path}`);
          break;
        }
        case "editor_run_command": {
          editorCtrlRef.current?.runCommand?.(cmd.command);
          pushLog(`Editor → $ ${cmd.command}`);
          break;
        }
        case "editor_agent_chat": {
          editorCtrlRef.current?.agentChat?.(
            cmd.message,
            cmd.liveType ?? true,
            cmd.wpm ?? 200
          );
          pushLog("Editor → AI agent");
          break;
        }
        case "editor_agent_clear": {
          editorCtrlRef.current?.agentClear?.();
          pushLog("Editor → Clear agent chat");
          break;
        }
        case "editor_agent_stop": {
          editorCtrlRef.current?.agentStop?.();
          pushLog("Editor → Stop agent");
          break;
        }
        case "request_state": {
          broadcastSnapshot();
          break;
        }
      }

      // Push updated state after command settles
      window.setTimeout(broadcastSnapshot, 80);
    },
    [broadcastSnapshot, pushLog]
  );

  const cleanupPeer = useCallback(
    (clientId: string) => {
      const existing = peersRef.current.get(clientId);
      if (existing) {
        try {
          existing.dc?.close();
        } catch {
          // ignore
        }
        try {
          existing.pc.close();
        } catch {
          // ignore
        }
        peersRef.current.delete(clientId);
        syncConnectedCount();
      }
    },
    [syncConnectedCount]
  );

  const createPeerForClient = useCallback(
    async (code: string, hostToken: string, clientId: string) => {
      cleanupPeer(clientId);

      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      const dc = pc.createDataChannel("remote-control", { ordered: true });
      const entry: PeerEntry = { pc, dc, open: false };
      peersRef.current.set(clientId, entry);

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          void sendSignal(
            code,
            hostToken,
            clientId,
            "ice-candidate",
            ev.candidate.toJSON()
          );
        }
      };

      pc.onconnectionstatechange = () => {
        if (
          pc.connectionState === "failed" ||
          pc.connectionState === "closed" ||
          pc.connectionState === "disconnected"
        ) {
          entry.open = false;
          syncConnectedCount();
        }
      };

      dc.onopen = () => {
        entry.open = true;
        syncConnectedCount();
        pushLog(`Remote connected (${clientId.slice(0, 6)})`);
        broadcastSnapshot();
      };

      dc.onclose = () => {
        entry.open = false;
        syncConnectedCount();
        pushLog(`Remote disconnected (${clientId.slice(0, 6)})`);
      };

      dc.onmessage = (ev) => {
        try {
          const parsedJson = JSON.parse(String(ev.data));
          const parsed = remoteCommandSchema.safeParse(parsedJson);
          if (parsed.success) {
            executeCommand(parsed.data);
          }
        } catch {
          // ignore malformed messages
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await sendSignal(code, hostToken, clientId, "offer", {
        type: offer.type,
        sdp: offer.sdp,
      });
    },
    [broadcastSnapshot, cleanupPeer, executeCommand, pushLog, sendSignal, syncConnectedCount]
  );

  const stopHosting = useCallback(async () => {
    const code = roomCodeRef.current;
    const token = hostTokenRef.current;

    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    for (const clientId of Array.from(peersRef.current.keys())) {
      cleanupPeer(clientId);
    }

    roomCodeRef.current = null;
    hostTokenRef.current = null;
    setRoomCode(null);
    setConnectedClients(0);
    setStatus("idle");
    setError(null);

    if (code && token) {
      try {
        await fetch(`/api/webrtc/rooms/${encodeURIComponent(code)}`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ hostToken: token }),
        });
      } catch {
        // ignore network errors on teardown
      }
    }
  }, [cleanupPeer]);

  const startHosting = useCallback(async () => {
    if (status === "starting" || status === "hosting") return;
    setStatus("starting");
    setError(null);

    const abortController = new AbortController();
    const timeoutId = window.setTimeout(() => {
      abortController.abort();
    }, 10000);

    try {
      const res = await fetch("/api/webrtc/rooms", {
        method: "POST",
        signal: abortController.signal,
      });
      if (!res.ok) {
        throw new Error(`Failed to create room (${res.status})`);
      }
      const data = (await res.json()) as {
        code: string;
        hostToken: string;
        expiresAt: number;
      };

      roomCodeRef.current = data.code;
      hostTokenRef.current = data.hostToken;
      setRoomCode(data.code);

      const es = new EventSource(
        `/api/webrtc/rooms/${encodeURIComponent(
          data.code
        )}/events?role=host&hostToken=${encodeURIComponent(data.hostToken)}`
      );
      eventSourceRef.current = es;

      let markedHosting = false;
      const markHosting = () => {
        if (markedHosting) return;
        markedHosting = true;
        window.clearTimeout(timeoutId);
        setStatus("hosting");
        pushLog(`Hosting room ${data.code}`);
      };

      const sseTimeoutId = window.setTimeout(() => {
        if (!markedHosting && eventSourceRef.current === es) {
          es.close();
          eventSourceRef.current = null;
          setStatus("error");
          setError("Timed out connecting to signaling server. Please retry.");
        }
      }, 10000);

      es.onopen = () => {
        window.clearTimeout(sseTimeoutId);
        markHosting();
      };

      es.addEventListener("connected", () => {
        window.clearTimeout(sseTimeoutId);
        markHosting();
      });

      es.addEventListener("signal", (event) => {
        void (async () => {
          try {
            const env = JSON.parse((event as MessageEvent).data) as {
              sender: "host" | "client";
              clientId: string;
              kind: string;
              payload?: unknown;
            };
            if (env.sender !== "client") return;

            if (env.kind === "client-join") {
              await createPeerForClient(data.code, data.hostToken, env.clientId);
            } else if (env.kind === "answer") {
              const peer = peersRef.current.get(env.clientId);
              if (peer && env.payload) {
                await peer.pc.setRemoteDescription(
                  new RTCSessionDescription(env.payload as RTCSessionDescriptionInit)
                );
              }
            } else if (env.kind === "ice-candidate") {
              const peer = peersRef.current.get(env.clientId);
              if (peer && env.payload) {
                await peer.pc.addIceCandidate(
                  new RTCIceCandidate(env.payload as RTCIceCandidateInit)
                );
              }
            } else if (env.kind === "client-leave") {
              cleanupPeer(env.clientId);
            }
          } catch (err) {
            console.error("WebRTC host signaling error:", err);
          }
        })();
      });

      es.onerror = () => {
        if (!markedHosting || es.readyState === EventSource.CLOSED) {
          window.clearTimeout(sseTimeoutId);
          setStatus("error");
          setError("Signaling connection failed. Please retry.");
        }
      };
    } catch (err) {
      window.clearTimeout(timeoutId);
      setStatus("error");
      setError(
        err instanceof Error && err.name === "AbortError"
          ? "Request timed out while creating room. Please retry."
          : err instanceof Error
            ? err.message
            : "Failed to start host"
      );
    }
  }, [cleanupPeer, createPeerForClient, pushLog, status]);

  // Apply zoom percentage to root font-size smoothly
  useEffect(() => {
    if (zoomPercent === 100) {
      document.documentElement.style.fontSize = "";
    } else {
      document.documentElement.style.fontSize = `${zoomPercent}%`;
    }
    return () => {
      document.documentElement.style.fontSize = "";
    };
  }, [zoomPercent]);

  // Broadcast state whenever route, day, zoom, or banner changes
  useEffect(() => {
    if (status === "hosting") {
      broadcastSnapshot();
    }
  }, [status, location.pathname, activeDay, days, zoomPercent, banner, broadcastSnapshot]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      void stopHosting();
    };
  }, [stopHosting]);

  const registerSlidesController = useCallback(
    (ctrl: SlidesRemoteController | null) => {
      slidesCtrlRef.current = ctrl;
      broadcastSnapshot();
    },
    [broadcastSnapshot]
  );

  const registerEditorController = useCallback(
    (ctrl: EditorRemoteController | null) => {
      editorCtrlRef.current = ctrl;
      broadcastSnapshot();
    },
    [broadcastSnapshot]
  );

  const value = useMemo<WebRtcHostContextValue>(
    () => ({
      status,
      roomCode,
      connectedClients,
      error,
      panelOpen,
      setPanelOpen,
      startHosting,
      stopHosting,
      zoomPercent,
      setZoomPercent,
      banner,
      clearBanner: () => setBanner(null),
      recentLogs,
      registerSlidesController,
      notifySlidesStateChanged: broadcastSnapshot,
      registerEditorController,
      notifyEditorStateChanged: broadcastSnapshot,
    }),
    [
      status,
      roomCode,
      connectedClients,
      error,
      panelOpen,
      startHosting,
      stopHosting,
      zoomPercent,
      banner,
      recentLogs,
      registerSlidesController,
      registerEditorController,
      broadcastSnapshot,
    ]
  );

  return (
    <WebRtcHostContext.Provider value={value}>
      {children}
      {banner && (
        <div className="fixed bottom-4 left-1/2 z-50 w-[min(92vw,36rem)] -translate-x-1/2 animate-in fade-in slide-in-from-bottom-2">
          <div
            className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-sm font-medium shadow-2xl backdrop-blur ${
              banner.tone === "warning"
                ? "border-amber-600/70 bg-amber-950/95 text-amber-100"
                : banner.tone === "info"
                  ? "border-sky-600/70 bg-sky-950/95 text-sky-100"
                  : "border-emerald-600/70 bg-emerald-950/95 text-emerald-100"
            }`}
          >
            <span className="leading-snug">{banner.message}</span>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="shrink-0 rounded-lg px-2 py-0.5 text-xs opacity-80 hover:bg-white/10 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
    </WebRtcHostContext.Provider>
  );
}
