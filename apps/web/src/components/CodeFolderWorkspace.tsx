import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check, ChevronDown, ChevronRight, Copy, Download, DownloadCloud, ExternalLink, FileCode2,
  FilePlus, Folder, FolderOpen, FolderPlus, GitBranch, Globe, Loader2, Play, RefreshCw, RotateCcw,
  Send, Square, Terminal, Trash2, Zap,
} from "lucide-react";
import { inferCodeLanguage, type ResourceFileDTO, type ResourceWithDayDTO } from "@repo/shared";
import { ApiPreviewPanel } from "./ApiPreviewPanel";
import { CodeMirrorEditor, type CodeMirrorEditorHandle } from "./CodeMirrorEditor";
import { useWebRtcHost } from "../context/WebRtcHostContext";
import { useCopyFeedback } from "../hooks/useCopyFeedback";
import { useProjectRunner } from "../hooks/useProjectRunner";
import { useWorkspaceAiAgent } from "../hooks/useWorkspaceAiAgent";
import { api } from "../lib/api";
import { buildFileTree, collectAllDirs, type TreeNode } from "../lib/fileTree";
import { suggestRunCommand } from "../lib/folderUpload";
import {
  deleteMountedProjectPath,
  runCommandInProjectWebContainer,
  updateMountedProjectFile,
} from "../lib/projectWebContainer";
import { buildGithubFolderUrl, isGithubRepoUrl } from "../lib/resourceUtils";
import { triggerZipDownload } from "../lib/zipDownload";

interface CodeFolderWorkspaceProps {
  resource: ResourceWithDayDTO;
  files: ResourceFileDTO[];
  availableResources?: Array<{ id: string; title: string }>;
  onSelectResource?: (resourceId: string) => void;
  onResourceUpdated?: (updated: ResourceWithDayDTO) => void;
}

interface LocalCodeFile {
  path: string;
  content: string;
  language?: string | null;
}

const normalizePath = (raw: string) =>
  raw.trim().replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+/g, "/").replace(/\/$/, "");

const PREFERRED_ENTRY_FILES = [
  "src/App.tsx", "src/App.jsx", "src/index.ts", "src/index.js", "src/main.ts", "src/main.js",
  "index.ts", "index.js", "server.ts", "server.js", "app.ts", "app.js",
  "index.html",
];

function pickInitialFile(files: Array<{ path: string }>): string {
  for (const candidate of PREFERRED_ENTRY_FILES) {
    if (files.some((f) => f.path === candidate)) return candidate;
  }
  const firstCodeFile = files.find((f) => f.path !== "package.json" && f.path !== "README.md");
  return firstCodeFile?.path ?? files[0]?.path ?? "";
}

