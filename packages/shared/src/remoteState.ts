import { z } from "zod";
import type { ResourceType } from "./resources.js";

const wpmField = z.number().int().min(30).max(400).optional();
const pathField = z.string().trim().min(1).max(500);

export const remoteCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("navigate"), path: z.string().min(1).max(500) }),
  z.object({ type: z.literal("set_day"), dayNumber: z.number().int().min(1).optional(), direction: z.enum(["prev", "next"]).optional() }),
  z.object({ type: z.literal("history"), action: z.enum(["back", "forward", "reload"]) }),
  z.object({ type: z.literal("jump_section"), section: z.enum(["challenges", "code", "projects", "resources", "top"]) }),
  z.object({ type: z.literal("scroll"), direction: z.enum(["up", "down", "top", "bottom"]), amount: z.number().int().min(50).max(2000).optional() }),
  z.object({ type: z.literal("zoom"), action: z.enum(["in", "out", "reset"]) }),
  z.object({ type: z.literal("toggle_sidebar") }),
  z.object({ type: z.literal("banner"), message: z.string().max(240).nullable(), tone: z.enum(["info", "highlight", "warning"]).optional() }),
  z.object({ type: z.literal("slides_next") }),
  z.object({ type: z.literal("slides_prev") }),
  z.object({ type: z.literal("slides_goto"), slide: z.number().int().min(1) }),
  z.object({ type: z.literal("slides_first") }),
  z.object({ type: z.literal("slides_last") }),
  z.object({ type: z.literal("slides_blackout"), enabled: z.boolean().optional() }),
  z.object({ type: z.literal("slides_fullscreen") }),
  z.object({ type: z.literal("slides_load_url"), url: z.string().min(1).max(1000), title: z.string().max(200).optional() }),
  z.object({ type: z.literal("slides_pointer"), x: z.number().min(0).max(1).nullable(), y: z.number().min(0).max(1).nullable() }),
  z.object({ type: z.literal("editor_select_project"), projectId: z.string().min(1).max(200) }),
  z.object({ type: z.literal("editor_open_file"), path: z.string().min(1).max(500) }),
  z.object({ type: z.literal("editor_run") }),
  z.object({ type: z.literal("editor_stop") }),
  z.object({ type: z.literal("editor_clear_console") }),
  z.object({ type: z.literal("editor_set_tab"), tab: z.enum(["instructions", "console", "preview", "api"]) }),
  z.object({ type: z.literal("editor_ai_prompt"), prompt: z.string().trim().min(1).max(4000), mode: z.enum(["insert", "replace"]).optional(), wpm: wpmField }),
  z.object({ type: z.literal("editor_ai_pause") }),
  z.object({ type: z.literal("editor_ai_resume") }),
  z.object({ type: z.literal("editor_ai_stop") }),
  z.object({ type: z.literal("editor_ai_finish") }),
  z.object({ type: z.literal("editor_create_file"), path: pathField }),
  z.object({ type: z.literal("editor_create_folder"), path: pathField }),
  z.object({ type: z.literal("editor_run_command"), command: pathField }),
  z.object({ type: z.literal("editor_agent_chat"), message: z.string().trim().min(1).max(4000), liveType: z.boolean().optional(), wpm: wpmField }),
  z.object({ type: z.literal("editor_agent_clear") }),
  z.object({ type: z.literal("editor_agent_stop") }),
  z.object({ type: z.literal("request_state") }),
]);

export type RemoteCommand = z.infer<typeof remoteCommandSchema>;

export const webrtcSignalPayloadSchema = z.object({
  sender: z.enum(["host", "client"]),
  clientId: z.string().min(1).max(100),
  hostToken: z.string().min(1).max(200).optional(),
  kind: z.enum(["offer", "answer", "ice-candidate", "ice-candidates", "client-join", "client-leave"]),
  payload: z.unknown().optional(),
});

