import type { DayWithResourcesDTO, RemoteCommand } from "@repo/shared";
import type { EditorRemoteController, SlidesRemoteController } from "../../context/WebRtcHostContext";

export const NO_STATE_CHANGE_COMMANDS = new Set<RemoteCommand["type"]>([
  "slides_pointer",
  "scroll",
  "toggle_sidebar",
  "slides_fullscreen",
  "request_state",
  "editor_clear_console",
  "history",
]);

export interface HostCommandRuntime {
  days: DayWithResourcesDTO[];
  activeDay: DayWithResourcesDTO | null;
  navigate: (to: string | number) => void;
  setActiveDayNumber: (dayNumber: number) => void;
  setZoomPercent: (updater: (prev: number) => number) => void;
  setBanner: (banner: { message: string; tone: "info" | "highlight" | "warning" } | null) => void;
  slidesCtrl: SlidesRemoteController | null;
  editorCtrl: EditorRemoteController | null;
  pushLog: (summary: string) => void;
  onRequestState: () => void;
}

/** Dispatches a validated RemoteCommand on the host browser. Returns true if state may have changed. */
export function executeHostCommand(cmd: RemoteCommand, rt: HostCommandRuntime): boolean {
  const { slidesCtrl: s, editorCtrl: e, pushLog } = rt;

  switch (cmd.type) {
    case "navigate":
      if (cmd.path.startsWith("/")) {
        rt.navigate(cmd.path);
        pushLog(`Navigate → ${cmd.path}`);
      }
      break;
    case "set_day":
      if (cmd.dayNumber !== undefined) {
        rt.setActiveDayNumber(cmd.dayNumber);
        pushLog(`Switch to Day ${cmd.dayNumber}`);
      } else if (cmd.direction && rt.days.length > 0 && rt.activeDay) {
        const idx = rt.days.findIndex((d) => d.id === rt.activeDay?.id);
        const target = rt.days[cmd.direction === "prev" ? idx - 1 : idx + 1];
        if (target) {
          rt.setActiveDayNumber(target.dayNumber);
          pushLog(`Switch to Day ${target.dayNumber}`);
        }
      }
      break;
    case "history":
      if (cmd.action === "back") { rt.navigate(-1); pushLog("History ← Back"); }
      else if (cmd.action === "forward") { rt.navigate(1); pushLog("History → Forward"); }
      else window.location.reload();
      break;
    case "jump_section":
      if (cmd.section === "top") {
        window.scrollTo({ top: 0, behavior: "smooth" });
      } else {
        const id = `section-${cmd.section}`;
        const el = document.getElementById(id);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
        else rt.navigate(`/#${id}`);
      }
      pushLog(`Jump → ${cmd.section}`);
      break;
    case "scroll": {
      const step = cmd.amount ?? Math.round(window.innerHeight * 0.65);
      if (cmd.direction === "top") window.scrollTo({ top: 0, behavior: "smooth" });
      else if (cmd.direction === "bottom") window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" });
      else window.scrollBy({ top: cmd.direction === "up" ? -step : step, behavior: "smooth" });
      break;
    }
    case "zoom":
      rt.setZoomPercent((prev) =>
        cmd.action === "reset" ? 100 : cmd.action === "in" ? Math.min(150, prev + 10) : Math.max(70, prev - 10)
      );
      pushLog(`Zoom ${cmd.action}`);
      break;
    case "toggle_sidebar":
      window.dispatchEvent(new CustomEvent("remote:toggle-sidebar"));
      pushLog("Toggle sidebar");
      break;
    case "banner":
      if (!cmd.message?.trim()) {
        rt.setBanner(null);
        pushLog("Cleared spotlight banner");
      } else {
        const msg = cmd.message.trim();
        rt.setBanner({ message: msg, tone: cmd.tone ?? "highlight" });
        pushLog(`Banner: "${msg.slice(0, 40)}"`);
      }
      break;
    case "slides_next": s?.next(); pushLog("Slides → Next"); break;
    case "slides_prev": s?.prev(); pushLog("Slides ← Prev"); break;
    case "slides_goto": s?.goto(cmd.slide); pushLog(`Slides → #${cmd.slide}`); break;
    case "slides_first": s?.first(); pushLog("Slides → First"); break;
    case "slides_last": s?.last(); pushLog("Slides → Last"); break;
    case "slides_blackout": s?.setBlackout(cmd.enabled); pushLog("Slides → Toggle blackout"); break;
    case "slides_fullscreen": s?.toggleFullscreen(); pushLog("Slides → Toggle fullscreen"); break;
    case "slides_pointer": s?.setPointer(cmd.x, cmd.y); break;
    case "slides_load_url":
      if (s?.loadUrl) s.loadUrl(cmd.url, cmd.title);
      else {
        const qs = new URLSearchParams({ url: cmd.url });
        if (cmd.title) qs.set("title", cmd.title);
        rt.navigate(`/slides?${qs.toString()}`);
      }
      pushLog("Slides → Load deck");
      break;
    case "editor_select_project":
      if (e?.selectProject) e.selectProject(cmd.projectId);
      else rt.navigate(`/editor/${encodeURIComponent(cmd.projectId)}`);
      pushLog(`Editor → Project ${cmd.projectId}`);
      break;
    case "editor_open_file": e?.openFile(cmd.path); pushLog(`Editor → Open ${cmd.path}`); break;
    case "editor_run": e?.run(); pushLog("Editor → Run project"); break;
    case "editor_stop": e?.stop(); pushLog("Editor → Stop project"); break;
    case "editor_clear_console": e?.clearConsole(); pushLog("Editor → Clear console"); break;
    case "editor_set_tab": e?.setTab(cmd.tab); pushLog(`Editor → Tab ${cmd.tab}`); break;
    case "editor_ai_prompt": e?.aiPrompt?.(cmd.prompt, cmd.mode, cmd.wpm); pushLog("Editor → AI stream"); break;
    case "editor_ai_pause": e?.aiPause?.(); pushLog("Editor → AI pause"); break;
    case "editor_ai_resume": e?.aiResume?.(); pushLog("Editor → AI resume"); break;
    case "editor_ai_stop": e?.aiStop?.(); pushLog("Editor → AI stop"); break;
    case "editor_ai_finish": e?.aiFinish?.(); pushLog("Editor → AI finish"); break;
    case "editor_create_file": e?.createFile?.(cmd.path); pushLog(`Editor → New file ${cmd.path}`); break;
    case "editor_create_folder": e?.createFolder?.(cmd.path); pushLog(`Editor → New folder ${cmd.path}`); break;
    case "editor_run_command": e?.runCommand?.(cmd.command); pushLog(`Editor → $ ${cmd.command}`); break;
    case "editor_agent_chat":
      e?.agentChat?.(cmd.message, cmd.liveType ?? true, cmd.wpm ?? 200);
      pushLog("Editor → AI agent");
      break;
    case "editor_agent_clear": e?.agentClear?.(); pushLog("Editor → Clear agent chat"); break;
    case "editor_agent_stop": e?.agentStop?.(); pushLog("Editor → Stop agent"); break;
    case "request_state":
      rt.onRequestState();
      return false;
  }

  return !NO_STATE_CHANGE_COMMANDS.has(cmd.type);
}