export function CodeFolderWorkspace({
  resource,
  files,
  availableResources,
  onSelectResource,
  onResourceUpdated,
}: CodeFolderWorkspaceProps) {
  const { registerEditorController, notifyEditorStateChanged } = useWebRtcHost();

  const [localFiles, setLocalFiles] = useState<LocalCodeFile[]>(() =>
    files.map((f) => ({ path: f.path, content: f.content, language: f.language }))
  );
  const [localFolders, setLocalFolders] = useState<string[]>([]);
  const [activePath, setActivePath] = useState(() => pickInitialFile(files));
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() =>
    collectAllDirs(files.map((f) => f.path))
  );

  const defaultRunCmd = useMemo(
    () => resource.runCommand || suggestRunCommand(files.map((f) => ({ path: f.path, content: f.content }))) || "npm start",
    [resource.runCommand, files]
  );

  const [runCommand, setRunCommand] = useState(defaultRunCmd);
  const [previewPath, setPreviewPath] = useState("/");
  const [previewPathInput, setPreviewPathInput] = useState("/");
  const [bottomTab, setBottomTab] = useState<"console" | "preview" | "api">("console");
  const [creatingEntry, setCreatingEntry] = useState<"file" | "folder" | null>(null);
  const [newEntryPath, setNewEntryPath] = useState("");
  const [commandInput, setCommandInput] = useState("");
  const [runningCommand, setRunningCommand] = useState(false);
  const [pullingGithub, setPullingGithub] = useState(false);
  const [pullFeedback, setPullFeedback] = useState<{ tone: "success" | "error"; message: string } | null>(null);

  const fileCopy = useCopyFeedback(1500);
  const cloneCopy = useCopyFeedback(1800);
  const editorRef = useRef<CodeMirrorEditorHandle | null>(null);
  const wcSyncTimerRef = useRef<number | null>(null);
  const runningCommandRef = useRef(false);
  const workspaceRef = useRef({
    files: localFiles,
    folders: localFolders,
    activeFile: activePath || null,
  });
  workspaceRef.current = {
    files: localFiles,
    folders: localFolders,
    activeFile: activePath || null,
  };

  const runner = useProjectRunner({
    contextKey: resource.id,
    files: localFiles,
    onServerReady: (_server, isFirst, likelyApi) => {
      if (isFirst) setBottomTab(likelyApi ? "api" : "preview");
    },
  });

  useEffect(() => {
    setLocalFiles(files.map((f) => ({ path: f.path, content: f.content, language: f.language })));
    setLocalFolders([]);
    setActivePath((prev) => (files.some((f) => f.path === prev) ? prev : pickInitialFile(files)));
    setExpandedDirs(collectAllDirs(files.map((f) => f.path)));
    setRunCommand(defaultRunCmd);
    setPreviewPath("/");
    setPreviewPathInput("/");
    setBottomTab("console");
    runner.resetRunnerState();
  }, [resource.id, files, defaultRunCmd, runner.resetRunnerState]);

  useEffect(() => {
    setPullFeedback(null);
  }, [resource.id]);

  useEffect(
    () => () => {
      if (wcSyncTimerRef.current !== null) window.clearTimeout(wcSyncTimerRef.current);
    },
    []
  );

  const originalMap = useMemo(() => new Map(files.map((f) => [f.path, f])), [files]);
  const tree = useMemo(
    () => buildFileTree(localFiles.map((f) => f.path), localFolders),
    [localFiles, localFolders]
  );
  const activeFile = localFiles.find((f) => f.path === activePath) ?? localFiles[0] ?? null;

  const modifiedPaths = useMemo(() => {
    const set = new Set<string>();
    for (const f of localFiles) {
      const orig = originalMap.get(f.path);
      if (!orig || orig.content !== f.content) set.add(f.path);
    }
    return set;
  }, [localFiles, originalMap]);

  const hasEdits =
    modifiedPaths.size > 0 || localFiles.length !== files.length || localFolders.length > 0;

  const isGithubLinked = Boolean(resource.githubRepoUrl || isGithubRepoUrl(resource.url));
  const githubFolderUrl = useMemo(
    () =>
      buildGithubFolderUrl(resource.githubRepoUrl, resource.githubBranch, resource.githubPath) ??
      (isGithubRepoUrl(resource.url) ? resource.url : null),
    [resource.githubRepoUrl, resource.githubBranch, resource.githubPath, resource.url]
  );

  const previewUrl = runner.activeServer?.url ?? null;
  const previewPort = runner.activeServer?.port ?? null;
  const fullPreviewUrl = useMemo(() => {
    if (!previewUrl) return null;
    const base = previewUrl.replace(/\/+$/, "");
    const p = previewPath.startsWith("/") ? previewPath : `/${previewPath}`;
    return p === "/" ? base : `${base}${p}`;
  }, [previewUrl, previewPath]);

  const expandParents = useCallback((cleanPath: string) => {
    const parts = cleanPath.split("/");
    if (parts.length <= 1) return;
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      let acc = "";
      for (let i = 0; i < parts.length - 1; i++) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        next.add(acc);
      }
      return next;
    });
  }, []);

  const openFile = useCallback(
    (rawPath: string) => {
      const clean = normalizePath(rawPath);
      if (!clean) return;
      expandParents(clean);
      setActivePath(clean);
    },
    [expandParents]
  );

  const setFileContentDirect = useCallback((cleanPath: string, content: string) => {
    setLocalFiles((prev) => prev.map((f) => (f.path === cleanPath ? { ...f, content } : f)));
  }, []);

  const createFolderPath = useCallback((rawPath: string) => {
    const clean = normalizePath(rawPath);
    if (!clean) return;
    setLocalFolders((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      let acc = "";
      for (const seg of clean.split("/")) {
        acc = acc ? `${acc}/${seg}` : seg;
        next.add(acc);
      }
      return next;
    });
  }, []);

  const createFilePath = useCallback(
    (rawPath: string) => {
      const clean = normalizePath(rawPath);
      if (!clean) return;
      let createdNew = false;
      setLocalFiles((prev) => {
        if (prev.some((f) => f.path === clean)) return prev;
        createdNew = true;
        return [...prev, { path: clean, content: "", language: inferCodeLanguage(clean, null) }];
      });
      if (createdNew) void updateMountedProjectFile(clean, "");
      expandParents(clean);
      setActivePath(clean);
    },
    [expandParents]
  );

  const deleteFile = useCallback((path: string) => {
    setLocalFiles((prev) => {
      const next = prev.filter((f) => f.path !== path);
      setActivePath((cur) => (cur === path ? next[0]?.path ?? "" : cur));
      return next;
    });
    void deleteMountedProjectPath(path);
  }, []);

  const deleteFolder = useCallback((folderPath: string) => {
    const prefix = `${folderPath}/`;
    const keep = (p: string) => p !== folderPath && !p.startsWith(prefix);
    setLocalFiles((prev) => {
      const next = prev.filter((f) => keep(f.path));
      setActivePath((cur) => (cur && !keep(cur) ? next[0]?.path ?? "" : cur));
      return next;
    });
    setLocalFolders((prev) => prev.filter(keep));
    void deleteMountedProjectPath(folderPath);
  }, []);

  const executeCustomCommand = useCallback(
    async (rawCmd: string): Promise<{ exitCode: number; output: string }> => {
      const cmd = rawCmd.trim();
      if (!cmd) return { exitCode: 1, output: "Empty command" };
      if (!runner.wcSupport.supported) return { exitCode: 1, output: "WebContainer is not supported in this browser." };
      if (runningCommandRef.current) return { exitCode: 1, output: "Another command is already running." };

      runningCommandRef.current = true;
      setRunningCommand(true);
      setBottomTab("console");
      let captured = "";
      try {
        const { exitCode, updatedPackageJson } = await runCommandInProjectWebContainer(
          workspaceRef.current.files,
          cmd,
          (chunk) => {
            captured += chunk;
            runner.appendConsole(chunk);
          }
        );
        if (updatedPackageJson) {
          setLocalFiles((prev) =>
            prev.some((f) => f.path === "package.json")
              ? prev.map((f) => (f.path === "package.json" ? { ...f, content: updatedPackageJson } : f))
              : [...prev, { path: "package.json", content: updatedPackageJson, language: "json" }]
          );
        }
        runner.appendConsole(`[Exit code ${exitCode}]\n`);
        return { exitCode, output: captured };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Command failed";
        runner.appendConsole(`Error: ${msg}\n`);
        return { exitCode: 1, output: `${captured}\nError: ${msg}` };
      } finally {
        runningCommandRef.current = false;
        setRunningCommand(false);
      }
    },
    [runner.wcSupport.supported, runner.appendConsole]
  );

  const ai = useWorkspaceAiAgent({
    projectId: resource.id,
    projectTitle: resource.title,
    activeFile: activePath || null,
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
    setOutputTab: setBottomTab,
  });

  const handleEditorChange = useCallback(
    (nextVal: string) => {
      if (!activeFile) return;
      const path = activeFile.path;
      setFileContentDirect(path, nextVal);
      if (wcSyncTimerRef.current !== null) window.clearTimeout(wcSyncTimerRef.current);
      wcSyncTimerRef.current = window.setTimeout(() => {
        wcSyncTimerRef.current = null;
        void updateMountedProjectFile(path, nextVal);
      }, ai.aiStreamRef.current ? 400 : 250);
    },
    [activeFile, setFileContentDirect, ai.aiStreamRef]
  );

  const handleRun = useCallback(() => {
    setBottomTab("console");
    void runner.run(workspaceRef.current.files, runCommand.trim() || defaultRunCmd);
  }, [runner, runCommand, defaultRunCmd]);

  const handleReset = () => {
    setLocalFiles(files.map((f) => ({ path: f.path, content: f.content, language: f.language })));
    setLocalFolders([]);
    for (const f of files) void updateMountedProjectFile(f.path, f.content);
  };

  const handlePullGithub = useCallback(async () => {
    if (pullingGithub || !isGithubLinked) return;
    setPullingGithub(true);
    setPullFeedback(null);
    try {
      const res = await api.pullPublicCodeFromGithub(resource.id);
      onResourceUpdated?.(res.resource);
      const nextFiles = (res.resource.files ?? []).map((f) => ({
        path: f.path,
        content: f.content,
        language: f.language,
      }));
      if (nextFiles.length > 0) {
        setLocalFiles(nextFiles);
        setLocalFolders([]);
        for (const f of nextFiles) void updateMountedProjectFile(f.path, f.content);
      }
      setPullFeedback({
        tone: "success",
        message: `Pulled ${res.pull.filesPulled} ${res.pull.filesPulled === 1 ? "file" : "files"} from ${res.pull.branch} (${res.pull.commitSha.slice(0, 7)})`,
      });
    } catch (err) {
      setPullFeedback({
        tone: "error",
        message: err instanceof Error ? err.message : "Failed to pull latest code from GitHub",
      });
    } finally {
      setPullingGithub(false);
    }
  }, [pullingGithub, isGithubLinked, resource.id, onResourceUpdated]);

  const filePathsKey = useMemo(() => localFiles.map((f) => f.path).join("\n"), [localFiles]);
  const remoteStateRef = useRef({
    projectId: resource.id,
    projectTitle: resource.title,
    projects: availableResources ?? [{ id: resource.id, title: resource.title }],
    files: localFiles.map((f) => f.path),
    activeFile: activePath || null,
    phase: runner.phase,
    rightTab: bottomTab,
    ai: ai.aiState,
    agent: ai.agentState,
  });
  remoteStateRef.current = {
    projectId: resource.id,
    projectTitle: resource.title,
    projects: availableResources ?? [{ id: resource.id, title: resource.title }],
    files: localFiles.map((f) => f.path),
    activeFile: activePath || null,
    phase: runner.phase,
    rightTab: bottomTab,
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
      selectProject: onSelectResource,
      openFile,
      createFile: createFilePath,
      createFolder: createFolderPath,
      run: handleRun,
      runCommand: (cmd) => void executeCustomCommand(cmd),
      stop: () => void runner.stop(),
      clearConsole: runner.clearConsole,
      setTab: (tab) => {
        if (tab === "console" || tab === "preview" || tab === "api") {
          setBottomTab(tab);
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
    onSelectResource,
    openFile,
    createFilePath,
    createFolderPath,
    handleRun,
    executeCustomCommand,
    runner.stop,
    runner.clearConsole,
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
    resource.id,
    resource.title,
    availableResources,
    filePathsKey,
    activePath,
    runner.phase,
    bottomTab,
    ai.aiState,
    ai.agentState,
    notifyEditorStateChanged,
  ]);

  const toggleDir = (dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const renderTree = (nodes: TreeNode[], depth = 0) =>
    nodes.map((node) => {
      if (node.isDir) {
        const isOpen = expandedDirs.has(node.path);
        return (
          <div key={`dir:${node.path}`}>
            <button
              type="button"
              onClick={() => toggleDir(node.path)}
              style={{ paddingLeft: `${depth * 14 + 8}px` }}
              className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs text-zinc-300 transition hover:bg-zinc-800/80 hover:text-zinc-100"
            >
              {isOpen ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />}
              {isOpen ? <FolderOpen className="h-3.5 w-3.5 shrink-0 text-emerald-400/80" /> : <Folder className="h-3.5 w-3.5 shrink-0 text-emerald-400/80" />}
              <span className="truncate font-medium">{node.name}</span>
            </button>
            {isOpen && renderTree(node.children, depth + 1)}
          </div>
        );
      }

      const isActive = activeFile?.path === node.path;
      const isModified = modifiedPaths.has(node.path);
      return (
        <button
          key={`file:${node.path}`}
          type="button"
          onClick={() => setActivePath(node.path)}
          style={{ paddingLeft: `${depth * 14 + 24}px` }}
          className={`flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs transition ${
            isActive
              ? "bg-emerald-950/70 text-emerald-200 ring-1 ring-inset ring-emerald-800/60"
              : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200"
          }`}
        >
          <FileCode2 className={`h-3.5 w-3.5 shrink-0 ${isActive ? "text-emerald-400" : "text-zinc-500"}`} />
          <span className="min-w-0 flex-1 truncate font-mono">{node.name}</span>
          {isModified && <span title="Modified locally" className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />}
        </button>
      );
    });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/80 p-3.5">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <div className="flex min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 sm:max-w-xs">
            <Terminal className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
            <input
              type="text"
              value={runCommand}
              onChange={(e) => setRunCommand(e.target.value)}
              placeholder="e.g., npm run dev or node index.js"
              aria-label="Run command"
              className="w-full bg-transparent font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
            />
          </div>

          {runner.isRunning ? (
            <button
              type="button"
              onClick={() => void runner.stop()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-800 px-3.5 py-1.5 text-xs font-semibold text-red-50 transition hover:bg-red-700"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              Stop
            </button>
          ) : (
            <button
              type="button"
              disabled={!runner.wcSupport.supported}
              onClick={handleRun}
              title={runner.wcSupport.supported ? "Run project in browser (Ctrl/Cmd + Enter)" : runner.wcSupport.reason}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-emerald-50 transition hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              Run in Browser
            </button>
          )}

          {hasEdits && (
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-amber-300 transition hover:border-amber-700 hover:bg-amber-950/40"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isGithubLinked && (
            <button
              type="button"
              disabled={pullingGithub}
              onClick={() => void handlePullGithub()}
              title="Pull latest commit from linked GitHub repository"
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-800/70 bg-emerald-950/50 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:border-emerald-600 hover:bg-emerald-900/60 disabled:opacity-50"
            >
              {pullingGithub ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-emerald-400" />
              ) : (
                <DownloadCloud className="h-3.5 w-3.5 text-emerald-400" />
              )}
              {pullingGithub ? "Pulling..." : "Pull Latest"}
            </button>
          )}
          {githubFolderUrl && (
            <>
              <a
                href={githubFolderUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-emerald-700 hover:text-emerald-300"
              >
                <GitBranch className="h-3.5 w-3.5 text-emerald-400" />
                View on GitHub
                <ExternalLink className="h-3 w-3 opacity-70" />
              </a>
              {resource.githubRepoUrl && (
                <button
                  type="button"
                  onClick={() => resource.githubRepoUrl && void cloneCopy.copy(`git clone ${resource.githubRepoUrl}.git`)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-emerald-700 hover:text-emerald-300"
                >
                  {cloneCopy.copied ? <><Check className="h-3.5 w-3.5 text-emerald-400" />Copied Clone</> : <><Copy className="h-3.5 w-3.5" />Copy Clone</>}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            onClick={() => triggerZipDownload(resource.title, localFiles.map((f) => ({ path: f.path, content: f.content })))}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-emerald-700 hover:text-emerald-300"
          >
            <Download className="h-3.5 w-3.5" />
            Download .zip
          </button>
        </div>
      </div>

      {pullFeedback && (
        <div
          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-2 text-xs ${
            pullFeedback.tone === "success"
              ? "border-emerald-800/60 bg-emerald-950/40 text-emerald-200"
              : "border-red-900/60 bg-red-950/40 text-red-200"
          }`}
        >
          <span>{pullFeedback.message}</span>
          <button
            type="button"
            onClick={() => setPullFeedback(null)}
            className="shrink-0 text-[11px] opacity-75 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {!runner.wcSupport.supported && (
        <div className="rounded-xl border border-amber-800/50 bg-amber-950/30 px-4 py-2.5 text-xs text-amber-200">
          In-browser execution unavailable: {runner.wcSupport.reason} You can still browse, edit, and download all files.
        </div>
      )}

      <div className="grid grid-cols-1 overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 lg:grid-cols-[240px_1fr]">
        <div className="max-h-64 overflow-y-auto border-b border-zinc-800 bg-zinc-900/60 p-2 lg:max-h-[480px] lg:border-r lg:border-b-0">
          <div className="mb-1.5 flex items-center justify-between px-2 py-1">
            <span className="text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">Files ({localFiles.length})</span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => { setCreatingEntry((cur) => (cur === "file" ? null : "file")); setNewEntryPath(""); }}
                title="New file"
                aria-label="New file"
                className="rounded p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-emerald-300"
              >
                <FilePlus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => { setCreatingEntry((cur) => (cur === "folder" ? null : "folder")); setNewEntryPath(""); }}
                title="New folder"
                aria-label="New folder"
                className="rounded p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-emerald-300"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          {creatingEntry && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (newEntryPath.trim()) {
                  if (creatingEntry === "file") createFilePath(newEntryPath);
                  else createFolderPath(newEntryPath);
                }
                setCreatingEntry(null);
                setNewEntryPath("");
              }}
              className="mb-2 px-1"
            >
              <input
                type="text"
                autoFocus
                value={newEntryPath}
                onChange={(e) => setNewEntryPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setCreatingEntry(null);
                    setNewEntryPath("");
                  }
                }}
                placeholder={creatingEntry === "file" ? "e.g., src/routes.ts" : "e.g., src/utils"}
                className="w-full rounded-md border border-emerald-700/70 bg-zinc-950 px-2 py-1 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
            </form>
          )}
          <div className="space-y-0.5">{renderTree(tree)}</div>
        </div>

        <div className="flex min-w-0 flex-col">
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/70 px-3.5 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <FileCode2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span className="truncate font-mono text-xs text-zinc-200">{activeFile?.path || "No file selected"}</span>
              {activeFile && modifiedPaths.has(activeFile.path) && (
                <span className="rounded bg-amber-950/80 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">edited</span>
              )}
            </div>
            <button
              type="button"
              onClick={() => activeFile && void fileCopy.copy(activeFile.content)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-300 transition hover:border-emerald-700 hover:text-emerald-300"
            >
              {fileCopy.copied ? <><Check className="h-3 w-3 text-emerald-400" />Copied</> : <><Copy className="h-3 w-3" />Copy</>}
            </button>
          </div>
          <div className="h-[420px] min-h-[320px] w-full">
            {activeFile && (
              <CodeMirrorEditor
                ref={editorRef}
                value={activeFile.content}
                onChange={handleEditorChange}
                language={inferCodeLanguage(activeFile.path, activeFile.language) ?? "plaintext"}
                onRun={runner.wcSupport.supported ? handleRun : undefined}
                className="h-full"
              />
            )}
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/80 px-3 py-2">
          <div className="flex items-center gap-1">
            {(
              [
                { id: "console", label: "Console", icon: Terminal },
                { id: "preview", label: "Live Preview", icon: Globe, dot: Boolean(previewUrl) },
                { id: "api", label: "API Explorer", icon: Zap, dot: Boolean(previewUrl), apiBadge: runner.apiMeta.likelyApi },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setBottomTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition ${
                  bottomTab === tab.id ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <tab.icon className="h-3.5 w-3.5" />
                {tab.label}
                {"apiBadge" in tab && tab.apiBadge && (
                  <span className="rounded bg-emerald-950/80 px-1.5 py-0.2 text-[10px] text-emerald-300">API</span>
                )}
                {"dot" in tab && tab.dot && <span className="h-2 w-2 rounded-full bg-emerald-400" />}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {runner.phaseDetail && (
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  runner.phase === "error"
                    ? "bg-red-950/70 text-red-300"
                    : runner.phase === "server-ready"
                      ? "bg-emerald-950/70 text-emerald-300"
                      : "bg-zinc-800 text-zinc-300"
                }`}
              >
                {runner.phaseDetail}
              </span>
            )}
            {bottomTab === "console" && runner.consoleOutput && (
              <button
                type="button"
                onClick={runner.clearConsole}
                title="Clear console"
                className="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
            {fullPreviewUrl && (
              <a
                href={fullPreviewUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-emerald-700 hover:text-emerald-300"
              >
                <ExternalLink className="h-3 w-3" />
                Open in New Tab
              </a>
            )}
          </div>
        </div>

        {bottomTab === "console" ? (
          <div className="flex flex-col">
            <div ref={runner.consoleRef} className="h-56 overflow-y-auto p-3.5 font-mono text-xs leading-relaxed text-zinc-200">
              {runner.consoleOutput ? (
                <pre className="whitespace-pre-wrap break-words">{runner.consoleOutput}</pre>
              ) : (
                <p className="text-zinc-500">
                  Click <span className="text-emerald-400">Run in Browser</span> or execute a command below (e.g. <code className="text-zinc-400">npm install zod</code>, <code className="text-zinc-400">node index.js</code>).
                </p>
              )}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const cmd = commandInput.trim();
                if (!cmd || runningCommand || !runner.wcSupport.supported) return;
                setCommandInput("");
                void executeCustomCommand(cmd);
              }}
              className="flex items-center gap-2 border-t border-zinc-800/80 bg-[#121318] px-3 py-1.5"
            >
              <span className="font-mono text-xs text-emerald-400">$</span>
              <input
                type="text"
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                disabled={runningCommand || !runner.wcSupport.supported}
                placeholder="Run command (e.g. npm install express, node index.js)..."
                className="min-w-0 flex-1 bg-transparent font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={runningCommand || !commandInput.trim() || !runner.wcSupport.supported}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[11px] font-medium text-zinc-200 transition hover:bg-zinc-700 disabled:opacity-40"
              >
                {runningCommand ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                Run
              </button>
            </form>
          </div>
        ) : bottomTab === "api" ? (
          <ApiPreviewPanel
            servers={runner.servers}
            selectedPort={previewPort}
            onSelectPort={runner.setSelectedPort}
            detectedEndpoints={runner.apiMeta.endpoints}
          />
        ) : fullPreviewUrl ? (
          <div className="flex flex-col">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const norm = previewPathInput.trim()
                  ? previewPathInput.trim().startsWith("/")
                    ? previewPathInput.trim()
                    : `/${previewPathInput.trim()}`
                  : "/";
                setPreviewPath(norm);
                setPreviewPathInput(norm);
                runner.bumpPreviewKey();
              }}
              className="flex flex-wrap items-center gap-2 border-b border-zinc-800 bg-zinc-900/40 px-3 py-1.5"
            >
              {runner.servers.length > 1 ? (
                <select
                  aria-label="Preview server port"
                  value={previewPort ?? ""}
                  onChange={(e) => {
                    runner.setSelectedPort(Number(e.target.value));
                    runner.bumpPreviewKey();
                  }}
                  className="rounded bg-emerald-950/70 px-1.5 py-0.5 font-mono text-[11px] text-emerald-300 focus:outline-none"
                >
                  {runner.servers.map((s) => (
                    <option key={s.port} value={s.port} className="bg-zinc-900 text-zinc-100">:{s.port}</option>
                  ))}
                </select>
              ) : (
                <span className="rounded bg-emerald-950/70 px-1.5 py-0.5 font-mono text-[11px] text-emerald-300">:{previewPort ?? 3000}</span>
              )}
              <div className="flex min-w-[200px] flex-1 items-center rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-[11px]">
                <span className="hidden truncate text-zinc-500 sm:inline">{previewUrl?.replace(/\/+$/, "")}</span>
                <input
                  type="text"
                  value={previewPathInput}
                  onChange={(e) => setPreviewPathInput(e.target.value)}
                  aria-label="Preview path"
                  placeholder="/"
                  className="min-w-[80px] flex-1 bg-transparent text-zinc-200 focus:outline-none"
                />
              </div>
              <button type="submit" className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:border-emerald-700 hover:text-emerald-300">
                Go
              </button>
              <button type="button" onClick={runner.bumpPreviewKey} title="Reload preview" className="rounded-md border border-zinc-700 bg-zinc-900 p-1 text-zinc-300 hover:border-emerald-700 hover:text-emerald-300">
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
              <a href={fullPreviewUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md border border-emerald-800/70 bg-emerald-950/60 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-900/60">
                <ExternalLink className="h-3 w-3" />
                New Tab
              </a>
            </form>
            <iframe
              key={`${fullPreviewUrl}-${runner.previewKey}`}
              src={fullPreviewUrl}
              title={`${resource.title} Live Preview`}
              className="h-[460px] w-full bg-white"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
            />
          </div>
        ) : (
          <div className="flex h-56 flex-col items-center justify-center p-6 text-center text-xs text-zinc-500">
            <Globe className="mb-2 h-6 w-6 text-zinc-600" />
            <p>No live server running yet.</p>
            <p className="mt-1 text-zinc-600">
              Start a web server (e.g. <code className="text-zinc-400">npm run dev</code>, <code className="text-zinc-400">static</code>, or an Express app) to see the live preview here.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
