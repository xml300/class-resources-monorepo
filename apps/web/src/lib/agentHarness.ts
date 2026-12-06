import type {
  AiAgentToolCall,
  AiAgentTurnResponse,
  RemoteAgentToolStep,
} from "@repo/shared";
import {
  computeCharDelayMs,
  DEFAULT_TYPING_WPM,
  takeNextTypingChunk,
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
  const trimmed = raw.trim();
  const match = /^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed);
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

async function waitWhilePaused(
  controls: AgentTypingControls,
  signal: AbortSignal
): Promise<void> {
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

/**
 * Animates typing `text` into an editor at the given WPM while supporting
 * Pause/Resume, Finish (instant flush of remaining text), and AbortSignal.
 */
export async function typeTextAtSpeed(options: {
  text: string;
  wpm?: number;
  controls: AgentTypingControls;
  signal: AbortSignal;
  onProgress: (typedSoFar: string, chunk: string) => void;
}): Promise<string> {
  const { text, controls, signal, onProgress } = options;
  const wpm = options.wpm ?? DEFAULT_TYPING_WPM;
  let queue = text;
  let typed = "";
  let prevChar = "";

  while (queue.length > 0) {
    if (signal.aborted) break;
    if (controls.paused) {
      await waitWhilePaused(controls, signal);
      if (signal.aborted) break;
    }
    if (controls.finishRequested) {
      const remaining = queue;
      typed += remaining;
      queue = "";
      onProgress(typed, remaining);
      break;
    }

    const next = takeNextTypingChunk(queue);
    typed += next.chunk;
    queue = next.rest;
    onProgress(typed, next.chunk);

    const delay = computeCharDelayMs(next.chunk, wpm, true, prevChar);
    prevChar = next.chunk.slice(-1);
    if (queue.length > 0 && delay > 0) {
      await sleep(delay, signal);
    }
  }

  // Reset finish flag after completing this edit block so subsequent edits animate normally
  controls.finishRequested = false;
  return typed;
}

function describeToolStep(call: AiAgentToolCall): string {
  const args = call.args || {};
  const pathArg = typeof args.path === "string" ? args.path : "";
  const cmdArg = typeof args.command === "string" ? args.command : "";
  switch (call.name) {
    case "list_files":
      return "Listed files";
    case "read_file":
      return `Read ${pathArg}`;
    case "create_folder":
      return `Created folder ${pathArg}`;
    case "create_file":
      return `Created ${pathArg}`;
    case "edit_file":
      return `Edited ${pathArg}`;
    case "delete_path":
      return `Deleted ${pathArg}`;
    case "run_command":
      return `$ ${cmdArg}`;
    case "open_file":
      return `Opened ${pathArg}`;
    case "set_tab":
      return `Switched to ${String(args.tab ?? "console")}`;
    default:
      return call.name;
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
  onStatus: (
    status: "thinking" | "executing" | "typing",
    activeStep: string | null
  ) => void;
  onStepsChange: (steps: RemoteAgentToolStep[]) => void;
}): Promise<{
  replyText: string;
  steps: RemoteAgentToolStep[];
  updatedHistory: AgentContentTurn[];
}> {
  const {
    userMessage,
    liveType,
    wpm,
    handlers,
    controls,
    signal,
    onStatus,
    onStepsChange,
  } = options;

  const history: AgentContentTurn[] = [
    ...options.history,
    { role: "user", parts: [{ text: userMessage }] },
  ];
  const steps: RemoteAgentToolStep[] = [];
  const MAX_TURNS = 10;

  let finalReply = "";

  for (let turn = 0; turn < MAX_TURNS; turn++) {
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
      let msg = `Agent request failed (${res.status})`;
      try {
        const errBody = await res.json();
        if (errBody?.error) msg = errBody.error;
      } catch {
        // ignore parse errors
      }
      throw new Error(msg);
    }

    const data = (await res.json()) as AiAgentTurnResponse;
    history.push(data.modelContent);

    if (!data.toolCalls || data.toolCalls.length === 0) {
      finalReply = data.text || "Done.";
      break;
    }

    const responseParts: Array<Record<string, unknown>> = [];

    for (const call of data.toolCalls) {
      if (signal.aborted) break;

      const label = describeToolStep(call);
      const step: RemoteAgentToolStep = {
        id: call.id,
        tool: call.name,
        label,
        status: "running",
      };
      steps.push(step);
      onStepsChange([...steps]);

      const isTypingTool =
        liveType && (call.name === "create_file" || call.name === "edit_file");
      onStatus(isTypingTool ? "typing" : "executing", label);

      let toolOutput: Record<string, unknown>;
      try {
        toolOutput = await executeToolCall(
          call,
          handlers,
          liveType,
          wpm,
          controls,
          signal
        );
        step.status = toolOutput.ok === false ? "error" : "done";
        if (typeof toolOutput.error === "string") {
          step.detail = toolOutput.error;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Tool execution failed";
        toolOutput = { ok: false, error: msg };
        step.status = "error";
        step.detail = msg;
      }

      onStepsChange([...steps]);
      responseParts.push({
        functionResponse: {
          name: call.name,
          response: toolOutput,
        },
      });
    }

    if (responseParts.length > 0) {
      history.push({ role: "user", parts: responseParts });
    }
  }

  if (!finalReply && !signal.aborted) {
    finalReply = "Finished applying changes.";
  }

  return {
    replyText: finalReply,
    steps,
    updatedHistory: history,
  };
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

  switch (call.name) {
    case "list_files": {
      const snap = handlers.getWorkspaceSnapshot();
      return {
        ok: true,
        files: snap.files,
        folders: snap.folders,
        activeFile: snap.activeFile,
      };
    }

    case "read_file": {
      const path = typeof args.path === "string" ? args.path.trim() : "";
      if (!path) return { ok: false, error: "Missing path" };
      const content = handlers.readFile(path);
      if (content === null) {
        return { ok: false, error: `File not found: ${path}` };
      }
      return { ok: true, path, content };
    }

    case "create_folder": {
      const path = typeof args.path === "string" ? args.path.trim() : "";
      if (!path) return { ok: false, error: "Missing folder path" };
      handlers.createFolder(path);
      return { ok: true, path };
    }

    case "create_file": {
      const path = typeof args.path === "string" ? args.path.trim() : "";
      const rawContent = typeof args.content === "string" ? args.content : "";
      if (!path) return { ok: false, error: "Missing file path" };
      const content = stripMarkdownCodeFences(rawContent);
      return await handlers.createFile(
        path,
        content,
        liveType,
        wpm,
        controls,
        signal
      );
    }

    case "edit_file": {
      const path = typeof args.path === "string" ? args.path.trim() : "";
      const search = typeof args.search === "string" ? args.search : "";
      const rawReplace = typeof args.replace === "string" ? args.replace : "";
      if (!path) return { ok: false, error: "Missing file path" };
      const replace = stripMarkdownCodeFences(rawReplace);
      return await handlers.editFile(
        path,
        search,
        replace,
        liveType,
        wpm,
        controls,
        signal
      );
    }

    case "delete_path": {
      const path = typeof args.path === "string" ? args.path.trim() : "";
      if (!path) return { ok: false, error: "Missing path" };
      return handlers.deletePath(path);
    }

    case "run_command": {
      const command =
        typeof args.command === "string" ? args.command.trim() : "";
      if (!command) return { ok: false, error: "Missing command" };
      const result = await handlers.runCommand(command);
      return {
        ok: result.exitCode === 0,
        exitCode: result.exitCode,
        output: result.output.slice(-4000),
      };
    }

    case "open_file": {
      const path = typeof args.path === "string" ? args.path.trim() : "";
      if (!path) return { ok: false, error: "Missing path" };
      return handlers.openFile(path);
    }

    case "set_tab": {
      const tab = typeof args.tab === "string" ? args.tab : "console";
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
