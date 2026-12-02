/**
 * Trade Guardian agent — main loop:
 *   observe -> signal -> act -> verify -> stop
 *
 * Modes:
 *   (default) live loop against HSK testnet (needs RPC + key + vault)
 *   --dry-run  build calldata + quotes, send nothing (still needs RPC)
 *   --once     a single observe/signal cycle, then exit (needs RPC)
 *   --simulate offline demo of the full decision loop on a synthetic price
 *              series — runs anywhere, no RPC, no key, no funds. The loop,
 *              signals, guardrails and settlement accounting are the real
 *              code paths; only the chain calls are replaced by an in-memory
 *              executor. Produces audit.jsonl + a state snapshot.
 *
 * The agent NEVER trades while the vault is paused (on-chain kill switch)
 * or while RUNTIME.halted is set from the chat UI. Every decision lands in
 * audit.jsonl.
 */
import { ethers } from "ethers";
import { ADDRESSES, CONFIG, POOL_META, RUNTIME, RPC_URL } from "./config.js";
import { poolSpotPrice, verifyPools } from "./price.js";
import { scoreSignal } from "./signal.js";
import { applyProfitLock, checkGuardrails, openPosition, type Position } from "./guardrails.js";
import { audit } from "./audit.js";
import { buyAsset, getVaultState, sellAsset, settleTrade, type VaultState } from "./trade.js";
import { runtimeState, type PositionSnapshot, type VaultSnapshot } from "./runtime.js";
import { startServer } from "./server.js";

const BUY_THRESHOLDS = [0.5, 0.35, 0.2]; // by RUNTIME.riskAppetite 0/1/2

const ASSET_POOLS: Record<string, string> = {
  "WHSK/USDT": ADDRESSES.poolWHSK_USDT,
  "WBTC/USDT": ADDRESSES.poolWBTC_USDT,
};

/** One open position per asset + the fill that opened it. */
interface Fill {
  baseAmount: bigint; // base token raw units received on the buy leg
  quoteSpent: bigint; // tUSDT raw units spent on the buy leg
}

const positions: Position[] = [];
const fills = new Map<string, Fill>();
const priceHistory = new Map<string, number[]>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Executor abstraction: live chain calls vs the offline simulator. */
interface Executor {
  buy(asset: string, entryPrice: number): Promise<
    | { txHash: string; amountIn: bigint; amountOut: bigint }
    | { skipped: true; reason: string }
  >;
  sell(asset: string, baseAmount: bigint): Promise<
    | { txHash: string; amountIn: bigint; amountOut: bigint }
    | { skipped: true; reason: string }
  >;
  settle(tokenIn: string, tokenOut: string, amountIn: bigint, amountOut: bigint, pnl: bigint): Promise<void>;
  vaultState(): Promise<VaultState | null>;
}

function makeLiveExecutor(
  provider: ethers.JsonRpcProvider,
  signer: ethers.Wallet | null,
  vaultAddress: string,
  dryRun: boolean,
): Executor {
  return {
    buy: (asset, entryPrice) => buyAsset(provider, signer, vaultAddress, asset, entryPrice, dryRun),
    sell: (asset, baseAmount) => sellAsset(provider, signer, vaultAddress, asset, baseAmount, dryRun),
    settle: (tokenIn, tokenOut, amountIn, amountOut, pnl) =>
      settleTrade(signer, vaultAddress, tokenIn, tokenOut, amountIn, amountOut, pnl, dryRun).then(() => undefined),
    vaultState: () => getVaultState(provider, vaultAddress),
  };
}

