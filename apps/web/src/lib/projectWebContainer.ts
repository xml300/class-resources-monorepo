import {
  type FileSystemTree,
  type WebContainer,
  type WebContainerProcess,
} from "@webcontainer/api";
import {
  base64ToUtf8,
  bootSharedWebContainer,
  stripAnsi,
  utf8ToBase64,
} from "./webcontainerRunner";
import { startPerfRun } from "./webcontainerPerf";

export type ProjectRunnerPhase =
  | "idle"
  | "booting"
  | "mounting"
  | "installing"
  | "running"
  | "server-ready"
  | "exited"
  | "error";

export interface ProjectRunCallbacks {
  onPhaseChange: (phase: ProjectRunnerPhase, detail?: string) => void;
  onOutput: (chunk: string) => void;
  onServerReady: (url: string, port: number) => void;
  onExit: (exitCode: number) => void;
}

const PROJECT_DIR = "project";

const STATIC_SERVER_SCRIPT = `
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const rootDir = process.cwd();
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  let rel = urlPath === "/" ? "/index.html" : urlPath;
  let fullPath = path.join(rootDir, rel);
  if (!fullPath.startsWith(rootDir)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  if (fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory()) {
    fullPath = path.join(fullPath, "index.html");
  }
  if (!fs.existsSync(fullPath)) {
    const publicFallback = path.join(rootDir, "public", rel);
    if (fs.existsSync(publicFallback) && fs.statSync(publicFallback).isFile()) {
      fullPath = publicFallback;
    } else {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found: " + rel);
      return;
    }
  }
  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(fullPath).pipe(res);
});

const port = Number(process.env.PORT || 3000);
server.listen(port, () => {
  console.log("Static preview server running at http://localhost:" + port);
});
`;

const WRITE_DEBOUNCE_MS = 120;

let mountedOnce = false;
let projectDirInitialized = false;
let staticScriptWritten = false;
let projectRunSeq = 0;

let activeProcess: WebContainerProcess | null = null;
let activeProcessExit: Promise<unknown> | null = null;
let activeStaticServer: {
  proc: WebContainerProcess;
  exitPromise: Promise<unknown>;
  url: string;
  port: number;
} | null = null;
let activeStaticServerSeq = 0;
let activeStaticServerCallbacks: ProjectRunCallbacks | null = null;
let activeServerListenerUnsub: (() => void) | null = null;
let lastInstalledDepsSignature: string | null = null;

const mountedFiles = new Map<string, string>();
const knownDirs = new Set<string>();
const pendingWrites = new Map<string, string>();
const pendingWriteTimers = new Map<string, ReturnType<typeof setTimeout>>();
const inFlightWrites = new Map<string, Promise<void>>();

async function getProjectContainer(): Promise<WebContainer> {
  return bootSharedWebContainer();
}

function normalizeRelPath(p: string): string {
  return p.replace(/^(\.\/|\/)+/, "").replace(/\/+/g, "/");
}

function recordDirsForPath(normPath: string): void {
  const parts = normPath.split("/");
  for (let i = 1; i < parts.length; i++) {
    knownDirs.add(parts.slice(0, i).join("/"));
  }
}

function buildFileSystemTree(
  files: Array<{ path: string; content: string }>
): FileSystemTree {
  const root: FileSystemTree = {};
  for (const file of files) {
    const norm = normalizeRelPath(file.path);
    const segments = norm.split("/").filter(Boolean);
    if (segments.length === 0) continue;
    let cursor: FileSystemTree = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const dirName = segments[i];
      const existing = cursor[dirName];
      if (!existing || !("directory" in existing)) {
        cursor[dirName] = { directory: {} };
      }
      cursor = (cursor[dirName] as { directory: FileSystemTree }).directory;
    }
    const fileName = segments[segments.length - 1];
    cursor[fileName] = {
      file: { contents: file.content },
    };
  }
  return root;
}

function getPackageDepsSignature(
  files: Array<{ path: string; content: string }>
): string | null {
  const pkg = files.find((f) => normalizeRelPath(f.path) === "package.json");
  if (!pkg) return null;
  try {
    const parsed = JSON.parse(pkg.content) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = parsed.dependencies ?? {};
    const devDeps = parsed.devDependencies ?? {};
    if (Object.keys(deps).length === 0 && Object.keys(devDeps).length === 0) {
      return null;
    }
    return JSON.stringify({ deps, devDeps });
  } catch {
    return null;
  }
}

function tokenizeCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

function splitCommand(command: string): [string, string[]] {
  const tokens = tokenizeCommand(command);
  const [cmd = "node", ...args] = tokens;
  return [cmd, args];
}

