import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FileCode2,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe,
  Loader2,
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
import { inferCodeLanguage, type RemoteEditorAiState } from "@repo/shared";
import {
  CodeMirrorEditor,
  type CodeMirrorEditorHandle,
} from "./CodeMirrorEditor";
import { MarkdownContent } from "./MarkdownContent";
import {
  ApiPreviewPanel,
  type ActiveServerInfo,
} from "./ApiPreviewPanel";
import { detectApiEndpoints, isLikelyApiProject } from "../lib/apiDetector";
import {
  deleteMountedProjectPath,
  runCommandInProjectWebContainer,
  runProjectInWebContainer,
  stopProjectExecution,
  updateMountedProjectFile,
  warmProjectWebContainer,
  type ProjectRunnerPhase,
} from "../lib/projectWebContainer";
import { isWebContainerSupported } from "../lib/webcontainerRunner";
import { useBatchedConsole } from "../lib/useBatchedConsole";
import { triggerZipDownload } from "../lib/zipDownload";
import type {
  RemoteAgentMessage,
  RemoteEditorAgentState,
} from "@repo/shared";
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
import { useWebRtcHost } from "../context/WebRtcHostContext";

export interface WorkspaceFile {
  path: string;
  content: string;
}

export type TemplateId = "node" | "express" | "web";

export interface WorkspaceProject {
  id: string;
  title: string;
  summary?: string | null;
  instructions?: string | null;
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

interface ProjectWorkspaceProps {
  project: WorkspaceProject;
  refreshingInstructions?: boolean;
  onRefreshInstructions?: () => void;
  fullHeight?: boolean;
  availableProjects?: Array<{ id: string; title: string }>;
  onSelectProject?: (projectId: string) => void;
}

const TEMPLATE_LABELS: Record<TemplateId, string> = {
  node: "Node.js",
  express: "Express API",
  web: "HTML / CSS / JS",
};

function getTemplateFiles(template: TemplateId, title: string): WorkspaceFile[] {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "mini-project";

  if (template === "express") {
    return [
      {
        path: "package.json",
        content: JSON.stringify(
          {
            name: slug,
            version: "1.0.0",
            type: "module",
            scripts: {
              start: "node server.js",
              dev: "node server.js",
            },
            dependencies: {
              express: "^4.21.0",
            },
          },
          null,
          2
        ),
      },
      {
        path: "server.js",
        content: `import express from "express";

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", project: ${JSON.stringify(title)} });
});

app.listen(PORT, () => {
  console.log(\`Server running on http://localhost:\${PORT}\`);
});
`,
      },
    ];
  }

  if (template === "web") {
    return [
      {
        path: "index.html",
        content: `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title}</title>
    <link rel="stylesheet" href="styles.css" />
  </head>
  <body>
    <main class="app">
      <h1>${title}</h1>
      <p>Start editing <code>index.html</code>, <code>styles.css</code>, and <code>app.js</code>.</p>
      <button id="counter-btn">Clicks: 0</button>
    </main>
    <script src="app.js"></script>
  </body>
</html>
`,
      },
      {
        path: "styles.css",
        content: `* {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: system-ui, -apple-system, sans-serif;
  background: #09090b;
  color: #f4f4f5;
  display: grid;
  place-items: center;
  min-height: 100vh;
}

.app {
  text-align: center;
  padding: 2rem;
  border: 1px solid #27272a;
  border-radius: 1rem;
  background: #18181b;
}

button {
  margin-top: 1rem;
  padding: 0.6rem 1.2rem;
  border-radius: 0.5rem;
  border: none;
  background: #059669;
  color: white;
  font-weight: 600;
  cursor: pointer;
}
`,
      },
      {
        path: "app.js",
        content: `let count = 0;
const btn = document.getElementById("counter-btn");

btn?.addEventListener("click", () => {
  count += 1;
  btn.textContent = \`Clicks: \${count}\`;
});
`,
      },
    ];
  }

  return [
    {
      path: "package.json",
      content: JSON.stringify(
        {
          name: slug,
          version: "1.0.0",
          type: "module",
          scripts: {
            start: "node index.js",
          },
        },
        null,
        2
      ),
    },
    {
      path: "index.js",
      content: `// ${title}
// Create new files and folders in the Explorer, or run commands in the Console below.

console.log("Hello from ${title.replace(/"/g, '\\"')}!");
`,
    },
  ];
}

function inferDefaultTemplate(project: WorkspaceProject): TemplateId {
  if (project.initialTemplate) return project.initialTemplate;
  const haystack = `${project.title} ${project.summary ?? ""} ${(project.tags ?? []).join(" ")}`.toLowerCase();
  if (
    haystack.includes("express") ||
    haystack.includes("rest") ||
    haystack.includes("api") ||
    haystack.includes("server") ||
    haystack.includes("backend")
  ) {
    return "express";
  }
  if (
    haystack.includes("html") ||
    haystack.includes("css") ||
    haystack.includes("dom") ||
    haystack.includes("frontend")
  ) {
    return "web";
  }
  return "node";
}

function getStorageKey(projectId: string): string {
  return `mini-project-workspace:${projectId}`;
}

function normalizePath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
}

function readStoredWorkspace(project: WorkspaceProject): StoredWorkspaceState {
  try {
    const raw = localStorage.getItem(getStorageKey(project.id));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredWorkspaceState>;
      if (Array.isArray(parsed.files) && parsed.files.length > 0) {
        const files = parsed.files.filter(
          (f): f is WorkspaceFile =>
            typeof f?.path === "string" && typeof f?.content === "string"
        );
        if (files.length > 0) {
          const openTabs = Array.isArray(parsed.openTabs)
            ? parsed.openTabs.filter((p) => files.some((f) => f.path === p))
            : [files[0].path];
          const activeFile =
            parsed.activeFile && files.some((f) => f.path === parsed.activeFile)
              ? parsed.activeFile
              : openTabs[0] ?? files[0].path;
          return {
            template:
              parsed.template === "express" ||
              parsed.template === "web" ||
              parsed.template === "node"
                ? parsed.template
                : inferDefaultTemplate(project),
            files,
            folders: Array.isArray(parsed.folders) ? parsed.folders : [],
            openTabs: openTabs.length > 0 ? openTabs : [files[0].path],
            activeFile,
          };
        }
      }
    }
  } catch {
    // ignore corrupted local storage
  }

  const template = inferDefaultTemplate(project);
  const files =
    project.initialFiles && project.initialFiles.length > 0
      ? project.initialFiles
      : getTemplateFiles(template, project.title);
  const primary =
    files.find((f) => f.path !== "package.json")?.path ?? files[0].path;
  return {
    template,
    files,
    folders: [],
    openTabs: [primary],
    activeFile: primary,
  };
}

interface TreeNode {
  name: string;
  path: string;
  type: "folder" | "file";
  children: TreeNode[];
}

