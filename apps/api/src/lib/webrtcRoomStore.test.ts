import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractGoogleSlidesId,
  remoteCommandSchema,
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
