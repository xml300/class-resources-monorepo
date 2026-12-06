import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyRemoteStatePatch,
  diffRemoteState,
  extractGoogleSlidesId,
  remoteCommandSchema,
  webrtcSignalPayloadSchema,
  type RemoteStateSnapshot,
} from "@repo/shared";
import {
  normalizeRoomCode,
  WebRtcRoomStore,
  type SignalEnvelope,
} from "./webrtcRoomStore.js";

describe("WebRtcRoomStore", () => {
  it("creates rooms, relays queued and live signals, and closes rooms", () => {
    const store = new WebRtcRoomStore(60_000);
    const created = store.createRoom(1000);

    assert.match(created.code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.equal(normalizeRoomCode(created.code.replace("-", "").toLowerCase()), created.code);

    // Client sends join before host attaches listener -> queued
    const joinRes = store.relaySignal(created.code, {
      sender: "client",
      clientId: "c1",
      kind: "client-join",
    });
    assert.deepEqual(joinRes, { ok: true });

    const hostReceived: SignalEnvelope[] = [];
    const unsubHost = store.subscribeHost(created.code, created.hostToken, (env) => {
      hostReceived.push(env);
    });
    assert.ok(unsubHost);
    assert.equal(hostReceived.length, 1);
    assert.equal(hostReceived[0].kind, "client-join");

    // Host sends offer with invalid token -> 403
    const badOffer = store.relaySignal(created.code, {
      sender: "host",
      clientId: "c1",
      hostToken: "wrong",
      kind: "offer",
      payload: { type: "offer", sdp: "v=0" },
    });
    assert.equal(badOffer.ok, false);
    if (!badOffer.ok) assert.equal(badOffer.status, 403);

    // Client subscribes and receives valid offer from host
    const clientReceived: SignalEnvelope[] = [];
    const unsubClient = store.subscribeClient(created.code, "c1", (env) => {
      clientReceived.push(env);
    });
    assert.ok(unsubClient);

    const goodOffer = store.relaySignal(created.code, {
      sender: "host",
      clientId: "c1",
      hostToken: created.hostToken,
      kind: "offer",
      payload: { type: "offer", sdp: "v=0" },
    });
    assert.deepEqual(goodOffer, { ok: true });
    assert.equal(clientReceived.length, 1);
    assert.equal(clientReceived[0].kind, "offer");

    // Batched ICE candidates signal validates and relays cleanly
    const batchPayload = webrtcSignalPayloadSchema.parse({
      sender: "client",
      clientId: "c1",
      kind: "ice-candidates",
      payload: [
        { candidate: "candidate:1 1 udp 1 127.0.0.1 1234 typ host" },
        { candidate: "candidate:2 1 udp 1 192.168.1.2 5678 typ srflx" },
      ],
    });
    const batchRes = store.relaySignal(created.code, batchPayload);
    assert.deepEqual(batchRes, { ok: true });
    assert.equal(hostReceived.length, 2);
    assert.equal(hostReceived[1].kind, "ice-candidates");

    // Closing room notifies connected client
    assert.equal(store.closeRoom(created.code, created.hostToken), true);
    assert.equal(clientReceived.length, 2);
    assert.equal(clientReceived[1].kind, "room-closed");
    assert.equal(store.getRoomInfo(created.code).exists, false);

    unsubHost();
    unsubClient();
  });

  it("cleans up expired rooms", () => {
    const store = new WebRtcRoomStore(1000);
    const created = store.createRoom(1000);
    assert.equal(store.cleanupExpired(1500), 0);
    assert.equal(store.cleanupExpired(2500), 1);
    assert.equal(store.getRoomInfo(created.code).exists, false);
  });
});

describe("Google Slides URL & Remote Command schemas", () => {
  it("extracts presentation IDs from Google Slides URLs and raw IDs", () => {
    assert.equal(
      extractGoogleSlidesId(
        "https://docs.google.com/presentation/d/15l49rcEJFVVFyZcNFsdtUSxYn9Y9eIAEO4kvCTsx4HY/edit#slide=id.p"
      ),
      "15l49rcEJFVVFyZcNFsdtUSxYn9Y9eIAEO4kvCTsx4HY"
    );
    assert.equal(
      extractGoogleSlidesId("15l49rcEJFVVFyZcNFsdtUSxYn9Y9eIAEO4kvCTsx4HY"),
      "15l49rcEJFVVFyZcNFsdtUSxYn9Y9eIAEO4kvCTsx4HY"
    );
    assert.equal(extractGoogleSlidesId("https://example.com/slides"), null);
  });

  it("validates remote commands", () => {
    assert.equal(remoteCommandSchema.safeParse({ type: "slides_next" }).success, true);
    assert.equal(
      remoteCommandSchema.safeParse({ type: "slides_goto", slide: 5 }).success,
      true
    );
    assert.equal(
      remoteCommandSchema.safeParse({ type: "editor_run" }).success,
      true
    );
    assert.equal(
      remoteCommandSchema.safeParse({ type: "slides_goto", slide: 0 }).success,
      false
    );
  });
});

describe("RemoteStateSnapshot delta diff & patch", () => {
  const baseSnapshot: RemoteStateSnapshot = {
    type: "state_snapshot",
    pathname: "/slides",
    zoomPercent: 100,
    banner: null,
    activeDayNumber: 1,
    days: [
      { id: "d1", dayNumber: 1, title: "Day 1: Intro", isLocked: false },
      { id: "d2", dayNumber: 2, title: "Day 2: Async", isLocked: false },
    ],
    dayResources: [
      { id: "r1", title: "Deck 1", type: "SLIDES", isSlides: true },
      { id: "r2", title: "Starter Code", type: "CODE", isSlides: false },
    ],
    slides: {
      active: true,
      presentationId: "abc123",
      title: "Deck 1",
      currentSlide: 1,
      totalSlides: 20,
      blackout: false,
      mode: "pdf",
    },
    editor: {
      active: false,
      projectId: "p1",
      projectTitle: "Demo Project",
      projects: [{ id: "p1", title: "Demo Project" }],
      files: ["index.js", "package.json", "src/app.js"],
      activeFile: "index.js",
      phase: "idle",
      rightTab: "console",
      ai: { status: "idle", wpm: 200, error: null },
      agent: {
        status: "idle",
        liveType: true,
        wpm: 200,
        activeStep: null,
        error: null,
        messages: [
          { id: "m1", role: "user", text: "Add a health endpoint", timestamp: 1 },
          {
            id: "m2",
            role: "assistant",
            text: "Added /health to index.js",
            steps: [{ id: "s1", tool: "edit", label: "Edit index.js", status: "done" }],
            timestamp: 2,
          },
        ],
      },
    },
  };

  it("returns null when state is unchanged", () => {
    const clone: RemoteStateSnapshot = JSON.parse(JSON.stringify(baseSnapshot));
    assert.equal(diffRemoteState(baseSnapshot, clone), null);
  });

  it("emits a minimal patch when advancing a slide and applies cleanly", () => {
    const next: RemoteStateSnapshot = {
      ...baseSnapshot,
      slides: { ...baseSnapshot.slides, currentSlide: 2 },
    };
    const patch = diffRemoteState(baseSnapshot, next);
    assert.deepEqual(patch, {
      type: "state_patch",
      slides: { currentSlide: 2 },
    });
    assert.ok(JSON.stringify(patch).length < JSON.stringify(next).length / 10);
    assert.deepEqual(applyRemoteStatePatch(baseSnapshot, patch!), next);
  });

  it("upserts only new or modified agent messages and replaces on clear", () => {
    const appended: RemoteStateSnapshot = {
      ...baseSnapshot,
      editor: {
        ...baseSnapshot.editor,
        agent: {
          ...baseSnapshot.editor.agent!,
          status: "thinking",
          activeStep: "Planning",
          messages: [
            ...baseSnapshot.editor.agent!.messages,
            { id: "m3", role: "user", text: "Add tests", timestamp: 3 },
          ],
        },
      },
    };
    const appendPatch = diffRemoteState(baseSnapshot, appended);
    assert.ok(appendPatch?.editor?.agent?.messagesPatch);
    assert.equal(appendPatch.editor.agent.messagesPatch.mode, "upsert");
    assert.deepEqual(
      appendPatch.editor.agent.messagesPatch.messages.map((m) => m.id),
      ["m3"]
    );
    assert.deepEqual(applyRemoteStatePatch(baseSnapshot, appendPatch), appended);

    // Clear chat -> replace with []
    const cleared: RemoteStateSnapshot = {
      ...appended,
      editor: {
        ...appended.editor,
        agent: {
          ...appended.editor.agent!,
          status: "idle",
          activeStep: null,
          messages: [],
        },
      },
    };
    const clearPatch = diffRemoteState(appended, cleared);
    assert.equal(clearPatch?.editor?.agent?.messagesPatch?.mode, "replace");
    assert.deepEqual(clearPatch?.editor?.agent?.messagesPatch?.messages, []);
    assert.deepEqual(applyRemoteStatePatch(appended, clearPatch!), cleared);
  });
});

