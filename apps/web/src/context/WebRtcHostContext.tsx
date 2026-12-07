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
  type RemoteEditorState,
  type RemoteSlideState,
  type RemoteStateSnapshot,
} from "@repo/shared";
import { useDays } from "./DaysContext";
import { executeHostCommand } from "../lib/webrtc/hostCommands";
import { HostPeerManager, type HostStatus } from "../lib/webrtc/hostPeerManager";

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
  active: false, presentationId: null, title: "", currentSlide: 1, totalSlides: 0, blackout: false, mode: "pdf",
};

const DEFAULT_EDITOR_STATE: RemoteEditorState = {
  active: false, projectId: null, projectTitle: null, projects: [], files: [], activeFile: null,
  phase: "idle", rightTab: "console",
  ai: { status: "idle", wpm: 200, error: null },
  agent: { status: "idle", liveType: true, wpm: 200, activeStep: null, error: null, messages: [] },
};

const WebRtcHostContext = createContext<WebRtcHostContextValue | null>(null);

export function useWebRtcHost() {
  const ctx = useContext(WebRtcHostContext);
  if (!ctx) throw new Error("useWebRtcHost must be used inside WebRtcHostProvider");
  return ctx;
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
  const [banner, setBanner] = useState<{ message: string; tone: "info" | "highlight" | "warning" } | null>(null);
  const [recentLogs, setRecentLogs] = useState<HostLogEntry[]>([]);

  const slidesCtrlRef = useRef<SlidesRemoteController | null>(null);
  const editorCtrlRef = useRef<EditorRemoteController | null>(null);
  const latestRef = useRef({ pathname: location.pathname, days, activeDay, zoomPercent, banner, navigate, setActiveDayNumber });
  latestRef.current = { pathname: location.pathname, days, activeDay, zoomPercent, banner, navigate, setActiveDayNumber };

  const pushLog = useCallback((summary: string) => {
    setRecentLogs((prev) => [
      { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, time: Date.now(), summary },
      ...prev.slice(0, 14),
    ]);
  }, []);

  const managerRef = useRef<HostPeerManager | null>(null);
  if (!managerRef.current) {
    managerRef.current = new HostPeerManager({
      buildSnapshot: (): RemoteStateSnapshot => {
        const cur = latestRef.current;
        return {
          type: "state_snapshot",
          pathname: cur.pathname,
          zoomPercent: cur.zoomPercent,
          banner: cur.banner,
          activeDayNumber: cur.activeDay?.dayNumber ?? null,
          days: cur.days.map((d) => ({ id: d.id, dayNumber: d.dayNumber, title: d.title, isLocked: d.isLocked })),
          dayResources: (cur.activeDay?.resources ?? []).map((r) => ({
            id: r.id, title: r.title, type: r.type, isSlides: r.type === "SLIDES" || isGoogleSlidesUrl(r.url),
          })),
          slides: slidesCtrlRef.current?.getState() ?? DEFAULT_SLIDE_STATE,
          editor: editorCtrlRef.current?.getState() ?? DEFAULT_EDITOR_STATE,
        };
      },
      onStatusChange: (nextStatus, err) => { setStatus(nextStatus); setError(err ?? null); },
      onRoomCodeChange: setRoomCode,
      onConnectedCountChange: setConnectedClients,
      onLog: pushLog,
      onCommand: (cmd, clientId) => {
        const cur = latestRef.current;
        const shouldBroadcast = executeHostCommand(cmd, {
          days: cur.days,
          activeDay: cur.activeDay,
          navigate: (to) => (typeof to === "number" ? cur.navigate(to) : cur.navigate(to)),
          setActiveDayNumber: cur.setActiveDayNumber,
          setZoomPercent,
          setBanner,
          slidesCtrl: slidesCtrlRef.current,
          editorCtrl: editorCtrlRef.current,
          pushLog,
          onRequestState: () => managerRef.current?.sendSnapshotToClient(clientId, true),
        });
        if (shouldBroadcast) managerRef.current?.scheduleBroadcast(60);
      },
    });
  }

  const startHosting = useCallback(() => managerRef.current!.start(), []);
  const stopHosting = useCallback(() => managerRef.current!.stop(), []);
  const clearBanner = useCallback(() => setBanner(null), []);
  const notifyStateChanged = useCallback(() => managerRef.current?.scheduleBroadcast(), []);

  const registerSlidesController = useCallback((ctrl: SlidesRemoteController | null) => {
    slidesCtrlRef.current = ctrl;
    managerRef.current?.scheduleBroadcast();
  }, []);

  const registerEditorController = useCallback((ctrl: EditorRemoteController | null) => {
    editorCtrlRef.current = ctrl;
    managerRef.current?.scheduleBroadcast();
  }, []);

  useEffect(() => {
    document.documentElement.style.fontSize = zoomPercent === 100 ? "" : `${zoomPercent}%`;
    return () => { document.documentElement.style.fontSize = ""; };
  }, [zoomPercent]);

  useEffect(() => {
    if (status === "hosting") managerRef.current?.scheduleBroadcast();
  }, [status, location.pathname, activeDay, days, zoomPercent, banner]);

  useEffect(() => () => { void managerRef.current?.stop(); }, []);

  const value = useMemo<WebRtcHostContextValue>(
    () => ({
      status, roomCode, connectedClients, error, panelOpen, setPanelOpen,
      startHosting, stopHosting, zoomPercent, setZoomPercent, banner, clearBanner, recentLogs,
      registerSlidesController, notifySlidesStateChanged: notifyStateChanged,
      registerEditorController, notifyEditorStateChanged: notifyStateChanged,
    }),
    [
      status, roomCode, connectedClients, error, panelOpen, startHosting, stopHosting,
      zoomPercent, banner, clearBanner, recentLogs, registerSlidesController,
      registerEditorController, notifyStateChanged,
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
              onClick={clearBanner}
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
