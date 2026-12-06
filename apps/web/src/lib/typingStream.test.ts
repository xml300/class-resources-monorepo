import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TYPING_WPM,
  StreamingFenceStripper,
  computeCharDelayMs,
} from "./typingStream.ts";

test("computeCharDelayMs averages ~100ms per char at 120 WPM", () => {
  assert.equal(DEFAULT_TYPING_WPM, 120);
  const regular = computeCharDelayMs("a", 120, false);
  const space = computeCharDelayMs(" ", 120, false);
  const newline = computeCharDelayMs("\n", 120, false);

  assert.equal(regular, 95);
  assert.equal(space, 55);
  assert.equal(newline, 150);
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
