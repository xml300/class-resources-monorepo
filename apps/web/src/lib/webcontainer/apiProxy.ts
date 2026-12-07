import type { WebContainer } from "@webcontainer/api";
import { startPerfRun } from "../webcontainerPerf";
import {
  formatInlineFrame,
  spawnFramedWorker,
  utf8ToBase64,
  type FramedWorkerInstance,
} from "./workerTransport";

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

type ApiWorkerResult = ApiPreviewResponse | { error: string; durationMs: number };

const SCRIPT_PATH = "__api_worker__.mjs";
const READY_TOKEN = "__API_READY__";
const REQ_B = "__API_REQ_B__:";
const REQ_E = "__API_REQ_E__:";
const REQ_F = "__API_REQ_F__:";
const RES_B = "__API_RES_B__:";
const RES_E = "__API_RES_E__:";
const RES_F = "__API_RES_F__:";
const RES_L = "!API:";
const MAX_INLINE_REQ_B64 = 65_536;
const MAX_INLINE_RES_B64 = 32_768;

const API_WORKER_SCRIPT = `
import http from "node:http";
import fs from "node:fs";

const keepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 16, maxFreeSockets: 8 });

function writeInlineFrame(reqId, json) {
  const b64 = Buffer.from(json, "utf8").toString("base64");
  let out = "\\n${RES_B}" + reqId + "\\n";
  for (let i = 0; i < b64.length; i += 160) out += "${RES_L}" + b64.slice(i, i + 160) + "\\n";
  process.stdout.write(out + "${RES_E}" + reqId + "\\n");
}

function emitResponse(reqId, result) {
  const json = JSON.stringify(result);
  if (Math.ceil(Buffer.byteLength(json, "utf8") / 3) * 4 <= ${MAX_INLINE_RES_B64}) {
    return writeInlineFrame(reqId, json);
  }
  fs.promises.writeFile("__api_res_" + reqId + ".json", json, "utf8")
    .then(() => process.stdout.write("\\n${RES_F}" + reqId + "\\n"))
    .catch((err) => writeInlineFrame(reqId, JSON.stringify({
      error: (err && err.message) || "Failed to write large response",
      durationMs: result.durationMs || 0,
    })));
}

function dispatchRequest(reqId, spec) {
  const start = Date.now();
  const path = spec.path.startsWith("/") ? spec.path : "/" + spec.path;
  const method = (spec.method || "GET").toUpperCase();
  const headers = { ...(spec.headers || {}) };
  const hasBody = spec.body != null && spec.body !== "" && method !== "GET" && method !== "HEAD";
  const bodyBuf = hasBody ? Buffer.from(spec.body, "utf8") : null;
  if (bodyBuf && !Object.keys(headers).some((k) => k.toLowerCase() === "content-length")) {
    headers["Content-Length"] = String(bodyBuf.length);
  }

  let settled = false, canRetry = true;
  const settle = (p) => { if (!settled) { settled = true; emitResponse(reqId, p); } };

  const attempt = () => {
    const req = http.request({
      hostname: "127.0.0.1", port: spec.port, path, method, headers,
      agent: keepAliveAgent, timeout: 15000,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        const resHeaders = {};
        for (const [k, v] of Object.entries(res.headers)) {
          resHeaders[k] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
        }
        settle({
          status: res.statusCode || 0, statusText: res.statusMessage || "",
          durationMs: Date.now() - start, sizeBytes: buf.length,
          headers: resHeaders, body: buf.toString("utf8"),
        });
      });
    });
    req.on("timeout", () => req.destroy(new Error("Request timed out after 15s")));
    req.on("error", (err) => {
      if (canRetry && req.reusedSocket && !settled) { canRetry = false; return attempt(); }
      settle({ error: (err && err.message) || "Request failed", durationMs: Date.now() - start });
    });
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  };
  attempt();
}

let stdinBuf = "", activeId = null, activeChunks = [];
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  stdinBuf += chunk;
  const parts = stdinBuf.split(/[\\r\\n]+/);
  stdinBuf = parts.pop() ?? "";
  for (const part of parts) {
    const line = part.trim();
    if (!line) continue;
    if (activeId !== null) {
      if (line === "${REQ_E}" + activeId) {
        const id = activeId, b64 = activeChunks.join("");
        activeId = null; activeChunks = [];
        try { dispatchRequest(id, JSON.parse(Buffer.from(b64, "base64").toString("utf8"))); }
        catch (err) { emitResponse(id, { error: (err && err.message) || "Invalid request payload", durationMs: 0 }); }
      } else if (line.startsWith("${REQ_B}")) {
        activeId = line.slice(${REQ_B.length}).trim(); activeChunks = [];
      } else if (line.startsWith(">")) {
        activeChunks.push(line.slice(1));
      }
      continue;
    }
    if (line.startsWith("${REQ_B}")) {
      activeId = line.slice(${REQ_B.length}).trim(); activeChunks = [];
    } else if (line.startsWith("${REQ_F}")) {
      const id = line.slice(${REQ_F.length}).trim();
      const file = "__api_req_" + id + ".json";
      fs.promises.readFile(file, "utf8")
        .then((raw) => { void fs.promises.unlink(file).catch(() => {}); dispatchRequest(id, JSON.parse(raw)); })
        .catch((err) => emitResponse(id, { error: (err && err.message) || "Failed to read request file", durationMs: 0 }));
    }
  }
});
process.stdout.write("\\n${READY_TOKEN}\\n");
`;

