import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Eye,
  FileCode2,
  FlaskConical,
  Loader2,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  RotateCcw,
  Sparkles,
  Terminal,
  XCircle,
} from "lucide-react";
import { inferCodeLanguage } from "@repo/shared";
import { parseChallengeFromMarkdown } from "../lib/challengeParser";
import {
  isWebContainerSupported,
  runChallengeInWebContainer,
  warmWebContainer,
  type ExecutionResult,
  type RunnerStatus,
} from "../lib/webcontainerRunner";
import { useBatchedConsole } from "../lib/useBatchedConsole";
import { CodeBlock } from "./CodeBlock";
import { CodeMirrorEditor, type CodeMirrorEditorHandle } from "./CodeMirrorEditor";
import { MarkdownContent } from "./MarkdownContent";
import { useWebRtcHost } from "../context/WebRtcHostContext";
import { useWorkspaceAiAgent } from "../hooks/useWorkspaceAiAgent";

interface ChallengeWorkspaceProps {
  resourceId: string;
  sectionId: string;
  title: string;
  markdown: string;
  isCompleted: boolean;
  onPassed: () => void;
  onNextChallenge?: () => void;
  nextChallengeTitle?: string;
  availableChallenges?: Array<{ id: string; title: string }>;
  onSelectChallenge?: (sectionId: string) => void;
}

type LeftTab = "instructions" | "tests" | "solution";

const STATUS_LABELS: Record<RunnerStatus, string> = {
  idle: "Node.js Sandbox",
  booting: "Booting Node.js...",
  installing: "Installing packages...",
  running: "Running...",
  ready: "Node.js Ready",
  error: "Runtime Error",
};

const normalizePath = (raw: string) =>
  raw.trim().replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+/g, "/").replace(/\/$/, "");

const draftKey = (resourceId: string, sectionId: string) => `challenge-draft:${resourceId}:${sectionId}`;

function readDraft(resourceId: string, sectionId: string): string | null {
  try { return localStorage.getItem(draftKey(resourceId, sectionId)); } catch { return null; }
}

