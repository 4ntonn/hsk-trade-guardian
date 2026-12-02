/**
 * Shared mutable runtime state: the agent loop writes it, the chat UI reads it.
 * No imports from other agent modules (avoids import cycles).
 */
export interface PositionSnapshot {
  asset: string;
  entryPrice: number;
  size: number;
  remaining: number;
  stopPrice: number;
  profitLocked: boolean;
  baseAmount: string;
  quoteSpent: string;
}

export interface VaultSnapshot {
  address: string;
  paused: boolean;
  perTradeCap: string;
  dailyLossCap: string;
  maxExposure: string;
  currentExposure: string;
  dailyLossRemaining: string;
  tUsdtBalance: string;
}

export const runtimeState = {
  startedAt: new Date().toISOString(),
  mode: "live" as "live" | "dry-run" | "simulate" | "observe-only",
  chainId: 133,
  prices: {} as Record<string, number>,
  positions: [] as PositionSnapshot[],
  vault: null as VaultSnapshot | null,
  cycles: 0,
  tradesExecuted: 0,
  lastError: "",
  lastCycleAt: "",
  auditTail: [] as string[],
};

export function pushAuditLine(line: string): void {
  runtimeState.auditTail.push(line);
  if (runtimeState.auditTail.length > 100) runtimeState.auditTail.shift();
}
