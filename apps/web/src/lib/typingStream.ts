import type { AiStreamRequestInput } from "@repo/shared";

export const DEFAULT_TYPING_WPM = 120;

/**
 * Compute per-character delay in milliseconds for a target WPM
 * (standard 5 chars/word => 120 WPM = 600 chars/min = 100 ms/char average).
 */
export function computeCharDelayMs(
  char: string,
  wpm = DEFAULT_TYPING_WPM,
  jitter = true
): number {
  const safeWpm = Math.max(30, Math.min(400, wpm));
  const baseMs = 60_000 / (safeWpm * 5);

  let factor = 0.95;
  if (char === "\n") {
    factor = 1.5;
  } else if (char === " " || char === "\t") {
    factor = 0.55;
  } else if (";{}()[].,:".includes(char)) {
    factor = 1.15;
  }

  const variance = jitter ? 0.9 + Math.random() * 0.2 : 1;
  return Math.max(12, Math.round(baseMs * factor * variance));
}

/**
 * Strips accidental leading/trailing markdown code fences (```lang ... ```)
 * even when split across arbitrary streaming chunks.
 */
export class StreamingFenceStripper {
  private started = false;
  private startBuf = "";
  private tailBuf = "";

  push(chunk: string): string {
    if (!chunk) return "";

    let text = chunk;
    if (!this.started) {
      this.startBuf += text;
      const trimmedStart = this.startBuf.trimStart();

      // Still possibly building an opening ```lang\n fence
      if (trimmedStart.length < 3 && "`".repeat(trimmedStart.length) === trimmedStart) {
        return "";
      }

      if (trimmedStart.startsWith("```")) {
        const nlIdx = trimmedStart.indexOf("\n");
        if (nlIdx === -1) {
          // Wait for newline after opening fence language tag (cap wait at 40 chars)
          if (trimmedStart.length < 40) return "";
          this.started = true;
          text = trimmedStart.slice(3);
          this.startBuf = "";
        } else {
          this.started = true;
          text = trimmedStart.slice(nlIdx + 1);
          this.startBuf = "";
        }
      } else {
        this.started = true;
        text = this.startBuf;
        this.startBuf = "";
      }
    }

    // Hold back a tiny tail window to strip a trailing ``` fence cleanly on flush
    const combined = this.tailBuf + text;
    const hold = 8;
    if (combined.length <= hold) {
      this.tailBuf = combined;
      return "";
    }
    const emit = combined.slice(0, combined.length - hold);
    this.tailBuf = combined.slice(combined.length - hold);
    return emit;
  }

  flush(): string {
    const remaining = (!this.started ? this.startBuf : "") + this.tailBuf;
    this.started = true;
    this.startBuf = "";
    this.tailBuf = "";
    return remaining.replace(/\r?\n?```\s*$/, "");
  }
}

export type TypingStreamStatus = "idle" | "streaming" | "paused" | "error";

export interface TypingStreamOptions {
  request: AiStreamRequestInput;
  wpm?: number;
  onText: (chunk: string) => void;
  onStatusChange: (status: TypingStreamStatus, error?: string | null) => void;
  onComplete?: () => void;
}

export interface TypingStreamController {
  pause: () => void;
  resume: () => void;
  stop: () => void;
  finish: () => void;
}

export function startAiTypingStream(
  options: TypingStreamOptions
): TypingStreamController {
  const wpm = options.wpm ?? DEFAULT_TYPING_WPM;
  const abortController = new AbortController();
  const stripper = new StreamingFenceStripper();

  let queue = "";
  let networkDone = false;
  let paused = false;
  let stopped = false;
  let finishing = false;
  let timerId: number | null = null;

  const clearTimer = () => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };

  const completeIfDone = () => {
    if (stopped) return;
    if (networkDone && queue.length === 0) {
      clearTimer();
      stopped = true;
      options.onStatusChange("idle", null);
      options.onComplete?.();
    }
  };

  const scheduleNext = () => {
    if (stopped || paused || timerId !== null) return;
    if (queue.length === 0) {
      completeIfDone();
      return;
    }

    if (finishing) {
      const rest = queue;
      queue = "";
      if (rest) options.onText(rest);
      completeIfDone();
      return;
    }

    const ch = queue[0];
    queue = queue.slice(1);
    options.onText(ch);

    if (queue.length === 0) {
      completeIfDone();
      return;
    }

    const delay = computeCharDelayMs(ch, wpm, true);
    timerId = window.setTimeout(() => {
      timerId = null;
      scheduleNext();
    }, delay);
  };

  const enqueue = (text: string) => {
    if (!text || stopped) return;
    if (finishing) {
      options.onText(text);
      return;
    }
    queue += text;
    if (!paused && timerId === null) {
      scheduleNext();
    }
  };

  options.onStatusChange("streaming", null);

  void (async () => {
    try {
      const res = await fetch("/api/ai/stream", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(options.request),
        signal: abortController.signal,
      });

      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => ({}));
        throw new Error(
          typeof body.error === "string"
            ? body.error
            : `AI request failed (${res.status})`
        );
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = "";

      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });

        const parts = sseBuffer.split(/\r?\n\r?\n/);
        sseBuffer = parts.pop() ?? "";

        for (const part of parts) {
          const line = part
            .split(/\r?\n/)
            .find((l) => l.startsWith("data: "));
          if (!line) continue;
          const rawJson = line.slice(6).trim();
          if (!rawJson) continue;

          let parsed: { text?: string; done?: boolean; error?: string };
          try {
            parsed = JSON.parse(rawJson) as {
              text?: string;
              done?: boolean;
              error?: string;
            };
          } catch {
            continue;
          }

          if (parsed.error) {
            throw new Error(parsed.error);
          }
          if (parsed.text) {
            const clean = stripper.push(parsed.text);
            if (clean) enqueue(clean);
          }
          if (parsed.done) {
            const tail = stripper.flush();
            if (tail) enqueue(tail);
            networkDone = true;
            completeIfDone();
          }
        }
      }

      if (!stopped && !networkDone) {
        const tail = stripper.flush();
        if (tail) enqueue(tail);
        networkDone = true;
        completeIfDone();
      }
    } catch (err) {
      if (stopped || abortController.signal.aborted) return;
      clearTimer();
      stopped = true;
      const message =
        err instanceof Error ? err.message : "AI streaming failed";
      options.onStatusChange("error", message);
    }
  })();

  return {
    pause() {
      if (stopped || paused) return;
      paused = true;
      clearTimer();
      options.onStatusChange("paused", null);
    },
    resume() {
      if (stopped || !paused) return;
      paused = false;
      options.onStatusChange("streaming", null);
      scheduleNext();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      paused = false;
      queue = "";
      clearTimer();
      abortController.abort();
      options.onStatusChange("idle", null);
      options.onComplete?.();
    },
    finish() {
      if (stopped) return;
      finishing = true;
      paused = false;
      clearTimer();
      if (queue.length > 0) {
        const rest = queue;
        queue = "";
        options.onText(rest);
      }
      if (networkDone) {
        completeIfDone();
      } else {
        options.onStatusChange("streaming", null);
      }
    },
  };
}
