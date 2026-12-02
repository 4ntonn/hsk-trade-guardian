/**
 * Trade execution against the on-chain vault (HSK testnet, chain 133).
 *
 * Flow per trade (the vault is the ONLY path to the router):
 *   1. read vault state (paused? caps? exposure? balance?)
 *   2. size = min(config size, 50% of vault tUSDT, per-trade cap, headroom)
 *   3. quote via QuoterV2 -> amountOutMinimum (1% slippage guard)
 *   4. vault.executeSwap(...) signed by the agent wallet -> TradeExecuted
 *   5. on close: vault.recordTrade(...) pairs every executeSwap exactly once
 *      (invariant: exposure = sum of unsettled executeSwap amountIns)
 *
 * In dry-run mode nothing is sent: calldata is built and the quoted output
 * is returned as if it had executed, so the loop can be tested end-to-end
 * without spending testnet gas.
 */
import { ethers } from "ethers";
import { ADDRESSES, CONFIG, POOL_META, RUNTIME } from "./config.js";
import { quoteSwap } from "./price.js";
import { audit } from "./audit.js";

export const VAULT_ABI = [
  "function paused() view returns (bool)",
  "function pause()",
  "function unpause()",
  "function perTradeCap() view returns (uint256)",
  "function dailyLossCap() view returns (uint256)",
  "function maxExposure() view returns (uint256)",
  "function currentExposure() view returns (uint256)",
  "function dailyLossRemaining() view returns (uint256)",
  "function vaultBalance(address) view returns (uint256)",
  "function authorizeTrade(address,address,uint256,uint256) returns (bool)",
  "function executeSwap(address,address,uint256,uint256) returns (uint256)",
  "function recordTrade(address,address,uint256,uint256,int256)",
];

const ERC20_ABI = ["function balanceOf(address) view returns (uint256)"];

export interface VaultState {
  paused: boolean;
  perTradeCap: bigint;
  dailyLossCap: bigint;
  maxExposure: bigint;
  currentExposure: bigint;
  dailyLossRemaining: bigint;
  tUsdtBalance: bigint;
}

export interface ExecutionResult {
  txHash: string;
  amountIn: bigint;
  amountOut: bigint;
  minOut: bigint;
  dryRun: boolean;
}

export interface SkipReason {
  skipped: true;
  reason: string;
}

export function vaultRead(provider: ethers.JsonRpcProvider, address: string): ethers.Contract {
  return new ethers.Contract(address, VAULT_ABI, provider);
}

export function vaultWrite(signer: ethers.Wallet, address: string): ethers.Contract {
  return new ethers.Contract(address, VAULT_ABI, signer);
}

export async function getVaultState(provider: ethers.JsonRpcProvider, address: string): Promise<VaultState> {
  const v = vaultRead(provider, address);
  const [paused, perTradeCap, dailyLossCap, maxExposure, currentExposure, dailyLossRemaining, tUsdtBalance] =
    await Promise.all([
      v.paused(),
      v.perTradeCap(),
      v.dailyLossCap(),
      v.maxExposure(),
      v.currentExposure(),
      v.dailyLossRemaining(),
      v.vaultBalance(ADDRESSES.tUSDT),
    ]);
  return { paused, perTradeCap, dailyLossCap, maxExposure, currentExposure, dailyLossRemaining, tUsdtBalance };
}