function resolveDirectRunCommand(
  files: Array<{ path: string; content: string }>,
  trimmedCmd: string
): { cmd: string; args: string[]; env?: Record<string, string> } | null {
  let scriptName: string | null = null;
  if (trimmedCmd === "npm start") {
    scriptName = "start";
  } else {
    const match = /^npm\s+run\s+([A-Za-z0-9:_-]+)$/.exec(trimmedCmd);
    if (match) {
      scriptName = match[1];
    }
  }
  if (!scriptName) return null;

  const pkg = files.find((f) => normalizeRelPath(f.path) === "package.json");
  if (!pkg) return null;

  try {
    const parsed = JSON.parse(pkg.content) as {
      scripts?: Record<string, string>;
    };
    const scripts = parsed.scripts;
    if (!scripts || typeof scripts !== "object") return null;

    const scriptBody = scripts[scriptName];
    if (typeof scriptBody !== "string" || !scriptBody.trim()) return null;
    if (scripts[`pre${scriptName}`] || scripts[`post${scriptName}`]) {
      return null;
    }
    if (/[&|;><$`*?!()[\]{}\\]/.test(scriptBody)) {
      return null;
    }

    const tokens = tokenizeCommand(scriptBody.trim());
    const env: Record<string, string> = {};
    let idx = 0;
    while (
      idx < tokens.length &&
      /^[A-Z_][A-Z0-9_]*=[A-Za-z0-9._:/-]+$/.test(tokens[idx])
    ) {
      const eq = tokens[idx].indexOf("=");
      env[tokens[idx].slice(0, eq)] = tokens[idx].slice(eq + 1);
      idx++;
    }

    if (tokens[idx] !== "node") return null;

    return {
      cmd: "node",
      args: tokens.slice(idx + 1),
      env: Object.keys(env).length > 0 ? env : undefined,
    };
  } catch {
    return null;
  }
}

async function cancelAndAwaitPendingWrites(): Promise<void> {
  for (const timer of pendingWriteTimers.values()) {
    clearTimeout(timer);
  }
  pendingWriteTimers.clear();
  pendingWrites.clear();
  if (inFlightWrites.size > 0) {
    await Promise.all([...inFlightWrites.values()]);
  }
}

async function syncProjectFiles(
  wc: WebContainer,
  files: Array<{ path: string; content: string }>,
  opts: { deleteMissing: boolean; removeNodeModules: boolean }
): Promise<{ cleanupMs: number; mountMs: number }> {
  await cancelAndAwaitPendingWrites();

  const normFiles: Array<{ path: string; content: string }> = [];
  const nextMap = new Map<string, string>();
  for (const file of files) {
    const norm = normalizeRelPath(file.path);
    if (!norm) continue;
    nextMap.set(norm, file.content);
    normFiles.push({ path: norm, content: file.content });
  }

  if (!projectDirInitialized) {
    const cleanupStart = performance.now();
    await wc.fs.mkdir(PROJECT_DIR, { recursive: true });
    const cleanupMs = performance.now() - cleanupStart;
    const mountStart = performance.now();
    await wc.mount(buildFileSystemTree(normFiles), { mountPoint: PROJECT_DIR });
    mountedFiles.clear();
    knownDirs.clear();
    for (const f of normFiles) {
      mountedFiles.set(f.path, f.content);
      recordDirsForPath(f.path);
    }
    projectDirInitialized = true;
    mountedOnce = true;
    staticScriptWritten = false;
    return { cleanupMs, mountMs: performance.now() - mountStart };
  }

  const cleanupStart = performance.now();
  const removals: Promise<unknown>[] = [];
  if (opts.removeNodeModules) {
    removals.push(
      wc.fs
        .rm(`${PROJECT_DIR}/node_modules`, { recursive: true, force: true })
        .catch(() => {}),
      wc.fs.rm(`${PROJECT_DIR}/package-lock.json`, { force: true }).catch(() => {})
    );
    mountedFiles.delete("package-lock.json");
  }
  if (opts.deleteMissing) {
    for (const oldPath of [...mountedFiles.keys()]) {
      if (!nextMap.has(oldPath)) {
        removals.push(
          wc.fs.rm(`${PROJECT_DIR}/${oldPath}`, { force: true }).catch(() => {})
        );
        mountedFiles.delete(oldPath);
      }
    }
  }
  if (removals.length > 0) {
    await Promise.all(removals);
  }
  const cleanupMs = performance.now() - cleanupStart;

  const mountStart = performance.now();
  const toWrite = normFiles.filter((f) => mountedFiles.get(f.path) !== f.content);
  if (toWrite.length > 0 && toWrite.length <= 6) {
    const missingDirs = new Set<string>();
    for (const f of toWrite) {
      const lastSlash = f.path.lastIndexOf("/");
      if (lastSlash > 0) {
        const dir = f.path.slice(0, lastSlash);
        if (!knownDirs.has(dir)) {
          missingDirs.add(dir);
        }
      }
    }
    if (missingDirs.size > 0) {
      await Promise.all(
        [...missingDirs].map((dir) =>
          wc.fs.mkdir(`${PROJECT_DIR}/${dir}`, { recursive: true })
        )
      );
      for (const f of toWrite) {
        recordDirsForPath(f.path);
      }
    }
    await Promise.all(
      toWrite.map((f) => wc.fs.writeFile(`${PROJECT_DIR}/${f.path}`, f.content))
    );
  } else if (toWrite.length > 6) {
    await wc.mount(buildFileSystemTree(toWrite), { mountPoint: PROJECT_DIR });
    for (const f of toWrite) {
      recordDirsForPath(f.path);
    }
  }

  for (const f of toWrite) {
    mountedFiles.set(f.path, f.content);
  }
  const mountMs = performance.now() - mountStart;
  return { cleanupMs, mountMs };
}

function flushSinglePath(normPath: string): Promise<void> {
  const existingTimer = pendingWriteTimers.get(normPath);
  if (existingTimer !== undefined) {
    clearTimeout(existingTimer);
    pendingWriteTimers.delete(normPath);
  }
  const content = pendingWrites.get(normPath);
  if (content === undefined) {
    return inFlightWrites.get(normPath) ?? Promise.resolve();
  }
  pendingWrites.delete(normPath);

  const prev = inFlightWrites.get(normPath) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const wc = await getProjectContainer();
      const lastSlash = normPath.lastIndexOf("/");
      if (lastSlash > 0) {
        const dir = normPath.slice(0, lastSlash);
        if (!knownDirs.has(dir)) {
          await wc.fs.mkdir(`${PROJECT_DIR}/${dir}`, { recursive: true });
          recordDirsForPath(normPath);
        }
      }
      await wc.fs.writeFile(`${PROJECT_DIR}/${normPath}`, content);
      mountedFiles.set(normPath, content);
    })
    .catch(() => {});

  inFlightWrites.set(normPath, next);
  void next.finally(() => {
    if (inFlightWrites.get(normPath) === next) {
      inFlightWrites.delete(normPath);
    }
  });
  return next;
}

export async function flushPendingProjectWrites(): Promise<void> {
  while (
    pendingWrites.size > 0 ||
    inFlightWrites.size > 0 ||
    pendingWriteTimers.size > 0
  ) {
    for (const timer of pendingWriteTimers.values()) {
      clearTimeout(timer);
    }
    pendingWriteTimers.clear();
    const keys = [...pendingWrites.keys()];
    if (keys.length > 0) {
      await Promise.all(keys.map((k) => flushSinglePath(k)));
    }
    if (inFlightWrites.size > 0) {
      await Promise.all([...inFlightWrites.values()]);
    }
  }
}

async function stopActiveProcesses(keepStaticServer: boolean): Promise<void> {
  if (activeServerListenerUnsub) {
    activeServerListenerUnsub();
    activeServerListenerUnsub = null;
  }

  const exitWaits: Promise<unknown>[] = [];

  if (activeProcess) {
    try {
      activeProcess.kill();
    } catch {
      // Ignore already exited process
    }
    if (activeProcessExit) {
      exitWaits.push(activeProcessExit);
    }
    activeProcess = null;
    activeProcessExit = null;
  }

  if (!keepStaticServer && activeStaticServer) {
    const staticRef = activeStaticServer;
    activeStaticServer = null;
    try {
      staticRef.proc.kill();
    } catch {
      // Ignore already exited process
    }
    exitWaits.push(staticRef.exitPromise);
  }

  if (exitWaits.length > 0) {
    await Promise.race([
      Promise.all(exitWaits),
      new Promise<void>((resolve) => setTimeout(resolve, 400)),
    ]);
  }
}

export async function stopProjectExecution(): Promise<void> {
  await stopActiveProcesses(false);
}

export async function updateMountedProjectFile(
  relativePath: string,
  content: string
): Promise<void> {
  if (!mountedOnce) return;
  const normPath = normalizeRelPath(relativePath);
  if (!normPath) return;

  if (mountedFiles.get(normPath) === content && !pendingWrites.has(normPath)) {
    return;
  }

  pendingWrites.set(normPath, content);
  const prevTimer = pendingWriteTimers.get(normPath);
  if (prevTimer !== undefined) {
    clearTimeout(prevTimer);
  }
  const timer = setTimeout(() => {
    void flushSinglePath(normPath);
  }, WRITE_DEBOUNCE_MS);
  pendingWriteTimers.set(normPath, timer);
}

export async function deleteMountedProjectPath(
  relativePath: string
): Promise<void> {
  if (!mountedOnce) return;
  const normPath = normalizeRelPath(relativePath);
  if (!normPath) return;
  const prefix = `${normPath}/`;

  for (const [k, timer] of pendingWriteTimers.entries()) {
    if (k === normPath || k.startsWith(prefix)) {
      clearTimeout(timer);
      pendingWriteTimers.delete(k);
    }
  }
  for (const k of [...pendingWrites.keys()]) {
    if (k === normPath || k.startsWith(prefix)) {
      pendingWrites.delete(k);
    }
  }
  const waits: Promise<void>[] = [];
  for (const [k, p] of inFlightWrites.entries()) {
    if (k === normPath || k.startsWith(prefix)) {
      waits.push(p);
    }
  }
  if (waits.length > 0) {
    await Promise.all(waits);
  }

  for (const k of [...mountedFiles.keys()]) {
    if (k === normPath || k.startsWith(prefix)) {
      mountedFiles.delete(k);
    }
  }
  for (const d of [...knownDirs]) {
    if (d === normPath || d.startsWith(prefix)) {
      knownDirs.delete(d);
    }
  }

  try {
    const wc = await getProjectContainer();
    await wc.fs.rm(`${PROJECT_DIR}/${normPath}`, {
      recursive: true,
      force: true,
    });
  } catch {
    // Ignore if path doesn't exist in container
  }
}

export async function runCommandInProjectWebContainer(
  files: Array<{ path: string; content: string }>,
  commandLine: string,
  onOutput: (chunk: string) => void
): Promise<{ exitCode: number; updatedPackageJson?: string }> {
  const perf = startPerfRun("command");
  const wc = await perf.measure("bootMs", () => getProjectContainer());

  await perf.measure("syncMs", () =>
    syncProjectFiles(wc, files, {
      deleteMissing: false,
      removeNodeModules: false,
    })
  );

  const trimmed = commandLine.trim();
  if (!trimmed) {
    perf.finish();
    return { exitCode: 0 };
  }

  const [cmd, args] = splitCommand(trimmed);
  onOutput(`$ ${trimmed}\n`);

  const exitCode = await perf.measure("execMs", async () => {
    const proc = await wc.spawn(cmd, args, { cwd: PROJECT_DIR });
    proc.output.pipeTo(
      new WritableStream({
        write(chunk) {
          onOutput(stripAnsi(chunk));
        },
      })
    );

    return proc.exit;
  });

  // If npm install/uninstall updated package.json, read it back so the editor stays in sync
  let updatedPackageJson: string | undefined;
  if (
    cmd === "npm" &&
    (args[0] === "install" ||
      args[0] === "i" ||
      args[0] === "uninstall" ||
      args[0] === "rm")
  ) {
    try {
      const nextPkg = await wc.fs.readFile(`${PROJECT_DIR}/package.json`, "utf-8");
      const currentPkg = files.find(
        (f) => normalizeRelPath(f.path) === "package.json"
      )?.content;
      if (nextPkg && nextPkg !== currentPkg) {
        updatedPackageJson = nextPkg;
        mountedFiles.set("package.json", nextPkg);
        lastInstalledDepsSignature = getPackageDepsSignature([
          ...files.filter((f) => normalizeRelPath(f.path) !== "package.json"),
          { path: "package.json", content: nextPkg },
        ]);
      }
    } catch {
      // ignore if package.json doesn't exist
    }
  }

  perf.finish();
  return { exitCode, updatedPackageJson };
}

export async function runProjectInWebContainer(
  files: Array<{ path: string; content: string }>,
  runCommand: string,
  callbacks: ProjectRunCallbacks
): Promise<void> {
  const mySeq = ++projectRunSeq;
  const isCurrent = () => mySeq === projectRunSeq;

  const trimmedCmd = runCommand.trim();
  const isStaticMode =
    trimmedCmd === "static" ||
    (!trimmedCmd && files.some((f) => normalizeRelPath(f.path) === "index.html"));

  const perf = startPerfRun("project");
  await perf.measure("stopPrevMs", () => stopActiveProcesses(isStaticMode));

  callbacks.onPhaseChange("booting", "Starting in-browser Node runtime...");
  const wc = await perf.measure("bootMs", () => getProjectContainer());

  callbacks.onPhaseChange("mounting", "Mounting project files...");
  const depsSignature = getPackageDepsSignature(files);
  const canReuseNodeModules =
    depsSignature !== null && depsSignature === lastInstalledDepsSignature;
  if (!canReuseNodeModules) {
    lastInstalledDepsSignature = null;
  }

  const syncMetrics = await syncProjectFiles(wc, files, {
    deleteMissing: true,
    removeNodeModules: !canReuseNodeModules,
  });
  perf.record("cleanupMs", syncMetrics.cleanupMs);
  perf.record("mountMs", syncMetrics.mountMs);

  if (depsSignature && !canReuseNodeModules) {
    callbacks.onPhaseChange(
      "installing",
      "Installing dependencies (npm install)..."
    );
    callbacks.onOutput("$ npm install\n");
    const installExit = await perf.measure("npmInstallMs", async () => {
      const installProc = await wc.spawn("npm", ["install"], {
        cwd: PROJECT_DIR,
      });
      activeProcess = installProc;
      activeProcessExit = installProc.exit.catch(() => -1);

      installProc.output.pipeTo(
        new WritableStream({
          write(data) {
            if (isCurrent()) callbacks.onOutput(stripAnsi(data));
          },
        })
      );

      const code = await installProc.exit;
      if (activeProcess === installProc) {
        activeProcess = null;
        activeProcessExit = null;
      }
      return code;
    });
    if (installExit !== 0) {
      perf.finish();
      if (isCurrent()) {
        callbacks.onPhaseChange("error", `npm install failed (exit ${installExit})`);
        callbacks.onExit(installExit);
      }
      return;
    }
    lastInstalledDepsSignature = depsSignature;
    void ensureApiWorker(wc).catch(() => {});
  }

  if (isStaticMode && activeStaticServer !== null) {
    perf.record("staticScriptMs", 0);
    perf.record("spawnMs", 0);
    perf.record("serverStartMs", 0);
    perf.finish();
    const reused = activeStaticServer;
    activeStaticServerSeq = mySeq;
    activeStaticServerCallbacks = callbacks;
    callbacks.onOutput("$ static preview server updated\n");
    callbacks.onPhaseChange("server-ready", `Listening on port ${reused.port}`);
    callbacks.onServerReady(reused.url, reused.port);
    return;
  }

  let finishedPerf = false;
  const serverPhaseStart = { t: 0 };
  let procRef: WebContainerProcess | null = null;
  let exitPromiseRef: Promise<unknown> | null = null;

  activeServerListenerUnsub = wc.on("server-ready", (port, url) => {
    if (!finishedPerf && serverPhaseStart.t > 0) {
      perf.record("serverStartMs", performance.now() - serverPhaseStart.t);
      perf.finish();
      finishedPerf = true;
    }
    if (isStaticMode && procRef && exitPromiseRef && activeProcess === procRef) {
      activeStaticServer = {
        proc: procRef,
        exitPromise: exitPromiseRef,
        url,
        port,
      };
      activeStaticServerSeq = mySeq;
      activeStaticServerCallbacks = callbacks;
      activeProcess = null;
      activeProcessExit = null;
    }
    void ensureApiWorker(wc).catch(() => {});
    if (isCurrent()) {
      callbacks.onPhaseChange("server-ready", `Listening on port ${port}`);
      callbacks.onServerReady(url, port);
    }
  });

  let cmd: string;
  let args: string[];
  let directEnv: Record<string, string> | undefined;

  if (isStaticMode) {
    if (!staticScriptWritten) {
      await perf.measure("staticScriptMs", () =>
        wc.fs.writeFile(
          `${PROJECT_DIR}/__static_preview_server__.mjs`,
          STATIC_SERVER_SCRIPT
        )
      );
      staticScriptWritten = true;
    } else {
      perf.record("staticScriptMs", 0);
    }
    cmd = "node";
    args = ["__static_preview_server__.mjs"];
    callbacks.onOutput("$ starting static preview server...\n");
  } else {
    const resolved = resolveDirectRunCommand(files, trimmedCmd || "npm start");
    if (resolved) {
      cmd = resolved.cmd;
      args = resolved.args;
      directEnv = resolved.env;
    } else {
      [cmd, args] = splitCommand(trimmedCmd || "npm start");
    }
    callbacks.onOutput(`$ ${trimmedCmd || "npm start"}\n`);
  }

  callbacks.onPhaseChange("running", `Running "${trimmedCmd || "static"}"...`);
  serverPhaseStart.t = performance.now();
  const proc = await perf.measure("spawnMs", () =>
    wc.spawn(cmd, args, directEnv ? { cwd: PROJECT_DIR, env: directEnv } : { cwd: PROJECT_DIR })
  );
  procRef = proc;
  const exitPromise = proc.exit.catch(() => -1);
  exitPromiseRef = exitPromise;
  activeProcess = proc;
  activeProcessExit = exitPromise;

  proc.output.pipeTo(
    new WritableStream({
      write(data) {
        if (isCurrent()) callbacks.onOutput(stripAnsi(data));
      },
    })
  );

  const exitCode = await proc.exit;
  if (!finishedPerf) {
    perf.record("execMs", performance.now() - serverPhaseStart.t);
    perf.finish();
    finishedPerf = true;
  }
  if (activeProcess === proc) {
    activeProcess = null;
    activeProcessExit = null;
  }
  if (activeStaticServer?.proc === proc) {
    activeStaticServer = null;
  }
  if (isStaticMode) {
    if (activeStaticServerSeq === projectRunSeq) {
      activeStaticServerCallbacks?.onPhaseChange(
        exitCode === 0 ? "exited" : "error",
        `Process exited with code ${exitCode}`
      );
      activeStaticServerCallbacks?.onExit(exitCode);
      activeStaticServerCallbacks = null;
    }
  } else if (isCurrent()) {
    callbacks.onPhaseChange(
      exitCode === 0 ? "exited" : "error",
      `Process exited with code ${exitCode}`
    );
    callbacks.onExit(exitCode);
  }
}

export interface ApiPreviewRequest {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface ApiPreviewResponse {
  status: number;
  statusText: string;
  durationMs: number;
  sizeBytes: number;
  headers: Record<string, string>;
  body: string;
}

const API_WORKER_SCRIPT_PATH = "__api_worker__.mjs";
const API_READY_TOKEN = "__API_READY__";
const API_REQ_BEGIN_PREFIX = "__API_REQ_B__:";
const API_REQ_END_PREFIX = "__API_REQ_E__:";
const API_REQ_FILE_PREFIX = "__API_REQ_F__:";
const API_RES_BEGIN_PREFIX = "__API_RES_B__:";
const API_RES_END_PREFIX = "__API_RES_E__:";
const API_RES_FILE_PREFIX = "__API_RES_F__:";
const API_RES_LINE_PREFIX = "!API:";
const MAX_API_INLINE_REQ_B64 = 65_536;
const MAX_API_INLINE_RES_B64 = 32_768;

const API_WORKER_SCRIPT = `
import http from "node:http";
import fs from "node:fs";

const READY_TOKEN = ${JSON.stringify(API_READY_TOKEN)};
const REQ_BEGIN_PREFIX = ${JSON.stringify(API_REQ_BEGIN_PREFIX)};
const REQ_END_PREFIX = ${JSON.stringify(API_REQ_END_PREFIX)};
const REQ_FILE_PREFIX = ${JSON.stringify(API_REQ_FILE_PREFIX)};
const RES_BEGIN_PREFIX = ${JSON.stringify(API_RES_BEGIN_PREFIX)};
const RES_END_PREFIX = ${JSON.stringify(API_RES_END_PREFIX)};
const RES_FILE_PREFIX = ${JSON.stringify(API_RES_FILE_PREFIX)};
const RES_LINE_PREFIX = ${JSON.stringify(API_RES_LINE_PREFIX)};
const MAX_INLINE_RES_B64 = ${MAX_API_INLINE_RES_B64};

const keepAliveAgent = new http.Agent({
  keepAlive: true,
  maxSockets: 16,
  maxFreeSockets: 8,
});

function writeInlineFrame(reqId, json) {
  const b64 = Buffer.from(json, "utf8").toString("base64");
  let out = "\\n" + RES_BEGIN_PREFIX + reqId + "\\n";
  for (let i = 0; i < b64.length; i += 160) {
    out += RES_LINE_PREFIX + b64.slice(i, i + 160) + "\\n";
  }
  out += RES_END_PREFIX + reqId + "\\n";
  process.stdout.write(out);
}

function emitResponse(reqId, result) {
  const json = JSON.stringify(result);
  const byteLen = Buffer.byteLength(json, "utf8");
  if (Math.ceil(byteLen / 3) * 4 <= MAX_INLINE_RES_B64) {
    writeInlineFrame(reqId, json);
    return;
  }
  const resFile = "__api_res_" + reqId + ".json";
  fs.promises
    .writeFile(resFile, json, "utf8")
    .then(() => {
      process.stdout.write("\\n" + RES_FILE_PREFIX + reqId + "\\n");
    })
    .catch((err) => {
      writeInlineFrame(
        reqId,
        JSON.stringify({
          error: (err && err.message) || "Failed to write large response",
          durationMs: result.durationMs || 0,
        })
      );
    });
}

function dispatchRequest(reqId, reqSpec) {
  const start = Date.now();
  const normalizedPath = reqSpec.path.startsWith("/") ? reqSpec.path : "/" + reqSpec.path;
  const method = (reqSpec.method || "GET").toUpperCase();
  const headers = { ...(reqSpec.headers || {}) };
  const hasBody =
    reqSpec.body !== undefined &&
    reqSpec.body !== null &&
    reqSpec.body !== "" &&
    method !== "GET" &&
    method !== "HEAD";

  const bodyBuffer = hasBody ? Buffer.from(reqSpec.body, "utf8") : null;
  if (
    bodyBuffer &&
    !Object.keys(headers).some((k) => k.toLowerCase() === "content-length")
  ) {
    headers["Content-Length"] = String(bodyBuffer.length);
  }

  let settled = false;
  let canRetry = true;

  const settleOnce = (payload) => {
    if (settled) return;
    settled = true;
    emitResponse(reqId, payload);
  };

  const sendAttempt = () => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: reqSpec.port,
        path: normalizedPath,
        method,
        headers,
        agent: keepAliveAgent,
        timeout: 15000,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          const resHeaders = {};
          for (const [k, v] of Object.entries(res.headers)) {
            resHeaders[k] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
          }
          settleOnce({
            status: res.statusCode || 0,
            statusText: res.statusMessage || "",
            durationMs: Date.now() - start,
            sizeBytes: buf.length,
            headers: resHeaders,
            body: buf.toString("utf8"),
          });
        });
      }
    );

    req.on("timeout", () => {
      req.destroy(new Error("Request timed out after 15s"));
    });

    req.on("error", (err) => {
      if (canRetry && req.reusedSocket && !settled) {
        canRetry = false;
        sendAttempt();
        return;
      }
      settleOnce({
        error: (err && err.message) || "Request failed",
        durationMs: Date.now() - start,
      });
    });

    if (bodyBuffer) {
      req.write(bodyBuffer);
    }
    req.end();
  };

  sendAttempt();
}

