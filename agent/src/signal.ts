/**
 * Deterministic multi-factor signal: momentum + mean-reversion on a rolling
 * price window. No LLM in the hot path — the score is reproducible and
 * auditable; Gemini is only used (optionally, Day 2+) to narrate decisions.
 *
 * Score in [-1, 1]: > +0.35 = BUY, < -0.35 = SELL, else HOLD.
 */
export interface SignalInput {
  prices: number[]; // oldest -> newest, same asset
  currentPrice: number;
}

export interface Signal {
  action: "BUY" | "SELL" | "HOLD";
  score: number;
  momentum: number;
  meanReversion: number;
  reason: string;
}

const BUY_THRESHOLD = 0.35;
const SELL_THRESHOLD = -0.35;

function sma(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** Momentum: % change of the last price vs the window mean (clamped). */
function momentum(prices: number[]): number {
  if (prices.length < 3) return 0;
  const mean = sma(prices.slice(0, -1));
  if (mean === 0) return 0;
  const chg = (prices[prices.length - 1] - mean) / mean;
  return Math.max(-1, Math.min(1, chg * 10)); // 10% move -> full signal
}

/** Mean-reversion: distance from the long window mean, inverted. */
function meanReversion(prices: number[]): number {
  if (prices.length < 5) return 0;
  const mean = sma(prices);
  const last = prices[prices.length - 1];
  if (mean === 0) return 0;
  const dev = (last - mean) / mean;
  return Math.max(-1, Math.min(1, -dev * 8)); // 12.5% above mean -> full sell signal
}

export function scoreSignal(input: SignalInput): Signal {
  const mom = momentum(input.prices);
  const mr = meanReversion(input.prices);
  const score = 0.6 * mom + 0.4 * mr;
  const action = score > BUY_THRESHOLD ? "BUY" : score < SELL_THRESHOLD ? "SELL" : "HOLD";
  return {
    action,
    score: Math.round(score * 1000) / 1000,
    momentum: Math.round(mom * 1000) / 1000,
    meanReversion: Math.round(mr * 1000) / 1000,
    reason: `momentum=${mom.toFixed(3)} meanRev=${mr.toFixed(3)} price=${input.currentPrice}`,
  };
}