export function ChallengeWorkspace({
  resourceId,
  sectionId,
  title,
  markdown,
  isCompleted,
  onPassed,
  onNextChallenge,
  nextChallengeTitle,
  availableChallenges,
  onSelectChallenge,
}: ChallengeWorkspaceProps) {
  const { registerEditorController, notifyEditorStateChanged } = useWebRtcHost();
  const parsed = useMemo(() => parseChallengeFromMarkdown(markdown, title), [markdown, title]);

  const [code, setCode] = useState<string>(() => readDraft(resourceId, sectionId) ?? parsed.starterCode);
  const [activeEditorTab, setActiveEditorTab] = useState<string>(parsed.entryFilename);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [cliArgs, setCliArgs] = useState<string>(parsed.defaultArgs);
  const [showArgsInput, setShowArgsInput] = useState<boolean>(Boolean(parsed.defaultArgs));
  const [leftTab, setLeftTab] = useState<LeftTab>("instructions");
  const [solutionRevealed, setSolutionRevealed] = useState(false);
  const [runnerStatus, setRunnerStatus] = useState<RunnerStatus>("idle");
  const { output: streamingOutput, append: appendStreamingOutput, clear: clearStreamingOutput } = useBatchedConsole();
  const [result, setResult] = useState<ExecutionResult | null>(null);
  const [outputView, setOutputView] = useState<"results" | "console">("results");
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editorRef = useRef<CodeMirrorEditorHandle | null>(null);
  const wcSyncTimerRef = useRef<number | null>(null);
  const codeRef = useRef(code);
  codeRef.current = code;

  const wcSupport = useMemo(() => isWebContainerSupported(), []);

  useEffect(() => {
    if (wcSupport.supported) warmWebContainer(setRunnerStatus);
  }, [wcSupport.supported]);

  useEffect(() => {
    setCode(readDraft(resourceId, sectionId) ?? parsed.starterCode);
    setActiveEditorTab(parsed.entryFilename);
    setConfirmReset(false);
    setCliArgs(parsed.defaultArgs);
    setShowArgsInput(Boolean(parsed.defaultArgs));
    setLeftTab("instructions");
    setSolutionRevealed(false);
    setResult(null);
    clearStreamingOutput();
    setOutputView("results");
    return () => {
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    };
  }, [resourceId, sectionId, parsed.starterCode, parsed.defaultArgs, parsed.entryFilename, clearStreamingOutput]);

  const handleCodeChange = useCallback(
    (next: string) => {
      setCode(next);
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
      draftTimerRef.current = setTimeout(() => {
        try { localStorage.setItem(draftKey(resourceId, sectionId), next); } catch { /* ignore */ }
      }, 300);
    },
    [resourceId, sectionId]
  );

  const handleResetCode = () => {
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    try { localStorage.removeItem(draftKey(resourceId, sectionId)); } catch { /* ignore */ }
    setCode(parsed.starterCode);
    setResult(null);
    clearStreamingOutput();
  };

  const hasTests = Boolean(parsed.sampleTests || parsed.attemptTests);
  const isBusy = runnerStatus === "booting" || runnerStatus === "installing" || runnerStatus === "running";

  const execute = useCallback(
    async (mode: "run" | "sample-test" | "attempt"): Promise<ExecutionResult | null> => {
      if (isBusy) return null;
      clearStreamingOutput();
      setResult(null);
      setOutputView(mode === "run" ? "console" : "results");
      const testCode =
        mode === "attempt"
          ? parsed.attemptTests ?? parsed.sampleTests
          : mode === "sample-test"
            ? parsed.sampleTests ?? parsed.attemptTests
            : null;
      const execResult = await runChallengeInWebContainer({
        mode,
        entryFilename: parsed.entryFilename,
        code: codeRef.current,
        testCode,
        files: parsed.files,
        cliArgs,
        onStatus: setRunnerStatus,
        onOutputChunk: appendStreamingOutput,
      });
      setResult(execResult);
      if (mode === "attempt" && execResult.passed) onPassed();
      return execResult;
    },
    [isBusy, parsed.attemptTests, parsed.sampleTests, parsed.entryFilename, parsed.files, cliArgs, onPassed, clearStreamingOutput, appendStreamingOutput]
  );

  const handlePrimaryShortcut = useCallback(() => {
    void execute(parsed.sampleTests ? "sample-test" : parsed.attemptTests ? "attempt" : "run");
  }, [execute, parsed.sampleTests, parsed.attemptTests]);

  const allTabPaths = useMemo(
    () => [parsed.entryFilename, ...parsed.files.map((f) => f.path)],
    [parsed.entryFilename, parsed.files]
  );

  const workspaceRef = useRef({
    files: [{ path: parsed.entryFilename, content: code }, ...parsed.files],
    folders: [] as string[],
    activeFile: activeEditorTab as string | null,
  });
  workspaceRef.current = {
    files: [{ path: parsed.entryFilename, content: code }, ...parsed.files],
    folders: [],
    activeFile: activeEditorTab,
  };

  const openFile = useCallback(
    (rawPath: string) => {
      const clean = normalizePath(rawPath);
      if (allTabPaths.includes(clean)) setActiveEditorTab(clean);
    },
    [allTabPaths]
  );

  const setFileContentDirect = useCallback(
    (cleanPath: string, content: string) => {
      if (cleanPath === parsed.entryFilename) handleCodeChange(content);
    },
    [parsed.entryFilename, handleCodeChange]
  );

  const noopPath = useCallback((_path: string) => {}, []);

  const executeCustomCommand = useCallback(
    async (rawCmd: string): Promise<{ exitCode: number; output: string }> => {
      const cmd = rawCmd.trim().toLowerCase();
      const mode: "run" | "sample-test" | "attempt" =
        cmd.includes("attempt") && hasTests
          ? "attempt"
          : cmd.includes("test") && hasTests
            ? "sample-test"
            : "run";
      const execResult = await execute(mode);
      if (!execResult) return { exitCode: 1, output: "Runner is busy." };
      const summary =
        execResult.mode !== "run" && execResult.tests.length > 0
          ? `${execResult.passedCount}/${execResult.tests.length} tests passed\n${execResult.stdout}`
          : execResult.stdout;
      return {
        exitCode: execResult.exitCode,
        output: execResult.error ? `${execResult.error}\n${summary}` : summary,
      };
    },
    [execute, hasTests]
  );

  const setRemoteOutputTab = useCallback((tab: "console" | "preview" | "api") => {
    setOutputView(tab === "console" ? "console" : "results");
  }, []);

  const ai = useWorkspaceAiAgent({
    projectId: `${resourceId}:${sectionId}`,
    projectTitle: title,
    activeFile: activeEditorTab,
    workspaceRef,
    editorRef,
    wcSyncTimerRef,
    normalizePath,
    openFile,
    createFilePath: noopPath,
    createFolderPath: noopPath,
    setFileContentDirect,
    deleteFile: noopPath,
    deleteFolder: noopPath,
    executeCustomCommand,
    setOutputTab: setRemoteOutputTab,
  });

  const clearConsole = useCallback(() => {
    clearStreamingOutput();
    setResult(null);
  }, [clearStreamingOutput]);

  const remoteStateRef = useRef({
    projectId: sectionId,
    projectTitle: title,
    projects: availableChallenges ?? [{ id: sectionId, title }],
    files: allTabPaths,
    activeFile: activeEditorTab,
    phase: runnerStatus,
    rightTab: outputView === "console" ? "console" : "instructions",
    ai: ai.aiState,
    agent: ai.agentState,
  });
  remoteStateRef.current = {
    projectId: sectionId,
    projectTitle: title,
    projects: availableChallenges ?? [{ id: sectionId, title }],
    files: allTabPaths,
    activeFile: activeEditorTab,
    phase: runnerStatus,
    rightTab: outputView === "console" ? "console" : "instructions",
    ai: ai.aiState,
    agent: ai.agentState,
  };

  useEffect(() => {
    registerEditorController({
      getState: () => ({
        active: true,
        projectId: remoteStateRef.current.projectId,
        projectTitle: remoteStateRef.current.projectTitle,
        projects: remoteStateRef.current.projects,
        files: remoteStateRef.current.files,
        activeFile: remoteStateRef.current.activeFile,
        phase: remoteStateRef.current.phase,
        rightTab: remoteStateRef.current.rightTab,
        ai: remoteStateRef.current.ai,
        agent: remoteStateRef.current.agent,
      }),
      selectProject: onSelectChallenge,
      openFile,
      run: handlePrimaryShortcut,
      runCommand: (cmd) => void executeCustomCommand(cmd),
      stop: () => {},
      clearConsole,
      setTab: (tab) => {
        if (tab === "instructions") {
          setLeftCollapsed(false);
          setLeftTab("instructions");
        } else if (tab === "console") {
          setOutputView("console");
        } else {
          setOutputView("results");
        }
      },
      aiPrompt: ai.handleAiPrompt,
      aiPause: ai.handlePauseAnyAi,
      aiResume: ai.handleResumeAnyAi,
      aiStop: ai.handleStopAnyAi,
      aiFinish: ai.handleFinishAnyAi,
      agentChat: (msg, liveType, wpm) => void ai.handleAgentChat(msg, liveType, wpm),
      agentClear: ai.handleAgentClear,
      agentStop: ai.handleAgentStop,
    });
    return () => registerEditorController(null);
  }, [
    registerEditorController,
    onSelectChallenge,
    openFile,
    handlePrimaryShortcut,
    executeCustomCommand,
    clearConsole,
    ai.handleAiPrompt,
    ai.handlePauseAnyAi,
    ai.handleResumeAnyAi,
    ai.handleStopAnyAi,
    ai.handleFinishAnyAi,
    ai.handleAgentChat,
    ai.handleAgentClear,
    ai.handleAgentStop,
  ]);

  useEffect(() => {
    notifyEditorStateChanged();
  }, [
    resourceId,
    sectionId,
    title,
    availableChallenges,
    allTabPaths,
    activeEditorTab,
    runnerStatus,
    outputView,
    ai.aiState,
    ai.agentState,
    notifyEditorStateChanged,
  ]);

  const activeMountedFile = useMemo(
    () => (activeEditorTab === parsed.entryFilename ? null : parsed.files.find((f) => f.path === activeEditorTab) ?? null),
    [activeEditorTab, parsed.entryFilename, parsed.files]
  );
  const isViewingReadOnlyFile = Boolean(activeMountedFile);
  const activeEditorValue = activeMountedFile ? activeMountedFile.content : code;
  const activeEditorLanguage = activeMountedFile ? inferCodeLanguage(activeMountedFile.path) ?? "plaintext" : parsed.language;

  return (
    <div className="grid grid-cols-1 overflow-hidden rounded-xl border border-zinc-800 xl:grid-cols-12">
      {!leftCollapsed && (
        <div className="flex min-w-0 flex-col overflow-hidden border-b border-zinc-800 bg-zinc-950/70 xl:col-span-5 xl:h-[calc(100vh-11.5rem)] xl:min-h-[600px] xl:border-r xl:border-b-0">
          <div className="flex h-9 items-center justify-between gap-1 border-b border-zinc-800 bg-[#18191f] px-2">
            <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
              {(
                [
                  { id: "instructions" as const, label: "Instructions", Icon: BookOpen, iconCls: "text-emerald-400", show: true },
                  { id: "tests" as const, label: "Tests", Icon: FlaskConical, iconCls: "text-sky-400", show: Boolean(parsed.sampleTests) },
                  { id: "solution" as const, label: "Solution", Icon: Sparkles, iconCls: "text-purple-400", show: Boolean(parsed.solutionCode) },
                ]
              )
                .filter((t) => t.show)
                .map(({ id, label, Icon, iconCls }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setLeftTab(id)}
                    className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap transition ${
                      leftTab === id ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <Icon className={`h-3.5 w-3.5 shrink-0 ${iconCls}`} />
                    {label}
                  </button>
                ))}
            </div>
            <button type="button" onClick={() => setLeftCollapsed(true)} title="Collapse instructions pane" aria-label="Collapse instructions pane" className="hidden shrink-0 rounded-md p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200 xl:inline-flex">
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-5">
            {leftTab === "instructions" && <MarkdownContent content={parsed.promptMarkdown} />}
            {leftTab === "tests" && parsed.sampleTests && (
              <div className="space-y-2.5">
                <p className="text-xs text-zinc-400">
                  Executed with <code className="font-mono text-zinc-300">node --test</code> against{" "}
                  <code className="font-mono text-emerald-300">./{parsed.entryFilename}</code>.
                </p>
                <CodeBlock code={parsed.sampleTests} language={parsed.language} filename="sample.test.mjs" />
              </div>
            )}
            {leftTab === "solution" && parsed.solutionCode && (
              isCompleted || solutionRevealed ? (
                <CodeBlock code={parsed.solutionCode} language={parsed.language} filename={parsed.entryFilename} />
              ) : (
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-6 text-center">
                  <Sparkles className="mx-auto h-8 w-8 text-purple-400" />
                  <h3 className="mt-2.5 text-sm font-semibold text-zinc-100">Reference Solution Hidden</h3>
                  <p className="mt-1 text-xs text-zinc-400">Pass all tests with Attempt to unlock automatically, or reveal it now if you&apos;re stuck.</p>
                  <button type="button" onClick={() => setSolutionRevealed(true)} className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-purple-700/60 bg-purple-950/60 px-3.5 py-1.5 text-xs font-medium text-purple-200 transition hover:bg-purple-900/70">
                    <Eye className="h-3.5 w-3.5" />Reveal Solution
                  </button>
                </div>
              )
            )}
          </div>
        </div>
      )}

      <div className={`flex min-w-0 flex-col overflow-hidden bg-[#111216] xl:h-[calc(100vh-11.5rem)] xl:min-h-[600px] ${leftCollapsed ? "xl:col-span-12" : "xl:col-span-7"}`}>
        <div className="flex h-9 items-center justify-between gap-2 border-b border-zinc-800/90 bg-[#18191f] pr-2.5">
          <div role="tablist" aria-label="Workspace files" className="flex h-full min-w-0 flex-1 items-center overflow-x-auto">
            {leftCollapsed && (
              <button type="button" onClick={() => setLeftCollapsed(false)} title="Show instructions pane" aria-label="Show instructions pane" className="flex h-full shrink-0 items-center border-r border-zinc-800/90 px-2.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-emerald-300">
                <PanelLeftOpen className="h-3.5 w-3.5" />
              </button>
            )}
            {[parsed.entryFilename, ...parsed.files.map((f) => f.path)].map((tabPath, idx) => {
              const isActive = activeEditorTab === tabPath;
              const isEntry = idx === 0;
              return (
                <button
                  key={tabPath}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  title={isEntry ? tabPath : `${tabPath} (read-only)`}
                  onClick={() => setActiveEditorTab(tabPath)}
                  className={`flex h-full shrink-0 items-center gap-1.5 border-r border-zinc-800/90 px-3 font-mono text-xs transition ${
                    isActive
                      ? "border-t-2 border-t-emerald-500 bg-[#111216] text-zinc-100"
                      : "border-t-2 border-t-transparent bg-[#18191f] text-zinc-400 hover:bg-zinc-900/70 hover:text-zinc-200"
                  }`}
                >
                  {isEntry ? <FileCode2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" /> : <Lock className="h-3 w-3 shrink-0 text-zinc-500" />}
                  <span>{tabPath}</span>
                </button>
              );
            })}
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${
              runnerStatus === "ready" ? "bg-emerald-950/80 text-emerald-300" : runnerStatus === "error" ? "bg-red-950/80 text-red-300" : isBusy ? "bg-amber-950/80 text-amber-300" : "bg-zinc-800/80 text-zinc-400"
            }`}
          >
            {isBusy && <Loader2 className="h-3 w-3 animate-spin" />}
            {STATUS_LABELS[runnerStatus]}
          </span>
        </div>

        {!isViewingReadOnlyFile && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-[#14151a] px-3 py-1.5">
            <button
              type="button"
              onClick={() => setShowArgsInput((prev) => !prev)}
              title="Toggle CLI arguments (process.argv)"
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition ${
                showArgsInput || cliArgs ? "border-emerald-700/60 bg-emerald-950/50 text-emerald-300" : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Terminal className="h-3 w-3" />Args
            </button>

            <div className="flex flex-wrap items-center gap-1.5">
              {confirmReset ? (
                <div className="inline-flex items-center gap-1">
                  <button type="button" onClick={() => { handleResetCode(); setConfirmReset(false); }} className="rounded-md bg-red-900/80 px-2 py-1 text-xs font-medium text-red-100 transition hover:bg-red-800">Confirm Reset</button>
                  <button type="button" onClick={() => setConfirmReset(false)} className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-300 transition hover:bg-zinc-800">Cancel</button>
                </div>
              ) : (
                <button type="button" onClick={() => setConfirmReset(true)} disabled={isBusy} title="Reset editor to starter code" className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs font-medium text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200 disabled:opacity-50">
                  <RotateCcw className="h-3 w-3" />Reset
                </button>
              )}

              <button type="button" onClick={() => void execute("run")} disabled={isBusy || !wcSupport.supported} className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs font-semibold text-zinc-100 transition hover:bg-zinc-700 disabled:opacity-50">
                <Play className="h-3.5 w-3.5 text-emerald-400" />Run
              </button>
              {parsed.sampleTests && (
                <button type="button" onClick={() => void execute("sample-test")} disabled={isBusy || !wcSupport.supported} className="inline-flex items-center gap-1.5 rounded-lg border border-sky-700/70 bg-sky-950/80 px-2.5 py-1 text-xs font-semibold text-sky-200 transition hover:bg-sky-900/80 disabled:opacity-50">
                  <FlaskConical className="h-3.5 w-3.5" />Test
                </button>
              )}
              {hasTests && (
                <button type="button" onClick={() => void execute("attempt")} disabled={isBusy || !wcSupport.supported} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1 text-xs font-semibold text-emerald-50 transition hover:bg-emerald-600 disabled:opacity-50">
                  <CheckCircle2 className="h-3.5 w-3.5" />Attempt
                </button>
              )}
            </div>
          </div>
        )}

        {showArgsInput && !isViewingReadOnlyFile && (
          <div className="flex items-center gap-2 border-b border-zinc-800 bg-zinc-900/50 px-3 py-1.5">
            <span className="shrink-0 font-mono text-[11px] text-zinc-400">$ node {parsed.entryFilename}</span>
            <input
              type="text"
              value={cliArgs}
              onChange={(e) => setCliArgs(e.target.value)}
              placeholder='Optional CLI args, e.g. add "Buy milk"'
              className="min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-emerald-600 focus:outline-none"
            />
          </div>
        )}

        {!wcSupport.supported && (
          <div className="flex items-start gap-2 border-b border-amber-800/60 bg-amber-950/50 px-3 py-2 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <span>{wcSupport.reason}</span>
          </div>
        )}

        <div className="min-h-[280px] flex-1 overflow-auto">
          <CodeMirrorEditor
            ref={editorRef}
            value={activeEditorValue}
            onChange={isViewingReadOnlyFile ? undefined : handleCodeChange}
            language={activeEditorLanguage}
            readOnly={isViewingReadOnlyFile}
            onRun={isViewingReadOnlyFile ? undefined : handlePrimaryShortcut}
            className="h-full min-h-[280px]"
          />
        </div>

        <div className="flex max-h-[260px] min-h-[170px] flex-col border-t border-zinc-800 bg-zinc-900/60">
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 px-3 py-1.5">
            <div className="flex items-center gap-1.5">
              {hasTests && (
                <button type="button" onClick={() => setOutputView("results")} className={`rounded-md px-2 py-0.5 text-xs font-medium transition ${outputView === "results" ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}>
                  Test Results
                </button>
              )}
              <button type="button" onClick={() => setOutputView("console")} className={`rounded-md px-2 py-0.5 text-xs font-medium transition ${outputView === "console" || !hasTests ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}>
                Console Output
              </button>
            </div>

            {result && (
              <div className="flex items-center gap-2 text-xs">
                {result.mode !== "run" && result.tests.length > 0 ? (
                  <span className={`inline-flex items-center gap-1 font-semibold ${result.passed ? "text-emerald-400" : "text-red-400"}`}>
                    {result.passed ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                    {result.passedCount}/{result.tests.length} passed
                  </span>
                ) : (
                  <span className={`font-medium ${result.passed ? "text-emerald-400" : "text-red-400"}`}>Exit {result.exitCode}</span>
                )}
                <span className="text-zinc-500 tabular-nums">{result.durationMs}ms</span>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-3 font-mono text-xs">
            {isBusy ? (
              <div className="space-y-2 text-zinc-400">
                <div className="flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                  <span>{STATUS_LABELS[runnerStatus]}</span>
                </div>
                {streamingOutput && <pre className="whitespace-pre-wrap text-zinc-300">{streamingOutput}</pre>}
              </div>
            ) : !result ? (
              <p className="text-zinc-500">
                Click <span className="text-zinc-300">Run</span>
                {hasTests && <>, <span className="text-sky-300">Test</span>, or <span className="text-emerald-300">Attempt</span></>}{" "}
                (or press <kbd className="mx-0.5 rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-[10px] text-zinc-300">Ctrl/Cmd + Enter</kbd>) to execute in full Node.js.
              </p>
            ) : outputView === "results" && hasTests && result.mode !== "run" ? (
              <div className="space-y-2">
                {result.error && <div className="rounded-lg border border-red-900/60 bg-red-950/40 p-2.5 text-red-300 whitespace-pre-wrap">{result.error}</div>}
                {result.mode === "attempt" && result.passed && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-800/60 bg-emerald-950/40 px-3 py-2 font-sans text-xs font-medium text-emerald-300">
                    <span className="inline-flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />All tests passed! Exercise marked as complete.
                    </span>
                    {onNextChallenge && (
                      <button type="button" onClick={onNextChallenge} className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-emerald-50 transition hover:bg-emerald-600">
                        {nextChallengeTitle ? `Next: ${nextChallengeTitle}` : "Next Challenge"}
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )}
                {result.tests.length > 0 && (
                  <ul className="space-y-1.5">
                    {result.tests.map((tc, idx) => (
                      <li key={`${tc.name}-${idx}`} className={`rounded-lg border px-2.5 py-1.5 ${tc.passed ? "border-emerald-900/50 bg-emerald-950/20 text-emerald-200" : "border-red-900/60 bg-red-950/30 text-red-200"}`}>
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5">
                            {tc.passed ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" /> : <XCircle className="h-3.5 w-3.5 shrink-0 text-red-400" />}
                            <span>{tc.name}</span>
                          </span>
                          {tc.durationMs !== undefined && <span className="text-[10px] text-zinc-500">{tc.durationMs}ms</span>}
                        </div>
                        {tc.error && <pre className="mt-1.5 overflow-x-auto border-t border-red-900/40 pt-1.5 text-[11px] text-red-300 whitespace-pre-wrap">{tc.error}</pre>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {result.error && <div className="rounded-lg border border-red-900/60 bg-red-950/40 p-2 text-red-300">{result.error}</div>}
                {result.stdout ? <pre className="whitespace-pre-wrap text-zinc-200">{result.stdout}</pre> : <p className="text-zinc-500 italic">(No output written to stdout/stderr)</p>}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
