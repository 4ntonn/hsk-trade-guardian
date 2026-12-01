/**
 * Trade Guardian agent — main loop:
 *   observe -> signal -> act -> verify -> stop
 *
 * Day 1 status: observe + signal + guardrails run against live pool prices;
 * act is STUBBED until the vault is deployed (Day 2) and the pre-flight
 * factory.getPool check passes. The agent NEVER trades while the vault is
 * paused, and every decision lands in audit.jsonl.
 */
import { ethers } from "ethers";
import { ADDRESSES, CONFIG, RPC_URL, assertConfigured } from "./config.js";
import { poolSpotPrice, verifyPools } from "./price.js";
import { scoreSignal } from "./signal.js";
import { applyProfitLock, checkGuardrails, openPosition, type Position } from "./guardrails.js";
import { audit } from "./audit.js";

const VAULT_ABI = [
  "function paused() view returns (bool)",
  "function authorizeTrade(address,address,uint256,uint256) returns (bool)",
  "function recordTrade(address,address,uint256,uint256,int256)",
  "function currentExposure() view returns (uint256)",
  "function dailyLossRemaining() view returns (uint256)",
];

const ASSET_POOLS: Record<string, string> = {
  "WHSK/USDT": ADDRESSES.poolWHSK_USDT,
  "WBTC/USDT": ADDRESSES.poolWBTC_USDT,
};

const priceHistory = new Map<string, number[]>();
const positions: Position[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function observe(provider: ethers.JsonRpcProvider): Promise<Map<string, number>> {
  const prices = new Map<string, number>();
  for (const asset of CONFIG.assets) {
    const { price } = await poolSpotPrice(provider, ASSET_POOLS[asset]);
    prices.set(asset, price);
    const hist = priceHistory.get(asset) ?? [];
    hist.push(price);
    if (hist.length > 60) hist.shift();
    priceHistory.set(asset, hist);
  }
  return prices;
}

async function main(): Promise<void> {
  console.log("Trade Guardian agent starting (HSK testnet, chain 133)…");
  assertConfigured();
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

  const vault = CONFIG.vaultAddress
    ? new ethers.Contract(CONFIG.vaultAddress, VAULT_ABI, provider)
    : null;
  if (vault) console.log(`[vault] ${CONFIG.vaultAddress}`);

  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      // --- observe ---
      const prices = await observe(provider);

      // --- kill switch check before ANY trade decision ---
      let paused = false;
      if (vault) {
        paused = (await vault.paused()) as boolean;
        if (paused) {
          audit("kill_switch_active", { vault: CONFIG.vaultAddress });
          console.warn("[stop] vault paused — holding, no trades this cycle.");
          await sleep(CONFIG.pollIntervalMs);
          continue;
        }
      }

      for (const asset of CONFIG.assets) {
        const price = prices.get(asset)!;
        const hist = priceHistory.get(asset)!;

        // --- guardrails on open positions first ---
        const pos = positions.find((p) => p.asset === asset);
        if (pos) {
          const decision = checkGuardrails(pos, price);
          audit("guardrail_check", { asset, price, ...decision });
          if (decision.action === "CLOSE_HALF") {
            const updated = applyProfitLock(pos);
            positions.splice(positions.indexOf(pos), 1, updated);
            audit("close_half", { asset, price, reason: decision.reason });
          } else if (decision.action === "CLOSE_ALL") {
            positions.splice(positions.indexOf(pos), 1);
            audit("close_all", { asset, price, reason: decision.reason });
          }
          continue;
        }

        // --- signal ---
        const signal = scoreSignal({ prices: hist, currentPrice: price });
        audit("signal", { asset, price, ...signal });

        // --- act (stubbed until vault deploy, Day 2) ---
        if (signal.action === "BUY" && positions.length < 2) {
          if (!vault) {
            audit("trade_skipped", { asset, price, reason: "vault not deployed yet (Day 1 observe-only)" });
            continue;
          }
          // Day 2: vault.authorizeTrade(...) -> router.exactInputSingle(...) -> recordTrade(...)
          audit("trade_intent", { asset, price, size: CONFIG.maxTradeSize, score: signal.score });
        }
      }
    } catch (e) {
      audit("cycle_error", { error: (e as Error).message });
      console.error("[cycle] error:", (e as Error).message);
    }
    await sleep(CONFIG.pollIntervalMs);
  }
}

main().catch((e) => {
  console.error("[fatal]", e);
  process.exit(1);
});
