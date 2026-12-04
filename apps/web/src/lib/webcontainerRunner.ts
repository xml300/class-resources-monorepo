import { WebContainer, type WebContainerProcess } from "@webcontainer/api";
import type { ChallengeWorkspaceFile } from "./challengeParser";
import { startPerfRun } from "./webcontainerPerf";
import {
  computeCanonicalDepsHash,
  FAST_NPM_ENV,
  FAST_NPM_INSTALL_ARGS,
  preopenDepCacheDb,
  restoreNodeModulesFromContainerCache,
  saveDepsToIndexedDb,
  stashNodeModules,
  tryRestoreDepsFromIndexedDb,
} from "./webcontainerDepCache";

export type RunnerStatus = "idle" | "booting" | "installing" | "running" | "ready" | "error";

export interface TestCaseResult {
  name: string;
  passed: boolean;
  durationMs?: number;
  error?: string;
}

export interface ExecutionResult {
  mode: "run" | "sample-test" | "attempt";
  exitCode: number;
  passed: boolean;
  stdout: string;
  tests: TestCaseResult[];
  passedCount: number;
  failedCount: number;
  durationMs: number;
  timedOut: boolean;
  error?: string;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const WORKSPACE_DIR = "workspace";
const RUNS_DIR = `${WORKSPACE_DIR}/.runs`;
const DONE_PREFIX = "__WC_DONE__:";
const READY_TOKEN = "__WC_READY__";
const REQ_BEGIN_PREFIX = "__WC_REQ_B__:";
const REQ_END_PREFIX = "__WC_REQ_E__:";
const RES_BEGIN_PREFIX = "__WC_RES_B__:";
const RES_END_PREFIX = "__WC_RES_E__:";
const RES_LINE_PREFIX = "!WC:";
const MAX_INLINE_REQ_B64 = 65_536;
const MAX_INLINE_RES_B64 = 32_768;

let bootPromise: Promise<WebContainer> | null = null;
let installedDepsHash: string | null = null;
let lastPackageJson: string | null = null;
let runCounter = 0;
const baseWorkspaceMounted = new WeakSet<WebContainer>();
const sentFixtureHashes = new Set<string>();

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function utf8ToBase64(str: string): string {
  const bytes = textEncoder.encode(str);
  if (bytes.length <= 0x8000) {
    return btoa(String.fromCharCode(...bytes));
  }
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return btoa(chunks.join(""));
}

export function base64ToUtf8(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return textDecoder.decode(bytes);
}

function hashFixtures(files: Array<{ path: string; content: string }>): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < files.length; i++) {
    const p = files[i].path;
    const c = files[i].content;
    for (let j = 0; j < p.length; j++) {
      const ch = p.charCodeAt(j);
      h1 = Math.imul(h1 ^ ch, 0x01000193);
      h2 = Math.imul(h2 ^ ch, 0x85ebca6b);
    }
    h1 = Math.imul(h1 ^ 0xff, 0x01000193);
    h2 = Math.imul(h2 ^ 0xff, 0x85ebca6b);
    for (let j = 0; j < c.length; j++) {
      const ch = c.charCodeAt(j);
      h1 = Math.imul(h1 ^ ch, 0x01000193);
      h2 = Math.imul(h2 ^ ch, 0x85ebca6b);
    }
    h1 = Math.imul(h1 ^ 0xfe, 0x01000193);
    h2 = Math.imul(h2 ^ 0xfe, 0x85ebca6b);
  }
  return `${files.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

function formatInlineRequest(runKey: string, reqB64: string): string {
  let out = `${REQ_BEGIN_PREFIX}${runKey}\n`;
  for (let i = 0; i < reqB64.length; i += 1024) {
    out += `>${reqB64.slice(i, i + 1024)}\n`;
  }
  out += `${REQ_END_PREFIX}${runKey}\n`;
  return out;
}

interface WorkerResultFile {
  exitCode: number;
  stdout: string;
  tests?: TestCaseResult[];
  error?: string;
  needFixtures?: boolean;
}

interface HotWorker {
  proc: WebContainerProcess;
  writer: WritableStreamDefaultWriter<string>;
  pending: Map<
    string,
    {
      resolve: (res: WorkerResultFile | null) => void;
      reject: (err: Error) => void;
    }
  >;
}

let workerPromise: Promise<HotWorker> | null = null;

// Strip ANSI escape codes from terminal output
// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /\x1B\[[0-9;]*[A-Za-z]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, "");
}

export function isWebContainerSupported(): {
  supported: boolean;
  reason?: string;
} {
  if (typeof window === "undefined") {
    return { supported: false, reason: "Browser environment required." };
  }
  if (!window.crossOriginIsolated) {
    return {
      supported: false,
      reason:
        "Cross-Origin Isolation (COOP/COEP) is not enabled in this browser context. Reload the page or open it directly in a modern browser.",
    };
  }
  if (typeof SharedArrayBuffer === "undefined") {
    return {
      supported: false,
      reason: "SharedArrayBuffer is unavailable in this browser.",
    };
  }
  return { supported: true };
}

/**
 * Lightweight, repeatable `node:test`-compatible harness that runs in-process
 * inside the persistent Node.js worker without hitting Node's single-use root
 * test runner limitation.
 */
const TEST_HARNESS_SCRIPT = `
let queue = [];
let suitePrefix = [];
let beforeHooks = [];
let afterHooks = [];
let beforeEachHooks = [];
let afterEachHooks = [];