/** In-memory executor for --simulate: vault caps enforced, no chain. */
function makeSimExecutor(prices: () => Map<string, number>): Executor {
  let exposure = 0n;
  let lossToday = 0n;
  const perTradeCap = 10_000_000n; // 10 tUSDT
  const dailyLossCap = 5_000_000n; // 5 tUSDT
  const maxExposure = 20_000_000n; // 20 tUSDT
  let tUsdtBalance = 500_000_000n; // 500 tUSDT
  return {
    buy: async (asset, _entryPrice) => {
      const meta = POOL_META[asset];
      const price = prices().get(asset) ?? 0;
      if (lossToday >= dailyLossCap) return { skipped: true, reason: "sim: daily loss budget exhausted" };
      let size = BigInt(RUNTIME.maxTradeSize);
      if (size > tUsdtBalance / 2n) size = tUsdtBalance / 2n;
      if (size > perTradeCap) size = perTradeCap;
      if (size > maxExposure - exposure) size = maxExposure - exposure;
      if (size <= 0n) return { skipped: true, reason: "sim: size 0 after caps" };
      const baseUnits = Number(size) / 1e6 / price; // base tokens
      const amountOut = BigInt(Math.floor(baseUnits * 10 ** meta.dec0));
      exposure += size;
      tUsdtBalance -= size;
      return { txHash: "0xSIM", amountIn: size, amountOut };
    },
    sell: async (asset, baseAmount) => {
      const meta = POOL_META[asset];
      const price = prices().get(asset) ?? 0;
      const baseUnits = Number(baseAmount) / 10 ** meta.dec0;
      const amountOut = BigInt(Math.floor(baseUnits * price * 1e6));
      tUsdtBalance += amountOut;
      return { txHash: "0xSIM", amountIn: baseAmount, amountOut };
    },
    settle: async (_tIn, _tOut, _aIn, _aOut, pnl) => {
      if (pnl < 0n) lossToday += -pnl;
      if (_aIn <= exposure) exposure -= _aIn;
      else exposure = 0n;
    },
    vaultState: async () => ({
      paused: false,
      perTradeCap,
      dailyLossCap,
      maxExposure,
      currentExposure: exposure,
      dailyLossRemaining: dailyLossCap - lossToday,
      tUsdtBalance,
    }),
  };
}

/** Close (part of) a position through the vault, settling both legs. */
async function closePosition(
  exec: Executor,
  asset: string,
  fraction: number,
  exitPrice: number,
  reason: string,
): Promise<void> {
  const idx = positions.findIndex((p) => p.asset === asset);
  if (idx < 0) return;
  const pos = positions[idx];
  const fill = fills.get(asset);
  if (!fill) return;
  const meta = POOL_META[asset];
  const baseToSell = (fill.baseAmount * BigInt(Math.round(fraction * 1000))) / 1000n;
  const quoteSpentPart = (fill.quoteSpent * BigInt(Math.round(fraction * 1000))) / 1000n;
  if (baseToSell <= 0n) return;

  const sold = await exec.sell(asset, baseToSell);
  if ("skipped" in sold) {
    audit("close_skipped", { asset, reason: sold.reason, exitPrice });
    return;
  }
  // Settle both legs: buy leg realises the round-trip PnL, sell leg settles flat.
  const pnl = sold.amountOut - quoteSpentPart;
  await exec.settle(meta.tokenIn, meta.tokenOut, quoteSpentPart, sold.amountOut, pnl);
  await exec.settle(meta.tokenOut, meta.tokenIn, baseToSell, sold.amountOut, 0n);
  audit("close_executed", {
    asset, fraction, exitPrice, reason,
    txHash: sold.txHash, quoteReceived: sold.amountOut.toString(), pnl: pnl.toString(),
  });
  if (fraction >= 1) {
    positions.splice(idx, 1);
    fills.delete(asset);
  } else {
    fill.baseAmount -= baseToSell;
    fill.quoteSpent -= quoteSpentPart;
    // NOTE: `remaining` is NOT touched here — runCycle already halved it via
    // applyProfitLock before calling closePosition. Only the notional size
    // (display) shrinks by the sold fraction.
    positions[idx] = { ...pos, size: pos.size * (1 - fraction) };
  }
}