/** BUY: spend tUSDT from the vault for the base token of `asset`. */
export async function buyAsset(
  provider: ethers.JsonRpcProvider,
  signer: ethers.Wallet | null,
  vaultAddress: string,
  asset: string,
  entryPrice: number,
  dryRun: boolean,
): Promise<ExecutionResult | SkipReason> {
  const meta = POOL_META[asset];
  if (!meta) return { skipped: true, reason: `unknown asset ${asset}` };
  const state = await getVaultState(provider, vaultAddress);
  if (state.paused) return { skipped: true, reason: "vault paused (kill switch active)" };
  if (state.dailyLossRemaining === 0n) return { skipped: true, reason: "daily loss budget exhausted" };

  const halfBalance = state.tUsdtBalance / 2n;
  const headroom = state.maxExposure - state.currentExposure;
  let size = BigInt(RUNTIME.maxTradeSize);
  if (size > halfBalance) size = halfBalance;
  if (size > state.perTradeCap) size = state.perTradeCap;
  if (size > headroom) size = headroom;
  if (size <= 0n) return { skipped: true, reason: "size 0 after caps (balance/exposure headroom)" };

  const quote = await quoteSwap(provider, meta.tokenIn, meta.tokenOut, size);
  if (!quote) return { skipped: true, reason: "quoter returned no output (no liquidity?)" };

  audit("buy_intent", { asset, entryPrice, size: size.toString(), quotedOut: quote.amountOut.toString(), minOut: quote.minOut.toString() });
  if (dryRun || !signer) {
    return { txHash: "0xDRYRUN", amountIn: size, amountOut: quote.amountOut, minOut: quote.minOut, dryRun: true };
  }
  const vault = vaultWrite(signer, vaultAddress);
  const tx = await vault.executeSwap(meta.tokenIn, meta.tokenOut, size, quote.minOut);
  const receipt = await tx.wait();
  const amountOut = parseTradeExecuted(receipt, vault) ?? quote.amountOut;
  return { txHash: tx.hash as string, amountIn: size, amountOut, minOut: quote.minOut, dryRun: false };
}

/** SELL: convert `baseAmount` of the base token back to tUSDT (close leg). */
export async function sellAsset(
  provider: ethers.JsonRpcProvider,
  signer: ethers.Wallet | null,
  vaultAddress: string,
  asset: string,
  baseAmount: bigint,
  dryRun: boolean,
): Promise<ExecutionResult | SkipReason> {
  const meta = POOL_META[asset];
  if (!meta) return { skipped: true, reason: `unknown asset ${asset}` };
  const state = await getVaultState(provider, vaultAddress);
  if (state.paused) return { skipped: true, reason: "vault paused (kill switch active)" };
  if (baseAmount <= 0n) return { skipped: true, reason: "nothing left to sell" };

  const quote = await quoteSwap(provider, meta.tokenOut, meta.tokenIn, baseAmount);
  if (!quote) return { skipped: true, reason: "quoter returned no output (no liquidity?)" };

  audit("sell_intent", { asset, baseAmount: baseAmount.toString(), quotedOut: quote.amountOut.toString(), minOut: quote.minOut.toString() });
  if (dryRun || !signer) {
    return { txHash: "0xDRYRUN", amountIn: baseAmount, amountOut: quote.amountOut, minOut: quote.minOut, dryRun: true };
  }
  const vault = vaultWrite(signer, vaultAddress);
  const tx = await vault.executeSwap(meta.tokenOut, meta.tokenIn, baseAmount, quote.minOut);
  const receipt = await tx.wait();
  const amountOut = parseTradeExecuted(receipt, vault) ?? quote.amountOut;
  return { txHash: tx.hash as string, amountIn: baseAmount, amountOut, minOut: quote.minOut, dryRun: false };
}

/** Settle one executeSwap on-chain (pairs exactly once per swap). */
export async function settleTrade(
  signer: ethers.Wallet | null,
  vaultAddress: string,
  tokenIn: string,
  tokenOut: string,
  amountIn: bigint,
  amountOut: bigint,
  pnl: bigint,
  dryRun: boolean,
): Promise<string | null> {
  if (dryRun || !signer) {
    audit("settle_dry_run", { tokenIn, tokenOut, amountIn: amountIn.toString(), amountOut: amountOut.toString(), pnl: pnl.toString() });
    return null;
  }
  const vault = vaultWrite(signer, vaultAddress);
  const tx = await vault.recordTrade(tokenIn, tokenOut, amountIn, amountOut, pnl);
  await tx.wait();
  return tx.hash as string;
}

export async function walletTUsdt(provider: ethers.JsonRpcProvider, address: string): Promise<bigint> {
  const c = new ethers.Contract(ADDRESSES.tUSDT, ERC20_ABI, provider);
  return c.balanceOf(address) as Promise<bigint>;
}

/** Extract amountOut from the vault's TradeExecuted event in a receipt. */
function parseTradeExecuted(receipt: ethers.TransactionReceipt, vault: ethers.Contract): bigint | null {
  try {
    for (const log of receipt.logs) {
      try {
        const parsed = vault.interface.parseLog(log);
        if (parsed?.name === "TradeExecuted") return parsed.args[4] as bigint;
      } catch {
        /* not our event */
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function maxTradeSizeNow(): number {
  return RUNTIME.maxTradeSize;
}

export { CONFIG };