export function __resetHarness__() {
  queue = [];
  suitePrefix = [];
  beforeHooks = [];
  afterHooks = [];
  beforeEachHooks = [];
  afterEachHooks = [];
}

function registerTest(name, optsOrFn, maybeFn) {
  const fn = typeof optsOrFn === "function" ? optsOrFn : maybeFn;
  const opts = typeof optsOrFn === "object" && optsOrFn ? optsOrFn : {};
  if (typeof fn !== "function") return;
  const fullName = suitePrefix.length > 0 ? [...suitePrefix, name].join(" > ") : String(name);
  queue.push({ name: fullName, fn, skip: Boolean(opts.skip || opts.todo) });
}

export function test(name, optsOrFn, maybeFn) {
  registerTest(name, optsOrFn, maybeFn);
}
test.skip = (name) => {
  queue.push({ name: String(name), fn: () => {}, skip: true });
};
test.todo = test.skip;

export const it = test;

export function describe(name, fn) {
  suitePrefix.push(String(name));
  try {
    fn();
  } finally {
    suitePrefix.pop();
  }
}

export function before(fn) {
  beforeHooks.push(fn);
}
export function after(fn) {
  afterHooks.push(fn);
}
export function beforeEach(fn) {
  beforeEachHooks.push(fn);
}
export function afterEach(fn) {
  afterEachHooks.push(fn);
}

export async function __runAll__() {
  const results = [];
  for (const hook of beforeHooks) {
    await hook();
  }
  try {
    for (const item of queue) {
      if (item.skip) continue;
      const t0 = performance.now();
      const subtests = [];
      const ctx = {
        name: item.name,
        async test(subName, subOptsOrFn, subMaybeFn) {
          const subFn = typeof subOptsOrFn === "function" ? subOptsOrFn : subMaybeFn;
          if (typeof subFn !== "function") return;
          const st0 = performance.now();
          try {
            await subFn({ name: subName });
            subtests.push({
              name: item.name + " > " + subName,
              passed: true,
              durationMs: Math.round((performance.now() - st0) * 10) / 10,
            });
          } catch (err) {
            subtests.push({
              name: item.name + " > " + subName,
              passed: false,
              durationMs: Math.round((performance.now() - st0) * 10) / 10,
              error: err && err.message ? err.message : String(err),
            });
          }
        },
      };

      try {
        for (const hook of beforeEachHooks) await hook();
        await item.fn(ctx);
        for (const hook of afterEachHooks) await hook();
        if (subtests.length > 0) {
          results.push(...subtests);
        } else {
          results.push({
            name: item.name,
            passed: true,
            durationMs: Math.round((performance.now() - t0) * 10) / 10,
          });
        }
      } catch (err) {
        try {
          for (const hook of afterEachHooks) await hook();
        } catch {
          // ignore cleanup errors
        }
        if (subtests.length > 0) {
          results.push(...subtests);
        }
        results.push({
          name: item.name,
          passed: false,
          durationMs: Math.round((performance.now() - t0) * 10) / 10,
          error: err && err.message ? err.message : String(err),
        });
      }
    }
  } finally {
    for (const hook of afterHooks) {
      try {
        await hook();
      } catch {
        // ignore
      }
    }
  }
  return results;
}

export default test;
`;

/**
 * Persistent in-container Node.js worker daemon.
 * Uses chunked, column-safe base64 stdin/stdout framing for small payloads
 * (<64KB request / <32KB result) with transparent __job__.json / __result__.json
 * disk fallback for oversized payloads.
 */
const WORKER_SCRIPT = `
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DONE_PREFIX = ${JSON.stringify(DONE_PREFIX)};
const READY_TOKEN = ${JSON.stringify(READY_TOKEN)};
const REQ_BEGIN_PREFIX = ${JSON.stringify(REQ_BEGIN_PREFIX)};
const REQ_END_PREFIX = ${JSON.stringify(REQ_END_PREFIX)};
const RES_BEGIN_PREFIX = ${JSON.stringify(RES_BEGIN_PREFIX)};
const RES_END_PREFIX = ${JSON.stringify(RES_END_PREFIX)};
const RES_LINE_PREFIX = ${JSON.stringify(RES_LINE_PREFIX)};
const MAX_INLINE_RES_B64 = ${MAX_INLINE_RES_B64};

