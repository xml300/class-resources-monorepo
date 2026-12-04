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

let mountedOnce = false;
let activeProcess: WebContainerProcess | null = null;
let activeServerListenerUnsub: (() => void) | null = null;
let lastInstalledDepsSignature: string | null = null;

async function getProjectContainer(): Promise<WebContainer> {
  return bootSharedWebContainer();
}

function buildFileSystemTree(
  files: Array<{ path: string; content: string }>
): FileSystemTree {
  const root: FileSystemTree = {};
  for (const file of files) {
    const segments = file.path.split("/").filter(Boolean);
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
  const pkg = files.find((f) => f.path === "package.json");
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

function splitCommand(command: string): [string, string[]] {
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

  const [cmd = "node", ...args] = tokens;
  return [cmd, args];
}

export async function stopProjectExecution(): Promise<void> {
  if (activeServerListenerUnsub) {
    activeServerListenerUnsub();
    activeServerListenerUnsub = null;
  }
  if (activeProcess) {
    try {
      activeProcess.kill();
    } catch {
      // Ignore already exited process
    }
    activeProcess = null;
  }
}

export async function updateMountedProjectFile(
  relativePath: string,
  content: string
): Promise<void> {
  if (!mountedOnce) return;
  try {
    const wc = await getProjectContainer();
    const parts = relativePath.split("/").filter(Boolean);
    if (parts.length > 1) {
      await wc.fs.mkdir(`${PROJECT_DIR}/${parts.slice(0, -1).join("/")}`, {
        recursive: true,
      });
    }
    await wc.fs.writeFile(`${PROJECT_DIR}/${relativePath}`, content);
  } catch {
    // Ignore if container isn't mounted yet
  }
}

export async function deleteMountedProjectPath(
  relativePath: string
): Promise<void> {
  if (!mountedOnce) return;
  try {
    const wc = await getProjectContainer();
    await wc.fs.rm(`${PROJECT_DIR}/${relativePath}`, {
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
    if (!mountedOnce) {
      try {
        await wc.fs.mkdir(PROJECT_DIR, { recursive: true });
      } catch {
        // ignore
      }
      const tree = buildFileSystemTree(files);
      await wc.mount(tree, { mountPoint: PROJECT_DIR });
      mountedOnce = true;
    } else {
      // Sync current in-memory files into the container before running command
      for (const file of files) {
        await updateMountedProjectFile(file.path, file.content);
      }
    }
  });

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
  if (cmd === "npm" && (args[0] === "install" || args[0] === "i" || args[0] === "uninstall" || args[0] === "rm")) {
    try {
      const nextPkg = await wc.fs.readFile(`${PROJECT_DIR}/package.json`, "utf-8");
      const currentPkg = files.find((f) => f.path === "package.json")?.content;
      if (nextPkg && nextPkg !== currentPkg) {
        updatedPackageJson = nextPkg;
        lastInstalledDepsSignature = getPackageDepsSignature([
          ...files.filter((f) => f.path !== "package.json"),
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
  const perf = startPerfRun("project");
  await perf.measure("stopPrevMs", () => stopProjectExecution());

  callbacks.onPhaseChange("booting", "Starting in-browser Node runtime...");
  const wc = await perf.measure("bootMs", () => getProjectContainer());

  callbacks.onPhaseChange("mounting", "Mounting project files...");
  const depsSignature = getPackageDepsSignature(files);
  const canReuseNodeModules =
    depsSignature !== null && depsSignature === lastInstalledDepsSignature;
  if (!canReuseNodeModules) {
    lastInstalledDepsSignature = null;
  }

  await perf.measure("cleanupMs", async () => {
    try {
      const entries = await wc.fs.readdir(PROJECT_DIR);
      for (const entry of entries) {
        if (canReuseNodeModules && entry === "node_modules") continue;
        await wc.fs.rm(`${PROJECT_DIR}/${entry}`, {
          recursive: true,
          force: true,
        });
      }
    } catch {
      await wc.fs.mkdir(PROJECT_DIR, { recursive: true });
    }
  });

  await perf.measure("mountMs", async () => {
    const tree = buildFileSystemTree(files);
    await wc.mount(tree, { mountPoint: PROJECT_DIR });
    mountedOnce = true;
  });

  if (depsSignature && !canReuseNodeModules) {
    void ensureApiWorker(wc).catch(() => {});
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

      installProc.output.pipeTo(
        new WritableStream({
          write(data) {
            callbacks.onOutput(stripAnsi(data));
          },
        })
      );

      const code = await installProc.exit;
      activeProcess = null;
      return code;
    });
    if (installExit !== 0) {
      perf.finish();
      callbacks.onPhaseChange("error", `npm install failed (exit ${installExit})`);
      callbacks.onExit(installExit);
      return;
    }
    lastInstalledDepsSignature = depsSignature;
  }

  let finishedPerf = false;
  const serverPhaseStart = { t: 0 };

  activeServerListenerUnsub = wc.on("server-ready", (port, url) => {
    if (!finishedPerf && serverPhaseStart.t > 0) {
      perf.record("serverStartMs", performance.now() - serverPhaseStart.t);
      perf.finish();
      finishedPerf = true;
    }
    void ensureApiWorker(wc).catch(() => {});
    callbacks.onPhaseChange("server-ready", `Listening on port ${port}`);
    callbacks.onServerReady(url, port);
  });

  const trimmedCmd = runCommand.trim();
  let cmd: string;
  let args: string[];

  if (
    trimmedCmd === "static" ||
    (!trimmedCmd && files.some((f) => f.path === "index.html"))
  ) {
    await perf.measure("staticScriptMs", () =>
      wc.fs.writeFile(
        `${PROJECT_DIR}/__static_preview_server__.mjs`,
        STATIC_SERVER_SCRIPT
      )
    );
    cmd = "node";
    args = ["__static_preview_server__.mjs"];
    callbacks.onOutput("$ starting static preview server...\n");
  } else {
    [cmd, args] = splitCommand(trimmedCmd || "npm start");
    callbacks.onOutput(`$ ${trimmedCmd || "npm start"}\n`);
  }

  callbacks.onPhaseChange("running", `Running "${trimmedCmd || "static"}"...`);
  serverPhaseStart.t = performance.now();
  const proc = await perf.measure("spawnMs", () =>
    wc.spawn(cmd, args, { cwd: PROJECT_DIR })
  );
  activeProcess = proc;

  proc.output.pipeTo(
    new WritableStream({
      write(data) {
        callbacks.onOutput(stripAnsi(data));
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
  }
  callbacks.onPhaseChange(
    exitCode === 0 ? "exited" : "error",
    `Process exited with code ${exitCode}`
  );
  callbacks.onExit(exitCode);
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

