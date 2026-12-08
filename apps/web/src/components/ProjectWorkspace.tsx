import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Code2,
  Columns2,
  Download,
  DownloadCloud,
  ExternalLink,
  FileCode2,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe,
  Loader2,
  Maximize2,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  Square,
  Terminal,
  Trash2,
  Webhook,
  X,
} from "lucide-react";
import { inferCodeLanguage } from "@repo/shared";
import { CodeMirrorEditor, type CodeMirrorEditorHandle } from "./CodeMirrorEditor";
import { MarkdownContent } from "./MarkdownContent";
import { ApiPreviewPanel } from "./ApiPreviewPanel";
import {
  deleteMountedProjectPath,
  runCommandInProjectWebContainer,
  updateMountedProjectFile,
} from "../lib/projectWebContainer";
import { api } from "../lib/api";
import { isGithubRepoUrl } from "../lib/resourceUtils";
import { triggerZipDownload } from "../lib/zipDownload";
import { buildFileTree, type TreeNode } from "../lib/fileTree";
import { useProjectRunner } from "../hooks/useProjectRunner";
import { useWorkspaceAiAgent } from "../hooks/useWorkspaceAiAgent";
import { useWebRtcHost } from "../context/WebRtcHostContext";
import {
  getTemplateFiles,
  inferDefaultTemplate,
  TEMPLATE_LABELS,
  type TemplateId,
  type WorkspaceFile,
} from "../lib/projectTemplates";

export type { TemplateId, WorkspaceFile };

export interface WorkspaceProject {
  id: string;
  title: string;
  summary?: string | null;
  instructions?: string | null;
  starterRepoUrl?: string | null;
  tags?: string[];
  initialTemplate?: TemplateId;
  initialFiles?: WorkspaceFile[];
}

interface StoredWorkspaceState {
  template: TemplateId;
  files: WorkspaceFile[];
  folders: string[];
  openTabs: string[];
  activeFile: string | null;
}

type ExplorerEditState =
  | { kind: "idle" }
  | { kind: "create-file"; value: string }
  | { kind: "create-folder"; value: string }
  | { kind: "rename"; targetPath: string; value: string };

interface ProjectWorkspaceProps {
  project: WorkspaceProject;
  refreshingInstructions?: boolean;
  onRefreshInstructions?: () => void;
  fullHeight?: boolean;
  availableProjects?: Array<{ id: string; title: string }>;
  onSelectProject?: (projectId: string) => void;
}

const getStorageKey = (projectId: string) => `mini-project-workspace:${projectId}`;

const normalizePath = (raw: string) =>
  raw.trim().replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+/g, "/").replace(/\/$/, "");

function readStoredWorkspace(project: WorkspaceProject): StoredWorkspaceState {
  try {
    const raw = localStorage.getItem(getStorageKey(project.id));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredWorkspaceState>;
      const files = Array.isArray(parsed.files)
        ? parsed.files.filter((f): f is WorkspaceFile => typeof f?.path === "string" && typeof f?.content === "string")
        : [];
      if (files.length > 0) {
        const openTabs = Array.isArray(parsed.openTabs)
          ? parsed.openTabs.filter((p) => files.some((f) => f.path === p))
          : [files[0].path];
        const activeFile = parsed.activeFile && files.some((f) => f.path === parsed.activeFile) ? parsed.activeFile : openTabs[0] ?? files[0].path;
        return {
          template: parsed.template === "express" || parsed.template === "web" || parsed.template === "node" ? parsed.template : inferDefaultTemplate(project),
          files,
          folders: Array.isArray(parsed.folders) ? parsed.folders : [],
          openTabs: openTabs.length > 0 ? openTabs : [files[0].path],
          activeFile,
        };
      }
    }
  } catch { /* ignore corrupted storage */ }

  const template = inferDefaultTemplate(project);
  const files = project.initialFiles?.length ? project.initialFiles : getTemplateFiles(template, project.title);
  const primary = files.find((f) => f.path !== "package.json")?.path ?? files[0].path;
  return { template, files, folders: [], openTabs: [primary], activeFile: primary };
}

function getRunCommandOptions(files: WorkspaceFile[]): string[] {
  const options: string[] = [];
  const pkg = files.find((f) => f.path === "package.json");
  if (pkg) {
    try {
      const parsed = JSON.parse(pkg.content) as { scripts?: Record<string, string> };
      for (const name of Object.keys(parsed.scripts ?? {})) options.push(`npm run ${name}`);
    } catch { /* ignore invalid JSON */ }
  }
  for (const candidate of ["server.js", "index.js", "app.js", "main.js", "src/index.js"]) {
    if (files.some((f) => f.path === candidate) && !options.includes(`node ${candidate}`)) {
      options.push(`node ${candidate}`);
    }
  }
  if (files.some((f) => f.path === "index.html")) options.push("static");
  return options.length > 0 ? options : ["node index.js"];
}