let stdinBuf = "";
let activeReqId = null;
let activeReqChunks = [];

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  stdinBuf += chunk;
  const parts = stdinBuf.split(/[\\r\\n]+/);
  stdinBuf = parts.pop() ?? "";
  for (const part of parts) {
    const line = part.trim();
    if (!line) continue;

    if (activeReqId !== null) {
      if (line === REQ_END_PREFIX + activeReqId) {
        const reqId = activeReqId;
        const b64 = activeReqChunks.join("");
        activeReqId = null;
        activeReqChunks = [];
        try {
          const reqSpec = JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
          dispatchRequest(reqId, reqSpec);
        } catch (err) {
          emitResponse(reqId, {
            error: (err && err.message) || "Invalid request payload",
            durationMs: 0,
          });
        }
        continue;
      }
      if (line.startsWith(REQ_BEGIN_PREFIX)) {
        activeReqId = line.slice(REQ_BEGIN_PREFIX.length).trim();
        activeReqChunks = [];
        continue;
      }
      if (line.startsWith(">")) {
        activeReqChunks.push(line.slice(1));
      }
      continue;
    }

    if (line.startsWith(REQ_BEGIN_PREFIX)) {
      activeReqId = line.slice(REQ_BEGIN_PREFIX.length).trim();
      activeReqChunks = [];
      continue;
    }

    if (line.startsWith(REQ_FILE_PREFIX)) {
      const reqId = line.slice(REQ_FILE_PREFIX.length).trim();
      const reqFile = "__api_req_" + reqId + ".json";
      fs.promises
        .readFile(reqFile, "utf8")
        .then((raw) => {
          void fs.promises.unlink(reqFile).catch(() => {});
          dispatchRequest(reqId, JSON.parse(raw));
        })
        .catch((err) => {
          emitResponse(reqId, {
            error: (err && err.message) || "Failed to read request file",
            durationMs: 0,
          });
        });
    }
  }
});

