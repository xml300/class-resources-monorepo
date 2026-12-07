import type {
  AiAgentToolCall,
  AiAgentTurnResponse,
  RemoteAgentToolStep,
} from "@repo/shared";
import {
  computeCharDelayMs,
  DEFAULT_TYPING_WPM,
  nextTypingSpan,
} from "./typingStream";

export interface AgentContentTurn {
  role: "user" | "model";
  parts: Array<Record<string, unknown>>;
}

export interface AgentTypingControls {
  paused: boolean;
  finishRequested: boolean;
  onResumeWaiters: Array<() => void>;
}

export interface AgentToolHandlers {
  getWorkspaceSnapshot: () => {
    projectTitle: string | null;
    activeFile: string | null;
    files: string[];
    folders: string[];
  };
  readFile: (path: string) => string | null;
  createFolder: (path: string) => void;
  createFile: (
    path: string,
    content: string,
    liveType: boolean,
    wpm: number,
    controls: AgentTypingControls,
    signal: AbortSignal
  ) => Promise<{ ok: boolean; path: string }>;
  editFile: (
    path: string,
    search: string,
    replace: string,
    liveType: boolean,
    wpm: number,
    controls: AgentTypingControls,
    signal: AbortSignal
  ) => Promise<{ ok: boolean; error?: string; mode?: string }>;
  deletePath: (path: string) => { ok: boolean; error?: string };
  runCommand: (command: string) => Promise<{ exitCode: number; output: string }>;
  openFile: (path: string) => { ok: boolean; error?: string };
  setTab: (tab: "console" | "preview" | "api") => void;
}