export type WebRtcSignalPayload = z.infer<typeof webrtcSignalPayloadSchema>;

export interface RemoteSlideState {
  active: boolean;
  presentationId: string | null;
  title: string;
  currentSlide: number;
  totalSlides: number;
  blackout: boolean;
  mode: "pdf" | "embed";
}

export interface RemoteEditorAiState {
  status: "idle" | "streaming" | "paused" | "error";
  wpm: number;
  error: string | null;
}

export interface RemoteAgentToolStep {
  id: string;
  tool: string;
  label: string;
  status: "running" | "done" | "error";
  detail?: string;
}

export interface RemoteAgentMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  steps?: RemoteAgentToolStep[];
  timestamp: number;
}

export interface RemoteEditorAgentState {
  status: "idle" | "thinking" | "executing" | "typing" | "paused" | "error";
  liveType: boolean;
  wpm: number;
  activeStep: string | null;
  error: string | null;
  messages: RemoteAgentMessage[];
}

export interface RemoteEditorState {
  active: boolean;
  projectId: string | null;
  projectTitle: string | null;
  projects: Array<{ id: string; title: string }>;
  files: string[];
  activeFile: string | null;
  phase: string;
  rightTab: string;
  ai?: RemoteEditorAiState;
  agent?: RemoteEditorAgentState;
}

export interface RemoteStateSnapshot {
  type: "state_snapshot";
  pathname: string;
  title?: string;
  zoomPercent: number;
  banner: { message: string; tone: "info" | "highlight" | "warning" } | null;
  activeDayNumber: number | null;
  days: Array<{ id: string; dayNumber: number; title: string; isLocked: boolean }>;
  dayResources: Array<{ id: string; title: string; type: ResourceType; isSlides: boolean; url?: string | null }>;
  slides: RemoteSlideState;
  editor: RemoteEditorState;
  updatedAt?: number;
}

export interface RemoteAgentMessagePatch {
  mode: "replace" | "upsert";
  messages: RemoteAgentMessage[];
}

export type RemoteEditorAgentPatch = Partial<Omit<RemoteEditorAgentState, "messages">> & {
  messagesPatch?: RemoteAgentMessagePatch;
};

export type RemoteEditorPatch = Partial<Omit<RemoteEditorState, "agent">> & {
  agent?: RemoteEditorAgentPatch;
};

export type RemoteStatePatch = { type: "state_patch" } & Partial<
  Omit<RemoteStateSnapshot, "type" | "updatedAt" | "slides" | "editor">
> & {
  slides?: Partial<RemoteSlideState>;
  editor?: RemoteEditorPatch;
};

export type RemoteHostMessage =
  | RemoteStateSnapshot
  | RemoteStatePatch
  | { type: "room_closed" }
  | { type: "pong" };

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a == null || b == null || typeof a !== "object" || typeof b !== "object") return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Diffs selected keys between prev and next; returns undefined if nothing changed. */
function diffKeys<T extends object, K extends keyof T>(
  prev: T | undefined,
  next: T,
  keys: readonly K[],
  useDeep = false
): Partial<Pick<T, K>> | undefined {
  const out: Partial<Pick<T, K>> = {};
  let changed = false;
  for (const key of keys) {
    const val = next[key];
    if (val === undefined) continue;
    const same = prev ? (useDeep ? deepEqual(prev[key], val) : prev[key] === val) : false;
    if (!same) {
      out[key] = val;
      changed = true;
    }
  }
  return changed ? out : undefined;
}

function diffAgentMessages(
  prev: RemoteAgentMessage[],
  next: RemoteAgentMessage[]
): RemoteAgentMessagePatch | undefined {
  if (prev === next) return undefined;
  if (next.length === 0) return prev.length === 0 ? undefined : { mode: "replace", messages: [] };
  if (next.length < prev.length || prev.some((m, i) => m.id !== next[i].id)) {
    return { mode: "replace", messages: next };
  }
  const changed = next.filter((m, i) => i >= prev.length || !deepEqual(prev[i], m));
  return changed.length > 0 ? { mode: "upsert", messages: changed } : undefined;
}