process.stdout.write("\\n" + READY_TOKEN + "\\n");
`;

type ApiWorkerResult =
  | ApiPreviewResponse
  | { error: string; durationMs: number };

interface ApiWorker {
  proc: WebContainerProcess;
  send: (msg: string) => Promise<void>;
  pending: Map<
    string,
    {
      resolve: (res: ApiWorkerResult | null) => void;
      reject: (err: Error) => void;
    }
  >;
}

const apiScriptMounted = new WeakSet<WebContainer>();
let apiWorkerPromise: Promise<ApiWorker> | null = null;
let apiRequestCounter = 0;

function formatApiInlineRequest(reqId: string, reqB64: string): string {
  let out = `${API_REQ_BEGIN_PREFIX}${reqId}\n`;
  for (let i = 0; i < reqB64.length; i += 1024) {
    out += `>${reqB64.slice(i, i + 1024)}\n`;
  }
  out += `${API_REQ_END_PREFIX}${reqId}\n`;
  return out;
}

async function ensureApiWorker(wc: WebContainer): Promise<ApiWorker> {
  if (apiWorkerPromise) return apiWorkerPromise;

  apiWorkerPromise = (async () => {
    if (!apiScriptMounted.has(wc)) {
      await wc.fs.writeFile(API_WORKER_SCRIPT_PATH, API_WORKER_SCRIPT);
      apiScriptMounted.add(wc);
    }

    const proc = await wc.spawn("node", [API_WORKER_SCRIPT_PATH], {
      terminal: { cols: 200, rows: 30 },
    });
    const writer = proc.input.getWriter();
    let writeChain = Promise.resolve();
    const send = (msg: string): Promise<void> => {
      const next = writeChain.then(() => writer.write(msg));
      writeChain = next.catch(() => {});
      return next;
    };

    const pending = new Map<
      string,
      {
        resolve: (res: ApiWorkerResult | null) => void;
        reject: (err: Error) => void;
      }
    >();

    let resolveReady: (() => void) | null = null;
    const readyPromise = new Promise<void>((res) => {
      resolveReady = res;
    });

    let buffer = "";
    let activeResReqId: string | null = null;
    let activeResChunks: string[] = [];

    const finishResBlock = () => {
      if (activeResReqId === null) return;
      const b64 = activeResChunks.join("");
      const reqId = activeResReqId;
      activeResReqId = null;
      activeResChunks = [];
      const entry = pending.get(reqId);
      if (entry) {
        pending.delete(reqId);
        try {
          const parsed = JSON.parse(base64ToUtf8(b64)) as ApiWorkerResult;
          entry.resolve(parsed);
        } catch (err) {
          entry.reject(err instanceof Error ? err : new Error(String(err)));
        }
      }
    };

    void proc.output
      .pipeTo(
        new WritableStream({
          write(chunk) {
            buffer += chunk;
            const lines = buffer.split(/[\r\n]+/);
            buffer = lines.pop() ?? "";
            for (const rawLine of lines) {
              const line = (
                rawLine.indexOf("\x1b") !== -1 ? stripAnsi(rawLine) : rawLine
              ).trim();
              if (!line) continue;

              if (activeResReqId !== null) {
                if (line === `${API_RES_END_PREFIX}${activeResReqId}`) {
                  finishResBlock();
                  continue;
                }
                if (line.startsWith(API_RES_BEGIN_PREFIX)) {
                  activeResReqId = line.slice(API_RES_BEGIN_PREFIX.length).trim();
                  activeResChunks = [];
                  continue;
                }
                if (line.startsWith(API_RES_LINE_PREFIX)) {
                  activeResChunks.push(line.slice(API_RES_LINE_PREFIX.length));
                }
                continue;
              }

              if (line.startsWith(API_RES_BEGIN_PREFIX)) {
                activeResReqId = line.slice(API_RES_BEGIN_PREFIX.length).trim();
                activeResChunks = [];
                continue;
              }
              if (line.includes(API_READY_TOKEN)) {
                resolveReady?.();
                resolveReady = null;
                continue;
              }
              if (line.startsWith(API_RES_FILE_PREFIX)) {
                const reqId = line.slice(API_RES_FILE_PREFIX.length).trim();
                const entry = pending.get(reqId);
                if (entry) {
                  pending.delete(reqId);
                  entry.resolve(null);
                }
              }
            }
          },
        })
      )
      .catch(() => {});

    void proc.exit.then(() => {
      if (apiWorkerPromise) {
        for (const [, p] of pending) {
          p.reject(new Error("API worker exited unexpectedly"));
        }
        pending.clear();
        apiWorkerPromise = null;
      }
    });

    await Promise.race([
      readyPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 6000)),
    ]);

    return { proc, send, pending };
  })().catch((err) => {
    apiWorkerPromise = null;
    throw err;
  });

  return apiWorkerPromise;
}

/**
 * Executes an HTTP request directly inside the WebContainer against
 * `http://127.0.0.1:<port><path>`, bypassing browser CORS/COEP restrictions
 * so any Express/Fastify/Hono/Node API can be tested with all HTTP methods.
 */