export function stripMarkdownCodeFences(raw: string): string {
  const match = /^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/.exec(raw.trim());
  return match ? match[1] : raw;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function waitWhilePaused(controls: AgentTypingControls, signal: AbortSignal): Promise<void> {
  if (!controls.paused || signal.aborted) return;
  await new Promise<void>((resolve) => {
    const done = () => {
      signal.removeEventListener("abort", done);
      resolve();
    };
    controls.onResumeWaiters.push(done);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Animates typing `text` at `wpm` with O(1) cursor, pause/resume, finish, and abort. */
export async function typeTextAtSpeed(options: {
  text: string;
  wpm?: number;
  controls: AgentTypingControls;
  signal: AbortSignal;
  onProgress: (typedSoFar: string, chunk: string) => void;
}): Promise<string> {
  const { text, controls, signal, onProgress } = options;
  const wpm = options.wpm ?? DEFAULT_TYPING_WPM;
  let offset = 0;
  let prevChar = "";

  while (offset < text.length) {
    if (signal.aborted) break;
    if (controls.paused) {
      await waitWhilePaused(controls, signal);
      if (signal.aborted) break;
    }
    if (controls.finishRequested) {
      const remaining = text.slice(offset);
      offset = text.length;
      onProgress(text, remaining);
      break;
    }

    const { end } = nextTypingSpan(text, offset);
    const chunk = text.slice(offset, end);
    offset = end;
    onProgress(text.slice(0, offset), chunk);

    const delay = computeCharDelayMs(chunk, wpm, true, prevChar);
    prevChar = chunk.slice(-1);
    if (offset < text.length && delay > 0) await sleep(delay, signal);
  }

  controls.finishRequested = false;
  return text.slice(0, offset);
}

function describeToolStep(call: AiAgentToolCall): string {
  const a = call.args || {};
  const p = typeof a.path === "string" ? a.path : "";
  const labels: Record<string, string> = {
    list_files: "Listed files",
    read_file: `Read ${p}`,
    create_folder: `Created folder ${p}`,
    create_file: `Created ${p}`,
    edit_file: `Edited ${p}`,
    delete_path: `Deleted ${p}`,
    run_command: `$ ${typeof a.command === "string" ? a.command : ""}`,
    open_file: `Opened ${p}`,
    set_tab: `Switched to ${String(a.tab ?? "console")}`,
  };
  return labels[call.name] ?? call.name;
}

async function executeToolCall(
  call: AiAgentToolCall,
  handlers: AgentToolHandlers,
  liveType: boolean,
  wpm: number,
  controls: AgentTypingControls,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  const args = call.args || {};
  const str = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : "");
  const trimmed = (k: string) => str(k).trim();

  switch (call.name) {
    case "list_files": {
      const snap = handlers.getWorkspaceSnapshot();
      return { ok: true, files: snap.files, folders: snap.folders, activeFile: snap.activeFile };
    }
    case "read_file": {
      const path = trimmed("path");
      if (!path) return { ok: false, error: "Missing path" };
      const content = handlers.readFile(path);
      return content === null ? { ok: false, error: `File not found: ${path}` } : { ok: true, path, content };
    }
    case "create_folder": {
      const path = trimmed("path");
      if (!path) return { ok: false, error: "Missing folder path" };
      handlers.createFolder(path);
      return { ok: true, path };
    }
    case "create_file": {
      const path = trimmed("path");
      if (!path) return { ok: false, error: "Missing file path" };
      return handlers.createFile(path, stripMarkdownCodeFences(str("content")), liveType, wpm, controls, signal);
    }
    case "edit_file": {
      const path = trimmed("path");
      if (!path) return { ok: false, error: "Missing file path" };
      return handlers.editFile(path, str("search"), stripMarkdownCodeFences(str("replace")), liveType, wpm, controls, signal);
    }
    case "delete_path": {
      const path = trimmed("path");
      return path ? handlers.deletePath(path) : { ok: false, error: "Missing path" };
    }
    case "run_command": {
      const command = trimmed("command");
      if (!command) return { ok: false, error: "Missing command" };
      const res = await handlers.runCommand(command);
      return { ok: res.exitCode === 0, exitCode: res.exitCode, output: res.output.slice(-4000) };
    }
    case "open_file": {
      const path = trimmed("path");
      return path ? handlers.openFile(path) : { ok: false, error: "Missing path" };
    }
    case "set_tab": {
      const tab = str("tab") || "console";
      if (tab === "console" || tab === "preview" || tab === "api") {
        handlers.setTab(tab);
        return { ok: true, tab };
      }
      return { ok: false, error: `Invalid tab: ${tab}` };
    }
    default:
      return { ok: false, error: `Unknown tool: ${call.name}` };
  }
}

export async function runAgentConversationTurn(options: {
  history: AgentContentTurn[];
  userMessage: string;
  liveType: boolean;
  wpm: number;
  handlers: AgentToolHandlers;
  controls: AgentTypingControls;
  signal: AbortSignal;
  onStatus: (status: "thinking" | "executing" | "typing", activeStep: string | null) => void;
  onStepsChange: (steps: RemoteAgentToolStep[]) => void;
}): Promise<{
  replyText: string;
  steps: RemoteAgentToolStep[];
  updatedHistory: AgentContentTurn[];
}> {
  const { userMessage, liveType, wpm, handlers, controls, signal, onStatus, onStepsChange } = options;
  const history: AgentContentTurn[] = [...options.history, { role: "user", parts: [{ text: userMessage }] }];
  const steps: RemoteAgentToolStep[] = [];
  let finalReply = "";

  for (let turn = 0; turn < 10; turn++) {
    if (signal.aborted) break;
    onStatus("thinking", turn === 0 ? "Thinking..." : "Planning next step...");

    const snap = handlers.getWorkspaceSnapshot();
    const res = await fetch("/api/ai/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        contents: history.slice(-40),
        workspaceFiles: snap.files,
        workspaceFolders: snap.folders,
        activeFile: snap.activeFile,
        projectTitle: snap.projectTitle,
      }),
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => null);
      throw new Error(errBody?.error || `Agent request failed (${res.status})`);
    }

    const data = (await res.json()) as AiAgentTurnResponse;
    history.push(data.modelContent);
    if (!data.toolCalls?.length) {
      finalReply = data.text || "Done.";
      break;
    }

    const responseParts: Array<Record<string, unknown>> = [];
    for (const call of data.toolCalls) {
      if (signal.aborted) break;
      const label = describeToolStep(call);
      const step: RemoteAgentToolStep = { id: call.id, tool: call.name, label, status: "running" };
      steps.push(step);
      onStepsChange([...steps]);

      const isTypingTool = liveType && (call.name === "create_file" || call.name === "edit_file");
      onStatus(isTypingTool ? "typing" : "executing", label);

      let toolOutput: Record<string, unknown>;
      try {
        toolOutput = await executeToolCall(call, handlers, liveType, wpm, controls, signal);
        step.status = toolOutput.ok === false ? "error" : "done";
        if (typeof toolOutput.error === "string") step.detail = toolOutput.error;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Tool execution failed";
        toolOutput = { ok: false, error: msg };
        step.status = "error";
        step.detail = msg;
      }

      onStepsChange([...steps]);
      responseParts.push({ functionResponse: { name: call.name, response: toolOutput } });
    }

    if (responseParts.length > 0) history.push({ role: "user", parts: responseParts });
  }

  return {
    replyText: finalReply || (signal.aborted ? "" : "Finished applying changes."),
    steps,
    updatedHistory: history,
  };
}
