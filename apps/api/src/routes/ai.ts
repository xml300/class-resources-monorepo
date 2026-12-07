import { Router } from "express";
import { aiAgentTurnRequestSchema, aiStreamRequestSchema } from "@repo/shared";
import { createAbortOnClose, parseBody } from "../lib/routeHelpers.js";
import { createRateLimiter } from "../middleware/rateLimit.js";
import { GeminiConfigError, runAgentTurn, streamStyledCode } from "../services/gemini.js";

export const aiRouter = Router();

const aiStreamLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 60,
  keyPrefix: "ai-stream",
  message: "Too many AI requests. Please wait a moment and try again.",
});

aiRouter.post("/stream", aiStreamLimiter, async (req, res) => {
  const data = parseBody(aiStreamRequestSchema, req.body, res, "Invalid AI stream request");
  if (!data) return;

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  const { signal, cleanup } = createAbortOnClose(res);
  const sendEvent = (payload: Record<string, unknown>) => {
    if (!res.writableEnded && !signal.aborted) res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    for await (const text of streamStyledCode(data, signal)) sendEvent({ text });
    sendEvent({ done: true });
  } catch (err) {
    if (!signal.aborted) {
      console.error("[ai/stream] error:", err);
      sendEvent({ error: err instanceof Error ? err.message : "Failed to stream from Gemini" });
    }
  } finally {
    cleanup();
    if (!res.writableEnded) res.end();
  }
});

aiRouter.post("/agent", aiStreamLimiter, async (req, res) => {
  const data = parseBody(aiAgentTurnRequestSchema, req.body, res, "Invalid AI agent request");
  if (!data) return;

  const { signal, cleanup } = createAbortOnClose(res);
  try {
    const result = await runAgentTurn(data, signal);
    if (!res.writableEnded) res.json(result);
  } catch (err) {
    if (!signal.aborted && !res.writableEnded) {
      console.error("[ai/agent] error:", err);
      const status = err instanceof GeminiConfigError ? 503 : 500;
      res.status(status).json({ error: err instanceof Error ? err.message : "Failed to run AI agent turn" });
    }
  } finally {
    cleanup();
  }
});