function buildTree(files: WorkspaceFile[], explicitFolders: string[]): TreeNode[] {
  const root: TreeNode[] = [];

  const ensureFolder = (folderPath: string): TreeNode => {
    const parts = folderPath.split("/").filter(Boolean);
    let level = root;
    let currentPath = "";
    let node!: TreeNode;
    for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      let existing = level.find((n) => n.type === "folder" && n.name === part);
      if (!existing) {
        existing = {
          name: part,
          path: currentPath,
          type: "folder",
          children: [],
        };
        level.push(existing);
      }
      node = existing;
      level = existing.children;
    }
    return node;
  };

  for (const folder of explicitFolders) {
    const clean = normalizePath(folder);
    if (clean) ensureFolder(clean);
  }

  for (const file of files) {
    const clean = normalizePath(file.path);
    if (!clean) continue;
    const parts = clean.split("/");
    const fileName = parts[parts.length - 1];
    if (parts.length === 1) {
      root.push({ name: fileName, path: clean, type: "file", children: [] });
    } else {
      const parent = ensureFolder(parts.slice(0, -1).join("/"));
      parent.children.push({
        name: fileName,
        path: clean,
        type: "file",
        children: [],
      });
    }
  }

  const sortNodes = (nodes: TreeNode[]): TreeNode[] => {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) {
      if (n.children.length > 0) sortNodes(n.children);
    }
    return nodes;
  };

  return sortNodes(root);
}

