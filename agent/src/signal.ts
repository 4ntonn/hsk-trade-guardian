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
  return Math.max(-1, Math.min(1, chg * 15)); // ~6.7% move -> full signal
}

/**
 * Mean-reversion: only fires when price is FAR from the window mean.
 *
 * Day 2 fix: the Day 1 version had no dead zone, so on any steady trend
 * the mean-reversion term almost exactly cancelled momentum
 * (score ≈ 0.28 × momentum, capped below the 0.35 BUY threshold) and the
 * agent could never fire a trade. Now deviations within ±5% of the mean
 * score 0 (normal trend), and only an extreme excursion vetoes the trend.
 */
function meanReversion(prices: number[]): number {
  if (prices.length < 5) return 0;
  const mean = sma(prices);
  const last = prices[prices.length - 1];
  if (mean === 0) return 0;
  const dev = (last - mean) / mean;
  const excess = Math.abs(dev) - 0.05;
  if (excess <= 0) return 0;
  return Math.max(-1, Math.min(1, -Math.sign(dev) * excess * 8));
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
