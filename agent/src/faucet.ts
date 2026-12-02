/**
 * One-shot setup script: mint Flow test tokens via the public faucet() and
 * fund the vault with tUSDT.
 *
 *   npx tsx src/faucet.ts           # faucet all three tokens to the agent wallet
 *   npx tsx src/faucet.ts fund     # + approve & deposit 500 tUSDT into the vault
 *
 * Run from an environment that can reach the HSK testnet RPC (NOT the sandbox
 * VM — RPC POST is blocked there). Needs AGENT_PRIVATE_KEY + VAULT_ADDRESS
 * (for `fund`) in .env. Testnet only, no real value.
 */
import { ethers } from "ethers";
import { ADDRESSES, CONFIG, FAUCET, RPC_URL } from "./config.js";

const FAUCET_ABI = [
  "function faucet()",
  "function faucetAmount() view returns (uint256)",
  "function lastFaucetAt(address) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
];
const VAULT_ABI = [
  "function deposit(address,uint256)",
  "function vaultBalance(address) view returns (uint256)",
];
const ERC20_ABI = [
  "function approve(address,uint256) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
];

async function main(): Promise<void> {
  const fund = process.argv.includes("fund");
  if (!CONFIG.agentPrivateKey) throw new Error("AGENT_PRIVATE_KEY missing in .env");
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const wallet = new ethers.Wallet(CONFIG.agentPrivateKey, provider);
  console.log("agent:", wallet.address, "| chain:", Number((await provider.getNetwork()).chainId));

  for (const [name, f] of Object.entries(FAUCET)) {
    const token = new ethers.Contract(f.address, FAUCET_ABI, wallet);
    const last = (await token.lastFaucetAt(wallet.address)) as bigint;
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (last !== 0n && now < last + 3600n) {
      console.log(`[${name}] cooldown — next faucet at ${new Date(Number((last + 3600n) * 1000n)).toISOString()}`);
      continue;
    }
    const tx = await token.faucet();
    console.log(`[${name}] faucet() tx: ${tx.hash} (expect ${f.label})`);
    await tx.wait();
    const bal = (await token.balanceOf(wallet.address)) as bigint;
    console.log(`[${name}] balance now: ${bal.toString()} raw`);
  }

  if (fund) {
    if (!CONFIG.vaultAddress) throw new Error("VAULT_ADDRESS missing in .env — deploy the vault first");
    const amount = 500_000_000n; // 500 tUSDT
    const usdt = new ethers.Contract(ADDRESSES.tUSDT, ERC20_ABI, wallet);
    const bal = (await usdt.balanceOf(wallet.address)) as bigint;
    if (bal < amount) throw new Error(`agent tUSDT balance ${bal} < 500 tUSDT — run faucet first`);
    const approveTx = await usdt.approve(CONFIG.vaultAddress, amount);
    await approveTx.wait();
    console.log(`[fund] approve tx: ${approveTx.hash}`);
    const vault = new ethers.Contract(CONFIG.vaultAddress, VAULT_ABI, wallet);
    const depTx = await vault.deposit(ADDRESSES.tUSDT, amount);
    await depTx.wait();
    console.log(`[fund] deposit tx: ${depTx.hash}`);
    const vbal = (await vault.vaultBalance(ADDRESSES.tUSDT)) as bigint;
    console.log(`[fund] vault tUSDT balance: ${vbal.toString()} raw (${Number(vbal) / 1e6} tUSDT)`);
  }
}

main().catch((e) => {
  console.error("[faucet] FAILED:", (e as Error).message);
  process.exit(1);
});
