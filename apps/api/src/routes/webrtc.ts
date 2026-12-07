import { Router } from "express";
import { webrtcSignalPayloadSchema } from "@repo/shared";
import { normalizeRoomCode, webrtcRoomStore, type SignalEnvelope } from "../lib/webrtcRoomStore.js";

export const webrtcRouter = Router();

webrtcRouter.post("/rooms", (_req, res) => {
  res.status(201).json(webrtcRoomStore.createRoom());
});

webrtcRouter.get("/rooms/:code", (req, res) => {
  res.json(webrtcRoomStore.getRoomInfo(req.params.code));
});

webrtcRouter.delete("/rooms/:code", (req, res) => {
  const hostToken =
    (typeof req.body?.hostToken === "string" && req.body.hostToken) ||
    (typeof req.query.hostToken === "string" && req.query.hostToken) ||
    req.header("x-host-token") ||
    undefined;

  if (!webrtcRoomStore.closeRoom(req.params.code, hostToken)) {
    return void res.status(404).json({ error: "Room not found or invalid host token" });
  }
  res.json({ closed: true });
});

webrtcRouter.get("/rooms/:code/events", (req, res) => {
  const code = normalizeRoomCode(req.params.code);
  const role = req.query.role === "host" ? "host" : "client";
  const clientId = typeof req.query.clientId === "string" ? req.query.clientId.trim() : "";
  const hostToken = typeof req.query.hostToken === "string" ? req.query.hostToken.trim() : "";

  const writeEvent = (event: string, data: unknown) => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  let unsubscribe: (() => void) | null = null;
  const listener = (envelope: SignalEnvelope) => writeEvent("signal", envelope);

  if (role === "host") {
    if (!webrtcRoomStore.verifyHost(code, hostToken)) {
      return void res.status(403).json({ error: "Invalid room code or host token" });
    }
    unsubscribe = webrtcRoomStore.subscribeHost(code, hostToken, listener);
  } else {
    if (!clientId) return void res.status(400).json({ error: "clientId is required" });
    if (!webrtcRoomStore.getRoomInfo(code).exists) {
      return void res.status(404).json({ error: "Room not found" });
    }
    unsubscribe = webrtcRoomStore.subscribeClient(code, clientId, listener);
  }

  if (!unsubscribe) return void res.status(404).json({ error: "Room not found" });

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  writeEvent("connected", { code, role, clientId: clientId || null });

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, 20_000);

  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe?.();
  });
});

webrtcRouter.post("/rooms/:code/signal", (req, res) => {
  const parsed = webrtcSignalPayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    return void res.status(400).json({
      error: "Invalid signal payload",
      details: parsed.error.flatten(),
    });
  }
  const result = webrtcRoomStore.relaySignal(req.params.code, parsed.data);
  if (!result.ok) return void res.status(result.status).json({ error: result.error });
  res.json({ ok: true });
});