const SLIDE_KEYS = ["active", "presentationId", "title", "currentSlide", "totalSlides", "blackout", "mode"] as const;
const EDITOR_SCALAR_KEYS = ["active", "projectId", "projectTitle", "activeFile", "phase", "rightTab"] as const;
const EDITOR_DEEP_KEYS = ["projects", "files", "ai"] as const;
const AGENT_KEYS = ["status", "liveType", "wpm", "activeStep", "error"] as const;

export function diffRemoteState(
  prev: RemoteStateSnapshot,
  next: RemoteStateSnapshot
): RemoteStatePatch | null {
  const topScalars = diffKeys(prev, next, ["pathname", "title", "zoomPercent", "activeDayNumber"]);
  const topDeep = diffKeys(prev, next, ["banner", "days", "dayResources"], true);
  const slides = diffKeys(prev.slides, next.slides, SLIDE_KEYS);

  const editorPatch: RemoteEditorPatch = {
    ...diffKeys(prev.editor, next.editor, EDITOR_SCALAR_KEYS),
    ...diffKeys(prev.editor, next.editor, EDITOR_DEEP_KEYS, true),
  };

  if (next.editor.agent) {
    const prevAgent = prev.editor.agent;
    const agentPatch: RemoteEditorAgentPatch = {
      ...diffKeys(prevAgent, next.editor.agent, AGENT_KEYS),
    };
    const msgPatch = diffAgentMessages(prevAgent?.messages ?? [], next.editor.agent.messages);
    if (msgPatch) agentPatch.messagesPatch = msgPatch;
    if (Object.keys(agentPatch).length > 0) editorPatch.agent = agentPatch;
  }

  const patch: RemoteStatePatch = {
    type: "state_patch",
    ...topScalars,
    ...topDeep,
    ...(slides ? { slides } : {}),
    ...(Object.keys(editorPatch).length > 0 ? { editor: editorPatch } : {}),
  };

  return Object.keys(patch).length > 1 ? patch : null;
}

const DEFAULT_AGENT_STATE: RemoteEditorAgentState = {
  status: "idle",
  liveType: true,
  wpm: 200,
  activeStep: null,
  error: null,
  messages: [],
};

export function applyRemoteStatePatch(
  prev: RemoteStateSnapshot,
  patch: RemoteStatePatch
): RemoteStateSnapshot {
  let nextEditor = prev.editor;

  if (patch.editor) {
    let nextAgent = prev.editor.agent;
    if (patch.editor.agent) {
      const base = prev.editor.agent ?? DEFAULT_AGENT_STATE;
      const { messagesPatch, ...agentRest } = patch.editor.agent;
      let messages = base.messages;
      if (messagesPatch) {
        if (messagesPatch.mode === "replace") {
          messages = messagesPatch.messages;
        } else {
          const updated = [...base.messages];
          const idxById = new Map(updated.map((m, i) => [m.id, i]));
          for (const msg of messagesPatch.messages) {
            const idx = idxById.get(msg.id);
            if (idx !== undefined) updated[idx] = msg;
            else {
              idxById.set(msg.id, updated.length);
              updated.push(msg);
            }
          }
          messages = updated;
        }
      }
      nextAgent = { ...base, ...agentRest, messages };
    }
    const { agent: _a, ...editorRest } = patch.editor;
    nextEditor = { ...prev.editor, ...editorRest, ...(nextAgent ? { agent: nextAgent } : {}) };
  }

  const { type: _t, slides: slidesPatch, editor: _e, ...topRest } = patch;
  return {
    ...prev,
    ...topRest,
    slides: slidesPatch ? { ...prev.slides, ...slidesPatch } : prev.slides,
    editor: nextEditor,
  };
}