const apiScriptMounted = new WeakSet<WebContainer>();
let apiWorkerPromise: Promise<FramedWorkerInstance<ApiWorkerResult>> | null = null;
let apiRequestCounter = 0;

export function killApiWorker(reason = "Project stopped"): void {
  const existing = apiWorkerPromise;
  apiWorkerPromise = null;
  if (existing) {
    void existing.then((w) => w.kill(reason)).catch(() => {});
  }
}

export async function ensureApiWorker(wc: WebContainer): Promise<FramedWorkerInstance<ApiWorkerResult>> {
  if (apiWorkerPromise) return apiWorkerPromise;

  let thisPromise!: Promise<FramedWorkerInstance<ApiWorkerResult>>;
  thisPromise = (async () => {
    if (!apiScriptMounted.has(wc)) {
      await wc.fs.writeFile(SCRIPT_PATH, API_WORKER_SCRIPT);
      apiScriptMounted.add(wc);
    }
    return spawnFramedWorker<ApiWorkerResult>(wc, {
      scriptPath: SCRIPT_PATH,
      readyToken: READY_TOKEN,
      resBeginPrefix: RES_B,
      resEndPrefix: RES_E,
      resLinePrefix: RES_L,
      doneFilePrefix: RES_F,
      exitErrorMessage: "API worker exited unexpectedly",
      onExit: () => {
        if (apiWorkerPromise === thisPromise) apiWorkerPromise = null;
      },
    });
  })().catch((err) => {
    if (apiWorkerPromise === thisPromise) apiWorkerPromise = null;
    throw err;
  });

  apiWorkerPromise = thisPromise;
  return thisPromise;
}

export async function sendApiRequestWithContainer(
  getContainer: () => Promise<WebContainer>,
  req: ApiPreviewRequest
): Promise<ApiPreviewResponse> {
  const perf = startPerfRun("api");
  const wc = await perf.measure("bootMs", getContainer);

  const wasHot = apiWorkerPromise !== null;
  const worker = await perf.measure("writeScriptMs", () => ensureApiWorker(wc));
  if (wasHot) perf.record("writeScriptMs", 0);

  const reqId = `a${++apiRequestCounter}`;
  const reqB64 = utf8ToBase64(JSON.stringify(req));
  let stdinMsg: string;

  if (reqB64.length <= MAX_INLINE_REQ_B64) {
    perf.record("writeReqMs", 0);
    stdinMsg = formatInlineFrame(REQ_B, REQ_E, reqId, reqB64);
  } else {
    const reqFile = `__api_req_${reqId}.json`;
    await perf.measure("writeReqMs", () => wc.fs.writeFile(reqFile, JSON.stringify(req)));
    stdinMsg = `${REQ_F}${reqId}\n`;
  }

  try {
    const inlineResult = await perf.measure("execMs", () =>
      new Promise<ApiWorkerResult | null>((resolve, reject) => {
        const timer = setTimeout(() => {
          worker.pending.delete(reqId);
          reject(new Error("Request timed out after 15s"));
        }, 16_000);

        worker.pending.set(reqId, {
          resolve: (res) => { clearTimeout(timer); resolve(res); },
          reject: (err) => { clearTimeout(timer); reject(err); },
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

    if ("error" in parsed) throw new Error(parsed.error);
    return parsed;
  } finally {
    perf.finish();
  }
}