const origStdoutWrite = process.stdout.write.bind(process.stdout);
const origStderrWrite = process.stderr.write.bind(process.stderr);
const origExit = process.exit.bind(process);
const baseCwd = process.cwd();
const absRunsRoot = path.resolve(baseCwd, ".runs");
const harnessUrl = pathToFileURL(path.join(baseCwd, "__test_harness__.mjs")).href;
let harnessMod = null;
const seenJobs = new Set();
const fixtureCache = new Map();
let prevRunDir = null;

class ExitSignal extends Error {
  constructor(code) {
    super("EXIT_" + code);
    this.exitCode = code;
  }
}

function sendResult(runKey, absRunDir, resultPayload, forceInline) {
  const json = JSON.stringify(resultPayload);
  const b64 = Buffer.from(json, "utf8").toString("base64");
  if (forceInline || b64.length <= MAX_INLINE_RES_B64) {
    let out = "\\n" + RES_BEGIN_PREFIX + runKey + "\\n";
    for (let i = 0; i < b64.length; i += 160) {
      out += RES_LINE_PREFIX + b64.slice(i, i + 160) + "\\n";
    }
    out += RES_END_PREFIX + runKey + "\\n";
    origStdoutWrite(out);
    return;
  }
  const resultFile = path.join(absRunDir, "__result__.json");
  fs.mkdirSync(absRunDir, { recursive: true });
  fs.writeFileSync(resultFile, json, "utf8");
  origStdoutWrite("\\n" + DONE_PREFIX + runKey + "\\n");
}

async function executeJob(runKey, job, writeDiskFiles) {
  const absRunDir = path.join(absRunsRoot, runKey);

  if (writeDiskFiles) {
    let filesToWrite = job.files;
    if (job.fixtureHash) {
      if (Array.isArray(filesToWrite)) {
        if (fixtureCache.size >= 24) {
          const oldestKey = fixtureCache.keys().next().value;
          if (oldestKey !== undefined) fixtureCache.delete(oldestKey);
        }
        fixtureCache.set(job.fixtureHash, filesToWrite);
      } else {
        filesToWrite = fixtureCache.get(job.fixtureHash);
        if (!filesToWrite) {
          sendResult(
            runKey,
            absRunDir,
            { needFixtures: true, exitCode: 1, stdout: "" },
            true
          );
          return;
        }
      }
    }

    const createdDirs = new Set([absRunDir]);
    fs.mkdirSync(absRunDir, { recursive: true });

    const writeRel = (relPath, content) => {
      const safeRel = String(relPath).replace(/^\\/+/, "");
      const fullPath = path.join(absRunDir, safeRel);
      const dir = path.dirname(fullPath);
      if (!createdDirs.has(dir)) {
        fs.mkdirSync(dir, { recursive: true });
        createdDirs.add(dir);
      }
      fs.writeFileSync(fullPath, content, "utf8");
    };

    if (Array.isArray(filesToWrite)) {
      for (let i = 0; i < filesToWrite.length; i++) {
        const f = filesToWrite[i];
        writeRel(f.path, f.content);
      }
    }
    writeRel(job.entryFilename, job.code ?? "");
    if (job.testFilename && job.testCode != null) {
      writeRel(job.testFilename, job.testCode);
    }
  }

  const { mode, entryFilename, testFilename, cliArgs } = job;
  let output = "";

  const captureWrite = (chunk, encoding, cb) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    output += text;
    if (typeof encoding === "function") encoding();
    else if (typeof cb === "function") cb();
    return true;
  };

  process.stdout.write = captureWrite;
  process.stderr.write = captureWrite;
  process.exitCode = 0;

  let resultPayload = { exitCode: 0, stdout: "" };

  try {
    process.chdir(absRunDir);

    if (mode === "run") {
      const entryPath = path.join(absRunDir, entryFilename);
      process.argv = ["node", entryPath, ...(cliArgs || [])];
      process.exit = (code = 0) => {
        throw new ExitSignal(Number(code) || 0);
      };

      let exitCode = 0;
      try {
        await import(pathToFileURL(entryPath).href);
        exitCode = Number(process.exitCode) || 0;
      } catch (err) {
        if (err instanceof ExitSignal) {
          exitCode = err.exitCode;
        } else {
          exitCode = 1;
          const msg = err && err.stack ? err.stack : String(err);
          output += (output ? "\\n" : "") + msg;
        }
      }
      resultPayload = { exitCode, stdout: output };
    } else {
      if (!harnessMod) {
        harnessMod = await import(harnessUrl);
      }
      const testPath = path.join(absRunDir, testFilename);
      process.argv = ["node", testPath];
      harnessMod.__resetHarness__();

      let tests = [];
      let loadError;
      try {
        await import(pathToFileURL(testPath).href);
        tests = await harnessMod.__runAll__();
      } catch (err) {
        loadError = err && err.stack ? err.stack : String(err);
        output += (output ? "\\n" : "") + loadError;
      }

      const failed = Boolean(loadError) || tests.some((t) => !t.passed);
      resultPayload = {
        exitCode: failed ? 1 : 0,
        stdout: output,
        tests,
        error: loadError,
      };
    }
  } finally {
    process.stdout.write = origStdoutWrite;
    process.stderr.write = origStderrWrite;
    process.exit = origExit;
    process.exitCode = 0;
    try {
      process.chdir(baseCwd);
    } catch {
      // ignore
    }
  }

  sendResult(runKey, absRunDir, resultPayload, false);

  const toRemove = prevRunDir;
  prevRunDir = absRunDir;
  if (toRemove && toRemove !== absRunDir) {
    setImmediate(() => {
      try {
        fs.rmSync(toRemove, { recursive: true, force: true });
      } catch {
        // ignore
      }
    });
  }
}

