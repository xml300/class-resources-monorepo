import type { AiStreamRequestInput } from "@repo/shared";

export const DEFAULT_TYPING_WPM = 200;
const BASELINE_TYPING_WPM = 120;

/**
 * Computes the next typing chunk span starting at `offset` in `text` (O(1), no string slicing).
 * - On `\n`, consumes the newline plus any leading spaces/tabs in one chunk (IDE auto-indent).
 * - Otherwise consumes a single character.
 */
export function nextTypingSpan(text: string, offset: number): { end: number; isLineBreak: boolean } {
  if (text[offset] === "\n") {
    let end = offset + 1;
    while (end < text.length && (text[end] === " " || text[end] === "\t")) end++;
    return { end, isLineBreak: true };
  }
  return { end: offset + 1, isLineBreak: false };
}

export function takeNextTypingChunk(queue: string): {
  chunk: string;
  rest: string;
  isLineBreak: boolean;
} {
  const { end, isLineBreak } = nextTypingSpan(queue, 0);
  return { chunk: queue.slice(0, end), rest: queue.slice(end), isLineBreak };
}

/**
 * Compute delay in milliseconds after emitting a typing chunk.
 * - Baseline 120 WPM: ~45ms keystrokes, 220/310ms line pauses.
 * - Default 200 WPM: ~27ms keystrokes (24-30ms jittered), 132/186ms line pauses.
 */
export function computeCharDelayMs(
  chunk: string,
  wpm = DEFAULT_TYPING_WPM,
  jitter = true,
  prevChar = ""
): number {
  const safeWpm = Math.max(30, Math.min(400, wpm));
  const speedScale = BASELINE_TYPING_WPM / safeWpm;

  if (chunk.startsWith("\n")) {
    const basePause = prevChar === "}" || prevChar === "\n" ? 310 : 220;
    const variance = jitter ? 0.8 + Math.random() * 0.45 : 1;
    return Math.max(60, Math.round(basePause * speedScale * variance));
  }

  const variance = jitter ? 0.89 + Math.random() * 0.22 : 1;
  return Math.max(15, Math.round(45 * speedScale * variance));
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
      if (trimmedStart.length < 3 && "`".repeat(trimmedStart.length) === trimmedStart) return "";

      if (trimmedStart.startsWith("```")) {
        const nlIdx = trimmedStart.indexOf("\n");
        if (nlIdx === -1 && trimmedStart.length < 40) return "";
        text = nlIdx === -1 ? trimmedStart.slice(3) : trimmedStart.slice(nlIdx + 1);
      } else {
        text = this.startBuf;
      }
      this.started = true;
      this.startBuf = "";
    }

    const combined = this.tailBuf + text;
    if (combined.length <= 8) {
      this.tailBuf = combined;
      return "";
    }
    this.tailBuf = combined.slice(-8);
    return combined.slice(0, -8);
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

type StreamPhase = "streaming" | "paused" | "finishing" | "stopped";

export function startAiTypingStream(options: TypingStreamOptions): TypingStreamController {
  const wpm = options.wpm ?? DEFAULT_TYPING_WPM;
  const abortController = new AbortController();
  const stripper = new StreamingFenceStripper();

  let phase: StreamPhase = "streaming";
  let buffer = "";
  let cursor = 0;
  let networkDone = false;
  let timerId: number | null = null;
  let lastChar = "";
  let atLineStart = false;

  const remainingLength = () => buffer.length - cursor;
  const clearTimer = () => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };
  const compactIfNeeded = () => {
    if (cursor > 4096 && cursor >= buffer.length / 2) {
      buffer = buffer.slice(cursor);
      cursor = 0;
    }
  };

  const completeIfDone = () => {
    if (phase === "stopped" || !networkDone || remainingLength() > 0) return;
    clearTimer();
    phase = "stopped";
    options.onStatusChange("idle", null);
    options.onComplete?.();
  };

  const flushRemaining = () => {
    if (remainingLength() === 0) return;
    const rest = buffer.slice(cursor);
    buffer = "";
    cursor = 0;
    options.onText(rest);
  };

  const scheduleNext = () => {
    if (phase === "stopped" || phase === "paused" || timerId !== null) return;
    if (remainingLength() === 0) return completeIfDone();

    if (phase === "finishing") {
      flushRemaining();
      return completeIfDone();
    }

    // Emit indentation arriving immediately after a newline with zero delay
    if (atLineStart && (buffer[cursor] === " " || buffer[cursor] === "\t")) {
      let end = cursor + 1;
      while (end < buffer.length && (buffer[end] === " " || buffer[end] === "\t")) end++;
      const chunk = buffer.slice(cursor, end);
      cursor = end;
      atLineStart = false;
      compactIfNeeded();
      options.onText(chunk);
      if (remainingLength() === 0) return completeIfDone();
      return scheduleNext();
    }

    const prevChar = lastChar;
    const { end, isLineBreak } = nextTypingSpan(buffer, cursor);
    const chunk = buffer.slice(cursor, end);
    cursor = end;
    compactIfNeeded();

    atLineStart = isLineBreak && chunk === "\n";
    lastChar = isLineBreak ? "\n" : chunk;
    options.onText(chunk);

    if (remainingLength() === 0) return completeIfDone();

    timerId = window.setTimeout(() => {
      timerId = null;
      scheduleNext();
    }, computeCharDelayMs(chunk, wpm, true, prevChar));
  };

  const enqueue = (text: string) => {
    if (!text || phase === "stopped") return;
    if (phase === "finishing") return options.onText(text);
    buffer += text;
    if (phase === "streaming" && timerId === null) scheduleNext();
  };

  const isStopped = () => phase === "stopped";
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
        throw new Error(typeof body.error === "string" ? body.error : `AI request failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = "";

      while (!isStopped()) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
        const parts = sseBuffer.split(/\r?\n\r?\n/);
        sseBuffer = parts.pop() ?? "";

        for (const part of parts) {
          const line = part.split(/\r?\n/).find((l) => l.startsWith("data: "));
          const rawJson = line?.slice(6).trim();
          if (!rawJson) continue;
          let parsed: { text?: string; done?: boolean; error?: string };
          try {
            parsed = JSON.parse(rawJson);
          } catch {
            continue;
          }
          if (parsed.error) throw new Error(parsed.error);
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

      if (!isStopped() && !networkDone) {
        const tail = stripper.flush();
        if (tail) enqueue(tail);
        networkDone = true;
        completeIfDone();
      }
    } catch (err) {
      if (isStopped() || abortController.signal.aborted) return;
      clearTimer();
      phase = "stopped";
      options.onStatusChange("error", err instanceof Error ? err.message : "AI streaming failed");
    }
  })();

  return {
    pause() {
      if (phase !== "streaming") return;
      phase = "paused";
      clearTimer();
      options.onStatusChange("paused", null);
    },
    resume() {
      if (phase !== "paused") return;
      phase = "streaming";
      options.onStatusChange("streaming", null);
      scheduleNext();
    },
    stop() {
      if (phase === "stopped") return;
      phase = "stopped";
      buffer = "";
      cursor = 0;
      clearTimer();
      abortController.abort();
      options.onStatusChange("idle", null);
      options.onComplete?.();
    },
    finish() {
      if (phase === "stopped") return;
      phase = "finishing";
      clearTimer();
      flushRemaining();
      if (networkDone) completeIfDone();
      else options.onStatusChange("streaming", null);
    },
  };
}
