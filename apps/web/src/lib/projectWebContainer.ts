import {
  type FileSystemTree,
  type WebContainer,
  type WebContainerProcess,
} from "@webcontainer/api";
import {
  base64ToUtf8,
  bootSharedWebContainer,
  isWebContainerSupported,
  stripAnsi,
  utf8ToBase64,
} from "./webcontainerRunner";
import { startPerfRun } from "./webcontainerPerf";
import {
  computeCanonicalDepsHash,
  FAST_NPM_ENV,
  FAST_NPM_INSTALL_ARGS,
  flushPendingDepCacheSaves,
  restoreNodeModulesFromContainerCache,
  saveDepsToIndexedDb,
  stashNodeModules,
  tryRestoreDepsFromIndexedDb,
} from "./webcontainerDepCache";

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
let lastPkgModuleConfig: string | null = null;

const mountedFiles = new Map<string, string>();
const knownDirs = new Set<string>();
const pendingWrites = new Map<string, string>();
const pendingWriteTimers = new Map<string, ReturnType<typeof setTimeout>>();
const inFlightWrites = new Map<string, Promise<void>>();
const knownPortUrls = new Map<number, string>();
const portUrlListenerAttached = new WeakSet<WebContainer>();

async function getProjectContainer(): Promise<WebContainer> {
  const wc = await bootSharedWebContainer();
  if (!portUrlListenerAttached.has(wc)) {
    portUrlListenerAttached.add(wc);
    wc.on("server-ready", (port, url) => {
      knownPortUrls.set(port, url);
    });
  }
  return wc;
}