export async function sendApiRequestInWebContainer(
  req: ApiPreviewRequest
): Promise<ApiPreviewResponse> {
  const perf = startPerfRun("api");
  const wc = await perf.measure("bootMs", () => getProjectContainer());

  const wasHot = apiWorkerPromise !== null;
  const worker = await perf.measure("writeScriptMs", () => ensureApiWorker(wc));
  if (wasHot) {
    perf.record("writeScriptMs", 0);
  }

  const reqId = `a${++apiRequestCounter}`;
  const reqB64 = utf8ToBase64(JSON.stringify(req));
  let stdinMsg: string;

  if (reqB64.length <= MAX_API_INLINE_REQ_B64) {
    perf.record("writeReqMs", 0);
    stdinMsg = formatApiInlineRequest(reqId, reqB64);
  } else {
    const reqFile = `__api_req_${reqId}.json`;
    await perf.measure("writeReqMs", () =>
      wc.fs.writeFile(reqFile, JSON.stringify(req))
    );
    stdinMsg = `${API_REQ_FILE_PREFIX}${reqId}\n`;
  }

  try {
    const inlineResult = await perf.measure("execMs", () =>
      new Promise<ApiWorkerResult | null>((resolve, reject) => {
        const timer = setTimeout(() => {
          worker.pending.delete(reqId);
          reject(new Error("Request timed out after 15s"));
        }, 16_000);

        worker.pending.set(reqId, {
          resolve: (res) => {
            clearTimeout(timer);
            resolve(res);
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          },
        });

        void worker.send(stdinMsg).catch((err) => {
          clearTimeout(timer);
          worker.pending.delete(reqId);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
      })
    );

    let parsed: ApiWorkerResult;
    if (inlineResult !== null) {
      perf.record("cleanupMs", 0);
      parsed = inlineResult;
    } else {
      const resFile = `__api_res_${reqId}.json`;
      const rawJson = await perf.measure("cleanupMs", async () => {
        const raw = await wc.fs.readFile(resFile, "utf-8");
        void wc.fs.rm(resFile, { force: true }).catch(() => {});
        return raw;
      });
      parsed = JSON.parse(rawJson) as ApiWorkerResult;
    }

    if ("error" in parsed) {
      throw new Error(parsed.error);
    }

    return parsed;
  } finally {
    perf.finish();
  }
}