async function handleFileRunId(runKey) {
  const absRunDir = path.join(absRunsRoot, runKey);
  const jobFile = path.join(absRunDir, "__job__.json");

  let job;
  try {
    job = JSON.parse(fs.readFileSync(jobFile, "utf8"));
  } catch (err) {
    sendResult(
      runKey,
      absRunDir,
      { exitCode: 1, stdout: "", error: "Failed to read job: " + String(err) },
      false
    );
    return;
  }

  await executeJob(runKey, job, false);
}

let pendingChain = Promise.resolve();
let stdinBuf = "";
let activeReqKey = null;
let activeReqChunks = [];

function enqueue(runKey, fn) {
  if (seenJobs.has(runKey)) return;
  seenJobs.add(runKey);
  pendingChain = pendingChain.then(() =>
    fn().catch((err) => {
      const absRunDir = path.join(absRunsRoot, runKey);
      sendResult(
        runKey,
        absRunDir,
        { exitCode: 1, stdout: "", error: String(err && err.stack ? err.stack : err) },
        false
      );
    })
  );
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  stdinBuf += chunk;
  const parts = stdinBuf.split(/[\\r\\n]+/);
  stdinBuf = parts.pop() ?? "";
  for (const part of parts) {
    const line = part.trim();
    if (!line) continue;

    if (activeReqKey !== null) {
      if (line === REQ_END_PREFIX + activeReqKey) {
        const reqKey = activeReqKey;
        const b64 = activeReqChunks.join("");
        activeReqKey = null;
        activeReqChunks = [];
        enqueue(reqKey, async () => {
          const job = JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
          await executeJob(reqKey, job, true);
        });
        continue;
      }
      if (line.startsWith(REQ_BEGIN_PREFIX)) {
        activeReqKey = line.slice(REQ_BEGIN_PREFIX.length).trim();
        activeReqChunks = [];
        continue;
      }
      if (line.startsWith(">")) {
        activeReqChunks.push(line.slice(1));
      }
      continue;
    }

    if (line.startsWith(REQ_BEGIN_PREFIX)) {
      activeReqKey = line.slice(REQ_BEGIN_PREFIX.length).trim();
      activeReqChunks = [];
      continue;
    }

    if (line.startsWith("RFILE:")) {
      const token = line.slice(6).trim();
      if (/^r\\d+$/.test(token)) {
        enqueue(token, () => handleFileRunId(token));
      }
      continue;
    }

    if (/^r\\d+$/.test(line)) {
      enqueue(line, () => handleFileRunId(line));
    }
  }
});