function getPackageModuleConfig(
  files: Array<{ path: string; content: string }>
): string | null {
  const pkg = files.find((f) => normalizeRelPath(f.path) === "package.json");
  if (!pkg) return null;
  try {
    const parsed = JSON.parse(pkg.content) as {
      type?: unknown;
      exports?: unknown;
      imports?: unknown;
    };
    return JSON.stringify({
      type: parsed.type ?? null,
      exports: parsed.exports ?? null,
      imports: parsed.imports ?? null,
    });
  } catch {
    return null;
  }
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
  return computeCanonicalDepsHash(pkg.content);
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
    const mountWork: Promise<unknown>[] = [
      wc.mount(buildFileSystemTree(normFiles), { mountPoint: PROJECT_DIR }),
    ];
    if (!projectWorkerScriptMounted.has(wc)) {
      mountWork.push(
        wc.fs
          .writeFile(PROJECT_WORKER_SCRIPT_PATH, PROJECT_WORKER_SCRIPT)
          .then(() => {
            projectWorkerScriptMounted.add(wc);
          })
      );
    }
    await Promise.all(mountWork);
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

const PROJECT_WORKER_SCRIPT_PATH = "__project_worker__.mjs";
const PW_READY_TOKEN = "__PW_READY__";
const PW_UNSUPPORTED_TOKEN = "__PW_UNSUPPORTED__";
const PW_LISTEN_PREFIX = "__PW_LISTEN__:";
const PW_DONE_PREFIX = "__PW_DONE__:";
const PW_STOPPED_PREFIX = "__PW_STOPPED__:";
const PW_REQ_BEGIN_PREFIX = "__PW_REQ_B__:";
const PW_REQ_END_PREFIX = "__PW_REQ_E__:";

const PROJECT_WORKER_SCRIPT = `
import path from "node:path";
import net from "node:net";
import vm from "node:vm";
import modulePkg, { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const READY_TOKEN = ${JSON.stringify(PW_READY_TOKEN)};
const UNSUPPORTED_TOKEN = ${JSON.stringify(PW_UNSUPPORTED_TOKEN)};
const LISTEN_PREFIX = ${JSON.stringify(PW_LISTEN_PREFIX)};
const DONE_PREFIX = ${JSON.stringify(PW_DONE_PREFIX)};
const STOPPED_PREFIX = ${JSON.stringify(PW_STOPPED_PREFIX)};
const REQ_BEGIN_PREFIX = ${JSON.stringify(PW_REQ_BEGIN_PREFIX)};
const REQ_END_PREFIX = ${JSON.stringify(PW_REQ_END_PREFIX)};

const origStdoutWrite = process.stdout.write.bind(process.stdout);
const origExit = process.exit.bind(process);
const origSetTimeout = globalThis.setTimeout;
const origClearTimeout = globalThis.clearTimeout;
const origSetInterval = globalThis.setInterval;
const origClearInterval = globalThis.clearInterval;

const registerHooksFn = modulePkg && modulePkg.registerHooks;
if (typeof registerHooksFn !== "function") {
  origStdoutWrite("\\n" + UNSUPPORTED_TOKEN + "\\n");
  origExit(0);
}

const baseCwd = process.cwd();
const absProjectDir = path.resolve(baseCwd, "project");
const projectUrlPrefix = pathToFileURL(absProjectDir).href + "/";
const projectRequire = createRequire(path.join(absProjectDir, "__wc_entry__.cjs"));

let currentEpoch = 0;

registerHooksFn({
  resolve(specifier, context, nextResolve) {
    const res = nextResolve(specifier, context);
    if (
      currentEpoch > 0 &&
      res &&
      typeof res.url === "string" &&
      res.url.startsWith(projectUrlPrefix) &&
      !res.url.includes("/node_modules/")
    ) {
      const cleanUrl = res.url.split("?")[0];
      return {
        ...res,
        url: cleanUrl + "?__wc_epoch=" + currentEpoch,
      };
    }
    return res;
  },
});

class ExitSignal extends Error {
  constructor(code) {
    super("EXIT_" + code);
    this.exitCode = code;
  }
}

let activeRun = null;
const activeServers = new Set();
const pendingTimers = new Set();
const activeIntervals = new Set();
const timerById = new Map();
const intervalById = new Map();

function checkIdle() {
  const run = activeRun;
  if (!run || !run.topLevelDone || run.finished) return;
  if (activeServers.size === 0 && pendingTimers.size === 0 && activeIntervals.size === 0) {
    void cleanupHandlesAndFinish(run, Number(process.exitCode) || 0, false);
  }
}

const origServerListen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...args) {
  const srv = this;
  if (activeRun && !activeServers.has(srv)) {
    activeServers.add(srv);
    const runAtListen = activeRun;
    srv.once("close", () => {
      activeServers.delete(srv);
      queueMicrotask(checkIdle);
    });
    srv.once("error", () => {
      if (!srv.listening) {
        activeServers.delete(srv);
        queueMicrotask(checkIdle);
      }
    });
    srv.once("listening", () => {
      const addr = srv.address();
      const port = addr && typeof addr === "object" ? addr.port : null;
      if (activeRun === runAtListen && !runAtListen.finished && port) {
        origStdoutWrite("\\n" + LISTEN_PREFIX + runAtListen.runId + ":" + port + "\\n");
      }
    });
  }
  return origServerListen.apply(this, args);
};

globalThis.setTimeout = function (fn, delay, ...args) {
  if (!activeRun || activeRun.finished || typeof fn !== "function") {
    return origSetTimeout.call(globalThis, fn, delay, ...args);
  }
  let id;
  const entry = {
    get id() {
      return id;
    },
    unrefd: false,
  };
  const wrapped = (...cbArgs) => {
    pendingTimers.delete(entry);
    if (id !== undefined) timerById.delete(id);
    try {
      return fn(...cbArgs);
    } finally {
      queueMicrotask(checkIdle);
    }
  };
  id = origSetTimeout.call(globalThis, wrapped, delay, ...args);
  pendingTimers.add(entry);
  timerById.set(id, entry);
  if (id && typeof id === "object") {
    if (typeof id.unref === "function") {
      const origUnref = id.unref.bind(id);
      id.unref = () => {
        entry.unrefd = true;
        pendingTimers.delete(entry);
        queueMicrotask(checkIdle);
        return origUnref();
      };
    }
    if (typeof id.ref === "function") {
      const origRef = id.ref.bind(id);
      id.ref = () => {
        if (entry.unrefd) {
          entry.unrefd = false;
          pendingTimers.add(entry);
        }
        return origRef();
      };
    }
  }
  return id;
};

globalThis.clearTimeout = function (id) {
  const entry = timerById.get(id);
  if (entry) {
    timerById.delete(id);
    pendingTimers.delete(entry);
    queueMicrotask(checkIdle);
  }
  return origClearTimeout.call(globalThis, id);
};

globalThis.setInterval = function (fn, delay, ...args) {
  if (!activeRun || activeRun.finished || typeof fn !== "function") {
    return origSetInterval.call(globalThis, fn, delay, ...args);
  }
  let id;
  const entry = {
    get id() {
      return id;
    },
    unrefd: false,
  };
  id = origSetInterval.call(globalThis, fn, delay, ...args);
  activeIntervals.add(entry);
  intervalById.set(id, entry);
  if (id && typeof id === "object") {
    if (typeof id.unref === "function") {
      const origUnref = id.unref.bind(id);
      id.unref = () => {
        entry.unrefd = true;
        activeIntervals.delete(entry);
        queueMicrotask(checkIdle);
        return origUnref();
      };
    }
    if (typeof id.ref === "function") {
      const origRef = id.ref.bind(id);
      id.ref = () => {
        if (entry.unrefd) {
          entry.unrefd = false;
          activeIntervals.add(entry);
        }
        return origRef();
      };
    }
  }
  return id;
};

globalThis.clearInterval = function (id) {
  const entry = intervalById.get(id);
  if (entry) {
    intervalById.delete(id);
    activeIntervals.delete(entry);
    queueMicrotask(checkIdle);
  }
  return origClearInterval.call(globalThis, id);
};

function restoreRunGlobals(run) {
  process.exit = origExit;
  process.exitCode = 0;
  if (run.savedEnv) {
    for (const [k, prev] of Object.entries(run.savedEnv)) {
      if (prev === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = prev;
      }
    }
  }
}

async function cleanupHandlesAndFinish(run, exitCode, emitStopped) {
  if (run.finished) return;
  if (run.finishingPromise) {
    await run.finishingPromise;
    return;
  }

  run.finishingPromise = (async () => {
    run.finished = true;
    if (activeRun === run) activeRun = null;

    for (const entry of [...pendingTimers]) {
      origClearTimeout.call(globalThis, entry.id);
      timerById.delete(entry.id);
    }
    pendingTimers.clear();

    for (const entry of [...activeIntervals]) {
      origClearInterval.call(globalThis, entry.id);
      intervalById.delete(entry.id);
    }
    activeIntervals.clear();

    const srvs = [...activeServers];
    activeServers.clear();
    if (srvs.length > 0) {
      await Promise.race([
        Promise.all(
          srvs.map(
            (srv) =>
              new Promise((resolve) => {
                try {
                  if (!srv.listening) {
                    resolve();
                    return;
                  }
                  if (typeof srv.closeAllConnections === "function") {
                    srv.closeAllConnections();
                  }
                  srv.close(() => resolve());
                } catch {
                  resolve();
                }
              })
          )
        ),
        new Promise((resolve) => origSetTimeout.call(globalThis, resolve, 800)),
      ]);
    }

    restoreRunGlobals(run);
    origStdoutWrite("\\n" + DONE_PREFIX + run.runId + ":" + exitCode + "\\n");
    if (emitStopped) {
      origStdoutWrite("\\n" + STOPPED_PREFIX + run.runId + "\\n");
    }
  })();

  await run.finishingPromise;
}

process.on("uncaughtException", (err) => {
  if (err instanceof ExitSignal) return;
  const run = activeRun;
  if (run && !run.finished) {
    const msg = err && err.stack ? err.stack : String(err);
    process.stderr.write(msg + "\\n");
    void cleanupHandlesAndFinish(run, 1, false);
  }
});

process.on("unhandledRejection", (reason) => {
  if (reason instanceof ExitSignal) return;
  const run = activeRun;
  if (run && !run.finished) {
    const msg = reason && reason.stack ? reason.stack : String(reason);
    process.stderr.write(msg + "\\n");
    void cleanupHandlesAndFinish(run, 1, false);
  }
});

function clearUserRequireCache() {
  const cache = projectRequire.cache;
  if (!cache) return;
  for (const key of Object.keys(cache)) {
    if (key.startsWith(absProjectDir) && !key.includes("/node_modules/")) {
      delete cache[key];
    }
  }
}

async function handleRun(job) {
  if (activeRun && !activeRun.finished) {
    await cleanupHandlesAndFinish(activeRun, 0, true);
  }

  currentEpoch += 1;
  clearUserRequireCache();

  const savedEnv = {};
  if (job.env && typeof job.env === "object") {
    for (const [k, v] of Object.entries(job.env)) {
      savedEnv[k] = Object.prototype.hasOwnProperty.call(process.env, k)
        ? process.env[k]
        : undefined;
      process.env[k] = String(v);
    }
  }

  const run = {
    runId: job.runId,
    topLevelDone: false,
    finished: false,
    finishingPromise: null,
    savedEnv,
  };
  activeRun = run;

  process.chdir(absProjectDir);
  process.exitCode = 0;
  process.exit = (code = 0) => {
    const numeric = Number(code) || 0;
    if (!run.finished) {
      void cleanupHandlesAndFinish(run, numeric, false);
    }
    throw new ExitSignal(numeric);
  };

  try {
    if (job.kind === "eval") {
      const evalFilename = path.join(absProjectDir, "__wc_eval__.cjs");
      process.argv = ["node", "-e", ...(job.args || [])];
      const evalReq = createRequire(evalFilename);
      const wrappedCode = "(function(require, __filename, __dirname) {\\n" + String(job.code || "") + "\\n})";
      const fn = vm.runInThisContext(wrappedCode, { filename: evalFilename });
      fn(evalReq, evalFilename, absProjectDir);
    } else {
      const absEntry = path.resolve(absProjectDir, String(job.entryPath || "index.js"));
      process.argv = ["node", absEntry, ...(job.args || [])];
      const entryUrl = pathToFileURL(absEntry).href + "?__wc_epoch=" + currentEpoch;
      await import(entryUrl);
    }

    run.topLevelDone = true;
    if (!run.finished) {
      if (activeServers.size === 0 && pendingTimers.size === 0 && activeIntervals.size === 0) {
        await cleanupHandlesAndFinish(run, Number(process.exitCode) || 0, false);
      }
    }
  } catch (err) {
    if (err instanceof ExitSignal) {
      if (!run.finished) {
        await cleanupHandlesAndFinish(run, err.exitCode, false);
      }
    } else if (!run.finished) {
      const msg = err && err.stack ? err.stack : String(err);
      process.stderr.write(msg + "\\n");
      await cleanupHandlesAndFinish(run, 1, false);
    }
  }
}

let pendingQueue = Promise.resolve();
let stdinBuf = "";
let activeReqId = null;
let activeReqChunks = [];

function dispatchControlMsg(msg) {
  if (msg.type === "stop") {
    const run = activeRun;
    if (run && run.runId === msg.runId && !run.finished) {
      void cleanupHandlesAndFinish(run, 0, true);
    } else if (run && run.runId === msg.runId && run.finishingPromise) {
      void run.finishingPromise.then(() => {
        origStdoutWrite("\\n" + STOPPED_PREFIX + msg.runId + "\\n");
      });
    } else {
      origStdoutWrite("\\n" + STOPPED_PREFIX + msg.runId + "\\n");
    }
    return;
  }
  if (msg.type === "run") {
    pendingQueue = pendingQueue.then(() => handleRun(msg)).catch((err) => {
      const reason = err && err.stack ? err.stack : String(err);
      process.stderr.write(reason + "\\n");
      origStdoutWrite("\\n" + DONE_PREFIX + msg.runId + ":1\\n");
    });
  }
}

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
        const b64 = activeReqChunks.join("");
        activeReqId = null;
        activeReqChunks = [];
        try {
          const msg = JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
          dispatchControlMsg(msg);
        } catch {
          // ignore malformed control frame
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
    }
  }
});

origStdoutWrite("\\n" + READY_TOKEN + "\\n");
`;

interface ProjectWorker {
  proc: WebContainerProcess;
  send: (msg: string) => Promise<void>;
}

interface ActiveWorkerRun {
  runId: string;
  onOutput: (chunk: string) => void;
  onListen: (port: number) => void;
  resolveDone: (exitCode: number) => void;
  donePromise: Promise<number>;
}

const projectWorkerScriptMounted = new WeakSet<WebContainer>();
let projectWorkerPromise: Promise<ProjectWorker> | null = null;
let projectWorkerSupported = true;
let projectWorkerLoadedUserCode = false;
let projectWorkerRunCounter = 0;
let activeWorkerRun: ActiveWorkerRun | null = null;
const stopWaiters = new Map<string, () => void>();

function formatProjectWorkerRequest(reqId: string, payload: unknown): string {
  const b64 = utf8ToBase64(JSON.stringify(payload));
  let out = `${PW_REQ_BEGIN_PREFIX}${reqId}\n`;
  for (let i = 0; i < b64.length; i += 1024) {
    out += `>${b64.slice(i, i + 1024)}\n`;
  }
  out += `${PW_REQ_END_PREFIX}${reqId}\n`;
  return out;
}

function resetProjectWorker(): void {
  const existing = projectWorkerPromise;
  projectWorkerPromise = null;
  projectWorkerLoadedUserCode = false;

  if (activeWorkerRun) {
    const active = activeWorkerRun;
    activeWorkerRun = null;
    active.resolveDone(0);
  }
  for (const [, res] of stopWaiters) {
    res();
  }
  stopWaiters.clear();

  if (existing) {
    existing
      .then((w) => {
        try {
          w.proc.kill();
        } catch {
          // ignore
        }
      })
      .catch(() => {});
  }
}

async function ensureProjectWorker(wc: WebContainer): Promise<ProjectWorker> {
  if (!projectWorkerSupported) {
    throw new Error("Project worker unsupported");
  }
  if (projectWorkerPromise) return projectWorkerPromise;

  projectWorkerPromise = (async () => {
    if (!projectWorkerScriptMounted.has(wc)) {
      await wc.fs.writeFile(PROJECT_WORKER_SCRIPT_PATH, PROJECT_WORKER_SCRIPT);
      projectWorkerScriptMounted.add(wc);
    }

    const proc = await wc.spawn("node", [PROJECT_WORKER_SCRIPT_PATH], {
      terminal: { cols: 200, rows: 30 },
    });
    const writer = proc.input.getWriter();
    let writeChain = Promise.resolve();
    const send = (msg: string): Promise<void> => {
      const next = writeChain.then(() => writer.write(msg));
      writeChain = next.catch(() => {});
      return next;
    };

    let resolveReady: (() => void) | null = null;
    const readyPromise = new Promise<void>((res) => {
      resolveReady = res;
    });

    let lineBuf = "";
    let suppressingEchoedReq = false;
    const forwardText = (text: string) => {
      if (!text) return;
      const run = activeWorkerRun;
      if (run) {
        run.onOutput(text.indexOf("\x1b") !== -1 ? stripAnsi(text) : text);
      }
    };

    void proc.output
      .pipeTo(
        new WritableStream({
          write(chunk) {
            lineBuf += chunk;
            let searchFrom = 0;
            let outBatch = "";

            while (true) {
              const nlIdx = lineBuf.indexOf("\n", searchFrom);
              if (nlIdx === -1) break;
              const rawLineWithCr = lineBuf.slice(searchFrom, nlIdx);
              searchFrom = nlIdx + 1;
              const rawNoCr = rawLineWithCr.endsWith("\r")
                ? rawLineWithCr.slice(0, -1)
                : rawLineWithCr;
              const clean = (
                rawNoCr.indexOf("\x1b") !== -1 ? stripAnsi(rawNoCr) : rawNoCr
              ).trim();

              if (suppressingEchoedReq) {
                if (clean.startsWith(PW_REQ_END_PREFIX)) {
                  suppressingEchoedReq = false;
                }
                continue;
              }
              if (clean.startsWith(PW_REQ_BEGIN_PREFIX)) {
                suppressingEchoedReq = true;
                continue;
              }
              if (clean === PW_READY_TOKEN) {
                resolveReady?.();
                resolveReady = null;
                continue;
              }
              if (clean === PW_UNSUPPORTED_TOKEN) {
                projectWorkerSupported = false;
                resolveReady?.();
                resolveReady = null;
                continue;
              }
              if (clean.startsWith(PW_LISTEN_PREFIX)) {
                const rest = clean.slice(PW_LISTEN_PREFIX.length).trim();
                const colon = rest.indexOf(":");
                if (colon > 0) {
                  const rId = rest.slice(0, colon);
                  const port = Number(rest.slice(colon + 1));
                  if (
                    activeWorkerRun &&
                    activeWorkerRun.runId === rId &&
                    Number.isFinite(port)
                  ) {
                    activeWorkerRun.onListen(port);
                  }
                }
                continue;
              }
              if (clean.startsWith(PW_STOPPED_PREFIX)) {
                const rId = clean.slice(PW_STOPPED_PREFIX.length).trim();
                const stopRes = stopWaiters.get(rId);
                if (stopRes) {
                  stopWaiters.delete(rId);
                  stopRes();
                }
                continue;
              }
              if (clean.startsWith(PW_DONE_PREFIX)) {
                const rest = clean.slice(PW_DONE_PREFIX.length).trim();
                const colon = rest.indexOf(":");
                if (colon > 0) {
                  const rId = rest.slice(0, colon);
                  const code = Number(rest.slice(colon + 1)) || 0;
                  if (outBatch) {
                    forwardText(outBatch);
                    outBatch = "";
                  }
                  if (activeWorkerRun && activeWorkerRun.runId === rId) {
                    const finished = activeWorkerRun;
                    activeWorkerRun = null;
                    finished.resolveDone(code);
                  }
                }
                continue;
              }

              outBatch += `${rawNoCr}\n`;
            }

            lineBuf = lineBuf.slice(searchFrom);
            if (lineBuf && !suppressingEchoedReq) {
              const trimmedPartial = lineBuf.trimStart();
              const couldBeMarker =
                trimmedPartial.startsWith("_") ||
                trimmedPartial.startsWith(">") ||
                lineBuf.endsWith("\r");
              if (!couldBeMarker) {
                outBatch += lineBuf;
                lineBuf = "";
              }
            }

            if (outBatch) {
              forwardText(outBatch);
            }
          },
        })
      )
      .catch(() => {});

    void proc.exit.then(() => {
      projectWorkerLoadedUserCode = false;
      if (projectWorkerPromise) {
        projectWorkerPromise = null;
      }
      if (activeWorkerRun) {
        const finished = activeWorkerRun;
        activeWorkerRun = null;
        finished.resolveDone(1);
      }
      for (const [, res] of stopWaiters) {
        res();
      }
      stopWaiters.clear();
    });

    await Promise.race([
      readyPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 25000)),
    ]);

    if (!projectWorkerSupported) {
      throw new Error("Project worker unsupported");
    }

    return { proc, send };
  })().catch((err) => {
    projectWorkerPromise = null;
    projectWorkerLoadedUserCode = false;
    throw err;
  });

  return projectWorkerPromise;
}

