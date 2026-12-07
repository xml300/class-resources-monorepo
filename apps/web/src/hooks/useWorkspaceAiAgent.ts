import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import type { RemoteAgentMessage, RemoteEditorAgentState, RemoteEditorAiState } from "@repo/shared";
import type { CodeMirrorEditorHandle } from "../components/CodeMirrorEditor";
import { updateMountedProjectFile } from "../lib/projectWebContainer";
import {
  DEFAULT_TYPING_WPM,
  startAiTypingStream,
  type TypingStreamController,
} from "../lib/typingStream";
import {
  runAgentConversationTurn,
  typeTextAtSpeed,
  type AgentContentTurn,
  type AgentToolHandlers,
  type AgentTypingControls,
} from "../lib/agentHarness";
import type { WorkspaceFile } from "../lib/projectTemplates";

interface WorkspaceRefShape {
  files: WorkspaceFile[];
  folders: string[];
  activeFile: string | null;
}

export interface UseWorkspaceAiAgentOptions {
  projectId: string;
  projectTitle: string;
  activeFile: string | null;
  workspaceRef: MutableRefObject<WorkspaceRefShape>;
  editorRef: MutableRefObject<CodeMirrorEditorHandle | null>;
  wcSyncTimerRef: MutableRefObject<number | null>;
  normalizePath: (raw: string) => string;
  openFile: (path: string) => void;
  createFilePath: (rawPath: string) => void;
  createFolderPath: (rawPath: string) => void;
  setFileContentDirect: (cleanPath: string, content: string) => void;
  deleteFile: (path: string) => void;
  deleteFolder: (path: string) => void;
  executeCustomCommand: (cmd: string) => Promise<{ exitCode: number; output: string }>;
  setOutputTab: (tab: "console" | "preview" | "api") => void;
}

const waitTwoFrames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

const initialAgentState = (): RemoteEditorAgentState => ({
  status: "idle",
  liveType: true,
  wpm: DEFAULT_TYPING_WPM,
  activeStep: null,
  error: null,
  messages: [],
});