/** One observe -> signal -> act cycle for every watched asset. */
async function runCycle(exec: Executor, prices: Map<string, number>): Promise<void> {
  const vault = await exec.vaultState().catch(() => null);
  if (vault?.paused) {
    audit("kill_switch_active", {});
    console.warn("[stop] vault paused — holding, no trades this cycle.");
    return;
  }
  if (RUNTIME.halted) {
    audit("loop_halted", {});
    return;
  }
  for (const asset of RUNTIME.assets) {
    const price = prices.get(asset);
    if (price === undefined) continue;
    const hist = priceHistory.get(asset) ?? [];
    hist.push(price);
    if (hist.length > 60) hist.shift();
    priceHistory.set(asset, hist);

    // --- guardrails on open positions first ---
    const pos = positions.find((p) => p.asset === asset);
    if (pos) {
      const decision = checkGuardrails(pos, price);
      audit("guardrail_check", { asset, price, ...decision });
      if (decision.action === "CLOSE_HALF") {
        const updated = applyProfitLock(pos);
        positions.splice(positions.indexOf(pos), 1, updated);
        await closePosition(exec, asset, 0.5, price, decision.reason);
        audit("close_half", { asset, price, reason: decision.reason });
      } else if (decision.action === "CLOSE_ALL") {
        await closePosition(exec, asset, 1, price, decision.reason);
        audit("close_all", { asset, price, reason: decision.reason });
      }
      continue;
    }

    // --- signal ---
    const signal = scoreSignal({ prices: hist, currentPrice: price });
    audit("signal", { asset, price, ...signal });
    const buyThreshold = BUY_THRESHOLDS[RUNTIME.riskAppetite] ?? 0.35;

    // --- act ---
    if (signal.score > buyThreshold && positions.length < 2) {
      const res = await exec.buy(asset, price);
      if ("skipped" in res) {
        audit("trade_skipped", { asset, price, reason: res.reason, score: signal.score });
        continue;
      }
      positions.push(openPosition(asset, price, Number(res.amountIn)));
      fills.set(asset, { baseAmount: res.amountOut, quoteSpent: res.amountIn });
      runtimeState.tradesExecuted += 1;
      audit("trade_executed", {
        asset, price, score: signal.score, txHash: res.txHash,
        amountIn: res.amountIn.toString(), amountOut: res.amountOut.toString(),
      });
      console.log(`[trade] BUY ${asset} @ ${price} tx=${res.txHash}`);
    }
  }
  runtimeState.cycles += 1;
  runtimeState.lastCycleAt = new Date().toISOString();
  runtimeState.prices = Object.fromEntries(prices);
  runtimeState.positions = positions.map((p) => {
    const f = fills.get(p.asset);
    return {
      ...p,
      baseAmount: f?.baseAmount.toString() ?? "0",
      quoteSpent: f?.quoteSpent.toString() ?? "0",
    } satisfies PositionSnapshot;
  });
  if (vault) {
    runtimeState.vault = {
      address: CONFIG.vaultAddress,
      paused: vault.paused,
      perTradeCap: vault.perTradeCap.toString(),
      dailyLossCap: vault.dailyLossCap.toString(),
      maxExposure: vault.maxExposure.toString(),
      currentExposure: vault.currentExposure.toString(),
      dailyLossRemaining: vault.dailyLossRemaining.toString(),
      tUsdtBalance: vault.tUsdtBalance.toString(),
    } satisfies VaultSnapshot;
  }
}

