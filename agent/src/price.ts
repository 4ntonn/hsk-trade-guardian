/**
 * Price feed: SUPRA Pull (primary) + APRO push fallback + pool spot (sanity).
 * SUPRA Pull is a pull oracle: the agent fetches the signed price payload
 * off-chain and passes it to the contract. Until the SUPRA pull client is
 * wired (Day 2), `getPrice` falls back to the pool's sqrtPriceX96 so the
 * loop can run end-to-end on testnet.
 */
import { ethers } from "ethers";
import { ADDRESSES, POOL_FEE } from "./config.js";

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

/** Spot price from a V3 pool (token1 per token0), using sqrtPriceX96. */
export async function poolSpotPrice(
  provider: ethers.JsonRpcProvider,
  poolAddress: string,
): Promise<{ price: number; token0: string; token1: string }> {
  const pool = new ethers.Contract(poolAddress, POOL_ABI, provider);
  const [slot0, token0, token1] = await Promise.all([pool.slot0(), pool.token0(), pool.token1()]);
  const sqrt = Number(slot0.sqrtPriceX96) / 2 ** 96;
  const price = sqrt * sqrt; // token1 per token0, unscaled for decimals
  return { price, token0, token1 };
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
