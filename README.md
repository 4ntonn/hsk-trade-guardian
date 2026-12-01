# Trade Guardian — AI Agent Trading on HSK Chain

Autonomous trading agent on **HSKSwap** (HSK Chain testnet) with risk limits
enforced **on-chain** by a vault contract — not by promises in off-chain code.
Built for **Track 1 — AI Agent Trading**, HSK Chain Horizon Hackathon
(DoraHacks, deadline **3 Dec 2026 11:00 WIB**).

> One paragraph: Trade Guardian monitors the WHSK/USDT and WBTC/USDT pools in
> real time, scores signals from momentum + mean-reversion + on-chain data,
> and executes swaps only when the trade passes risk limits locked in the
> vault (per-trade cap, daily loss cap, max exposure, stop-loss). The owner
> watches and controls the agent via chat — positions and PnL live, position
> size, frequency, risk appetite, target assets — without ever touching the
> agent's private key. Every decision is written to an audit trail; the
> on-chain kill switch halts all execution in one transaction.

## Architecture

```
Chat UI (Day 2) ──HTTP/SSE──> Agent (Node.js + TypeScript)
                                  loop: observe → signal → act → verify → stop
                                  signals: momentum + mean-reversion (deterministic)
                                  guardrails: stop-loss -3%, +3% close half + breakeven,
                                              +5% close rest, kill switch, audit JSONL
                        ┌───────────────┴───────────────┐
                        │ ethers.js                     │ ethers.js
              ┌─────────▼────────┐            ┌─────────▼──────────┐
              │ Vault (Solidity) │            │ HSKSwap (V3 fork)  │
              │ Foundry + OZ     │            │ SwapRouter02       │
              │ cap/trade, cap   │            │ exactInputSingle   │
              │ loss harian, cap │            │ QuoterV2           │
              │ exposure, pause  │            └────────────────────┘
              └────────┬─────────┘
                       │ price check
              ┌────────▼──────────┐
              │ Oracle SUPRA Pull │
              │ (+ APRO fallback) │
              └───────────────────┘
```

## Guardrails (LONG spot)

| Rule | Action |
|---|---|
| Stop-loss **−3%** from entry | Close whole position |
| Profit-lock **+3%** | Close half, move stop to breakeven |
| Take-profit **+5%** | Close remainder |
| Vault on-chain | Per-trade cap, daily loss cap, max exposure, pause (kill switch) |
| Sizing | Max ~50% of vault funds per position; max 2 open positions |

## Testnet addresses (verified on explorer, 1 Dec 2026)

| Contract | Address |
|---|---|
| HSKSwap Factory | `0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0` |
| SwapRouter02 | `0xa6914E66690c6794244B5f66a09eAEbf66254237` |
| QuoterV2 | `0x73820d9eE5Bf1BfcD429580320FC7A374E8fa1cC` |
| NonfungiblePositionManager | `0x73dEc6bfa6751509b08480bd97f54b874E3b20e8` |
| WHSK | `0xCA8aAceEC5Db1e91B9Ed3a344bA026c4a2B3ebF6` |
| tUSDT (Flow, 6 dec) | `0xD57a8171b83E154145f47DcE512786173a9A36ca` |
| tWBTC (Flow, 8 dec) | `0x2C7A171A58AE1690Cf1e01e296aB0CF9Dfc04aA2` |
| tWHSK (Flow, 18 dec) | `0x198c3EC5530463290e2F16988Bf6B8006F4C6995` |
| Pool tWBTC/tUSDT fee 3000 | `0x9d6A06ae873aD5d34ef13Ac8afE3BA80d1A5eF07` |
| Pool tWHSK/tUSDT fee 3000 | `0x840fa6e439F52cEa60dABec8BBB820DE80dDb542` |
| SUPRA Pull testnet | `0x443A0f4Da5d2fdC47de3eeD45Af41d399F0E5702` |

Full verification proof: `../testnet-addresses.md` (parent workspace).

### ⚠️ Pre-flight checks (REQUIRED before the first real transaction)

From an environment that can reach the HSK testnet RPC (the sandbox VM cannot
— RPC POST is blocked by runtime policy, see "Known blockers"):

1. `factory.getPool(tUSDT, tWBTC, 3000)` must return `0x9d6A…eF07`.
2. `factory.getPool(tUSDT, tWHSK, 3000)` must return `0x840f…d542`.
3. The agent runs this check itself on startup (`verifyPools`) and refuses to
   trade on mismatch.

### Getting test tokens

Flow test tokens (tUSDT/tWBTC/tWHSK) have only 13–22 holders — how to obtain
them (faucet/mint script in repo `AceVikings/horizon-hack-flow`, field
`faucetAmount` in `deployments/133.json`) is still being mapped. Fallback:
deploy mock tokens ourselves + `createPool` on the testnet factory
(permissionless).

## Run it (< 15 minutes)

```bash
# 1. Contracts
cd contracts
forge build
forge test            # 12 tests, all green

# 2. Agent
cd ../agent
cp .env.example .env  # fill AGENT_PRIVATE_KEY (testnet key only, never mainnet)
npm install
npm run check         # tsc --noEmit
npm run dev           # observe-only until VAULT_ADDRESS is set (Day 2 deploy)
```

Deploy the vault (Day 2, after faucet + pre-flight checks pass):

```bash
cd contracts
forge script script/Deploy.s.sol --rpc-url hsk_testnet --broadcast \
  --private-key $DEPLOYER_KEY   # testnet key only
```

Env for deploy: `OWNER`, `AGENT`, `ROUTER=0xa6914E66690c6794244B5f66a09eAEbf66254237`,
`PER_TRADE_CAP`, `DAILY_LOSS_CAP`, `MAX_EXPOSURE` (raw token units).

## Project layout

```
trade-guardian/
├── contracts/            Foundry project (Solidity 0.8.24, OpenZeppelin 5.7)
│   ├── src/TradeGuardianVault.sol   risk vault (caps, daily loss, exposure, pause)
│   ├── src/IHSKSwapRouter.sol       minimal HSKSwap router interface
│   ├── script/Deploy.s.sol          deploy script (testnet)
│   └── test/TradeGuardianVault.t.sol 12 Forge tests
├── agent/                Node.js + TypeScript (ethers v6)
│   └── src/config.ts price.ts signal.ts guardrails.ts audit.ts index.ts price-smoke.ts
├── README.md
├── DAY1-SCAFFOLD.md      Day 1 results, blockers, next steps
└── .env.example
```

## Proof of run (Day 1)

- `forge build` — Compiler run successful (Solc 0.8.24).
- `forge test` — **12 passed, 0 failed** (`contracts/test/TradeGuardianVault.t.sol`).
- `npm run check` (agent) — `tsc --noEmit` clean.
- Price smoke test — **BLOCKED, not a code failure**: RPC POST from this VM
  returns 403 `policy_denied` (sentinel-policy, rule `POST /`) on
  `https://testnet.hsk.xyz`. Must be re-run from an environment that can
  reach the RPC (browser / parent agent / local machine).

## Known blockers

1. **RPC POST blocked from VM** — cannot read prices, verify pools, deploy, or
   transact from this sandbox. All live checks must run elsewhere.
2. **Faucet needs a reCAPTCHA token** — claim must go through the browser.
3. **Test-token source unmapped** — see "Getting test tokens" above.
4. **No mainnet deploy in this sprint phase** — mainnet deploy is only required
   if selected for Demo Day (4 Dec); it needs real HSK (~$0.10) and a decision
   from Kak Farhan. Nothing here touches mainnet or real money.

## License

MIT — see `LICENSE`.