/** Deterministic pseudo-random generator (mulberry32) for --simulate. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function runSimulate(): Promise<void> {
  console.log("[simulate] offline demo — synthetic prices, in-memory vault, no RPC.");
  runtimeState.mode = "simulate";
  const rand = mulberry32(20261202);
  const base = { "WHSK/USDT": 0.082, "WBTC/USDT": 60150 };
  const prices = new Map<string, number>();
  const exec = makeSimExecutor(() => prices);
  // 48 cycles: slow sine drift + noise; a -4% dip mid-run forces a stop-loss.
  for (let i = 0; i < 48; i++) {
    for (const asset of RUNTIME.assets) {
      const drift = Math.sin(i / 6) * 0.02 + (rand() - 0.5) * 0.012;
      const dip = i >= 26 && i < 30 ? -0.045 : 0; // engineered stop-loss trigger
      const prev = prices.get(asset) ?? base[asset as keyof typeof base];
      prices.set(asset, prev * (1 + drift + dip));
    }
    await runCycle(exec, prices);
  }
  const v = await exec.vaultState();
  console.log("[simulate] done. cycles=48 trades=" + runtimeState.tradesExecuted);
  console.log("[simulate] open positions=" + positions.length + " vault tUSDT=" + (v ? Number(v.tUsdtBalance) / 1e6 : "?"));
  console.log("[simulate] daily loss tracked=" + (v ? Number(v.dailyLossCap - v.dailyLossRemaining) / 1e6 : "?") + " tUSDT");
  audit("simulate_done", { cycles: 48, trades: runtimeState.tradesExecuted, openPositions: positions.length });
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const simulate = args.has("--simulate");
  const dryRun = args.has("--dry-run");
  const once = args.has("--once");

  if (simulate) {
    await runSimulate();
    return;
  }

  console.log(`Trade Guardian agent starting (HSK testnet, chain 133)${dryRun ? " — DRY RUN, nothing will be sent" : ""}…`);
  if (!CONFIG.agentPrivateKey) {
    throw new Error("AGENT_PRIVATE_KEY missing — copy agent/.env.example to .env and fill it (testnet key only).");
  }
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const chainId = Number((await provider.getNetwork()).chainId);
  if (chainId !== 133) throw new Error(`wrong chain: ${chainId} (expected 133)`);
  console.log(`[net] connected, chainId=${chainId}`);

  // Pre-flight: verify factory.getPool matches recorded pools (REQUIRED).
  const poolsOk = await verifyPools(provider);
  if (!poolsOk) {
    console.error("[FATAL] pool verification failed — refusing to trade. See README pre-flight checks.");
    audit("preflight_failed", { reason: "factory.getPool mismatch" });
    process.exit(1);
  }

  const signer = new ethers.Wallet(CONFIG.agentPrivateKey, provider);
  const vaultAddress = CONFIG.vaultAddress;
  if (!vaultAddress) {
    console.warn("[config] VAULT_ADDRESS not set — running observe-only until the vault is deployed.");
    runtimeState.mode = "observe-only";
  } else {
    runtimeState.mode = dryRun ? "dry-run" : "live";
    console.log(`[vault] ${vaultAddress}`);
  }
  const exec: Executor = vaultAddress
    ? makeLiveExecutor(provider, signer, vaultAddress, dryRun)
    : {
        // Observe-only: no vault deployed yet — signals are scored and audited,
        // trades are skipped instead of erroring every cycle.
        buy: async () => ({ skipped: true, reason: "vault not deployed yet (observe-only)" }),
        sell: async () => ({ skipped: true, reason: "vault not deployed yet (observe-only)" }),
        settle: async () => undefined,
        vaultState: async () => null,
      };

  if (!once) startServer();

  async function observe(): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const asset of RUNTIME.assets) {
      const { price } = await poolSpotPrice(provider, ASSET_POOLS[asset]);
      out.set(asset, price);
    }
    return out;
  }

  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      const prices = await observe();
      await runCycle(exec, prices);
    } catch (e) {
      runtimeState.lastError = (e as Error).message;
      audit("cycle_error", { error: (e as Error).message });
      console.error("[cycle] error:", (e as Error).message);
    }
    if (once) break;
    await sleep(RUNTIME.pollIntervalMs);
  }
}

main().catch((e) => {
  console.error("[fatal]", e);
  process.exit(1);
});
