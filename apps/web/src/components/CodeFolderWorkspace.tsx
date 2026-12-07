import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check, ChevronDown, ChevronRight, Copy, Download, ExternalLink, FileCode2,
  Folder, FolderOpen, GitBranch, Globe, Play, RefreshCw, RotateCcw, Square,
  Terminal, Trash2, Zap,
} from "lucide-react";
import { inferCodeLanguage, type ResourceFileDTO, type ResourceWithDayDTO } from "@repo/shared";
import { ApiPreviewPanel } from "./ApiPreviewPanel";
import { CodeMirrorEditor } from "./CodeMirrorEditor";
import { useCopyFeedback } from "../hooks/useCopyFeedback";
import { useProjectRunner } from "../hooks/useProjectRunner";
import { buildFileTree, collectAllDirs, type TreeNode } from "../lib/fileTree";
import { suggestRunCommand } from "../lib/folderUpload";
import { updateMountedProjectFile } from "../lib/projectWebContainer";
import { buildGithubFolderUrl } from "../lib/resourceUtils";
import { triggerZipDownload } from "../lib/zipDownload";

interface CodeFolderWorkspaceProps {
  resource: ResourceWithDayDTO;
  files: ResourceFileDTO[];
}

const PREFERRED_ENTRY_FILES = [
  "src/App.tsx", "src/App.jsx", "src/index.ts", "src/index.js", "src/main.ts", "src/main.js",
  "index.ts", "index.js", "server.ts", "server.js", "app.ts", "app.js",
  "index.html", "README.md", "package.json",
];

function pickInitialFile(files: ResourceFileDTO[]): string {
  for (const candidate of PREFERRED_ENTRY_FILES) {
    if (files.some((f) => f.path === candidate)) return candidate;
  }
  return files[0]?.path ?? "";
}

export function CodeFolderWorkspace({ resource, files }: CodeFolderWorkspaceProps) {
  const [editedMap, setEditedMap] = useState<Record<string, string>>({});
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

  const fileCopy = useCopyFeedback(1500);
  const cloneCopy = useCopyFeedback(1800);
  const wcSyncTimerRef = useRef<number | null>(null);

  const currentFiles = useMemo(
    () => files.map((f) => ({ path: f.path, content: editedMap[f.path] ?? f.content, language: f.language })),
    [files, editedMap]
  );

  const runner = useProjectRunner({
    contextKey: resource.id,
    files: currentFiles,
    onServerReady: (_server, isFirst, likelyApi) => {
      if (isFirst) setBottomTab(likelyApi ? "api" : "preview");
    },
  });

  useEffect(() => {
    setEditedMap({});
    setActivePath(pickInitialFile(files));
    setExpandedDirs(collectAllDirs(files.map((f) => f.path)));
    setRunCommand(defaultRunCmd);
    setPreviewPath("/");
    setPreviewPathInput("/");
    setBottomTab("console");
    runner.resetRunnerState();
  }, [resource.id, files, defaultRunCmd, runner.resetRunnerState]);

  useEffect(
    () => () => {
      if (wcSyncTimerRef.current !== null) window.clearTimeout(wcSyncTimerRef.current);
    },
    []
  );

  const originalMap = useMemo(() => new Map(files.map((f) => [f.path, f])), [files]);
  const tree = useMemo(() => buildFileTree(files.map((f) => f.path)), [files]);
  const activeFile = currentFiles.find((f) => f.path === activePath) ?? currentFiles[0] ?? null;
  const hasEdits = Object.keys(editedMap).length > 0;

  const githubFolderUrl = useMemo(
    () => buildGithubFolderUrl(resource.githubRepoUrl, resource.githubBranch, resource.githubPath),
    [resource.githubRepoUrl, resource.githubBranch, resource.githubPath]
  );

  const previewUrl = runner.activeServer?.url ?? null;
  const previewPort = runner.activeServer?.port ?? null;
  const fullPreviewUrl = useMemo(() => {
    if (!previewUrl) return null;
    const base = previewUrl.replace(/\/+$/, "");
    const p = previewPath.startsWith("/") ? previewPath : `/${previewPath}`;
    return p === "/" ? base : `${base}${p}`;
  }, [previewUrl, previewPath]);

  const handleEditorChange = useCallback(
    (nextVal: string) => {
      if (!activeFile) return;
      const path = activeFile.path;
      const orig = originalMap.get(path)?.content ?? "";
      setEditedMap((prev) => {
        if (nextVal === orig) {
          if (!(path in prev)) return prev;
          const copy = { ...prev };
          delete copy[path];
          return copy;
        }
        return { ...prev, [path]: nextVal };
      });
      if (wcSyncTimerRef.current !== null) window.clearTimeout(wcSyncTimerRef.current);
      wcSyncTimerRef.current = window.setTimeout(() => {
        wcSyncTimerRef.current = null;
        void updateMountedProjectFile(path, nextVal);
      }, 250);
    },
    [activeFile, originalMap]
  );

  const handleRun = useCallback(() => {
    setBottomTab("console");
    void runner.run(currentFiles, runCommand.trim() || defaultRunCmd);
  }, [runner, currentFiles, runCommand, defaultRunCmd]);

  const handleReset = () => {
    setEditedMap({});
    for (const f of files) void updateMountedProjectFile(f.path, f.content);
  };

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
      const isModified = node.path in editedMap;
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
              <button
                type="button"
                onClick={() => resource.githubRepoUrl && void cloneCopy.copy(`git clone ${resource.githubRepoUrl}.git`)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-emerald-700 hover:text-emerald-300"
              >
                {cloneCopy.copied ? <><Check className="h-3.5 w-3.5 text-emerald-400" />Copied Clone</> : <><Copy className="h-3.5 w-3.5" />Copy Clone</>}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => triggerZipDownload(resource.title, currentFiles.map((f) => ({ path: f.path, content: f.content })))}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-emerald-700 hover:text-emerald-300"
          >
            <Download className="h-3.5 w-3.5" />
            Download .zip
          </button>
        </div>
      </div>

      {!runner.wcSupport.supported && (
        <div className="rounded-xl border border-amber-800/50 bg-amber-950/30 px-4 py-2.5 text-xs text-amber-200">
          In-browser execution unavailable: {runner.wcSupport.reason} You can still browse, edit, and download all files.
        </div>
      )}

      <div className="grid grid-cols-1 overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 lg:grid-cols-[240px_1fr]">
        <div className="max-h-64 overflow-y-auto border-b border-zinc-800 bg-zinc-900/60 p-2 lg:max-h-[480px] lg:border-r lg:border-b-0">
          <div className="mb-1.5 flex items-center justify-between px-2 py-1">
            <span className="text-[11px] font-semibold tracking-wider text-zinc-400 uppercase">Files ({files.length})</span>
          </div>
          <div className="space-y-0.5">{renderTree(tree)}</div>
        </div>

        <div className="flex min-w-0 flex-col">
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/70 px-3.5 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <FileCode2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span className="truncate font-mono text-xs text-zinc-200">{activeFile?.path || "No file selected"}</span>
              {activeFile && activeFile.path in editedMap && (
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
          <div ref={runner.consoleRef} className="h-56 overflow-y-auto p-3.5 font-mono text-xs leading-relaxed text-zinc-200">
            {runner.consoleOutput ? (
              <pre className="whitespace-pre-wrap break-words">{runner.consoleOutput}</pre>
            ) : (
              <p className="text-zinc-500">
                Click <span className="text-emerald-400">Run in Browser</span> to execute this project inside WebContainer. Console output will appear here.
              </p>
            )}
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
