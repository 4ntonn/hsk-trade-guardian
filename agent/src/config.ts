/**
 * Trade Guardian — network & contract configuration (HSK Chain testnet).
 *
 * Addresses below are VERIFIED on the testnet explorer
 * (see ../testnet-addresses.md in the parent workspace for proof).
 * Function-level verification (factory.getPool -> pool addresses) is still
 * REQUIRED before the first real transaction — see README "Pre-flight checks".
 */
import "dotenv/config";

export const CHAIN_ID = 133;
export const RPC_URL = process.env.HSK_TESTNET_RPC ?? "https://testnet.hsk.xyz";
export const EXPLORER = "https://testnet-explorer.hskchain.net";

export const ADDRESSES = {
  // HSKSwap (Uniswap V3 fork) — testnet
  factory: "0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0",
  swapRouter02: "0xa6914E66690c6794244B5f66a09eAEbf66254237",
  quoterV2: "0x73820d9eE5Bf1BfcD429580320FC7A374E8fa1cC",
  positionManager: "0x73dEc6bfa6751509b08480bd97f54b874E3b20e8",
  // Tokens (Flow testnet tokens)
  whsk: "0xCA8aAceEC5Db1e91B9Ed3a344bA026c4a2B3ebF6",
  tWHSK: "0x198c3EC5530463290e2F16988Bf6B8006F4C6995",
  tUSDT: "0xD57a8171b83E154145f47DcE512786173a9A36ca",
  tWBTC: "0x2C7A171A58AE1690Cf1e01e296aB0CF9Dfc04aA2",
  // Pools, fee 3000
  poolWBTC_USDT: "0x9d6A06ae873aD5d34ef13Ac8afE3BA80d1A5eF07",
  poolWHSK_USDT: "0x840fa6e439F52cEa60dABec8BBB820DE80dDb542",
  // Oracles
  supraPullTestnet: "0x443A0f4Da5d2fdC47de3eeD45Af41d399F0E5702",
  aproBtcUsd: "0x64697A6Abb508079687465FA9EF99D2Da955D791",
  aproUsdtUsd: "0xC45D520D18A465Ec23eE99A58Dc4cB96b357E744",
} as const;

export const POOL_FEE = 3000;

export const CONFIG = {
  /** Vault contract address — set after `forge script` deploy (Day 2). */
  vaultAddress: process.env.VAULT_ADDRESS ?? "",
  /** Agent wallet address (testnet wallet, public address only). */
  agentAddress: process.env.AGENT_ADDRESS ?? "0xBc9861AeA89B89a33daFfd257603faA591AaCA32",
  /** Private key is NEVER committed; loaded from .env at runtime only. */
  agentPrivateKey: process.env.AGENT_PRIVATE_KEY ?? "",
  /** Loop interval between observe cycles (ms). */
  pollIntervalMs: Number(process.env.POLL_INTERVAL_MS ?? 30_000),
  /** Max quote size per trade, in tUSDT raw units (6 decimals). Default 10 tUSDT. */
  maxTradeSize: Number(process.env.MAX_TRADE_SIZE ?? 10_000_000),
  /** Guardrails (LONG spot): stop-loss -3%, +3% close half + breakeven, +5% close rest. */
  stopLossPct: -0.03,
  profitLockPct: 0.03,
  takeProfitPct: 0.05,
  /** Assets the agent watches. */
  assets: ["WHSK/USDT", "WBTC/USDT"] as const,
} as const;

export function assertConfigured(): void {
  if (!CONFIG.agentPrivateKey) {
    throw new Error("AGENT_PRIVATE_KEY missing — copy .env.example to .env and fill it (testnet key only).");
  }
  if (!CONFIG.vaultAddress) {
    console.warn("[config] VAULT_ADDRESS not set — agent runs in observe-only mode until the vault is deployed.");
  }
}
