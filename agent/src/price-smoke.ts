/** One-shot price smoke test: pool spot prices + APRO feeds + SUPRA read attempt. */
import { ethers } from "ethers";
import { ADDRESSES, RPC_URL } from "./config.js";
import { aproPrice, poolSpotPrice, supraPrice, verifyPools } from "./price.js";

async function main(): Promise<void> {
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  console.log("chain:", Number((await provider.getNetwork()).chainId));
  console.log("block:", await provider.getBlockNumber());

  const poolsOk = await verifyPools(provider);
  console.log("pools verified:", poolsOk);

  for (const [name, pool] of [
    ["WHSK/USDT", ADDRESSES.poolWHSK_USDT],
    ["WBTC/USDT", ADDRESSES.poolWBTC_USDT],
  ] as const) {
    const { price, token0, token1 } = await poolSpotPrice(provider, pool);
    console.log(`${name} pool spot (token1/token0 raw):`, price, `token0=${token0} token1=${token1}`);
  }

  console.log("APRO BTC/USD:", await aproPrice(provider, ADDRESSES.aproBtcUsd));
  console.log("APRO USDT/USD:", await aproPrice(provider, ADDRESSES.aproUsdtUsd));
  console.log("SUPRA pull (pair 0x00..01):", await supraPrice(provider, "0x" + "00".repeat(31) + "01"));
}

main().catch((e) => {
  console.error("[price smoke] FAILED:", (e as Error).message);
  process.exit(1);
});
