import { Router } from "express";
import { aiAgentTurnRequestSchema, aiStreamRequestSchema } from "@repo/shared";
import { createRateLimiter } from "../middleware/rateLimit.js";
import {
  GeminiConfigError,
  runAgentTurn,
  streamStyledCode,
} from "../services/gemini.js";

export const aiRouter = Router();

const aiStreamLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 60,
  keyPrefix: "ai-stream",
  message: "Too many AI requests. Please wait a moment and try again.",
});

aiRouter.post("/stream", aiStreamLimiter, async (req, res) => {
  const parsed = aiStreamRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid AI stream request",
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  const abortController = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  };
  res.on("close", onClose);

  const sendEvent = (payload: Record<string, unknown>) => {
    if (res.writableEnded || abortController.signal.aborted) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    for await (const text of streamStyledCode(
      parsed.data,
      abortController.signal
    )) {
      sendEvent({ text });
    }
    sendEvent({ done: true });
  } catch (err) {
    if (!abortController.signal.aborted) {
      console.error("[ai/stream] error:", err);
      const message =
        err instanceof GeminiConfigError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Failed to stream from Gemini";
      sendEvent({ error: message });
    }
  } finally {
    res.off("close", onClose);
    if (!res.writableEnded) {
      res.end();
    }
  }
});

aiRouter.post("/agent", aiStreamLimiter, async (req, res) => {
  const parsed = aiAgentTurnRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid AI agent request",
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const abortController = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  };
  res.on("close", onClose);

  try {
    const result = await runAgentTurn(parsed.data, abortController.signal);
    if (!res.writableEnded) {
      res.json(result);
    }
  } catch (err) {
    if (!abortController.signal.aborted && !res.writableEnded) {
      console.error("[ai/agent] error:", err);
      const status = err instanceof GeminiConfigError ? 503 : 500;
      const message =
        err instanceof Error ? err.message : "Failed to run AI agent turn";
      res.status(status).json({ error: message });
    }
  } finally {
    res.off("close", onClose);
  }
});
