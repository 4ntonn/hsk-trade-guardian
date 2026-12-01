/**
 * Guardrails (LONG spot, adapted from the Quote.Trade playbook, inverted):
 *  - stop-loss -3% from entry  -> close the whole position
 *  - profit-lock +3%           -> close half, move stop to breakeven
 *  - take-profit +5%           -> close the rest (or trailing stop)
 *  - max 2 open positions at once; never trade while the vault is paused.
 */
import { CONFIG } from "./config.js";

export interface Position {
  asset: string;
  entryPrice: number;
  size: number; // quote units
  remaining: number; // fraction left, 1 = full
  stopPrice: number;
  profitLocked: boolean;
}

export type GuardrailDecision =
  | { action: "HOLD"; reason: string }
  | { action: "CLOSE_ALL"; reason: string }
  | { action: "CLOSE_HALF"; reason: string };

export function checkGuardrails(pos: Position, price: number): GuardrailDecision {
  const ret = (price - pos.entryPrice) / pos.entryPrice;

  if (price <= pos.stopPrice) {
    return { action: "CLOSE_ALL", reason: `stop-loss hit: ${retToPct(ret)} vs stop ${pos.stopPrice}` };
  }
  if (!pos.profitLocked && ret >= CONFIG.profitLockPct) {
    return { action: "CLOSE_HALF", reason: `profit-lock +3%: ${retToPct(ret)} — close half, stop to breakeven` };
  }
  if (pos.profitLocked && ret >= CONFIG.takeProfitPct) {
    return { action: "CLOSE_ALL", reason: `take-profit +5%: ${retToPct(ret)} — close remainder` };
  }
  return { action: "HOLD", reason: `within guardrails: ${retToPct(ret)}` };
}

export function applyProfitLock(pos: Position): Position {
  return { ...pos, remaining: pos.remaining / 2, stopPrice: pos.entryPrice, profitLocked: true };
}

export function openPosition(asset: string, entryPrice: number, size: number): Position {
  return {
    asset,
    entryPrice,
    size,
    remaining: 1,
    stopPrice: entryPrice * (1 + CONFIG.stopLossPct),
    profitLocked: false,
  };
}

function retToPct(ret: number): string {
  return `${(ret * 100).toFixed(2)}%`;
}