function getRunCommandOptions(files: WorkspaceFile[]): string[] {
  const options: string[] = [];
  const pkg = files.find((f) => f.path === "package.json");
  if (pkg) {
    try {
      const parsed = JSON.parse(pkg.content) as {
        scripts?: Record<string, string>;
      };
      if (parsed.scripts) {
        for (const name of Object.keys(parsed.scripts)) {
          options.push(`npm run ${name}`);
        }
      }
    } catch {
      // ignore invalid JSON while user is typing
    }
  }

  const entryCandidates = ["server.js", "index.js", "app.js", "main.js", "src/index.js"];
  for (const candidate of entryCandidates) {
    if (files.some((f) => f.path === candidate)) {
      const cmd = `node ${candidate}`;
      if (!options.includes(cmd)) options.push(cmd);
    }
  }

  if (files.some((f) => f.path === "index.html")) {
    options.push("static");
  }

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
  const [workspace, setWorkspace] = useState<StoredWorkspaceState>(() =>
    readStoredWorkspace(project)
  );
  const [leftTab, setLeftTab] = useState<"brief" | "explorer">("explorer");
  const [leftCollapsed, setLeftCollapsed] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 1280
  );
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>(
    {}
  );

  // Explorer creation / rename state
  const [creatingKind, setCreatingKind] = useState<"file" | "folder" | null>(
    null
  );
  const [newItemPath, setNewItemPath] = useState("");
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);

  // Runner state
  const wcSupport = useMemo(() => isWebContainerSupported(), []);
  const runOptions = useMemo(
    () => getRunCommandOptions(workspace.files),
    [workspace.files]
  );
  const [selectedRunCmd, setSelectedRunCmd] = useState<string>(
    () => runOptions[0] ?? "node index.js"
  );
  const [phase, setPhase] = useState<ProjectRunnerPhase>("idle");
  const [phaseDetail, setPhaseDetail] = useState<string>("");
  const {
    output: consoleOutput,
    append: appendConsoleOutput,
    clear: clearConsoleOutput,
  } = useBatchedConsole();
  const [commandInput, setCommandInput] = useState("");
  const [runningCommand, setRunningCommand] = useState(false);
  const [servers, setServers] = useState<ActiveServerInfo[]>([]);
  const [selectedPort, setSelectedPort] = useState<number | null>(null);
  const [outputTab, setOutputTab] = useState<"console" | "preview" | "api">(
    "console"
  );
  const [aiState, setAiState] = useState<RemoteEditorAiState>({
    status: "idle",
    wpm: DEFAULT_TYPING_WPM,
    error: null,
  });

  const consoleContainerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<CodeMirrorEditorHandle | null>(null);
  const aiStreamRef = useRef<TypingStreamController | null>(null);
  const aiInsertPosRef = useRef<number>(0);
  const wcSyncTimerRef = useRef<number | null>(null);

  // Reload workspace if project changes
  useEffect(() => {
    aiStreamRef.current?.stop();
    aiStreamRef.current = null;
    const next = readStoredWorkspace(project);
    setWorkspace(next);
    setCreatingKind(null);
    setRenamingPath(null);
    setConfirmReset(false);
    setServers([]);
    setSelectedPort(null);
    clearConsoleOutput();
    setPhase("idle");
    void stopProjectExecution();
    if (wcSupport.supported) {
      warmProjectWebContainer(next.files);
    }
  }, [project.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Stop WebContainer process and active AI stream on unmount
  useEffect(() => {
    return () => {
      aiStreamRef.current?.stop();
      aiStreamRef.current = null;
      if (wcSyncTimerRef.current !== null) {
        window.clearTimeout(wcSyncTimerRef.current);
        wcSyncTimerRef.current = null;
      }
      void stopProjectExecution();
    };
  }, []);

  // Persist workspace to localStorage (debounced while AI is actively typing)
  useEffect(() => {
    const save = () => {
      try {
        localStorage.setItem(getStorageKey(project.id), JSON.stringify(workspace));
      } catch {
        // ignore storage quota errors
      }
    };
    if (aiState.status === "streaming") {
      const timer = window.setTimeout(save, 400);
      return () => window.clearTimeout(timer);
    }
    save();
  }, [project.id, workspace, aiState.status]);

  // Keep selectedRunCmd valid when package.json scripts / files change
  useEffect(() => {
    if (!runOptions.includes(selectedRunCmd)) {
      setSelectedRunCmd(runOptions[0] ?? "node index.js");
    }
  }, [runOptions, selectedRunCmd]);

  // Auto-scroll console
  useEffect(() => {
    const el = consoleContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [consoleOutput]);

  const tree = useMemo(
    () => buildTree(workspace.files, workspace.folders),
    [workspace.files, workspace.folders]
  );

  const activeFileObj = useMemo(
    () =>
      workspace.activeFile
        ? workspace.files.find((f) => f.path === workspace.activeFile) ?? null
        : null,
    [workspace.activeFile, workspace.files]
  );

  const [apiMeta, setApiMeta] = useState(() => ({
    endpoints: detectApiEndpoints(workspace.files),
    likelyApi: isLikelyApiProject(workspace.files),
  }));
  const didInitApiMetaRef = useRef(false);
  const lastProjectIdRef = useRef(project.id);
  const pendingSwitchFromFilesRef = useRef<WorkspaceFile[] | null>(null);

  useEffect(() => {
    if (!didInitApiMetaRef.current) {
      didInitApiMetaRef.current = true;
      return;
    }
    if (lastProjectIdRef.current !== project.id) {
      lastProjectIdRef.current = project.id;
      pendingSwitchFromFilesRef.current = workspace.files;
      return;
    }

    const recompute = () => {
      setApiMeta({
        endpoints: detectApiEndpoints(workspace.files),
        likelyApi: isLikelyApiProject(workspace.files),
      });
    };

    if (
      pendingSwitchFromFilesRef.current !== null &&
      workspace.files !== pendingSwitchFromFilesRef.current
    ) {
      pendingSwitchFromFilesRef.current = null;
      recompute();
      return;
    }
    const timer = window.setTimeout(recompute, 250);
    return () => window.clearTimeout(timer);
  }, [project.id, workspace.files]);

  const detectedEndpoints = apiMeta.endpoints;
  const likelyApi = apiMeta.likelyApi;

  const activeServer = useMemo(
    () => servers.find((s) => s.port === selectedPort) ?? servers[0] ?? null,
    [servers, selectedPort]
  );

  const openFile = useCallback((path: string) => {
    setWorkspace((prev) => ({
      ...prev,
      openTabs: prev.openTabs.includes(path)
        ? prev.openTabs
        : [...prev.openTabs, path],
      activeFile: path,
    }));
  }, []);

  const closeTab = useCallback((path: string) => {
    setWorkspace((prev) => {
      const nextTabs = prev.openTabs.filter((t) => t !== path);
      let nextActive = prev.activeFile;
      if (prev.activeFile === path) {
        const idx = prev.openTabs.indexOf(path);
        nextActive =
          nextTabs[Math.min(idx, nextTabs.length - 1)] ?? null;
      }
      return {
        ...prev,
        openTabs: nextTabs,
        activeFile: nextActive,
      };
    });
  }, []);

  const handleEditorChange = useCallback(
    (nextContent: string) => {
      const currentPath = workspace.activeFile;
      if (!currentPath) return;
      setWorkspace((prev) => ({
        ...prev,
        files: prev.files.map((f) =>
          f.path === currentPath ? { ...f, content: nextContent } : f
        ),
      }));
      if (aiStreamRef.current) {
        if (wcSyncTimerRef.current !== null) {
          window.clearTimeout(wcSyncTimerRef.current);
        }
        wcSyncTimerRef.current = window.setTimeout(() => {
          wcSyncTimerRef.current = null;
          void updateMountedProjectFile(currentPath, nextContent);
        }, 400);
      } else {
        void updateMountedProjectFile(currentPath, nextContent);
      }
    },
    [workspace.activeFile]
  );

  const createFolderPath = useCallback((rawPath: string) => {
    const clean = normalizePath(rawPath);
    if (!clean) return;
    setWorkspace((prev) => ({
      ...prev,
      folders: prev.folders.includes(clean)
        ? prev.folders
        : [...prev.folders, clean],
    }));
    setExpandedFolders((prev) => ({ ...prev, [clean]: true }));
  }, []);

  const createFilePath = useCallback((rawPath: string) => {
    const clean = normalizePath(rawPath);
    if (!clean) return;

    let createdNew = false;
    setWorkspace((prev) => {
      const exists = prev.files.some((f) => f.path === clean);
      if (exists) {
        return {
          ...prev,
          openTabs: prev.openTabs.includes(clean)
            ? prev.openTabs
            : [...prev.openTabs, clean],
          activeFile: clean,
        };
      }
      createdNew = true;
      return {
        ...prev,
        files: [...prev.files, { path: clean, content: "" }],
        openTabs: prev.openTabs.includes(clean)
          ? prev.openTabs
          : [...prev.openTabs, clean],
        activeFile: clean,
      };
    });

    if (createdNew) {
      void updateMountedProjectFile(clean, "");
    }

    // Expand parent folders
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

  const handleCreateItem = (e: FormEvent) => {
    e.preventDefault();
    if (!creatingKind) return;
    if (creatingKind === "folder") {
      createFolderPath(newItemPath);
    } else {
      createFilePath(newItemPath);
    }
    setNewItemPath("");
    setCreatingKind(null);
  };

  const handleDeleteFile = (path: string) => {
    setWorkspace((prev) => {
      const nextFiles = prev.files.filter((f) => f.path !== path);
      const nextTabs = prev.openTabs.filter((t) => t !== path);
      const nextActive =
        prev.activeFile === path
          ? nextTabs[0] ?? nextFiles[0]?.path ?? null
          : prev.activeFile;
      return {
        ...prev,
        files: nextFiles,
        openTabs: nextTabs,
        activeFile: nextActive,
      };
    });
    void deleteMountedProjectPath(path);
  };

  const handleDeleteFolder = (folderPath: string) => {
    const prefix = `${folderPath}/`;
    setWorkspace((prev) => {
      const nextFiles = prev.files.filter(
        (f) => f.path !== folderPath && !f.path.startsWith(prefix)
      );
      const nextFolders = prev.folders.filter(
        (fld) => fld !== folderPath && !fld.startsWith(prefix)
      );
      const nextTabs = prev.openTabs.filter(
        (t) => t !== folderPath && !t.startsWith(prefix)
      );
      const nextActive =
        prev.activeFile &&
        (prev.activeFile === folderPath || prev.activeFile.startsWith(prefix))
          ? nextTabs[0] ?? nextFiles[0]?.path ?? null
          : prev.activeFile;
      return {
        ...prev,
        files: nextFiles,
        folders: nextFolders,
        openTabs: nextTabs,
        activeFile: nextActive,
      };
    });
    void deleteMountedProjectPath(folderPath);
  };

  const handleCommitRename = (oldPath: string) => {
    const nextPath = normalizePath(renameValue);
    setRenamingPath(null);
    if (!nextPath || nextPath === oldPath) return;
    if (workspace.files.some((f) => f.path === nextPath)) return;

    const targetFile = workspace.files.find((f) => f.path === oldPath);
    if (!targetFile) return;

    setWorkspace((prev) => ({
      ...prev,
      files: prev.files.map((f) =>
        f.path === oldPath ? { ...f, path: nextPath } : f
      ),
      openTabs: prev.openTabs.map((t) => (t === oldPath ? nextPath : t)),
      activeFile: prev.activeFile === oldPath ? nextPath : prev.activeFile,
    }));
    void deleteMountedProjectPath(oldPath);
    void updateMountedProjectFile(nextPath, targetFile.content);
  };

  const handleApplyTemplate = (template: TemplateId) => {
    void stopProjectExecution();
    const files = getTemplateFiles(template, project.title);
    const primary =
      files.find((f) => f.path !== "package.json")?.path ?? files[0].path;
    setWorkspace({
      template,
      files,
      folders: [],
      openTabs: [primary],
      activeFile: primary,
    });
    setServers([]);
    setSelectedPort(null);
    clearConsoleOutput();
    setPhase("idle");
    setConfirmReset(false);
  };

  const isRunning =
    phase === "booting" ||
    phase === "mounting" ||
    phase === "installing" ||
    phase === "running" ||
    phase === "server-ready";

  const handleRun = useCallback(async () => {
    if (!wcSupport.supported) return;
    setServers([]);
    setSelectedPort(null);
    clearConsoleOutput();
    setOutputTab("console");
    const isApi = isLikelyApiProject(workspace.files);

    try {
      await runProjectInWebContainer(workspace.files, selectedRunCmd, {
        onPhaseChange: (nextPhase, detail) => {
          setPhase(nextPhase);
          setPhaseDetail(detail ?? "");
        },
        onOutput: (chunk) => {
          appendConsoleOutput(chunk);
        },
        onServerReady: (url, port) => {
          setServers((prev) => {
            const exists = prev.some((s) => s.port === port);
            return exists
              ? prev.map((s) => (s.port === port ? { port, url } : s))
              : [...prev, { port, url }];
          });
          setSelectedPort((prev) => prev ?? port);
          setOutputTab(isApi ? "api" : "preview");
        },
        onExit: (code) => {
          appendConsoleOutput(`\n[Process exited with code ${code}]\n`);
        },
      });
    } catch (err) {
      setPhase("error");
      setPhaseDetail(err instanceof Error ? err.message : "Run failed");
      appendConsoleOutput(
        `\nError: ${err instanceof Error ? err.message : "Execution failed"}\n`
      );
    }
  }, [
    wcSupport.supported,
    workspace.files,
    selectedRunCmd,
    clearConsoleOutput,
    appendConsoleOutput,
  ]);

  const handleStop = useCallback(async () => {
    await stopProjectExecution();
    setPhase("exited");
    setPhaseDetail("Stopped");
    appendConsoleOutput("\n[Stopped]\n");
  }, [appendConsoleOutput]);

  const handleAiStop = useCallback(() => {
    aiStreamRef.current?.stop();
    aiStreamRef.current = null;
  }, []);

  const handleAiPause = useCallback(() => {
    aiStreamRef.current?.pause();
  }, []);

  const handleAiResume = useCallback(() => {
    aiStreamRef.current?.resume();
  }, []);

  const handleAiFinish = useCallback(() => {
    aiStreamRef.current?.finish();
  }, []);

  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;

  const handleAiPrompt = useCallback(
    (prompt: string, mode: "insert" | "replace" = "insert", wpm = DEFAULT_TYPING_WPM) => {
      const currentWorkspace = workspaceRef.current;
      const targetPath = currentWorkspace.activeFile;
      const editor = editorRef.current;
      if (!targetPath || !editor) {
        setAiState({
          status: "error",
          wpm,
          error: "No active file open in the editor.",
        });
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

      const controller = startAiTypingStream({
        request: {
          prompt,
          mode,
          activeFilePath: targetPath,
          prefix,
          suffix,
          workspaceFiles: currentWorkspace.files.map((f) => f.path),
        },
        wpm,
        onText: (chunk) => {
          const handle = editorRef.current;
          if (!handle) return;
          aiInsertPosRef.current = handle.insertAt(aiInsertPosRef.current, chunk);
        },
        onStatusChange: (status, err) => {
          setAiState({
            status,
            wpm,
            error: err ?? null,
          });
        },
        onComplete: () => {
          aiStreamRef.current = null;
          if (wcSyncTimerRef.current !== null) {
            window.clearTimeout(wcSyncTimerRef.current);
            wcSyncTimerRef.current = null;
          }
          const latest = editorRef.current?.getValue();
          if (latest !== undefined) {
            void updateMountedProjectFile(targetPath, latest);
          }
        },
      });

      aiStreamRef.current = controller;
    },
    []
  );

  // Stop active AI stream if user switches active file
  useEffect(() => {
    return () => {
      aiStreamRef.current?.stop();
      aiStreamRef.current = null;
    };
  }, [workspace.activeFile]);

  const filePathsKey = useMemo(
    () => workspace.files.map((f) => f.path).join("\n"),
    [workspace.files]
  );

  const [agentState, setAgentState] = useState<RemoteEditorAgentState>({
    status: "idle",
    liveType: true,
    wpm: DEFAULT_TYPING_WPM,
    activeStep: null,
    error: null,
    messages: [],
  });
  const agentHistoryRef = useRef<AgentContentTurn[]>([]);
  const agentAbortRef = useRef<AbortController | null>(null);
  const agentControlsRef = useRef<AgentTypingControls>({
    paused: false,
    finishRequested: false,
    onResumeWaiters: [],
  });

  // Reset agent conversation when switching projects
  useEffect(() => {
    agentAbortRef.current?.abort();
    agentAbortRef.current = null;
    agentHistoryRef.current = [];
    agentControlsRef.current = {
      paused: false,
      finishRequested: false,
      onResumeWaiters: [],
    };
    setAgentState({
      status: "idle",
      liveType: true,
      wpm: DEFAULT_TYPING_WPM,
      activeStep: null,
      error: null,
      messages: [],
    });
  }, [project.id]);

  // Register live editor controller with WebRTC Remote Host
  const editorRemoteStateRef = useRef({
    projectId: project.id,
    projectTitle: project.title,
    availableProjects: availableProjects ?? [{ id: project.id, title: project.title }],
    files: workspace.files.map((f) => f.path),
    activeFile: workspace.activeFile,
    phase,
    outputTab,
    ai: aiState,
    agent: agentState,
  });
  editorRemoteStateRef.current = {
    projectId: project.id,
    projectTitle: project.title,
    availableProjects: availableProjects ?? [{ id: project.id, title: project.title }],
    files: workspace.files.map((f) => f.path),
    activeFile: workspace.activeFile,
    phase,
    outputTab,
    ai: aiState,
    agent: agentState,
  };

  const runningCommandRef = useRef(runningCommand);
  runningCommandRef.current = runningCommand;

  const executeCustomCommand = useCallback(
    async (rawCmd: string): Promise<{ exitCode: number; output: string }> => {
      const cmd = rawCmd.trim();
      if (!cmd) return { exitCode: 1, output: "Empty command" };
      if (!wcSupport.supported) {
        return { exitCode: 1, output: "WebContainer is not supported in this browser." };
      }
      if (runningCommandRef.current) {
        return { exitCode: 1, output: "Another command is already running." };
      }

      runningCommandRef.current = true;
      setRunningCommand(true);
      setOutputTab("console");
      let captured = "";
      try {
        const { exitCode, updatedPackageJson } =
          await runCommandInProjectWebContainer(
            workspaceRef.current.files,
            cmd,
            (chunk) => {
              captured += chunk;
              appendConsoleOutput(chunk);
            }
          );
        if (updatedPackageJson) {
          setWorkspace((prev) => {
            const hasPkg = prev.files.some((f) => f.path === "package.json");
            return {
              ...prev,
              files: hasPkg
                ? prev.files.map((f) =>
                    f.path === "package.json"
                      ? { ...f, content: updatedPackageJson }
                      : f
                  )
                : [
                    ...prev.files,
                    { path: "package.json", content: updatedPackageJson },
                  ],
            };
          });
        }
        appendConsoleOutput(`[Exit code ${exitCode}]\n`);
        return { exitCode, output: captured };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Command failed";
        appendConsoleOutput(`Error: ${msg}\n`);
        return { exitCode: 1, output: `${captured}\nError: ${msg}` };
      } finally {
        runningCommandRef.current = false;
        setRunningCommand(false);
      }
    },
    [wcSupport.supported, appendConsoleOutput]
  );

  const waitTwoFrames = () =>
    new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    );

  const setFileContentDirect = useCallback((cleanPath: string, content: string) => {
    setWorkspace((prev) => ({
      ...prev,
      files: prev.files.map((f) =>
        f.path === cleanPath ? { ...f, content } : f
      ),
    }));
  }, []);

  const handleAgentStop = useCallback(() => {
    agentAbortRef.current?.abort();
    agentAbortRef.current = null;
    agentControlsRef.current.paused = false;
    agentControlsRef.current.finishRequested = false;
    for (const wake of agentControlsRef.current.onResumeWaiters.splice(0)) {
      wake();
    }
    setAgentState((prev) => ({
      ...prev,
      status: "idle",
      activeStep: null,
    }));
  }, []);

  const handleAgentClear = useCallback(() => {
    handleAgentStop();
    agentHistoryRef.current = [];
    setAgentState((prev) => ({
      ...prev,
      status: "idle",
      activeStep: null,
      error: null,
      messages: [],
    }));
  }, [handleAgentStop]);

  const handleAgentChat = useCallback(
    async (
      message: string,
      liveType = true,
      wpm = DEFAULT_TYPING_WPM
    ) => {
      const trimmed = message.trim();
      if (!trimmed) return;

      // Abort any previous agent run or single-shot AI stream
      aiStreamRef.current?.stop();
      aiStreamRef.current = null;
      agentAbortRef.current?.abort();

      const abortController = new AbortController();
      agentAbortRef.current = abortController;
      agentControlsRef.current = {
        paused: false,
        finishRequested: false,
        onResumeWaiters: [],
      };

      const userMsg: RemoteAgentMessage = {
        id: `u-${Date.now()}`,
        role: "user",
        text: trimmed,
        timestamp: Date.now(),
      };
      const assistantMsgId = `a-${Date.now() + 1}`;
      const assistantPlaceholder: RemoteAgentMessage = {
        id: assistantMsgId,
        role: "assistant",
        text: "",
        steps: [],
        timestamp: Date.now(),
      };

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
          projectTitle: project.title,
          activeFile: workspaceRef.current.activeFile,
          files: workspaceRef.current.files.map((f) => f.path),
          folders: workspaceRef.current.folders,
        }),
        readFile: (rawPath) => {
          const clean = normalizePath(rawPath);
          const found = workspaceRef.current.files.find(
            (f) => f.path === clean
          );
          return found ? found.content : null;
        },
        createFolder: (rawPath) => {
          createFolderPath(rawPath);
        },
        createFile: async (
          rawPath,
          content,
          useLiveType,
          targetWpm,
          controls,
          signal
        ) => {
          const clean = normalizePath(rawPath);
          if (!clean) return { ok: false, path: rawPath };
          createFilePath(clean);
          setFileContentDirect(clean, "");
          await waitTwoFrames();

          if (useLiveType && content.length > 0 && !signal.aborted) {
            const editor = editorRef.current;
            if (editor) {
              editor.replaceAll("");
              editor.focus();
              let pos = 0;
              await typeTextAtSpeed({
                text: content,
                wpm: targetWpm,
                controls,
                signal,
                onProgress: (_typed, chunk) => {
                  const h = editorRef.current;
                  if (h) {
                    pos = h.insertAt(pos, chunk);
                  }
                },
              });
              const finalVal = editorRef.current?.getValue() ?? content;
              setFileContentDirect(clean, finalVal);
              void updateMountedProjectFile(clean, finalVal);
              return { ok: true, path: clean };
            }
          }

          setFileContentDirect(clean, content);
          void updateMountedProjectFile(clean, content);
          return { ok: true, path: clean };
        },
        editFile: async (
          rawPath,
          search,
          replace,
          useLiveType,
          targetWpm,
          controls,
          signal
        ) => {
          const clean = normalizePath(rawPath);
          const existing = workspaceRef.current.files.find(
            (f) => f.path === clean
          );
          if (!existing) {
            return {
              ok: false,
              error: `File not found: ${clean}. Use create_file for new files.`,
            };
          }

          openFile(clean);
          await waitTwoFrames();

          const currentContent = existing.content;
          let before = "";
          let after = "";
          let mode = "replace_all";

          if (search && search.length > 0) {
            const idx = currentContent.indexOf(search);
            if (idx === -1) {
              return {
                ok: false,
                error: `Exact search block not found in ${clean}. Call read_file and retry with verbatim text.`,
              };
            }
            before = currentContent.slice(0, idx);
            after = currentContent.slice(idx + search.length);
            mode = "targeted";
          }

          if (useLiveType && !signal.aborted) {
            const editor = editorRef.current;
            if (editor) {
              const base = `${before}${after}`;
              editor.replaceAll(base);
              editor.focus();
              let pos = before.length;
              await typeTextAtSpeed({
                text: replace,
                wpm: targetWpm,
                controls,
                signal,
                onProgress: (_typed, chunk) => {
                  const h = editorRef.current;
                  if (h) {
                    pos = h.insertAt(pos, chunk);
                  }
                },
              });
              const finalVal =
                editorRef.current?.getValue() ?? `${before}${replace}${after}`;
              setFileContentDirect(clean, finalVal);
              void updateMountedProjectFile(clean, finalVal);
              return { ok: true, mode };
            }
          }

          const updated = `${before}${replace}${after}`;
          setFileContentDirect(clean, updated);
          void updateMountedProjectFile(clean, updated);
          return { ok: true, mode };
        },
        deletePath: (rawPath) => {
          const clean = normalizePath(rawPath);
          if (!clean) return { ok: false, error: "Empty path" };
          const isFile = workspaceRef.current.files.some(
            (f) => f.path === clean
          );
          const isFolder =
            workspaceRef.current.folders.includes(clean) ||
            workspaceRef.current.files.some((f) =>
              f.path.startsWith(`${clean}/`)
            );
          if (isFile) {
            handleDeleteFile(clean);
            return { ok: true };
          }
          if (isFolder) {
            handleDeleteFolder(clean);
            return { ok: true };
          }
          return { ok: false, error: `Path not found: ${clean}` };
        },
        runCommand: async (command) => {
          return await executeCustomCommand(command);
        },
        openFile: (rawPath) => {
          const clean = normalizePath(rawPath);
          const exists = workspaceRef.current.files.some(
            (f) => f.path === clean
          );
          if (!exists) return { ok: false, error: `File not found: ${clean}` };
          openFile(clean);
          return { ok: true };
        },
        setTab: (tab) => {
          setOutputTab(tab);
        },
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
          onStatus: (status, activeStep) => {
            setAgentState((prev) => ({
              ...prev,
              status: agentControlsRef.current.paused ? "paused" : status,
              activeStep,
            }));
          },
          onStepsChange: (steps) => {
            setAgentState((prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.id === assistantMsgId ? { ...m, steps } : m
              ),
            }));
          },
        });

        if (!abortController.signal.aborted) {
          agentHistoryRef.current = result.updatedHistory;
          setAgentState((prev) => ({
            ...prev,
            status: "idle",
            activeStep: null,
            error: null,
            messages: prev.messages.map((m) =>
              m.id === assistantMsgId
                ? { ...m, text: result.replyText, steps: result.steps }
                : m
            ),
          }));
        }
      } catch (err) {
        if (!abortController.signal.aborted) {
          const msg =
            err instanceof Error ? err.message : "Agent request failed";
          setAgentState((prev) => ({
            ...prev,
            status: "error",
            activeStep: null,
            error: msg,
            messages: prev.messages.map((m) =>
              m.id === assistantMsgId && !m.text
                ? { ...m, text: `Error: ${msg}` }
                : m
            ),
          }));
        }
      } finally {
        if (agentAbortRef.current === abortController) {
          agentAbortRef.current = null;
        }
      }
    },
    [
      project.title,
      createFolderPath,
      createFilePath,
      setFileContentDirect,
      openFile,
      executeCustomCommand,
    ]
  );

  const handlePauseAnyAi = useCallback(() => {
    handleAiPause();
    if (agentAbortRef.current) {
      agentControlsRef.current.paused = true;
      setAgentState((prev) => ({ ...prev, status: "paused" }));
    }
  }, [handleAiPause]);

  const handleResumeAnyAi = useCallback(() => {
    handleAiResume();
    if (agentAbortRef.current) {
      agentControlsRef.current.paused = false;
      for (const wake of agentControlsRef.current.onResumeWaiters.splice(0)) {
        wake();
      }
      setAgentState((prev) => ({ ...prev, status: "typing" }));
    }
  }, [handleAiResume]);

  const handleFinishAnyAi = useCallback(() => {
    handleAiFinish();
    if (agentAbortRef.current) {
      agentControlsRef.current.finishRequested = true;
      agentControlsRef.current.paused = false;
      for (const wake of agentControlsRef.current.onResumeWaiters.splice(0)) {
        wake();
      }
    }
  }, [handleAiFinish]);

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
      openFile: (path) => openFile(path),
      createFile: createFilePath,
      createFolder: createFolderPath,
      run: () => void handleRun(),
      runCommand: (command) => void executeCustomCommand(command),
      stop: () => void handleStop(),
      clearConsole: () => clearConsoleOutput(),
      setTab: (tab) => {
        if (tab === "instructions") {
          setLeftCollapsed(false);
          setLeftTab("brief");
        } else {
          setOutputTab(tab);
        }
      },
      aiPrompt: handleAiPrompt,
      aiPause: handlePauseAnyAi,
      aiResume: handleResumeAnyAi,
      aiStop: () => {
        handleAiStop();
        handleAgentStop();
      },
      aiFinish: handleFinishAnyAi,
      agentChat: (msg, liveType, wpm) => void handleAgentChat(msg, liveType, wpm),
      agentClear: handleAgentClear,
      agentStop: handleAgentStop,
    });
    return () => {
      registerEditorController(null);
    };
  }, [
    registerEditorController,
    onSelectProject,
    openFile,
    createFilePath,
    createFolderPath,
    handleRun,
    executeCustomCommand,
    handleStop,
    clearConsoleOutput,
    handleAiPrompt,
    handlePauseAnyAi,
    handleResumeAnyAi,
    handleAiStop,
    handleFinishAnyAi,
    handleAgentChat,
    handleAgentClear,
    handleAgentStop,
  ]);

  useEffect(() => {
    notifyEditorStateChanged();
  }, [
    project.id,
    project.title,
    availableProjects,
    filePathsKey,
    workspace.activeFile,
    phase,
    outputTab,
    aiState,
    agentState,
    notifyEditorStateChanged,
  ]);

  const handleRunCustomCommand = async (e: FormEvent) => {
    e.preventDefault();
    const cmd = commandInput.trim();
    if (!cmd || runningCommand || !wcSupport.supported) return;
    setCommandInput("");
    await executeCustomCommand(cmd);
  };

  const renderTreeNodes = (nodes: TreeNode[], depth = 0) =>
    nodes.map((node) => {
      if (node.type === "folder") {
        const isOpen = expandedFolders[node.path] !== false;
        return (
          <div key={node.path}>
            <div
              className="group flex items-center justify-between rounded-md py-1 pr-1.5 text-xs text-zinc-300 transition hover:bg-zinc-800/70"
              style={{ paddingLeft: `${depth * 12 + 8}px` }}
            >
              <button
                type="button"
                onClick={() =>
                  setExpandedFolders((prev) => ({
                    ...prev,
                    [node.path]: !isOpen,
                  }))
                }
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              >
                {isOpen ? (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                )}
                {isOpen ? (
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400/90" />
                ) : (
                  <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/90" />
                )}
                <span className="truncate font-mono">{node.name}</span>
              </button>
              <button
                type="button"
                onClick={() => handleDeleteFolder(node.path)}
                title={`Delete folder ${node.path}`}
                className="rounded p-0.5 text-zinc-500 opacity-0 transition group-hover:opacity-100 hover:bg-zinc-700 hover:text-red-300"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
            {isOpen && node.children.length > 0 && (
              <div>{renderTreeNodes(node.children, depth + 1)}</div>
            )}
          </div>
        );
      }

      const isActive = workspace.activeFile === node.path;
      const isRenaming = renamingPath === node.path;

      return (
        <div
          key={node.path}
          className={`group flex items-center justify-between rounded-md py-1 pr-1.5 text-xs transition ${
            isActive
              ? "bg-emerald-950/60 text-emerald-200"
              : "text-zinc-300 hover:bg-zinc-800/70"
          }`}
          style={{ paddingLeft: `${depth * 12 + 12}px` }}
        >
          {isRenaming ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleCommitRename(node.path);
              }}
              className="flex min-w-0 flex-1 items-center gap-1"
            >
              <input
                type="text"
                autoFocus
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onBlur={() => handleCommitRename(node.path)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setRenamingPath(null);
                }}
                className="w-full rounded border border-emerald-600 bg-zinc-950 px-1.5 py-0.5 font-mono text-xs text-zinc-100 focus:outline-none"
              />
            </form>
          ) : (
            <>
              <button
                type="button"
                onClick={() => openFile(node.path)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              >
                <FileCode2
                  className={`h-3.5 w-3.5 shrink-0 ${
                    isActive ? "text-emerald-400" : "text-zinc-500"
                  }`}
                />
                <span className="truncate font-mono">{node.name}</span>
              </button>
              <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                <button
                  type="button"
                  onClick={() => {
                    setRenamingPath(node.path);
                    setRenameValue(node.path);
                  }}
                  title="Rename file"
                  className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-200"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteFile(node.path)}
                  title="Delete file"
                  className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-red-300"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </>
          )}
        </div>
      );
    });

  const hasBrief = Boolean(
    project.id !== "sandbox-starter" &&
      project.instructions &&
      project.instructions.trim().length > 0 &&
      !project.instructions.includes("Use this full-screen editor to create files")
  );

  return (
    <div
      className={`grid grid-cols-1 xl:grid-cols-12 ${
        fullHeight
          ? "min-h-0 flex-1"
          : "overflow-hidden rounded-xl border border-zinc-800"
      }`}
    >
      {/* LEFT PANE: Brief + File Explorer */}
      {!leftCollapsed && (
        <div
          className={`flex min-w-0 flex-col overflow-hidden border-b border-zinc-800 bg-zinc-950/90 xl:border-r xl:border-b-0 ${
            fullHeight
              ? "xl:col-span-3 xl:h-full"
              : "xl:col-span-4 xl:h-[calc(100vh-11.5rem)] xl:min-h-[600px]"
          }`}
        >
          <div className="flex h-9 items-center justify-between gap-1 border-b border-zinc-800 bg-[#18191f] px-2">
            <div className="flex min-w-0 items-center gap-0.5 overflow-hidden">
              <button
                type="button"
                onClick={() => setLeftTab("explorer")}
                className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${
                  leftTab === "explorer"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>Explorer</span>
                <span className="text-[10px] text-zinc-500">
                  {workspace.files.length}
                </span>
              </button>
              {hasBrief && (
                <button
                  type="button"
                  onClick={() => setLeftTab("brief")}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${
                    leftTab === "brief"
                      ? "bg-zinc-800 text-zinc-100"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <BookOpen className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span>Brief</span>
                </button>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              {leftTab === "explorer" && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingKind("file");
                      setNewItemPath("");
                    }}
                    title="New file"
                    aria-label="New file"
                    className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-emerald-300"
                  >
                    <FilePlus className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingKind("folder");
                      setNewItemPath("");
                    }}
                    title="New folder"
                    aria-label="New folder"
                    className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-amber-300"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
              {leftTab === "brief" && onRefreshInstructions && (
                <button
                  type="button"
                  onClick={onRefreshInstructions}
                  disabled={refreshingInstructions}
                  title="Refresh instructions"
                  className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-emerald-300 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${refreshingInstructions ? "animate-spin" : ""}`}
                  />
                </button>
              )}
              <button
                type="button"
                onClick={() => setLeftCollapsed(true)}
                title="Collapse pane"
                aria-label="Collapse pane"
                className="hidden rounded-md p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200 xl:inline-flex"
              >
                <PanelLeftClose className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3">
            {leftTab === "explorer" ? (
              <div className="space-y-2">
                {creatingKind && (
                  <form
                    onSubmit={handleCreateItem}
                    className="flex items-center gap-1.5 rounded-lg border border-emerald-700/60 bg-zinc-900 p-1.5"
                  >
                    <input
                      type="text"
                      autoFocus
                      value={newItemPath}
                      onChange={(e) => setNewItemPath(e.target.value)}
                      placeholder={
                        creatingKind === "file"
                          ? "e.g. src/utils.js"
                          : "e.g. src/routes"
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setCreatingKind(null);
                      }}
                      className="min-w-0 flex-1 bg-transparent px-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="rounded bg-emerald-800 px-2 py-0.5 text-[11px] font-medium text-emerald-50 hover:bg-emerald-700"
                    >
                      Add
                    </button>
                    <button
                      type="button"
                      onClick={() => setCreatingKind(null)}
                      className="rounded p-0.5 text-zinc-400 hover:text-zinc-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </form>
                )}

                {tree.length === 0 ? (
                  <p className="px-2 py-4 text-center text-xs text-zinc-500">
                    No files yet. Click{" "}
                    <span className="text-zinc-300">New File</span> above to
                    start.
                  </p>
                ) : (
                  <div className="space-y-0.5">{renderTreeNodes(tree)}</div>
                )}

                {/* Template / Reset footer */}
                <div className="mt-4 border-t border-zinc-800/80 pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                    <label className="flex items-center gap-1.5 text-[11px] text-zinc-500">
                      <span>Starter:</span>
                      <select
                        value={workspace.template}
                        onChange={(e) =>
                          handleApplyTemplate(e.target.value as TemplateId)
                        }
                        className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 focus:border-emerald-600 focus:outline-none"
                      >
                        {(Object.keys(TEMPLATE_LABELS) as TemplateId[]).map(
                          (tpl) => (
                            <option key={tpl} value={tpl}>
                              {TEMPLATE_LABELS[tpl]}
                            </option>
                          )
                        )}
                      </select>
                    </label>

                    {confirmReset ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleApplyTemplate(workspace.template)}
                          className="rounded bg-red-900/80 px-2 py-0.5 text-[11px] font-medium text-red-100 hover:bg-red-800"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmReset(false)}
                          className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-700"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmReset(true)}
                        title="Reset workspace to starter template"
                        className="inline-flex items-center gap-1 text-[11px] text-zinc-500 transition hover:text-zinc-200"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Reset
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : project.instructions ? (
              <div className="px-1">
                <MarkdownContent content={project.instructions} />
              </div>
            ) : (
              <p className="px-2 py-4 text-xs text-zinc-500 italic">
                No detailed instructions provided for this project yet.
              </p>
            )}
          </div>
        </div>
      )}

      {/* RIGHT PANE: Multi-Tab VS Code Editor + Command Runner + Output */}
      <div
        className={`flex min-w-0 flex-col overflow-hidden bg-[#111216] ${
          fullHeight
            ? "min-h-[calc(100dvh-6.25rem)] xl:h-full xl:min-h-0"
            : "xl:h-[calc(100vh-11.5rem)] xl:min-h-[600px]"
        } ${
          leftCollapsed
            ? "xl:col-span-12"
            : fullHeight
              ? "xl:col-span-9"
              : "xl:col-span-8"
        }`}
      >
        {/* VS Code Multi-Tab Strip */}
        <div className="flex h-9 items-center justify-between gap-2 border-b border-zinc-800/90 bg-[#18191f] pr-2">
          <div className="flex h-full min-w-0 flex-1 items-center overflow-x-auto">
            {leftCollapsed && (
              <button
                type="button"
                onClick={() => setLeftCollapsed(false)}
                title="Show Explorer & Brief"
                className="flex h-full shrink-0 items-center border-r border-zinc-800/90 px-2.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-emerald-300"
              >
                <PanelLeftOpen className="h-3.5 w-3.5" />
              </button>
            )}

            {workspace.openTabs.map((tabPath) => {
              const isActive = workspace.activeFile === tabPath;
              const shortName = tabPath.split("/").pop() ?? tabPath;
              return (
                <div
                  key={tabPath}
                  title={tabPath}
                  className={`group flex h-full shrink-0 items-center gap-1.5 border-r border-zinc-800/90 pr-1.5 pl-3 font-mono text-xs transition ${
                    isActive
                      ? "border-t-2 border-t-emerald-500 bg-[#111216] text-zinc-100"
                      : "border-t-2 border-t-transparent bg-[#18191f] text-zinc-400 hover:bg-zinc-900/70 hover:text-zinc-200"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => openFile(tabPath)}
                    className="flex items-center gap-1.5"
                  >
                    <FileCode2
                      className={`h-3.5 w-3.5 shrink-0 ${
                        isActive ? "text-emerald-400" : "text-zinc-500"
                      }`}
                    />
                    <span>{shortName}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => closeTab(tabPath)}
                    aria-label={`Close ${tabPath}`}
                    className="rounded p-0.5 text-zinc-500 opacity-60 transition hover:bg-zinc-800 hover:text-zinc-200 hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => triggerZipDownload(project.title, workspace.files)}
            title="Download workspace as ZIP"
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-zinc-400 transition hover:bg-zinc-800 hover:text-emerald-300"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">ZIP</span>
          </button>
        </div>

        {/* Runner Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-[#14151a] px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <select
              aria-label="Run command"
              value={selectedRunCmd}
              onChange={(e) => setSelectedRunCmd(e.target.value)}
              className="rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-xs text-zinc-200 focus:border-emerald-600 focus:outline-none"
            >
              {runOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt === "static" ? "Static preview (index.html)" : opt}
                </option>
              ))}
            </select>

            {phase !== "idle" && (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  phase === "server-ready"
                    ? "bg-emerald-950/80 text-emerald-300"
                    : phase === "error"
                      ? "bg-red-950/80 text-red-300"
                      : isRunning
                        ? "bg-amber-950/80 text-amber-300"
                        : "bg-zinc-800 text-zinc-400"
                }`}
              >
                {(phase === "booting" ||
                  phase === "mounting" ||
                  phase === "installing") && (
                  <Loader2 className="h-3 w-3 animate-spin" />
                )}
                {phaseDetail || phase}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {isRunning ? (
              <button
                type="button"
                onClick={() => void handleStop()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-800/70 bg-red-950/80 px-3 py-1 text-xs font-semibold text-red-200 transition hover:bg-red-900/80"
              >
                <Square className="h-3 w-3 fill-current" />
                Stop
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleRun()}
                disabled={!wcSupport.supported}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1 text-xs font-semibold text-emerald-50 transition hover:bg-emerald-600 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                Run
              </button>
            )}
          </div>
        </div>

        {!wcSupport.supported && (
          <div className="flex items-start gap-2 border-b border-amber-800/60 bg-amber-950/50 px-3 py-2 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <span>{wcSupport.reason}</span>
          </div>
        )}

        {/* CodeMirror Editor */}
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

        {/* Bottom Output Panel: Console + Command Runner / Preview / API Explorer */}
        <div className="flex h-[240px] flex-col border-t border-zinc-800 bg-[#0d0e12]">
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800/90 bg-[#14151a] px-3 py-1.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setOutputTab("console")}
                className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium transition ${
                  outputTab === "console"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                Console
              </button>

              {servers.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setOutputTab("preview")}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium transition ${
                      outputTab === "preview"
                        ? "bg-zinc-800 text-zinc-100"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <Globe className="h-3.5 w-3.5 text-sky-400" />
                    Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => setOutputTab("api")}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium transition ${
                      outputTab === "api"
                        ? "bg-zinc-800 text-zinc-100"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <Webhook className="h-3.5 w-3.5 text-purple-400" />
                    API Explorer
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              {outputTab === "console" && consoleOutput && (
                <button
                  type="button"
                  onClick={clearConsoleOutput}
                  className="text-[11px] text-zinc-500 transition hover:text-zinc-200"
                >
                  Clear
                </button>
              )}
              {outputTab === "preview" && activeServer && (
                <a
                  href={activeServer.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-zinc-400 transition hover:text-emerald-300"
                >
                  <ExternalLink className="h-3 w-3" />
                  New Tab
                </a>
              )}
            </div>
          </div>

          {outputTab === "console" && (
            <div className="flex min-h-0 flex-1 flex-col">
              <div
                ref={consoleContainerRef}
                className="flex-1 overflow-y-auto px-3 py-2 font-mono text-xs leading-relaxed text-zinc-300 whitespace-pre-wrap"
              >
                {consoleOutput || (
                  <span className="text-zinc-600">
                    Click Run above or execute a command below (e.g.{" "}
                    <code className="text-zinc-400">npm install zod</code>,{" "}
                    <code className="text-zinc-400">node index.js</code>).
                  </span>
                )}
              </div>

              {/* Free-form Command Runner */}
              <form
                onSubmit={(e) => void handleRunCustomCommand(e)}
                className="flex items-center gap-2 border-t border-zinc-800/80 bg-[#121318] px-3 py-1.5"
              >
                <span className="font-mono text-xs text-emerald-400">$</span>
                <input
                  type="text"
                  value={commandInput}
                  onChange={(e) => setCommandInput(e.target.value)}
                  disabled={runningCommand || !wcSupport.supported}
                  placeholder="Run command (e.g. node index.js)..."
                  className="min-w-0 flex-1 bg-transparent font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={
                    runningCommand ||
                    !commandInput.trim() ||
                    !wcSupport.supported
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[11px] font-medium text-zinc-200 transition hover:bg-zinc-700 disabled:opacity-40"
                >
                  {runningCommand ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Send className="h-3 w-3" />
                  )}
                  Run
                </button>
              </form>
            </div>
          )}

          {outputTab === "preview" && activeServer && (
            <iframe
              title="Project Preview"
              src={activeServer.url}
              className="h-full w-full flex-1 bg-white"
            />
          )}

          {outputTab === "api" && servers.length > 0 && (
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <ApiPreviewPanel
                servers={servers}
                selectedPort={selectedPort}
                onSelectPort={setSelectedPort}
                detectedEndpoints={detectedEndpoints}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