async function stopActiveWorkerRun(): Promise<void> {
  const run = activeWorkerRun;
  if (!run || !projectWorkerPromise) {
    activeWorkerRun = null;
    return;
  }

  try {
    const worker = await projectWorkerPromise;
    const stopId = `stop_${run.runId}`;
    const stoppedPromise = new Promise<void>((resolve) => {
      stopWaiters.set(run.runId, resolve);
    });
    await worker.send(
      formatProjectWorkerRequest(stopId, { type: "stop", runId: run.runId })
    );
    const timedOut = await Promise.race([
      Promise.all([run.donePromise, stoppedPromise]).then(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 2000)),
    ]);
    if (timedOut) {
      stopWaiters.delete(run.runId);
      resetProjectWorker();
    }
  } catch {
    resetProjectWorker();
  }
}

async function stopActiveProcesses(keepStaticServer: boolean): Promise<void> {
  if (activeServerListenerUnsub) {
    activeServerListenerUnsub();
    activeServerListenerUnsub = null;
  }

  const exitWaits: Promise<unknown>[] = [];

  if (activeWorkerRun) {
    exitWaits.push(stopActiveWorkerRun());
  }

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
      new Promise<void>((resolve) => setTimeout(resolve, 2100)),
    ]);
  }
}

export async function stopProjectExecution(): Promise<void> {
  await Promise.all([
    stopActiveProcesses(false),
    flushPendingDepCacheSaves(1500),
  ]);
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

  await perf.measure("syncMs", async () => {
    if (warmMountPromise) {
      await warmMountPromise.catch(() => {});
    }
    await syncProjectFiles(wc, files, {
      deleteMissing: false,
      removeNodeModules: false,
    });
  });

  const trimmed = commandLine.trim();
  if (!trimmed) {
    perf.finish();
    return { exitCode: 0 };
  }

  const [cmd, args] = splitCommand(trimmed);
  onOutput(`$ ${trimmed}\n`);

  const workerCmdSpec = (() => {
    if (activeWorkerRun !== null || !projectWorkerSupported || cmd !== "node") {
      return null;
    }
    if (args.length >= 2 && args[0] === "-e") {
      const evalCode = args[1];
      if (/(?:^|[^\w$.])(?:import|export|await)\b/.test(evalCode)) {
        return null;
      }
      return { kind: "eval" as const, code: evalCode, args: args.slice(2) };
    }
    if (args.length >= 1 && !args[0].startsWith("-")) {
      return { kind: "file" as const, entryPath: args[0], args: args.slice(1) };
    }
    return null;
  })();

  const exitCode = await perf.measure("execMs", async () => {
    if (workerCmdSpec) {
      try {
        const worker = await ensureProjectWorker(wc);
        const runId = `pw${++projectWorkerRunCounter}`;
        let resolveDone!: (code: number) => void;
        const donePromise = new Promise<number>((res) => {
          resolveDone = res;
        });
        activeWorkerRun = {
          runId,
          onOutput,
          onListen: () => {},
          resolveDone,
          donePromise,
        };
        projectWorkerLoadedUserCode = true;
        await worker.send(
          formatProjectWorkerRequest(runId, {
            type: "run",
            runId,
            ...workerCmdSpec,
          })
        );
        return await donePromise;
      } catch {
        // Fall through to wc.spawn
      }
    }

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
    if (projectWorkerLoadedUserCode) {
      resetProjectWorker();
    }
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

let warmMountPromise: Promise<void> | null = null;
let hasRunProjectOnce = false;

/**
 * Pre-warms the shared WebContainer VM, initializes the project VFS directory
 * and initial files, and spawns the persistent project Node worker in the background
 * so clicking Run launches immediately.
 */
export function warmProjectWebContainer(
  files?: Array<{ path: string; content: string }>
): void {
  if (!isWebContainerSupported().supported) return;
  void (async () => {
    try {
      const wc = await getProjectContainer();
      if (!projectDirInitialized && !hasRunProjectOnce && !warmMountPromise) {
        const task = syncProjectFiles(wc, files ?? [], {
          deleteMissing: false,
          removeNodeModules: false,
        })
          .then(() => {})
          .finally(() => {
            if (warmMountPromise === task) {
              warmMountPromise = null;
            }
          });
        warmMountPromise = task;
      }
      if (warmMountPromise) {
        await warmMountPromise;
      }
      void ensureProjectWorker(wc).catch(() => {});
    } catch {
      // Surface errors only when the user explicitly clicks Run
    }
  })();
}

export async function runProjectInWebContainer(
  files: Array<{ path: string; content: string }>,
  runCommand: string,
  callbacks: ProjectRunCallbacks
): Promise<void> {
  hasRunProjectOnce = true;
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

  if (warmMountPromise) {
    await warmMountPromise.catch(() => {});
  }

  callbacks.onPhaseChange("mounting", "Mounting project files...");
  const depsSignature = getPackageDepsSignature(files);
  const canReuseNodeModules =
    depsSignature !== null && depsSignature === lastInstalledDepsSignature;
  const nextModuleConfig = getPackageModuleConfig(files);

  if (
    projectWorkerLoadedUserCode &&
    ((!canReuseNodeModules && lastInstalledDepsSignature !== null) ||
      nextModuleConfig !== lastPkgModuleConfig)
  ) {
    resetProjectWorker();
  }
  lastPkgModuleConfig = nextModuleConfig;

  let stashedPrev = false;
  if (!canReuseNodeModules) {
    const prevDepsHash = lastInstalledDepsSignature;
    lastInstalledDepsSignature = null;
    if (prevDepsHash) {
      stashedPrev = await stashNodeModules(wc, PROJECT_DIR, prevDepsHash);
    }
  }

  const syncMetrics = await syncProjectFiles(wc, files, {
    deleteMissing: true,
    removeNodeModules: !canReuseNodeModules && !stashedPrev,
  });
  perf.record("cleanupMs", syncMetrics.cleanupMs);
  perf.record("mountMs", syncMetrics.mountMs);

  if (depsSignature && !canReuseNodeModules) {
    const containerHit = await perf.measure("depCacheMs", () =>
      restoreNodeModulesFromContainerCache(wc, PROJECT_DIR, depsSignature)
    );
    if (containerHit) {
      perf.record("npmInstallMs", 0);
      lastInstalledDepsSignature = depsSignature;
    } else {
      const idbTier = await perf.measure("idbRestoreMs", () =>
        tryRestoreDepsFromIndexedDb(wc, PROJECT_DIR, depsSignature)
      );
      if (idbTier === "snapshot") {
        perf.record("npmInstallMs", 0);
        lastInstalledDepsSignature = depsSignature;
      } else {
        callbacks.onPhaseChange(
          "installing",
          "Installing dependencies (npm install)..."
        );
        callbacks.onOutput("$ npm install\n");
        const installExit = await perf.measure("npmInstallMs", async () => {
          const installProc = await wc.spawn("npm", FAST_NPM_INSTALL_ARGS, {
            cwd: PROJECT_DIR,
            env: FAST_NPM_ENV,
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
        void saveDepsToIndexedDb(wc, PROJECT_DIR, depsSignature);
        void ensureApiWorker(wc).catch(() => {});
      }
    }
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

  const canUseProjectWorker =
    !isStaticMode &&
    projectWorkerSupported &&
    cmd === "node" &&
    args.length >= 1 &&
    !args[0].startsWith("-");

  if (canUseProjectWorker) {
    try {
      const worker = await perf.measure("spawnMs", () =>
        ensureProjectWorker(wc)
      );
      callbacks.onPhaseChange(
        "running",
        `Running "${trimmedCmd || "static"}"...`
      );
      serverPhaseStart.t = performance.now();

      const runId = `pw${++projectWorkerRunCounter}`;
      let resolveDone!: (code: number) => void;
      const donePromise = new Promise<number>((res) => {
        resolveDone = res;
      });

      let emittedServerReady = false;
      let listenFallbackTimer: ReturnType<typeof setTimeout> | null = null;

      const emitServerReadyOnce = (port: number, url: string) => {
        if (emittedServerReady) return;
        emittedServerReady = true;
        if (listenFallbackTimer !== null) {
          clearTimeout(listenFallbackTimer);
          listenFallbackTimer = null;
        }
        if (!finishedPerf && serverPhaseStart.t > 0) {
          perf.record("serverStartMs", performance.now() - serverPhaseStart.t);
          perf.finish();
          finishedPerf = true;
        }
        void ensureApiWorker(wc).catch(() => {});
        if (isCurrent()) {
          callbacks.onPhaseChange("server-ready", `Listening on port ${port}`);
          callbacks.onServerReady(url, port);
        }
      };

      activeServerListenerUnsub = wc.on("server-ready", (port, url) => {
        emitServerReadyOnce(port, url);
      });

      activeWorkerRun = {
        runId,
        onOutput: (chunk) => {
          if (isCurrent()) callbacks.onOutput(chunk);
        },
        onListen: (port) => {
          if (emittedServerReady) return;
          const cachedUrl = knownPortUrls.get(port);
          if (cachedUrl) {
            if (listenFallbackTimer !== null) clearTimeout(listenFallbackTimer);
            listenFallbackTimer = setTimeout(() => {
              listenFallbackTimer = null;
              if (!emittedServerReady && activeWorkerRun?.runId === runId) {
                emitServerReadyOnce(port, cachedUrl);
              }
            }, 60);
          }
        },
        resolveDone,
        donePromise,
      };

      projectWorkerLoadedUserCode = true;
      await worker.send(
        formatProjectWorkerRequest(runId, {
          type: "run",
          runId,
          kind: "file",
          entryPath: args[0],
          args: args.slice(1),
          env: directEnv,
        })
      );

      const exitCode = await donePromise;
      if (listenFallbackTimer !== null) {
        clearTimeout(listenFallbackTimer);
        listenFallbackTimer = null;
      }
      if (!finishedPerf) {
        perf.record("execMs", performance.now() - serverPhaseStart.t);
        perf.finish();
        finishedPerf = true;
      }
      if (isCurrent()) {
        callbacks.onPhaseChange(
          exitCode === 0 ? "exited" : "error",
          `Process exited with code ${exitCode}`
        );
        callbacks.onExit(exitCode);
      }
      return;
    } catch {
      if (activeServerListenerUnsub) {
        activeServerListenerUnsub();
        activeServerListenerUnsub = null;
      }
      // Fall through to wc.spawn
    }
  }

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
      new Promise<void>((resolve) => setTimeout(resolve, 25000)),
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

