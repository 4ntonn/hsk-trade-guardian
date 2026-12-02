/**
 * Price feed: SUPRA Pull (primary) + APRO push fallback + pool spot (sanity).
 * SUPRA Pull is a pull oracle: the agent fetches the signed price payload
 * off-chain and passes it to the contract. Until the SUPRA pull client is
 * wired (Day 2), `getPrice` falls back to the pool's sqrtPriceX96 so the
 * loop can run end-to-end on testnet.
 */
import { ethers } from "ethers";
import { ADDRESSES, POOL_FEE, POOL_META, SLIPPAGE_BPS } from "./config.js";

const SUPRA_PULL_ABI = [
  "function getPrice(bytes32 pairIndex) view returns (int256 price, uint256 timestamp)",
  "function getPriceUsd(bytes32 pairIndex) view returns (int256 price, uint256 timestamp)",
];
const APRO_ABI = ["function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)"];
const POOL_ABI = [
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
];
const FACTORY_ABI = ["function getPool(address,address,uint24) view returns (address)"];

/** Verify factory.getPool matches the recorded pool addresses (pre-flight). */
export async function verifyPools(provider: ethers.JsonRpcProvider): Promise<boolean> {
  const factory = new ethers.Contract(ADDRESSES.factory, FACTORY_ABI, provider);
  const checks: Array<[string, string, string, string]> = [
    ["tUSDT/tWBTC", ADDRESSES.tUSDT, ADDRESSES.tWBTC, ADDRESSES.poolWBTC_USDT],
    ["tUSDT/tWHSK", ADDRESSES.tUSDT, ADDRESSES.tWHSK, ADDRESSES.poolWHSK_USDT],
  ];
  let ok = true;
  for (const [name, a, b, expected] of checks) {
    const got: string = await factory.getPool(a, b, POOL_FEE);
    const match = got.toLowerCase() === expected.toLowerCase();
    console.log(`[verify] factory.getPool(${name}, 3000) = ${got} ${match ? "OK" : `MISMATCH (expected ${expected})`}`);
    if (!match) ok = false;
  }
  return ok;
}

/**
 * Spot price from a V3 pool, in HUMAN units (quote token per 1 base token).
 * sqrtPriceX96 gives token1-per-token0 in RAW units, so the human price is
 * raw * 10^(dec0 - dec1). Day 1 returned the raw ratio (wrong scale for
 * PnL math); signals still worked (constant scale) but entry prices and
 * PnL were meaningless — fixed Day 2.
 */
export async function poolSpotPrice(
  provider: ethers.JsonRpcProvider,
  poolAddress: string,
): Promise<{ price: number; token0: string; token1: string }> {
  const pool = new ethers.Contract(poolAddress, POOL_ABI, provider);
  const [slot0, token0, token1] = await Promise.all([pool.slot0(), pool.token0(), pool.token1()]);
  const sqrt = Number(slot0.sqrtPriceX96) / 2 ** 96;
  const raw = sqrt * sqrt; // token1 per token0, raw units
  const meta = Object.values(POOL_META).find((m) => m.pool.toLowerCase() === poolAddress.toLowerCase());
  const scale = meta ? 10 ** (meta.dec0 - meta.dec1) : 1;
  return { price: raw * scale, token0, token1 };
}

const QUOTER_V2_ABI = [
  // HSKSwap QuoterV2 struct is (tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96)
  // — 5 fields, NO recipient/deadline/amountOutMinimum (unlike the router's
  // struct). Verified live: selector 0xc6a5026a; the 8-field struct reverts.
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
];

/**
 * Quote a swap through QuoterV2 (staticCall — no transaction) and derive a
 * slippage-guarded amountOutMinimum. Returns null when the pool has no
 * liquidity for the size or the quoter call fails.
 */
export async function quoteSwap(
  provider: ethers.JsonRpcProvider,
  tokenIn: string,
  tokenOut: string,
  amountIn: bigint,
): Promise<{ amountOut: bigint; minOut: bigint } | null> {
  try {
    const quoter = new ethers.Contract(ADDRESSES.quoterV2, QUOTER_V2_ABI, provider);
    const params = {
      tokenIn,
      tokenOut,
      amountIn,
      fee: POOL_FEE,
      sqrtPriceLimitX96: 0,
    };
    const [amountOut] = (await quoter.quoteExactInputSingle.staticCall(params)) as [bigint, bigint, number, bigint];
    if (amountOut === 0n) return null;
    const minOut = (amountOut * BigInt(10_000 - SLIPPAGE_BPS)) / 10_000n;
    return { amountOut, minOut };
  } catch (e) {
    console.warn(`[price] quoter failed for ${tokenIn}->${tokenOut}:`, (e as Error).message);
    return null;
  }
}

/** APRO push feed (BTC/USD, USDT/USD on testnet). Returns price with 8 decimals. */
export async function aproPrice(provider: ethers.JsonRpcProvider, feed: string): Promise<number | null> {
  try {
    const c = new ethers.Contract(feed, APRO_ABI, provider);
    const [, answer] = await c.latestRoundData();
    return Number(answer) / 1e8;
  } catch (e) {
    console.warn(`[price] APRO feed ${feed} failed:`, (e as Error).message);
    return null;
  }
}

/** SUPRA Pull read attempt (may need a signed payload for live prices). */
export async function supraPrice(provider: ethers.JsonRpcProvider, pairIndex: string): Promise<number | null> {
  try {
    const c = new ethers.Contract(ADDRESSES.supraPullTestnet, SUPRA_PULL_ABI, provider);
    const [price] = await c.getPrice(pairIndex);
    return Number(price);
  } catch (e) {
    console.warn(`[price] SUPRA pull read failed:`, (e as Error).message);
    return null;
  }
}