/** Manages both single-shot AI typing streams and multi-turn tool-using AI agent runs for ProjectWorkspace. */
export function useWorkspaceAiAgent({
  projectId,
  projectTitle,
  activeFile,
  workspaceRef,
  editorRef,
  wcSyncTimerRef,
  normalizePath,
  openFile,
  createFilePath,
  createFolderPath,
  setFileContentDirect,
  deleteFile,
  deleteFolder,
  executeCustomCommand,
  setOutputTab,
}: UseWorkspaceAiAgentOptions) {
  const [aiState, setAiState] = useState<RemoteEditorAiState>({
    status: "idle",
    wpm: DEFAULT_TYPING_WPM,
    error: null,
  });
  const [agentState, setAgentState] = useState<RemoteEditorAgentState>(initialAgentState);

  const aiStreamRef = useRef<TypingStreamController | null>(null);
  const aiInsertPosRef = useRef<number>(0);
  const agentHistoryRef = useRef<AgentContentTurn[]>([]);
  const agentAbortRef = useRef<AbortController | null>(null);
  const agentControlsRef = useRef<AgentTypingControls>({
    paused: false,
    finishRequested: false,
    onResumeWaiters: [],
  });

  const wakeWaiters = () => {
    for (const wake of agentControlsRef.current.onResumeWaiters.splice(0)) wake();
  };

  // Reset AI & agent state when switching projects
  useEffect(() => {
    aiStreamRef.current?.stop();
    aiStreamRef.current = null;
    agentAbortRef.current?.abort();
    agentAbortRef.current = null;
    agentHistoryRef.current = [];
    agentControlsRef.current = { paused: false, finishRequested: false, onResumeWaiters: [] };
    setAgentState(initialAgentState());
  }, [projectId]);

  // Stop single-shot stream if active file changes
  useEffect(() => () => {
    aiStreamRef.current?.stop();
    aiStreamRef.current = null;
  }, [activeFile]);

  // Stop everything on unmount
  useEffect(() => () => {
    aiStreamRef.current?.stop();
    aiStreamRef.current = null;
    agentAbortRef.current?.abort();
    agentAbortRef.current = null;
  }, []);

  const handleAiStop = useCallback(() => {
    aiStreamRef.current?.stop();
    aiStreamRef.current = null;
  }, []);

  const handleAgentStop = useCallback(() => {
    agentAbortRef.current?.abort();
    agentAbortRef.current = null;
    agentControlsRef.current.paused = false;
    agentControlsRef.current.finishRequested = false;
    wakeWaiters();
    setAgentState((prev) => ({ ...prev, status: "idle", activeStep: null }));
  }, []);

  const handleAgentClear = useCallback(() => {
    handleAgentStop();
    agentHistoryRef.current = [];
    setAgentState((prev) => ({ ...prev, status: "idle", activeStep: null, error: null, messages: [] }));
  }, [handleAgentStop]);

  const handleAiPrompt = useCallback(
    (prompt: string, mode: "insert" | "replace" = "insert", wpm = DEFAULT_TYPING_WPM) => {
      const targetPath = workspaceRef.current.activeFile;
      const editor = editorRef.current;
      if (!targetPath || !editor) {
        setAiState({ status: "error", wpm, error: "No active file open in the editor." });
        return;
      }

      aiStreamRef.current?.stop();
      aiStreamRef.current = null;

      const currentText = editor.getValue();
      const cursorOffset = editor.getCursorOffset();
      const prefix = currentText.slice(0, cursorOffset);
      const suffix = currentText.slice(cursorOffset);

      if (mode === "replace") {
        editor.replaceAll("");
        aiInsertPosRef.current = 0;
      } else {
        aiInsertPosRef.current = cursorOffset;
      }
      editor.focus();

      aiStreamRef.current = startAiTypingStream({
        request: {
          prompt,
          mode,
          activeFilePath: targetPath,
          prefix,
          suffix,
          workspaceFiles: workspaceRef.current.files.map((f) => f.path),
        },
        wpm,
        onText: (chunk) => {
          const handle = editorRef.current;
          if (handle) aiInsertPosRef.current = handle.insertAt(aiInsertPosRef.current, chunk);
        },
        onStatusChange: (status, err) => setAiState({ status, wpm, error: err ?? null }),
        onComplete: () => {
          aiStreamRef.current = null;
          if (wcSyncTimerRef.current !== null) {
            window.clearTimeout(wcSyncTimerRef.current);
            wcSyncTimerRef.current = null;
          }
          const latest = editorRef.current?.getValue();
          if (latest !== undefined) void updateMountedProjectFile(targetPath, latest);
        },
      });
    },
    [workspaceRef, editorRef, wcSyncTimerRef]
  );

  const handleAgentChat = useCallback(
    async (message: string, liveType = true, wpm = DEFAULT_TYPING_WPM) => {
      const trimmed = message.trim();
      if (!trimmed) return;

      aiStreamRef.current?.stop();
      aiStreamRef.current = null;
      agentAbortRef.current?.abort();

      const abortController = new AbortController();
      agentAbortRef.current = abortController;
      agentControlsRef.current = { paused: false, finishRequested: false, onResumeWaiters: [] };

      const userMsg: RemoteAgentMessage = { id: `u-${Date.now()}`, role: "user", text: trimmed, timestamp: Date.now() };
      const assistantMsgId = `a-${Date.now() + 1}`;
      const assistantPlaceholder: RemoteAgentMessage = { id: assistantMsgId, role: "assistant", text: "", steps: [], timestamp: Date.now() };

      setAgentState((prev) => ({
        ...prev,
        status: "thinking",
        liveType,
        wpm,
        activeStep: "Thinking...",
        error: null,
        messages: [...prev.messages.slice(-24), userMsg, assistantPlaceholder],
      }));

      const handlers: AgentToolHandlers = {
        getWorkspaceSnapshot: () => ({
          projectTitle,
          activeFile: workspaceRef.current.activeFile,
          files: workspaceRef.current.files.map((f) => f.path),
          folders: workspaceRef.current.folders,
        }),
        readFile: (rawPath) => workspaceRef.current.files.find((f) => f.path === normalizePath(rawPath))?.content ?? null,
        createFolder: createFolderPath,
        createFile: async (rawPath, content, useLiveType, targetWpm, controls, signal) => {
          const clean = normalizePath(rawPath);
          if (!clean) return { ok: false, path: rawPath };
          createFilePath(clean);
          setFileContentDirect(clean, "");
          await waitTwoFrames();

          if (useLiveType && content.length > 0 && !signal.aborted && editorRef.current) {
            editorRef.current.replaceAll("");
            editorRef.current.focus();
            let pos = 0;
            await typeTextAtSpeed({
              text: content,
              wpm: targetWpm,
              controls,
              signal,
              onProgress: (_t, chunk) => { if (editorRef.current) pos = editorRef.current.insertAt(pos, chunk); },
            });
            const finalVal = editorRef.current?.getValue() ?? content;
            setFileContentDirect(clean, finalVal);
            void updateMountedProjectFile(clean, finalVal);
            return { ok: true, path: clean };
          }

          setFileContentDirect(clean, content);
          void updateMountedProjectFile(clean, content);
          return { ok: true, path: clean };
        },
        editFile: async (rawPath, search, replace, useLiveType, targetWpm, controls, signal) => {
          const clean = normalizePath(rawPath);
          const existing = workspaceRef.current.files.find((f) => f.path === clean);
          if (!existing) return { ok: false, error: `File not found: ${clean}. Use create_file for new files.` };

          openFile(clean);
          await waitTwoFrames();

          let before = "";
          let after = "";
          let mode = "replace_all";
          if (search && search.length > 0) {
            const idx = existing.content.indexOf(search);
            if (idx === -1) return { ok: false, error: `Exact search block not found in ${clean}. Call read_file and retry with verbatim text.` };
            before = existing.content.slice(0, idx);
            after = existing.content.slice(idx + search.length);
            mode = "targeted";
          }

          if (useLiveType && !signal.aborted && editorRef.current) {
            editorRef.current.replaceAll(`${before}${after}`);
            editorRef.current.focus();
            let pos = before.length;
            await typeTextAtSpeed({
              text: replace,
              wpm: targetWpm,
              controls,
              signal,
              onProgress: (_t, chunk) => { if (editorRef.current) pos = editorRef.current.insertAt(pos, chunk); },
            });
            const finalVal = editorRef.current?.getValue() ?? `${before}${replace}${after}`;
            setFileContentDirect(clean, finalVal);
            void updateMountedProjectFile(clean, finalVal);
            return { ok: true, mode };
          }

          const updated = `${before}${replace}${after}`;
          setFileContentDirect(clean, updated);
          void updateMountedProjectFile(clean, updated);
          return { ok: true, mode };
        },
        deletePath: (rawPath) => {
          const clean = normalizePath(rawPath);
          if (!clean) return { ok: false, error: "Empty path" };
          if (workspaceRef.current.files.some((f) => f.path === clean)) {
            deleteFile(clean);
            return { ok: true };
          }
          if (workspaceRef.current.folders.includes(clean) || workspaceRef.current.files.some((f) => f.path.startsWith(`${clean}/`))) {
            deleteFolder(clean);
            return { ok: true };
          }
          return { ok: false, error: `Path not found: ${clean}` };
        },
        runCommand: executeCustomCommand,
        openFile: (rawPath) => {
          const clean = normalizePath(rawPath);
          if (!workspaceRef.current.files.some((f) => f.path === clean)) return { ok: false, error: `File not found: ${clean}` };
          openFile(clean);
          return { ok: true };
        },
        setTab: setOutputTab,
      };

      try {
        const result = await runAgentConversationTurn({
          history: agentHistoryRef.current,
          userMessage: trimmed,
          liveType,
          wpm,
          handlers,
          controls: agentControlsRef.current,
          signal: abortController.signal,
          onStatus: (status, activeStep) =>
            setAgentState((prev) => ({ ...prev, status: agentControlsRef.current.paused ? "paused" : status, activeStep })),
          onStepsChange: (steps) =>
            setAgentState((prev) => ({ ...prev, messages: prev.messages.map((m) => (m.id === assistantMsgId ? { ...m, steps } : m)) })),
        });
        if (!abortController.signal.aborted) {
          agentHistoryRef.current = result.updatedHistory;
          setAgentState((prev) => ({
            ...prev,
            status: "idle",
            activeStep: null,
            error: null,
            messages: prev.messages.map((m) => (m.id === assistantMsgId ? { ...m, text: result.replyText, steps: result.steps } : m)),
          }));
        }
      } catch (err) {
        if (!abortController.signal.aborted) {
          const msg = err instanceof Error ? err.message : "Agent request failed";
          setAgentState((prev) => ({
            ...prev,
            status: "error",
            activeStep: null,
            error: msg,
            messages: prev.messages.map((m) => (m.id === assistantMsgId && !m.text ? { ...m, text: `Error: ${msg}` } : m)),
          }));
        }
      } finally {
        if (agentAbortRef.current === abortController) agentAbortRef.current = null;
      }
    },
    [projectTitle, workspaceRef, editorRef, normalizePath, createFolderPath, createFilePath, setFileContentDirect, openFile, deleteFile, deleteFolder, executeCustomCommand, setOutputTab]
  );

  const handlePauseAnyAi = useCallback(() => {
    aiStreamRef.current?.pause();
    if (agentAbortRef.current) {
      agentControlsRef.current.paused = true;
      setAgentState((prev) => ({ ...prev, status: "paused" }));
    }
  }, []);

  const handleResumeAnyAi = useCallback(() => {
    aiStreamRef.current?.resume();
    if (agentAbortRef.current) {
      agentControlsRef.current.paused = false;
      wakeWaiters();
      setAgentState((prev) => ({ ...prev, status: "typing" }));
    }
  }, []);

  const handleFinishAnyAi = useCallback(() => {
    aiStreamRef.current?.finish();
    if (agentAbortRef.current) {
      agentControlsRef.current.finishRequested = true;
      agentControlsRef.current.paused = false;
      wakeWaiters();
    }
  }, []);

  const handleStopAnyAi = useCallback(() => {
    handleAiStop();
    handleAgentStop();
  }, [handleAiStop, handleAgentStop]);

  return {
    aiState,
    agentState,
    aiStreamRef,
    handleAiPrompt,
    handlePauseAnyAi,
    handleResumeAnyAi,
    handleFinishAnyAi,
    handleStopAnyAi,
    handleAgentChat,
    handleAgentClear,
    handleAgentStop,
  };
}
