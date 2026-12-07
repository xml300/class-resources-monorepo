import type { WebContainer, WebContainerProcess } from "@webcontainer/api";

export function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function base64ToUtf8(b64: string): string {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "");
}

/** Splits a shell-like command string respecting single and double quotes. */
export function tokenizeShellArgs(raw: string): string[] {
  const args: string[] = [];
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /\s/.test(raw[i])) i++;
    if (i >= raw.length) break;
    let token = "";
    while (i < raw.length && !/\s/.test(raw[i])) {
      if (raw[i] === '"' || raw[i] === "'") {
        const q = raw[i++];
        while (i < raw.length && raw[i] !== q) token += raw[i++];
        if (i < raw.length) i++;
      } else {
        token += raw[i++];
      }
    }
    if (token) args.push(token);
  }
  return args;
}

export function formatInlineFrame(
  beginPrefix: string,
  endPrefix: string,
  id: string,
  b64: string
): string {
  let out = `${beginPrefix}${id}\n`;
  for (let i = 0; i < b64.length; i += 1024) {
    out += `>${b64.slice(i, i + 1024)}\n`;
  }
  return `${out}${endPrefix}${id}\n`;
}

export interface FramedWorkerConfig {
  scriptPath: string;
  cwd?: string;
  readyToken: string;
  resBeginPrefix: string;
  resEndPrefix: string;
  resLinePrefix: string;
  doneFilePrefix?: string;
  exitErrorMessage: string;
  readyTimeoutMs?: number;
  onLine?: (line: string) => void;
  onExit?: () => void;
}

export interface FramedWorkerInstance<TRes> {
  proc: WebContainerProcess;
  send: (msg: string) => Promise<void>;
  pending: Map<string, { resolve: (res: TRes | null) => void; reject: (err: Error) => void }>;
  kill: (reason?: string) => void;
}

/** Spawns a persistent Node worker with chunked base64 stdin/stdout framing and clean lifecycle guards. */
export async function spawnFramedWorker<TRes>(
  wc: WebContainer,
  config: FramedWorkerConfig
): Promise<FramedWorkerInstance<TRes>> {
  const proc = await wc.spawn("node", [config.scriptPath], {
    ...(config.cwd ? { cwd: config.cwd } : {}),
    terminal: { cols: 200, rows: 30 },
  });

  const writer = proc.input.getWriter();
  let writeChain = Promise.resolve();
  const send = (msg: string): Promise<void> => {
    const next = writeChain.then(() => writer.write(msg));
    writeChain = next.catch(() => {});
    return next;
  };

  const pending = new Map<string, { resolve: (res: TRes | null) => void; reject: (err: Error) => void }>();

  let resolveReady: (() => void) | null = null;
  let rejectReady: ((err: Error) => void) | null = null;
  const readyPromise = new Promise<void>((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });

  let buffer = "";
  let activeResId: string | null = null;
  let activeResChunks: string[] = [];

  const finishResBlock = () => {
    if (activeResId === null) return;
    const id = activeResId;
    const b64 = activeResChunks.join("");
    activeResId = null;
    activeResChunks = [];
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    try {
      entry.resolve(JSON.parse(base64ToUtf8(b64)) as TRes);
    } catch (err) {
      entry.reject(err instanceof Error ? err : new Error(String(err)));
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
            const line = (rawLine.includes("\x1b") ? stripAnsi(rawLine) : rawLine).trim();
            if (!line) continue;

            if (activeResId !== null) {
              if (line === `${config.resEndPrefix}${activeResId}`) {
                finishResBlock();
              } else if (line.startsWith(config.resBeginPrefix)) {
                activeResId = line.slice(config.resBeginPrefix.length).trim();
                activeResChunks = [];
              } else if (line.startsWith(config.resLinePrefix)) {
                activeResChunks.push(line.slice(config.resLinePrefix.length));
              }
              continue;
            }

            if (line.startsWith(config.resBeginPrefix)) {
              activeResId = line.slice(config.resBeginPrefix.length).trim();
              activeResChunks = [];
              continue;
            }
            if (line.includes(config.readyToken)) {
              resolveReady?.();
              resolveReady = null;
              rejectReady = null;
              continue;
            }
            if (config.doneFilePrefix) {
              const doneIdx = line.indexOf(config.doneFilePrefix);
              if (doneIdx !== -1) {
                const id = line.slice(doneIdx + config.doneFilePrefix.length).trim().split(/\s+/)[0];
                const entry = pending.get(id);
                if (entry) {
                  pending.delete(id);
                  entry.resolve(null);
                }
                continue;
              }
            }
            config.onLine?.(line);
          }
        },
      })
    )
    .catch(() => {});

  let killed = false;
  const rejectAll = (reason: string) => {
    for (const [, p] of pending) p.reject(new Error(reason));
    pending.clear();
  };

  void proc.exit.then(() => {
    if (!killed) {
      rejectReady?.(new Error(config.exitErrorMessage));
      rejectReady = null;
      resolveReady = null;
      rejectAll(config.exitErrorMessage);
    }
    config.onExit?.();
  });

  const timeoutMs = config.readyTimeoutMs ?? 25_000;
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      readyPromise,
      new Promise<void>((_, reject) => {
        readyTimer = setTimeout(() => reject(new Error(`${config.scriptPath} startup timed out`)), timeoutMs);
      }),
    ]);
  } finally {
    if (readyTimer !== null) clearTimeout(readyTimer);
  }

  return {
    proc,
    send,
    pending,
    kill(reason = "Worker restarted") {
      killed = true;
      rejectAll(reason);
      try { proc.kill(); } catch { /* ignore */ }
    },
  };
}
