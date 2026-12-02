/** Signal unit tests (offline, deterministic). Run: npm test */
import { test } from "node:test";
import assert from "node:assert/strict";
import { scoreSignal } from "../src/signal.js";

test("rising prices score BUY", () => {
  const prices = [100, 101, 102, 103, 104, 105, 106, 107, 108, 109];
  const s = scoreSignal({ prices, currentPrice: 110 });
  assert.equal(s.action, "BUY");
  assert.ok(s.score > 0.35);
});

test("falling prices score SELL", () => {
  const prices = [110, 109, 108, 107, 106, 105, 104, 103, 102, 101];
  const s = scoreSignal({ prices, currentPrice: 100 });
  assert.equal(s.action, "SELL");
  assert.ok(s.score < -0.35);
});

test("flat prices score HOLD", () => {
  const prices = [100, 100.1, 99.9, 100, 100.05, 99.95, 100, 100.02, 99.98, 100];
  const s = scoreSignal({ prices, currentPrice: 100 });
  assert.equal(s.action, "HOLD");
});

test("too few prices -> HOLD (no signal)", () => {
  const s = scoreSignal({ prices: [100, 101], currentPrice: 102 });
  assert.equal(s.action, "HOLD");
  assert.equal(s.score, 0);
});

test("score is deterministic for the same input", () => {
  const input = { prices: [100, 102, 101, 104, 103, 106, 105, 108], currentPrice: 109 };
  assert.deepEqual(scoreSignal(input), scoreSignal(input));
});