export function ProjectWorkspace({
  project,
  refreshingInstructions = false,
  onRefreshInstructions,
  fullHeight = false,
  availableProjects,
  onSelectProject,
}: ProjectWorkspaceProps) {
  const { registerEditorController, notifyEditorStateChanged } = useWebRtcHost();
  const hasBrief = Boolean(
    project.id !== "sandbox-starter" &&
      project.instructions?.trim() &&
      !project.instructions.includes("Use this full-screen editor to create files")
  );
  const [workspace, setWorkspace] = useState<StoredWorkspaceState>(() => readStoredWorkspace(project));
  const [leftTab, setLeftTab] = useState<"brief" | "explorer">(() =>
    !fullHeight && hasBrief ? "brief" : "explorer"
  );
  const [layoutMode, setLayoutMode] = useState<"brief" | "split" | "editor">(() => {
    const width = typeof window !== "undefined" ? window.innerWidth : 1440;
    if (!fullHeight && hasBrief) {
      return width < 1440 ? "brief" : "split";
    }
    return width < 1024 ? "editor" : "split";
  });
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [explorerEdit, setExplorerEdit] = useState<ExplorerEditState>({ kind: "idle" });
  const [confirmReset, setConfirmReset] = useState(false);

  const runOptions = useMemo(() => getRunCommandOptions(workspace.files), [workspace.files]);
  const [selectedRunCmd, setSelectedRunCmd] = useState<string>(() => runOptions[0] ?? "node index.js");
  const [commandInput, setCommandInput] = useState("");
  const [runningCommand, setRunningCommand] = useState(false);
  const [outputTab, setOutputTab] = useState<"console" | "preview" | "api">("console");
  const [previewPath, setPreviewPath] = useState("/");
  const [previewPathInput, setPreviewPathInput] = useState("/");
  const [pullingStarter, setPullingStarter] = useState(false);
  const [pullStarterFeedback, setPullStarterFeedback] = useState<{ tone: "success" | "error"; message: string } | null>(null);
  const hasGithubStarter = isGithubRepoUrl(project.starterRepoUrl);

  const editorRef = useRef<CodeMirrorEditorHandle | null>(null);
  const wcSyncTimerRef = useRef<number | null>(null);
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const runningCommandRef = useRef(runningCommand);
  runningCommandRef.current = runningCommand;

  const runner = useProjectRunner({
    contextKey: project.id,
    files: workspace.files,
    onServerReady: (_server, _isFirst, likelyApi) => setOutputTab(likelyApi ? "api" : "preview"),
  });

  // Reload workspace when project changes
  useEffect(() => {
    setWorkspace(readStoredWorkspace(project));
    setExplorerEdit({ kind: "idle" });
    setConfirmReset(false);
    setPreviewPath("/");
    setPreviewPathInput("/");
    runner.resetRunnerState();
    if (!hasBrief) {
      setLeftTab("explorer");
      setLayoutMode((prev) =>
        prev === "brief"
          ? typeof window !== "undefined" && window.innerWidth < 1024
            ? "editor"
            : "split"
          : prev
      );
    }
  }, [project.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clear pending VFS sync timer on unmount
  useEffect(() => () => {
    if (wcSyncTimerRef.current !== null) window.clearTimeout(wcSyncTimerRef.current);
  }, []);

  useEffect(() => {
    if (!runOptions.includes(selectedRunCmd)) setSelectedRunCmd(runOptions[0] ?? "node index.js");
  }, [runOptions, selectedRunCmd]);

  const tree = useMemo(
    () => buildFileTree(workspace.files.map((f) => f.path), workspace.folders),
    [workspace.files, workspace.folders]
  );
  const activeFileObj = useMemo(
    () => (workspace.activeFile ? workspace.files.find((f) => f.path === workspace.activeFile) ?? null : null),
    [workspace.activeFile, workspace.files]
  );

  const openFile = useCallback((path: string) => {
    setWorkspace((prev) => ({
      ...prev,
      openTabs: prev.openTabs.includes(path) ? prev.openTabs : [...prev.openTabs, path],
      activeFile: path,
    }));
  }, []);

  const closeTab = useCallback((path: string) => {
    setWorkspace((prev) => {
      const nextTabs = prev.openTabs.filter((t) => t !== path);
      const nextActive = prev.activeFile === path ? nextTabs[Math.min(prev.openTabs.indexOf(path), nextTabs.length - 1)] ?? null : prev.activeFile;
      return { ...prev, openTabs: nextTabs, activeFile: nextActive };
    });
  }, []);

  const setFileContentDirect = useCallback((cleanPath: string, content: string) => {
    setWorkspace((prev) => ({
      ...prev,
      files: prev.files.map((f) => (f.path === cleanPath ? { ...f, content } : f)),
    }));
  }, []);

  const createFolderPath = useCallback((rawPath: string) => {
    const clean = normalizePath(rawPath);
    if (!clean) return;
    setWorkspace((prev) => ({ ...prev, folders: prev.folders.includes(clean) ? prev.folders : [...prev.folders, clean] }));
    setExpandedFolders((prev) => ({ ...prev, [clean]: true }));
  }, []);

  const createFilePath = useCallback((rawPath: string) => {
    const clean = normalizePath(rawPath);
    if (!clean) return;
    let createdNew = false;
    setWorkspace((prev) => {
      const exists = prev.files.some((f) => f.path === clean);
      const openTabs = prev.openTabs.includes(clean) ? prev.openTabs : [...prev.openTabs, clean];
      if (exists) return { ...prev, openTabs, activeFile: clean };
      createdNew = true;
      return { ...prev, files: [...prev.files, { path: clean, content: "" }], openTabs, activeFile: clean };
    });
    if (createdNew) void updateMountedProjectFile(clean, "");
    const parts = clean.split("/");
    if (parts.length > 1) {
      const toExpand: Record<string, boolean> = {};
      let acc = "";
      for (let i = 0; i < parts.length - 1; i++) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        toExpand[acc] = true;
      }
      setExpandedFolders((prev) => ({ ...prev, ...toExpand }));
    }
  }, []);

  const handleDeleteFile = useCallback((path: string) => {
    setWorkspace((prev) => {
      const nextFiles = prev.files.filter((f) => f.path !== path);
      const nextTabs = prev.openTabs.filter((t) => t !== path);
      return {
        ...prev,
        files: nextFiles,
        openTabs: nextTabs,
        activeFile: prev.activeFile === path ? nextTabs[0] ?? nextFiles[0]?.path ?? null : prev.activeFile,
      };
    });
    void deleteMountedProjectPath(path);
  }, []);

  const handleDeleteFolder = useCallback((folderPath: string) => {
    const prefix = `${folderPath}/`;
    const keep = (p: string) => p !== folderPath && !p.startsWith(prefix);
    setWorkspace((prev) => {
      const nextFiles = prev.files.filter((f) => keep(f.path));
      const nextTabs = prev.openTabs.filter(keep);
      return {
        ...prev,
        files: nextFiles,
        folders: prev.folders.filter(keep),
        openTabs: nextTabs,
        activeFile: prev.activeFile && !keep(prev.activeFile) ? nextTabs[0] ?? nextFiles[0]?.path ?? null : prev.activeFile,
      };
    });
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
      setOutputTab("console");
      let captured = "";
      try {
        const { exitCode, updatedPackageJson } = await runCommandInProjectWebContainer(workspaceRef.current.files, cmd, (chunk) => {
          captured += chunk;
          runner.appendConsole(chunk);
        });
        if (updatedPackageJson) {
          setWorkspace((prev) => ({
            ...prev,
            files: prev.files.some((f) => f.path === "package.json")
              ? prev.files.map((f) => (f.path === "package.json" ? { ...f, content: updatedPackageJson } : f))
              : [...prev.files, { path: "package.json", content: updatedPackageJson }],
          }));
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
    projectId: project.id,
    projectTitle: project.title,
    activeFile: workspace.activeFile,
    workspaceRef,
    editorRef,
    wcSyncTimerRef,
    normalizePath,
    openFile,
    createFilePath,
    createFolderPath,
    setFileContentDirect,
    deleteFile: handleDeleteFile,
    deleteFolder: handleDeleteFolder,
    executeCustomCommand,
    setOutputTab,
  });

  // Debounced localStorage persistence
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try { localStorage.setItem(getStorageKey(project.id), JSON.stringify(workspace)); } catch { /* ignore */ }
    }, ai.aiState.status === "streaming" ? 400 : 300);
    return () => window.clearTimeout(timer);
  }, [project.id, workspace, ai.aiState.status]);

  const handleEditorChange = useCallback(
    (nextContent: string) => {
      const currentPath = workspace.activeFile;
      if (!currentPath) return;
      setFileContentDirect(currentPath, nextContent);
      if (wcSyncTimerRef.current !== null) window.clearTimeout(wcSyncTimerRef.current);
      wcSyncTimerRef.current = window.setTimeout(() => {
        wcSyncTimerRef.current = null;
        void updateMountedProjectFile(currentPath, nextContent);
      }, ai.aiStreamRef.current ? 400 : 250);
    },
    [workspace.activeFile, setFileContentDirect, ai.aiStreamRef]
  );

  const handleCreateItem = (e: FormEvent) => {
    e.preventDefault();
    if (explorerEdit.kind === "create-folder") createFolderPath(explorerEdit.value);
    else if (explorerEdit.kind === "create-file") createFilePath(explorerEdit.value);
    setExplorerEdit({ kind: "idle" });
  };

  const handleCommitRename = (oldPath: string) => {
    if (explorerEdit.kind !== "rename") return;
    const nextPath = normalizePath(explorerEdit.value);
    setExplorerEdit({ kind: "idle" });
    if (!nextPath || nextPath === oldPath || workspace.files.some((f) => f.path === nextPath)) return;
    const targetFile = workspace.files.find((f) => f.path === oldPath);
    if (!targetFile) return;
    setWorkspace((prev) => ({
      ...prev,
      files: prev.files.map((f) => (f.path === oldPath ? { ...f, path: nextPath } : f)),
      openTabs: prev.openTabs.map((t) => (t === oldPath ? nextPath : t)),
      activeFile: prev.activeFile === oldPath ? nextPath : prev.activeFile,
    }));
    void deleteMountedProjectPath(oldPath);
    void updateMountedProjectFile(nextPath, targetFile.content);
  };

  const handleApplyTemplate = (template: TemplateId) => {
    void runner.stop();
    const files = getTemplateFiles(template, project.title);
    const primary = files.find((f) => f.path !== "package.json")?.path ?? files[0].path;
    setWorkspace({ template, files, folders: [], openTabs: [primary], activeFile: primary });
    runner.resetRunnerState();
    setConfirmReset(false);
  };

  const handlePullStarter = useCallback(async () => {
    if (pullingStarter || !hasGithubStarter) return;
    setPullingStarter(true);
    setPullStarterFeedback(null);
    try {
      const res = await api.pullPublicMiniProjectStarter(project.id);
      if (res.files.length > 0) {
        void runner.stop();
        const primary = res.files.find((f) => f.path !== "package.json")?.path ?? res.files[0].path;
        setWorkspace((prev) => ({
          ...prev,
          files: res.files,
          folders: [],
          openTabs: [primary],
          activeFile: primary,
        }));
        runner.resetRunnerState();
        if (res.suggestedRunCommand) setSelectedRunCmd(res.suggestedRunCommand);
        setPullStarterFeedback({
          tone: "success",
          message: `Pulled ${res.files.length} starter ${res.files.length === 1 ? "file" : "files"} from ${res.branch} (${res.commitSha.slice(0, 7)})`,
        });
      }
    } catch (err) {
      setPullStarterFeedback({
        tone: "error",
        message: err instanceof Error ? err.message : "Failed to pull starter repo from GitHub",
      });
    } finally {
      setPullingStarter(false);
    }
  }, [pullingStarter, hasGithubStarter, project.id, runner]);

  const handleRun = useCallback(async () => {
    setOutputTab("console");
    try {
      await runner.run(workspaceRef.current.files, selectedRunCmd);
    } catch (err) {
      runner.appendConsole(`\nError: ${err instanceof Error ? err.message : "Execution failed"}\n`);
    }
  }, [runner, selectedRunCmd]);

  const filePathsKey = useMemo(() => workspace.files.map((f) => f.path).join("\n"), [workspace.files]);
  const editorRemoteStateRef = useRef({
    projectId: project.id,
    projectTitle: project.title,
    availableProjects: availableProjects ?? [{ id: project.id, title: project.title }],
    files: workspace.files.map((f) => f.path),
    activeFile: workspace.activeFile,
    phase: runner.phase,
    outputTab,
    ai: ai.aiState,
    agent: ai.agentState,
  });
  editorRemoteStateRef.current = {
    projectId: project.id,
    projectTitle: project.title,
    availableProjects: availableProjects ?? [{ id: project.id, title: project.title }],
    files: workspace.files.map((f) => f.path),
    activeFile: workspace.activeFile,
    phase: runner.phase,
    outputTab,
    ai: ai.aiState,
    agent: ai.agentState,
  };

  useEffect(() => {
    registerEditorController({
      getState: () => ({
        active: true,
        projectId: editorRemoteStateRef.current.projectId,
        projectTitle: editorRemoteStateRef.current.projectTitle,
        projects: editorRemoteStateRef.current.availableProjects,
        files: editorRemoteStateRef.current.files,
        activeFile: editorRemoteStateRef.current.activeFile,
        phase: editorRemoteStateRef.current.phase,
        rightTab: editorRemoteStateRef.current.outputTab,
        ai: editorRemoteStateRef.current.ai,
        agent: editorRemoteStateRef.current.agent,
      }),
      selectProject: onSelectProject,
      openFile,
      createFile: createFilePath,
      createFolder: createFolderPath,
      run: () => void handleRun(),
      runCommand: (cmd) => void executeCustomCommand(cmd),
      stop: () => void runner.stop(),
      clearConsole: runner.clearConsole,
      setTab: (tab) => {
        if (tab === "instructions") {
          setLeftTab("brief");
          setLayoutMode((prev) => (prev === "editor" ? "split" : prev));
        } else {
          setLayoutMode((prev) =>
            prev === "brief"
              ? typeof window !== "undefined" && window.innerWidth >= 1024
                ? "split"
                : "editor"
              : prev
          );
          setOutputTab(tab);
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
  }, [registerEditorController, onSelectProject, openFile, createFilePath, createFolderPath, handleRun, executeCustomCommand, runner.stop, runner.clearConsole, ai.handleAiPrompt, ai.handlePauseAnyAi, ai.handleResumeAnyAi, ai.handleStopAnyAi, ai.handleFinishAnyAi, ai.handleAgentChat, ai.handleAgentClear, ai.handleAgentStop]);

  useEffect(() => { notifyEditorStateChanged(); }, [project.id, project.title, availableProjects, filePathsKey, workspace.activeFile, runner.phase, outputTab, ai.aiState, ai.agentState, notifyEditorStateChanged]);

  const renderTreeNodes = (nodes: TreeNode[], depth = 0) =>
    nodes.map((node) => {
      if (node.isDir) {
        const isOpen = expandedFolders[node.path] !== false;
        return (
          <div key={node.path}>
            <div className="group flex items-center justify-between rounded-md py-1 pr-1.5 text-xs text-zinc-300 transition hover:bg-zinc-800/70" style={{ paddingLeft: `${depth * 12 + 8}px` }}>
              <button type="button" onClick={() => setExpandedFolders((p) => ({ ...p, [node.path]: !isOpen }))} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
                {isOpen ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />}
                {isOpen ? <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400/90" /> : <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/90" />}
                <span className="truncate font-mono">{node.name}</span>
              </button>
              <button type="button" onClick={() => handleDeleteFolder(node.path)} title={`Delete folder ${node.path}`} className="rounded p-0.5 text-zinc-500 opacity-0 transition group-hover:opacity-100 hover:bg-zinc-700 hover:text-red-300">
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
            {isOpen && node.children.length > 0 && <div>{renderTreeNodes(node.children, depth + 1)}</div>}
          </div>
        );
      }

      const isActive = workspace.activeFile === node.path;
      const isRenaming = explorerEdit.kind === "rename" && explorerEdit.targetPath === node.path;
      return (
        <div
          key={node.path}
          className={`group flex items-center justify-between rounded-md py-1 pr-1.5 text-xs transition ${isActive ? "bg-emerald-950/60 text-emerald-200" : "text-zinc-300 hover:bg-zinc-800/70"}`}
          style={{ paddingLeft: `${depth * 12 + 12}px` }}
        >
          {isRenaming ? (
            <form onSubmit={(e) => { e.preventDefault(); handleCommitRename(node.path); }} className="flex min-w-0 flex-1 items-center gap-1">
              <input
                type="text"
                autoFocus
                value={explorerEdit.value}
                onChange={(e) => setExplorerEdit({ kind: "rename", targetPath: node.path, value: e.target.value })}
                onBlur={() => handleCommitRename(node.path)}
                onKeyDown={(e) => { if (e.key === "Escape") setExplorerEdit({ kind: "idle" }); }}
                className="w-full rounded border border-emerald-600 bg-zinc-950 px-1.5 py-0.5 font-mono text-xs text-zinc-100 focus:outline-none"
              />
            </form>
          ) : (
            <>
              <button type="button" onClick={() => openFile(node.path)} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
                <FileCode2 className={`h-3.5 w-3.5 shrink-0 ${isActive ? "text-emerald-400" : "text-zinc-500"}`} />
                <span className="truncate font-mono">{node.name}</span>
              </button>
              <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                <button type="button" onClick={() => setExplorerEdit({ kind: "rename", targetPath: node.path, value: node.path })} title="Rename file" className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-200">
                  <Pencil className="h-3 w-3" />
                </button>
                <button type="button" onClick={() => handleDeleteFile(node.path)} title="Delete file" className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-red-300">
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </>
          )}
        </div>
      );
    });

  const isCreating = explorerEdit.kind === "create-file" || explorerEdit.kind === "create-folder";
  const effectiveMode = hasBrief ? layoutMode : layoutMode === "brief" ? "split" : layoutMode;
  const showLeftPane = effectiveMode === "split";
  const isBriefTab = leftTab === "brief" && hasBrief;

  return (
    <div className={`flex flex-col ${fullHeight ? "min-h-0 flex-1" : "overflow-hidden rounded-xl border border-zinc-800"}`}>
      {hasBrief && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-[#14151a] px-3 py-1.5">
          <div role="tablist" aria-label="Workspace layout" className="inline-flex items-center rounded-lg border border-zinc-800 bg-zinc-950 p-0.5">
            <button
              type="button"
              role="tab"
              aria-selected={effectiveMode === "brief"}
              onClick={() => {
                setLeftTab("brief");
                setLayoutMode("brief");
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                effectiveMode === "brief"
                  ? "bg-emerald-950/90 text-emerald-200 shadow-xs"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <BookOpen className="h-3.5 w-3.5 text-emerald-400" />
              <span>Brief</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveMode === "split"}
              onClick={() => setLayoutMode("split")}
              className={`hidden items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition lg:inline-flex ${
                effectiveMode === "split"
                  ? "bg-zinc-800 text-zinc-100 shadow-xs"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Columns2 className="h-3.5 w-3.5 text-sky-400" />
              <span>Split</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveMode === "editor"}
              onClick={() => setLayoutMode("editor")}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                effectiveMode === "editor"
                  ? "bg-zinc-800 text-zinc-100 shadow-xs"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Code2 className="h-3.5 w-3.5 text-amber-400" />
              <span>Code</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {effectiveMode === "brief" && onRefreshInstructions && (
              <button
                type="button"
                onClick={onRefreshInstructions}
                disabled={refreshingInstructions}
                title="Refresh instructions"
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs font-medium text-zinc-300 transition hover:border-emerald-700/70 hover:text-emerald-200 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshingInstructions ? "animate-spin" : ""}`} />
                <span className="hidden sm:inline">Refresh</span>
              </button>
            )}
          </div>
        </div>
      )}

      {effectiveMode === "brief" ? (
        <div className={`bg-zinc-950/90 ${fullHeight ? "min-h-0 flex-1 overflow-y-auto" : "min-h-[420px]"}`}>
          <div className="mx-auto w-full max-w-4xl min-w-0 break-words px-4 py-5 sm:px-8 sm:py-7">
            {project.instructions ? (
              <MarkdownContent content={project.instructions} />
            ) : (
              <p className="py-4 text-xs text-zinc-500 italic">No detailed instructions provided for this project yet.</p>
            )}
          </div>
        </div>
      ) : (
        <div className={`grid grid-cols-1 lg:grid-cols-12 ${fullHeight ? "min-h-0 flex-1" : ""}`}>
          {showLeftPane && (
            <div className={`flex min-w-0 flex-col overflow-hidden border-b border-zinc-800 bg-zinc-950/90 max-h-[50vh] lg:max-h-none lg:border-r lg:border-b-0 ${fullHeight ? "lg:h-full" : "lg:h-[calc(100vh-14rem)] lg:min-h-[600px]"} ${isBriefTab ? "lg:col-span-5" : "lg:col-span-4 xl:col-span-3"}`}>
              <div className="flex h-9 items-center justify-between gap-1 border-b border-zinc-800 bg-[#18191f] px-2">
                <div className="flex min-w-0 items-center gap-0.5 overflow-hidden">
                  <button type="button" onClick={() => setLeftTab("explorer")} className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${leftTab === "explorer" ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}>
                    <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                    <span>Explorer</span>
                    <span className="text-[10px] text-zinc-500">{workspace.files.length}</span>
                  </button>
                  {hasBrief && (
                    <button type="button" onClick={() => setLeftTab("brief")} className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${leftTab === "brief" ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}>
                      <BookOpen className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      <span>Brief</span>
                    </button>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  {leftTab === "explorer" && (
                    <>
                      <button type="button" onClick={() => setExplorerEdit({ kind: "create-file", value: "" })} title="New file" aria-label="New file" className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-emerald-300">
                        <FilePlus className="h-3.5 w-3.5" />
                      </button>
                      <button type="button" onClick={() => setExplorerEdit({ kind: "create-folder", value: "" })} title="New folder" aria-label="New folder" className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-amber-300">
                        <FolderPlus className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                  {isBriefTab && (
                    <>
                      {onRefreshInstructions && (
                        <button type="button" onClick={onRefreshInstructions} disabled={refreshingInstructions} title="Refresh instructions" className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-emerald-300 disabled:opacity-50">
                          <RefreshCw className={`h-3.5 w-3.5 ${refreshingInstructions ? "animate-spin" : ""}`} />
                        </button>
                      )}
                      <button type="button" onClick={() => setLayoutMode("brief")} title="Expand brief to full width" aria-label="Expand brief to full width" className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-emerald-300">
                        <Maximize2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                  <button type="button" onClick={() => setLayoutMode("editor")} title="Collapse pane" aria-label="Collapse pane" className="inline-flex rounded-md p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200">
                    <PanelLeftClose className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-3 sm:p-4">
                {leftTab === "explorer" ? (
                  <div className="space-y-2">
                    {isCreating && (
                      <form onSubmit={handleCreateItem} className="flex items-center gap-1.5 rounded-lg border border-emerald-700/60 bg-zinc-900 p-1.5">
                        <input
                          type="text"
                          autoFocus
                          value={explorerEdit.value}
                          onChange={(e) => setExplorerEdit({ ...explorerEdit, value: e.target.value })}
                          placeholder={explorerEdit.kind === "create-file" ? "e.g. src/utils.js" : "e.g. src/routes"}
                          onKeyDown={(e) => { if (e.key === "Escape") setExplorerEdit({ kind: "idle" }); }}
                          className="min-w-0 flex-1 bg-transparent px-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
                        />
                        <button type="submit" className="rounded bg-emerald-800 px-2 py-0.5 text-[11px] font-medium text-emerald-50 hover:bg-emerald-700">Add</button>
                        <button type="button" onClick={() => setExplorerEdit({ kind: "idle" })} className="rounded p-0.5 text-zinc-400 hover:text-zinc-200"><X className="h-3.5 w-3.5" /></button>
                      </form>
                    )}

                    {tree.length === 0 ? (
                      <p className="px-2 py-4 text-center text-xs text-zinc-500">No files yet. Click <span className="text-zinc-300">New File</span> above to start.</p>
                    ) : (
                      <div className="space-y-0.5">{renderTreeNodes(tree)}</div>
                    )}

                    <div className="mt-4 border-t border-zinc-800/80 pt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                        <label className="flex items-center gap-1.5 text-[11px] text-zinc-500">
                          <span>Starter:</span>
                          <select value={workspace.template} onChange={(e) => handleApplyTemplate(e.target.value as TemplateId)} className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 focus:border-emerald-600 focus:outline-none">
                            {(Object.keys(TEMPLATE_LABELS) as TemplateId[]).map((tpl) => <option key={tpl} value={tpl}>{TEMPLATE_LABELS[tpl]}</option>)}
                          </select>
                        </label>
                        {confirmReset ? (
                          <div className="flex items-center gap-1">
                            <button type="button" onClick={() => handleApplyTemplate(workspace.template)} className="rounded bg-red-900/80 px-2 py-0.5 text-[11px] font-medium text-red-100 hover:bg-red-800">Confirm</button>
                            <button type="button" onClick={() => setConfirmReset(false)} className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-700">Cancel</button>
                          </div>
                        ) : (
                          <button type="button" onClick={() => setConfirmReset(true)} title="Reset workspace to starter template" className="inline-flex items-center gap-1 text-[11px] text-zinc-500 transition hover:text-zinc-200">
                            <RotateCcw className="h-3 w-3" />Reset
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ) : project.instructions ? (
                  <div className="min-w-0 break-words px-1"><MarkdownContent content={project.instructions} /></div>
                ) : (
                  <p className="px-2 py-4 text-xs text-zinc-500 italic">No detailed instructions provided for this project yet.</p>
                )}
              </div>
            </div>
          )}

          <div className={`flex min-w-0 flex-col overflow-hidden bg-[#111216] ${fullHeight ? "min-h-[calc(100dvh-8.75rem)] lg:h-full lg:min-h-0" : "lg:h-[calc(100vh-14rem)] lg:min-h-[600px]"} ${!showLeftPane ? "lg:col-span-12" : isBriefTab ? "lg:col-span-7" : "lg:col-span-8 xl:col-span-9"}`}>
            <div className="flex h-9 items-center justify-between gap-2 border-b border-zinc-800/90 bg-[#18191f] pr-2">
              <div className="flex h-full min-w-0 flex-1 items-center overflow-x-auto">
                {!showLeftPane && (
                  <button type="button" onClick={() => setLayoutMode("split")} title={hasBrief ? "Show Explorer & Brief" : "Show Explorer"} className="flex h-full shrink-0 items-center border-r border-zinc-800/90 px-2.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-emerald-300">
                    <PanelLeftOpen className="h-3.5 w-3.5" />
                  </button>
                )}
            {workspace.openTabs.map((tabPath) => {
              const isActive = workspace.activeFile === tabPath;
              return (
                <div
                  key={tabPath}
                  title={tabPath}
                  className={`group flex h-full shrink-0 items-center gap-1.5 border-r border-zinc-800/90 pr-1.5 pl-3 font-mono text-xs transition ${
                    isActive ? "border-t-2 border-t-emerald-500 bg-[#111216] text-zinc-100" : "border-t-2 border-t-transparent bg-[#18191f] text-zinc-400 hover:bg-zinc-900/70 hover:text-zinc-200"
                  }`}
                >
                  <button type="button" onClick={() => openFile(tabPath)} className="flex items-center gap-1.5">
                    <FileCode2 className={`h-3.5 w-3.5 shrink-0 ${isActive ? "text-emerald-400" : "text-zinc-500"}`} />
                    <span>{tabPath.split("/").pop() ?? tabPath}</span>
                  </button>
                  <button type="button" onClick={() => closeTab(tabPath)} aria-label={`Close ${tabPath}`} className="rounded p-0.5 text-zinc-500 opacity-60 transition hover:bg-zinc-800 hover:text-zinc-200 hover:opacity-100">
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
          <button type="button" onClick={() => triggerZipDownload(project.title, workspace.files)} title="Download workspace as ZIP" className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-zinc-400 transition hover:bg-zinc-800 hover:text-emerald-300">
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">ZIP</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-[#14151a] px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <select aria-label="Run command" value={selectedRunCmd} onChange={(e) => setSelectedRunCmd(e.target.value)} className="rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-xs text-zinc-200 focus:border-emerald-600 focus:outline-none">
              {runOptions.map((opt) => <option key={opt} value={opt}>{opt === "static" ? "Static preview (index.html)" : opt}</option>)}
            </select>
            {runner.phase !== "idle" && (
              <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${runner.phase === "server-ready" ? "bg-emerald-950/80 text-emerald-300" : runner.phase === "error" ? "bg-red-950/80 text-red-300" : runner.isRunning ? "bg-amber-950/80 text-amber-300" : "bg-zinc-800 text-zinc-400"}`}>
                {runner.isBusy && <Loader2 className="h-3 w-3 animate-spin" />}
                {runner.phaseDetail || runner.phase}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {hasGithubStarter && (
              <button
                type="button"
                disabled={pullingStarter}
                onClick={() => void handlePullStarter()}
                title="Pull latest starter files from GitHub"
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-800/70 bg-emerald-950/50 px-2.5 py-1 text-xs font-medium text-emerald-200 transition hover:border-emerald-600 hover:bg-emerald-900/60 disabled:opacity-50"
              >
                {pullingStarter ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                ) : (
                  <DownloadCloud className="h-3.5 w-3.5 text-emerald-400" />
                )}
                <span className="hidden sm:inline">{pullingStarter ? "Pulling..." : "Pull Starter"}</span>
              </button>
            )}
            {runner.isRunning ? (
              <button type="button" onClick={() => void runner.stop()} className="inline-flex items-center gap-1.5 rounded-lg border border-red-800/70 bg-red-950/80 px-3 py-1 text-xs font-semibold text-red-200 transition hover:bg-red-900/80">
                <Square className="h-3 w-3 fill-current" />Stop
              </button>
            ) : (
              <button type="button" onClick={() => void handleRun()} disabled={!runner.wcSupport.supported} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1 text-xs font-semibold text-emerald-50 transition hover:bg-emerald-600 disabled:opacity-50">
                <Play className="h-3.5 w-3.5" />Run
              </button>
            )}
          </div>
        </div>

        {pullStarterFeedback && (
          <div
            className={`flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs ${
              pullStarterFeedback.tone === "success"
                ? "border-emerald-800/60 bg-emerald-950/40 text-emerald-200"
                : "border-red-900/60 bg-red-950/40 text-red-200"
            }`}
          >
            <span>{pullStarterFeedback.message}</span>
            <button
              type="button"
              onClick={() => setPullStarterFeedback(null)}
              className="shrink-0 text-[11px] opacity-75 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {!runner.wcSupport.supported && (
          <div className="flex items-start gap-2 border-b border-amber-800/60 bg-amber-950/50 px-3 py-2 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <span>{runner.wcSupport.reason}</span>
          </div>
        )}

        <div className="min-h-[260px] flex-1 overflow-auto">
          {activeFileObj ? (
            <CodeMirrorEditor
              ref={editorRef}
              value={activeFileObj.content}
              onChange={handleEditorChange}
              language={inferCodeLanguage(activeFileObj.path) ?? "plaintext"}
              onRun={() => void handleRun()}
              className="h-full min-h-[260px]"
            />
          ) : (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 text-xs text-zinc-500">
              <FileCode2 className="h-8 w-8 text-zinc-700" />
              <p>Select a file from the Explorer or create a new one.</p>
            </div>
          )}
        </div>

        <div className={`flex flex-col border-t border-zinc-800 bg-[#0d0e12] ${outputTab === "console" ? "h-[240px]" : "h-[380px]"}`}>
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800/90 bg-[#14151a] px-3 py-1.5">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: "console" as const, label: "Console", Icon: Terminal, cls: "text-emerald-400" },
                  { id: "preview" as const, label: "Live Preview", Icon: Globe, cls: "text-sky-400", dot: runner.servers.length > 0 },
                  { id: "api" as const, label: "API Explorer", Icon: Webhook, cls: "text-purple-400", dot: runner.servers.length > 0, apiBadge: runner.apiMeta.likelyApi },
                ]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setOutputTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium transition ${outputTab === tab.id ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}
                >
                  <tab.Icon className={`h-3.5 w-3.5 ${tab.cls}`} />
                  {tab.label}
                  {"apiBadge" in tab && tab.apiBadge && (
                    <span className="rounded bg-emerald-950/80 px-1.5 py-0.2 text-[10px] text-emerald-300">API</span>
                  )}
                  {"dot" in tab && tab.dot && <span className="h-2 w-2 rounded-full bg-emerald-400" />}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              {outputTab === "console" && runner.consoleOutput && (
                <button type="button" onClick={runner.clearConsole} className="text-[11px] text-zinc-500 transition hover:text-zinc-200">Clear</button>
              )}
              {runner.activeServer && (
                <a
                  href={(() => {
                    const base = runner.activeServer.url.replace(/\/+$/, "");
                    const p = previewPath.startsWith("/") ? previewPath : `/${previewPath}`;
                    return p === "/" ? base : `${base}${p}`;
                  })()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-zinc-400 transition hover:text-emerald-300"
                >
                  <ExternalLink className="h-3 w-3" />New Tab
                </a>
              )}
            </div>
          </div>

          {outputTab === "console" && (
            <div className="flex min-h-0 flex-1 flex-col">
              <div ref={runner.consoleRef} className="flex-1 overflow-y-auto px-3 py-2 font-mono text-xs leading-relaxed text-zinc-300 whitespace-pre-wrap">
                {runner.consoleOutput || (
                  <span className="text-zinc-600">
                    Click Run above or execute a command below (e.g. <code className="text-zinc-400">npm install zod</code>, <code className="text-zinc-400">node index.js</code>).
                  </span>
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
                  placeholder="Run command (e.g. node index.js)..."
                  className="min-w-0 flex-1 bg-transparent font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none disabled:opacity-50"
                />
                <button type="submit" disabled={runningCommand || !commandInput.trim() || !runner.wcSupport.supported} className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[11px] font-medium text-zinc-200 transition hover:bg-zinc-700 disabled:opacity-40">
                  {runningCommand ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                  Run
                </button>
              </form>
            </div>
          )}

          {outputTab === "preview" && (
            runner.activeServer ? (() => {
              const base = runner.activeServer.url.replace(/\/+$/, "");
              const normPath = previewPath.startsWith("/") ? previewPath : `/${previewPath}`;
              const fullPreviewUrl = normPath === "/" ? base : `${base}${normPath}`;
              return (
                <div className="flex min-h-0 flex-1 flex-col">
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
                        value={runner.activeServer.port}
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
                      <span className="rounded bg-emerald-950/70 px-1.5 py-0.5 font-mono text-[11px] text-emerald-300">:{runner.activeServer.port}</span>
                    )}
                    <div className="flex min-w-[160px] flex-1 items-center rounded-md border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono text-[11px]">
                      <span className="hidden truncate text-zinc-500 sm:inline">{base}</span>
                      <input
                        type="text"
                        value={previewPathInput}
                        onChange={(e) => setPreviewPathInput(e.target.value)}
                        aria-label="Preview path"
                        placeholder="/"
                        className="min-w-[80px] flex-1 bg-transparent text-zinc-200 focus:outline-none"
                      />
                    </div>
                    <button type="submit" className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-zinc-200 hover:border-emerald-700 hover:text-emerald-300">
                      Go
                    </button>
                    <button type="button" onClick={runner.bumpPreviewKey} title="Reload preview" className="rounded-md border border-zinc-700 bg-zinc-900 p-1 text-zinc-300 hover:border-emerald-700 hover:text-emerald-300">
                      <RefreshCw className="h-3 w-3" />
                    </button>
                  </form>
                  <iframe
                    key={`${fullPreviewUrl}-${runner.previewKey}`}
                    title="Project Preview"
                    src={fullPreviewUrl}
                    className="h-full w-full flex-1 bg-white"
                    sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
                  />
                </div>
              );
            })() : (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center p-6 text-center text-xs text-zinc-500">
                <Globe className="mb-2 h-6 w-6 text-zinc-600" />
                <p>No live server running yet.</p>
                <p className="mt-1 text-zinc-600">
                  Click <span className="text-emerald-400">Run</span> above to start a web server (e.g. <code className="text-zinc-400">npm start</code>, <code className="text-zinc-400">static</code>, or an Express app) to preview it here.
                </p>
              </div>
            )
          )}

          {outputTab === "api" && (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <ApiPreviewPanel
                servers={runner.servers}
                selectedPort={runner.selectedPort}
                onSelectPort={runner.setSelectedPort}
                detectedEndpoints={runner.apiMeta.endpoints}
              />
            </div>
          )}
        </div>
          </div>
        </div>
      )}
    </div>
  );
}
