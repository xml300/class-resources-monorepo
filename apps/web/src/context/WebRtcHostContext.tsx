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
  diffRemoteState,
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
];

const ICE_BATCH_DELAY_MS = 60;
const SNAPSHOT_COALESCE_MS = 40;

const NO_STATE_CHANGE_COMMANDS = new Set<RemoteCommand["type"]>([
  "slides_pointer",
  "scroll",
  "toggle_sidebar",
  "slides_fullscreen",
  "request_state",
  "editor_clear_console",
  "history",
]);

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
  lastSnapshot: RemoteStateSnapshot | null;
  iceQueue: RTCIceCandidateInit[];
  iceFlushTimer: number | null;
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
  const broadcastTimerRef = useRef<number | null>(null);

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
      })),
      slides: slidesState,
      editor: editorState,
    };
  }, []);

  const sendSnapshotToPeer = useCallback(
    (entry: PeerEntry, snapshot: RemoteStateSnapshot, forceFull = false) => {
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
    },
    []
  );

  const broadcastSnapshot = useCallback(() => {
    let hasOpenPeer = false;
    for (const entry of peersRef.current.values()) {
      if (entry.dc && entry.dc.readyState === "open") {
        hasOpenPeer = true;
        break;
      }
    }
    if (!hasOpenPeer) return;

    const snapshot = buildSnapshot();
    for (const entry of peersRef.current.values()) {
      sendSnapshotToPeer(entry, snapshot, false);
    }
  }, [buildSnapshot, sendSnapshotToPeer]);

  const scheduleBroadcast = useCallback(
    (delayMs = SNAPSHOT_COALESCE_MS) => {
      if (broadcastTimerRef.current !== null) return;
      broadcastTimerRef.current = window.setTimeout(() => {
        broadcastTimerRef.current = null;
        broadcastSnapshot();
      }, delayMs);
    },
    [broadcastSnapshot]
  );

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
    (cmd: RemoteCommand, clientId: string) => {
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
          const peer = peersRef.current.get(clientId);
          if (peer) {
            sendSnapshotToPeer(peer, buildSnapshot(), true);
          }
          return;
        }
      }

      // Skip snapshot broadcast for commands that do not affect snapshot state
      if (!NO_STATE_CHANGE_COMMANDS.has(cmd.type)) {
        scheduleBroadcast(60);
      }
    },
    [buildSnapshot, pushLog, scheduleBroadcast, sendSnapshotToPeer]
  );

  const cleanupPeer = useCallback(
    (clientId: string) => {
      const existing = peersRef.current.get(clientId);
      if (existing) {
        if (existing.iceFlushTimer !== null) {
          window.clearTimeout(existing.iceFlushTimer);
          existing.iceFlushTimer = null;
        }
        existing.iceQueue.length = 0;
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
      const entry: PeerEntry = {
        pc,
        dc,
        open: false,
        lastSnapshot: null,
        iceQueue: [],
        iceFlushTimer: null,
      };
      peersRef.current.set(clientId, entry);

      const flushIceCandidates = () => {
        if (entry.iceFlushTimer !== null) {
          window.clearTimeout(entry.iceFlushTimer);
          entry.iceFlushTimer = null;
        }
        if (entry.iceQueue.length === 0) return;
        const batch = entry.iceQueue.splice(0, entry.iceQueue.length);
        void sendSignal(code, hostToken, clientId, "ice-candidates", batch);
      };

      pc.onicecandidate = (ev) => {
        // Stop trickling late candidates once the P2P channel is already open
        if (entry.open || pc.connectionState === "connected") {
          entry.iceQueue.length = 0;
          if (entry.iceFlushTimer !== null) {
            window.clearTimeout(entry.iceFlushTimer);
            entry.iceFlushTimer = null;
          }
          return;
        }
        if (ev.candidate) {
          entry.iceQueue.push(ev.candidate.toJSON());
          if (entry.iceFlushTimer === null) {
            entry.iceFlushTimer = window.setTimeout(
              flushIceCandidates,
              ICE_BATCH_DELAY_MS
            );
          }
        } else {
          // Gathering complete: flush remaining candidates immediately
          flushIceCandidates();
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
        if (entry.iceFlushTimer !== null) {
          window.clearTimeout(entry.iceFlushTimer);
          entry.iceFlushTimer = null;
        }
        entry.iceQueue.length = 0;
        syncConnectedCount();
        pushLog(`Remote connected (${clientId.slice(0, 6)})`);
        // Send initial full snapshot only to the newly connected peer
        sendSnapshotToPeer(entry, buildSnapshot(), true);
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
            executeCommand(parsed.data, clientId);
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
    [
      buildSnapshot,
      cleanupPeer,
      executeCommand,
      pushLog,
      sendSignal,
      sendSnapshotToPeer,
      syncConnectedCount,
    ]
  );

  const stopHosting = useCallback(async () => {
    const code = roomCodeRef.current;
    const token = hostTokenRef.current;

    if (broadcastTimerRef.current !== null) {
      window.clearTimeout(broadcastTimerRef.current);
      broadcastTimerRef.current = null;
    }

    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }

    // Notify connected remotes over P2P DataChannel before closing (clients close SSE once P2P opens)
    const closedMsg = JSON.stringify({ type: "room_closed" });
    for (const entry of peersRef.current.values()) {
      if (entry.dc && entry.dc.readyState === "open") {
        try {
          entry.dc.send(closedMsg);
        } catch {
          // ignore
        }
      }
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
            } else if (env.kind === "ice-candidates") {
              const peer = peersRef.current.get(env.clientId);
              if (peer && Array.isArray(env.payload)) {
                for (const cand of env.payload as RTCIceCandidateInit[]) {
                  if (cand) {
                    await peer.pc.addIceCandidate(new RTCIceCandidate(cand));
                  }
                }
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

  // Broadcast delta state whenever route, day, zoom, or banner changes
  useEffect(() => {
    if (status === "hosting") {
      scheduleBroadcast();
    }
  }, [status, location.pathname, activeDay, days, zoomPercent, banner, scheduleBroadcast]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      void stopHosting();
    };
  }, [stopHosting]);

  const registerSlidesController = useCallback(
    (ctrl: SlidesRemoteController | null) => {
      slidesCtrlRef.current = ctrl;
      scheduleBroadcast();
    },
    [scheduleBroadcast]
  );

  const registerEditorController = useCallback(
    (ctrl: EditorRemoteController | null) => {
      editorCtrlRef.current = ctrl;
      scheduleBroadcast();
    },
    [scheduleBroadcast]
  );

  const notifyStateChanged = useCallback(() => {
    scheduleBroadcast();
  }, [scheduleBroadcast]);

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
      notifySlidesStateChanged: notifyStateChanged,
      registerEditorController,
      notifyEditorStateChanged: notifyStateChanged,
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
      notifyStateChanged,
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
