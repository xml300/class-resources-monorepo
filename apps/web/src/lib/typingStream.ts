import type { AiStreamRequestInput } from "@repo/shared";

export const DEFAULT_TYPING_WPM = 120;

/**
 * Take the next unit to insert:
 * - On a newline, consumes the newline plus any leading horizontal indentation
 *   (spaces/tabs) in one instant chunk, mimicking IDE auto-indent.
 * - Otherwise, consumes a single character.
 */
export function takeNextTypingChunk(queue: string): {
  chunk: string;
  rest: string;
  isLineBreak: boolean;
} {
  if (queue[0] === "\n") {
    let end = 1;
    while (end < queue.length && (queue[end] === " " || queue[end] === "\t")) {
      end += 1;
    }
    return {
      chunk: queue.slice(0, end),
      rest: queue.slice(end),
      isLineBreak: true,
    };
  }
  return {
    chunk: queue[0],
    rest: queue.slice(1),
    isLineBreak: false,
  };
}

/**
 * Compute delay in milliseconds after emitting a typing chunk.
 * - Regular keystrokes: crisp 40-50ms (scaled if wpm != 120).
 * - Line breaks (with instant indentation): natural human pause between lines
 *   (~180-290ms, slightly longer after closing braces or blank lines).
 */
export function computeCharDelayMs(
  chunk: string,
  wpm = DEFAULT_TYPING_WPM,
  jitter = true,
  prevChar = ""
): number {
  const safeWpm = Math.max(30, Math.min(400, wpm));
  const speedScale = DEFAULT_TYPING_WPM / safeWpm;

  if (chunk.startsWith("\n")) {
    const isBlockEnd = prevChar === "}" || prevChar === "\n";
    const basePause = isBlockEnd ? 310 : 220;
    const variance = jitter ? 0.8 + Math.random() * 0.45 : 1;
    return Math.max(60, Math.round(basePause * speedScale * variance));
  }

  // Snappy 40-50ms keystrokes at default 120 WPM
  const baseKeyMs = 45;
  const variance = jitter ? 0.89 + Math.random() * 0.22 : 1; // ~40-50ms
  return Math.max(15, Math.round(baseKeyMs * speedScale * variance));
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
  let lastChar = "";
  let atLineStart = false;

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

    let chunk: string;
    let isLineBreak = false;

    // If a newline ended the previous chunk and indentation arrives next, emit it instantly
    if (atLineStart && (queue[0] === " " || queue[0] === "\t")) {
      let end = 1;
      while (end < queue.length && (queue[end] === " " || queue[end] === "\t")) {
        end += 1;
      }
      chunk = queue.slice(0, end);
      queue = queue.slice(end);
      atLineStart = false;
      options.onText(chunk);
      if (queue.length === 0) {
        completeIfDone();
        return;
      }
      // Instant indentation — continue immediately to the first code character
      scheduleNext();
      return;
    }

    const prevChar = lastChar;
    const next = takeNextTypingChunk(queue);
    chunk = next.chunk;
    queue = next.rest;
    isLineBreak = next.isLineBreak;
    atLineStart = isLineBreak && chunk === "\n";
    lastChar = isLineBreak ? "\n" : chunk;

    options.onText(chunk);

    if (queue.length === 0) {
      completeIfDone();
      return;
    }

    const delay = computeCharDelayMs(chunk, wpm, true, prevChar);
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