origStdoutWrite("\\n" + READY_TOKEN + "\\n");
`;

async function ensureBaseWorkspace(wc: WebContainer): Promise<void> {
  if (baseWorkspaceMounted.has(wc)) return;

  await wc.fs.mkdir(RUNS_DIR, { recursive: true });

  const workspaceEntries: Record<string, unknown> = {
    "__test_harness__.mjs": { file: { contents: TEST_HARNESS_SCRIPT } },
    "__runner__.mjs": { file: { contents: WORKER_SCRIPT } },
  };
  if (!lastPackageJson) {
    const defaultPkg = JSON.stringify(
      { name: "challenge-workspace", private: true, type: "module" },
      null,
      2
    );
    workspaceEntries["package.json"] = { file: { contents: defaultPkg } };
    lastPackageJson = defaultPkg;
  }

  await wc.mount(
    workspaceEntries as Parameters<WebContainer["mount"]>[0],
    { mountPoint: WORKSPACE_DIR }
  );
  baseWorkspaceMounted.add(wc);
}

let activeWorker: HotWorker | null = null;

function resetWorker(reason?: string): void {
  sentFixtureHashes.clear();
  const existingPromise = workerPromise;
  workerPromise = null;
  if (activeWorker) {
    const cur = activeWorker;
    activeWorker = null;
    for (const [, p] of cur.pending) {
      p.reject(new Error(reason || "Worker restarted"));
    }
    cur.pending.clear();
    try {
      cur.proc.kill();
    } catch {
      // ignore
    }
    return;
  }
  if (existingPromise) {
    existingPromise
      .then((w) => {
        for (const [, p] of w.pending) {
          p.reject(new Error(reason || "Worker restarted"));
        }
        w.pending.clear();
        try {
          w.proc.kill();
        } catch {
          // ignore
        }
      })
      .catch(() => {});
  }
}

async function getHotWorker(wc: WebContainer): Promise<HotWorker> {
  if (workerPromise) return workerPromise;

  const workerStartedAt = performance.now();
  let thisPromise!: Promise<HotWorker>;
  thisPromise = (async () => {
    const setupStart = performance.now();
    await ensureBaseWorkspace(wc);
    const setupMs = performance.now() - setupStart;

    const spawnStart = performance.now();
    const proc = await wc.spawn("node", ["__runner__.mjs"], {
      cwd: WORKSPACE_DIR,
      terminal: { cols: 200, rows: 30 },
    });
    const writer = proc.input.getWriter();
    const pending = new Map<
      string,
      {
        resolve: (res: WorkerResultFile | null) => void;
        reject: (err: Error) => void;
      }
    >();

    let resolveReady: (() => void) | null = null;
    const readyPromise = new Promise<void>((res) => {
      resolveReady = res;
    });

    let buffer = "";
    let activeResRunKey: string | null = null;
    let activeResChunks: string[] = [];

    const finishResBlock = () => {
      if (activeResRunKey === null) return;
      const b64 = activeResChunks.join("");
      const finishedKey = activeResRunKey;
      activeResRunKey = null;
      activeResChunks = [];
      const entry = pending.get(finishedKey);
      if (entry) {
        pending.delete(finishedKey);
        try {
          const payload = JSON.parse(base64ToUtf8(b64)) as WorkerResultFile;
          entry.resolve(payload);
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

              if (activeResRunKey !== null) {
                if (line === `${RES_END_PREFIX}${activeResRunKey}`) {
                  finishResBlock();
                  continue;
                }
                if (line.startsWith(RES_BEGIN_PREFIX)) {
                  activeResRunKey = line.slice(RES_BEGIN_PREFIX.length).trim();
                  activeResChunks = [];
                  continue;
                }
                if (line.startsWith(RES_LINE_PREFIX)) {
                  activeResChunks.push(line.slice(RES_LINE_PREFIX.length));
                }
                continue;
              }

              if (line.startsWith(RES_BEGIN_PREFIX)) {
                activeResRunKey = line.slice(RES_BEGIN_PREFIX.length).trim();
                activeResChunks = [];
                continue;
              }
              if (line.includes(READY_TOKEN)) {
                resolveReady?.();
                resolveReady = null;
                continue;
              }
              const doneIdx = line.indexOf(DONE_PREFIX);
              if (doneIdx !== -1) {
                const runKey = line
                  .slice(doneIdx + DONE_PREFIX.length)
                  .trim()
                  .split(/\s+/)[0];
                const entry = pending.get(runKey);
                if (entry) {
                  pending.delete(runKey);
                  entry.resolve(null);
                }
              }
            }
          },
        })
      )
      .catch(() => {});

    void proc.exit.then(() => {
      if (activeWorker?.proc === proc) {
        activeWorker = null;
      }
      if (workerPromise === thisPromise) {
        sentFixtureHashes.clear();
        for (const [, p] of pending) {
          p.reject(new Error("Node.js runner exited unexpectedly"));
        }
        pending.clear();
        workerPromise = null;
      }
    });

    await Promise.race([
      readyPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 25000)),
    ]);

    const readyElapsed = performance.now() - spawnStart;
    lastWorkerPerf = {
      workspaceSetupMs: setupMs,
      workerSpawnAndReadyMs: readyElapsed,
      workerTotalMs: performance.now() - workerStartedAt,
    };

    const worker: HotWorker = { proc, writer, pending };
    if (workerPromise === thisPromise) {
      activeWorker = worker;
    }
    return worker;
  })().catch((err) => {
    sentFixtureHashes.clear();
    if (workerPromise === thisPromise) {
      activeWorker = null;
      workerPromise = null;
    }
    throw err;
  });

  workerPromise = thisPromise;
  return workerPromise;
}

let lastWorkerPerf: {
  workspaceSetupMs: number;
  workerSpawnAndReadyMs: number;
  workerTotalMs: number;
} | null = null;

export async function bootSharedWebContainer(
  onStatus?: (status: RunnerStatus) => void
): Promise<WebContainer> {
  const support = isWebContainerSupported();
  if (!support.supported) {
    throw new Error(support.reason || "WebContainers is not supported.");
  }

  preopenDepCacheDb();

  if (!bootPromise) {
    onStatus?.("booting");
    const perf = startPerfRun("boot");
    bootPromise = perf
      .measure("bootMs", () => WebContainer.boot())
      .then((wc) => {
        perf.finish();
        return wc;
      })
      .catch((err) => {
        bootPromise = null;
        throw err;
      });
  }

  return bootPromise;
}

export async function getWebContainer(
  onStatus?: (status: RunnerStatus) => void
): Promise<WebContainer> {
  const perf = startPerfRun("boot");
  const instance = await perf.measure("bootMs", () =>
    bootSharedWebContainer(onStatus)
  );
  await perf.measure("workerReadyMs", () => getHotWorker(instance));
  if (lastWorkerPerf) {
    perf.record("workspaceSetupMs", lastWorkerPerf.workspaceSetupMs);
    perf.record("workerSpawnAndReadyMs", lastWorkerPerf.workerSpawnAndReadyMs);
  }
  perf.finish();
  onStatus?.("ready");
  return instance;
}

/**
 * Pre-warms both the WebContainer VM and the persistent Node.js worker in the
 * background when a student opens an exercise, so the first Run/Test is instant.
 */
export function warmWebContainer(
  onStatus?: (status: RunnerStatus) => void
): void {
  const support = isWebContainerSupported();
  if (!support.supported) return;
  void getWebContainer(onStatus).catch(() => {
    // Surface errors only when the user explicitly clicks Run/Test
  });
}

function parseShellArgs(raw: string): string[] {
  const args: string[] = [];
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /\s/.test(raw[i])) i++;
    if (i >= raw.length) break;
    let token = "";
    while (i < raw.length && !/\s/.test(raw[i])) {
      if (raw[i] === '"' || raw[i] === "'") {
        const q = raw[i++];
        while (i < raw.length && raw[i] !== q) {
          token += raw[i++];
        }
        if (i < raw.length) i++;
      } else {
        token += raw[i++];
      }
    }
    if (token) args.push(token);
  }
  return args;
}

/**
 * Parses Node's TAP output (`node --test --test-reporter=tap`) into structured test results.
 * Kept exported for compatibility/tests.
 */
export function parseTapOutput(rawOutput: string): {
  tests: TestCaseResult[];
  consoleOutput: string;
} {
  const clean = stripAnsi(rawOutput).replace(/\r\n/g, "\n");
  const lines = clean.split("\n");
  const tests: TestCaseResult[] = [];
  const consoleLines: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    const testMatch = /^(\s*)(not ok|ok)\s+\d+\s*(?:-\s*)?(.*)$/.exec(line);
    if (testMatch) {
      const indent = testMatch[1];
      const passed = testMatch[2] === "ok";
      const name = testMatch[3].trim() || `Test ${tests.length + 1}`;

      let durationMs: number | undefined;
      const errorParts: string[] = [];

      let j = i + 1;
      if (j < lines.length && lines[j].trim() === "---") {
        j++;
        while (j < lines.length && lines[j].trim() !== "...") {
          const yamlLine = lines[j];
          const durMatch = /duration_ms:\s*([\d.]+)/.exec(yamlLine);
          if (durMatch) {
            durationMs = Math.round(Number(durMatch[1]) * 10) / 10;
          } else if (
            !passed &&
            !/^\s*(type|location|failureType|code|stack):/.test(yamlLine)
          ) {
            const trimmedYaml = yamlLine.trim();
            if (trimmedYaml && !trimmedYaml.startsWith("|-")) {
              errorParts.push(trimmedYaml);
            }
          }
          j++;
        }
        if (j < lines.length && lines[j].trim() === "...") {
          j++;
        }
      }

      const isSubtestContainer =
        indent.length === 0 &&
        i > 0 &&
        /^\s{4}(ok|not ok)\s+\d+/.test(lines[i - 1] ?? "");

      if (!isSubtestContainer) {
        tests.push({
          name,
          passed,
          durationMs,
          error:
            !passed && errorParts.length > 0
              ? errorParts.join("\n")
              : undefined,
        });
      }

      i = j;
      continue;
    }

    if (
      !/^TAP version \d+/.test(line) &&
      !/^\s*1\.\.\d+/.test(line) &&
      !/^\s*# (Subtest|tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)/.test(
        line
      )
    ) {
      consoleLines.push(line);
    }
    i++;
  }

  return {
    tests,
    consoleOutput: consoleLines.join("\n").trim(),
  };
}

async function writeFileEnsuringDir(
  wc: WebContainer,
  fullPath: string,
  content: string
): Promise<void> {
  const lastSlash = fullPath.lastIndexOf("/");
  if (lastSlash > 0) {
    const dir = fullPath.slice(0, lastSlash);
    await wc.fs.mkdir(dir, { recursive: true });
  }
  await wc.fs.writeFile(fullPath, content);
}

function rewriteNodeTestImports(testSource: string): string {
  return testSource.replace(
    /from\s+["']node:test["']/g,
    'from "../../__test_harness__.mjs"'
  );
}

export interface RunChallengeOptions {
  mode: "run" | "sample-test" | "attempt";
  entryFilename: string;
  code: string;
  testCode?: string | null;
  files: ChallengeWorkspaceFile[];
  cliArgs?: string;
  timeoutMs?: number;
  onStatus?: (status: RunnerStatus) => void;
  onOutputChunk?: (chunk: string) => void;
}

export async function runChallengeInWebContainer(
  options: RunChallengeOptions
): Promise<ExecutionResult> {
  const {
    mode,
    entryFilename,
    code,
    testCode,
    files,
    cliArgs = "",
    timeoutMs = DEFAULT_TIMEOUT_MS,
    onStatus,
    onOutputChunk,
  } = options;

  const startedAt = performance.now();
  const perf = startPerfRun("challenge");

  try {
    const wc = await perf.measure("getContainerMs", () =>
      getWebContainer(onStatus)
    );

    let pendingDepSave: Promise<void> | null = null;

    // Check if challenge specifies custom package.json dependencies
    const pkgFile = files.find((f) => f.path === "package.json");
    if (pkgFile && pkgFile.content !== lastPackageJson) {
      await perf.measure("fsWritePkgMs", () =>
        wc.fs.writeFile(`${WORKSPACE_DIR}/package.json`, pkgFile.content)
      );
      lastPackageJson = pkgFile.content;

      const depsHash = computeCanonicalDepsHash(pkgFile.content);
      if (depsHash && depsHash !== installedDepsHash) {
        if (installedDepsHash) {
          await stashNodeModules(wc, WORKSPACE_DIR, installedDepsHash);
        }

        const containerHit = await perf.measure("depCacheMs", () =>
          restoreNodeModulesFromContainerCache(wc, WORKSPACE_DIR, depsHash)
        );
        if (containerHit) {
          perf.record("npmInstallMs", 0);
          installedDepsHash = depsHash;
        } else {
          const idbTier = await perf.measure("idbRestoreMs", () =>
            tryRestoreDepsFromIndexedDb(wc, WORKSPACE_DIR, depsHash)
          );
          if (idbTier === "snapshot") {
            perf.record("npmInstallMs", 0);
            installedDepsHash = depsHash;
          } else {
            onStatus?.("installing");
            onOutputChunk?.("Installing npm dependencies...\n");
            const installExit = await perf.measure("npmInstallMs", async () => {
              const installProc = await wc.spawn("npm", FAST_NPM_INSTALL_ARGS, {
                cwd: WORKSPACE_DIR,
                env: FAST_NPM_ENV,
              });
              installProc.output.pipeTo(
                new WritableStream({
                  write(chunk) {
                    onOutputChunk?.(stripAnsi(chunk));
                  },
                })
              );
              return installProc.exit;
            });
            if (installExit !== 0) {
              onStatus?.("ready");
              perf.finish();
              return {
                mode,
                exitCode: installExit,
                passed: false,
                stdout: "Failed to install npm dependencies from package.json.",
                tests: [],
                passedCount: 0,
                failedCount: 0,
                durationMs: Math.round(performance.now() - startedAt),
                timedOut: false,
                error: "npm install failed",
              };
            }
            installedDepsHash = depsHash;
            pendingDepSave = saveDepsToIndexedDb(wc, WORKSPACE_DIR, depsHash);
          }
        }
      }
    }

    onStatus?.("running");

    const worker = await perf.measure("workerGetMs", () => getHotWorker(wc));

    const isTs = entryFilename.endsWith(".ts") || entryFilename.endsWith(".mts");
    const testFilename = isTs ? "__challenge__.test.ts" : "__challenge__.test.mjs";
    const parsedCliArgs = mode === "run" ? parseShellArgs(cliArgs) : [];
    const rewrittenTestCode =
      (mode === "sample-test" || mode === "attempt") && testCode
        ? rewriteNodeTestImports(testCode)
        : undefined;

    const fixtureFiles = files
      .filter((f) => f.path !== "package.json" && f.path !== entryFilename)
      .map((f) => ({ path: f.path, content: f.content }));
    const fixtureHash =
      fixtureFiles.length > 0 ? hashFixtures(fixtureFiles) : undefined;

    const sendRun = async (
      forceIncludeFixtures: boolean
    ): Promise<{ timedOut: boolean; response: WorkerResultFile | null; runKey: string }> => {
      const id = ++runCounter;
      const runKey = `r${id}`;
      const fullRunDir = `${RUNS_DIR}/${runKey}`;

      const includeFixtures =
        fixtureFiles.length > 0 &&
        (forceIncludeFixtures || !fixtureHash || !sentFixtureHashes.has(fixtureHash));

      const inlineReq = {
        mode,
        entryFilename,
        testFilename,
        cliArgs: parsedCliArgs,
        code,
        ...(rewrittenTestCode !== undefined ? { testCode: rewrittenTestCode } : {}),
        ...(fixtureHash ? { fixtureHash } : {}),
        ...(includeFixtures ? { files: fixtureFiles } : {}),
      };

      const inlineReqB64 = utf8ToBase64(JSON.stringify(inlineReq));
      let stdinMessage: string;

      if (inlineReqB64.length <= MAX_INLINE_REQ_B64) {
        perf.record("fsWriteMs", 0);
        stdinMessage = formatInlineRequest(runKey, inlineReqB64);
        if (fixtureHash && includeFixtures) {
          sentFixtureHashes.add(fixtureHash);
        }
      } else {
        const jobPayload = JSON.stringify({
          mode,
          entryFilename,
          testFilename,
          cliArgs: parsedCliArgs,
        });

        await perf.measure("fsWriteMs", async () => {
          await wc.fs.mkdir(fullRunDir, { recursive: true });

          const writes: Promise<void>[] = [
            writeFileEnsuringDir(wc, `${fullRunDir}/${entryFilename}`, code),
            wc.fs.writeFile(`${fullRunDir}/__job__.json`, jobPayload),
          ];

          for (const f of fixtureFiles) {
            writes.push(writeFileEnsuringDir(wc, `${fullRunDir}/${f.path}`, f.content));
          }

          if (rewrittenTestCode !== undefined) {
            writes.push(
              writeFileEnsuringDir(
                wc,
                `${fullRunDir}/${testFilename}`,
                rewrittenTestCode
              )
            );
          }

          await Promise.all(writes);
        });
        stdinMessage = `RFILE:${runKey}\n`;
      }

      let didTimeout = false;
      const workerResponse = await perf.measure("execMs", () =>
        new Promise<WorkerResultFile | null>((resolve, reject) => {
          const timer = setTimeout(() => {
            didTimeout = true;
            worker.pending.delete(runKey);
            resetWorker("Execution timed out");
            void getHotWorker(wc).catch(() => {});
            resolve(null);
          }, timeoutMs);

          worker.pending.set(runKey, {
            resolve: (res) => {
              clearTimeout(timer);
              resolve(res);
            },
            reject: (err) => {
              clearTimeout(timer);
              reject(err);
            },
          });

          void worker.writer.write(stdinMessage).catch((err) => {
            clearTimeout(timer);
            worker.pending.delete(runKey);
            reject(err instanceof Error ? err : new Error(String(err)));
          });
        })
      );

      return { timedOut: didTimeout, response: workerResponse, runKey };
    };

    let runResult = await sendRun(false);
    if (!runResult.timedOut && runResult.response?.needFixtures) {
      if (fixtureHash) sentFixtureHashes.delete(fixtureHash);
      runResult = await sendRun(true);
    }

    onStatus?.("ready");

    const durationMs = Math.round(performance.now() - startedAt);

    if (runResult.timedOut) {
      perf.finish();
      return {
        mode,
        exitCode: 124,
        passed: false,
        stdout: "",
        tests: [],
        passedCount: 0,
        failedCount: 0,
        durationMs,
        timedOut: true,
        error: `Execution timed out after ${Math.round(timeoutMs / 1000)}s (check for infinite loops or unclosed servers/timers).`,
      };
    }

    let response = runResult.response;
    if (!response) {
      const fullRunDir = `${RUNS_DIR}/${runResult.runKey}`;
      const rawResult = await perf.measure("resultReadMs", () =>
        wc.fs.readFile(`${fullRunDir}/__result__.json`, "utf-8")
      );
      response = JSON.parse(rawResult) as WorkerResultFile;

      void wc.fs
        .rm(fullRunDir, { recursive: true, force: true })
        .catch(() => {});
    } else {
      perf.record("resultReadMs", 0);
    }

    perf.finish();

    if (pendingDepSave) {
      await Promise.race([
        pendingDepSave,
        new Promise<void>((resolve) => setTimeout(resolve, 800)),
      ]);
    }

    const cleanOutput = stripAnsi(response.stdout ?? "").trim();
    const exitCode = response.exitCode ?? 0;

    if (mode === "run") {
      return {
        mode,
        exitCode,
        passed: exitCode === 0,
        stdout: cleanOutput,
        tests: [],
        passedCount: 0,
        failedCount: 0,
        durationMs,
        timedOut: false,
        error:
          response.error ??
          (exitCode !== 0 ? `Process exited with code ${exitCode}` : undefined),
      };
    }

    const tests = response.tests ?? [];
    const passedCount = tests.filter((t) => t.passed).length;
    const failedCount = tests.filter((t) => !t.passed).length;
    const passed = exitCode === 0 && failedCount === 0 && tests.length > 0;

    return {
      mode,
      exitCode,
      passed,
      stdout: cleanOutput,
      tests,
      passedCount,
      failedCount,
      durationMs,
      timedOut: false,
      error:
        response.error ??
        (!passed && tests.length === 0
          ? cleanOutput || `Test runner exited with code ${exitCode}`
          : undefined),
    };
  } catch (err) {
    perf.finish();
    onStatus?.("error");
    return {
      mode,
      exitCode: 1,
      passed: false,
      stdout: "",
      tests: [],
      passedCount: 0,
      failedCount: 0,
      durationMs: Math.round(performance.now() - startedAt),
      timedOut: false,
      error:
        err instanceof Error
          ? err.message
          : "Failed to run code in WebContainer",
    };
  }
}
