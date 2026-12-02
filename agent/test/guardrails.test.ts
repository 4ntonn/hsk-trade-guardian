/** Guardrail unit tests (offline, deterministic). Run: npm test */
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyProfitLock, checkGuardrails, openPosition } from "../src/guardrails.js";

test("stop-loss -3% closes the whole position", () => {
  const pos = openPosition("WHSK/USDT", 100, 10_000_000);
  assert.equal(pos.stopPrice, 97);
  const d = checkGuardrails(pos, 96.9);
  assert.equal(d.action, "CLOSE_ALL");
});

test("price above stop holds", () => {
  const pos = openPosition("WHSK/USDT", 100, 10_000_000);
  assert.equal(checkGuardrails(pos, 99).action, "HOLD");
  assert.equal(checkGuardrails(pos, 102).action, "HOLD");
});

test("profit-lock +3% closes half and moves stop to breakeven", () => {
  const pos = openPosition("WHSK/USDT", 100, 10_000_000);
  const d = checkGuardrails(pos, 103.5);
  assert.equal(d.action, "CLOSE_HALF");
  const locked = applyProfitLock(pos);
  assert.equal(locked.remaining, 0.5);
  assert.equal(locked.stopPrice, 100);
  assert.equal(locked.profitLocked, true);
});

test("after profit-lock, +5% closes the rest; dip to breakeven closes all", () => {
  const pos = applyProfitLock(openPosition("WHSK/USDT", 100, 10_000_000));
  assert.equal(checkGuardrails(pos, 105).action, "CLOSE_ALL");
  assert.equal(checkGuardrails(pos, 104).action, "HOLD");
  // Back at breakeven the moved stop triggers a full close of the remainder.
  assert.equal(checkGuardrails(pos, 99.9).action, "CLOSE_ALL");
});

test("stop-loss boundary is exact: at stop price it closes", () => {
  const pos = openPosition("WBTC/USDT", 60000, 10_000_000);
  assert.equal(pos.stopPrice, 58200);
  assert.equal(checkGuardrails(pos, 58200).action, "CLOSE_ALL");
  assert.equal(checkGuardrails(pos, 58201).action, "HOLD");
});
