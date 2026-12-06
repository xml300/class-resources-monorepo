import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TYPING_WPM,
  StreamingFenceStripper,
  computeCharDelayMs,
  takeNextTypingChunk,
} from "./typingStream.ts";

test("takeNextTypingChunk emits newline plus leading indentation instantly", () => {
  const step1 = takeNextTypingChunk("\n    const x = 1;");
  assert.equal(step1.chunk, "\n    ");
  assert.equal(step1.rest, "const x = 1;");
  assert.equal(step1.isLineBreak, true);

  const step2 = takeNextTypingChunk(step1.rest);
  assert.equal(step2.chunk, "c");
  assert.equal(step2.rest, "onst x = 1;");
  assert.equal(step2.isLineBreak, false);
});

test("computeCharDelayMs uses 24-30ms keystrokes at default 200 WPM and scales cleanly", () => {
  assert.equal(DEFAULT_TYPING_WPM, 200);
  const keystroke200 = computeCharDelayMs("a", 200, false);
  const linePause200 = computeCharDelayMs("\n    ", 200, false, ";");
  const blockPause200 = computeCharDelayMs("\n", 200, false, "}");

  assert.equal(keystroke200, 27);
  assert.equal(linePause200, 132);
  assert.equal(blockPause200, 186);

  assert.equal(computeCharDelayMs("a", 120, false), 45);

  for (let i = 0; i < 30; i++) {
    const jittered = computeCharDelayMs("x", 200, true);
    assert.ok(jittered >= 24 && jittered <= 30, `Expected 24-30ms, got ${jittered}`);
  }
});

test("StreamingFenceStripper strips split leading and trailing markdown fences", () => {
  const stripper = new StreamingFenceStripper();
  const chunks = ["``", "`ts\n", "const x = 1;\n", "console.log(x);\n``", "`\n"];
  let out = "";
  for (const c of chunks) {
    out += stripper.push(c);
  }
  out += stripper.flush();
  assert.equal(out, "const x = 1;\nconsole.log(x);");
});

test("StreamingFenceStripper preserves raw code without fences", () => {
  const stripper = new StreamingFenceStripper();
  const chunks = ["function add(a, b) {\n", "    return a + b;\n}"];
  let out = "";
  for (const c of chunks) {
    out += stripper.push(c);
  }
  out += stripper.flush();
  assert.equal(out, "function add(a, b) {\n    return a + b;\n}");
});
