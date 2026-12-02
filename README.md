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

1. `factory.getPool(tUSDT, tWBTC, 3000)` must return `0x9d6A…eF07`.
2. `factory.getPool(tUSDT, tWHSK, 3000)` must return `0x840f…d542`.
3. The agent runs this check itself on startup (`verifyPools`) and refuses to
   trade on mismatch. (Update 2 Dec: the VM **can** reach the HSK testnet RPC
   — `eth_chainId` returns `0x85`, `cast call` works. The Day-1 "RPC POST
   blocked" finding is stale; all live steps below ran from the VM.)

### Getting test tokens (SOLVED Day 2)

Flow `TestToken` has a **public `faucet()`** — anyone, once per hour per
address (source verified on the testnet explorer, `src/testnet/TestToken.sol`):

| Token | Per `faucet()` call |
|---|---|
| tUSDT | 1,000 tUSDT |
| tWBTC | 0.01 tWBTC |
| tWHSK | 10,000 tWHSK |

```bash
cd agent
npx tsx src/faucet.ts        # faucet all three tokens to the agent wallet
npx tsx src/faucet.ts fund   # + approve & deposit 500 tUSDT into the vault
```

No mock tokens needed. (Fallback if the faucet ever breaks: deploy mock
tokens + `createPool` on the testnet factory, which is permissionless.)

## Run it (< 15 minutes)

```bash
# 1. Contracts
cd contracts
forge build
forge test            # 22 tests, all green

# 2. Agent
cd ../agent
cp .env.example .env  # fill AGENT_PRIVATE_KEY (testnet key only, never mainnet)
npm install
npm run check         # tsc --noEmit
npm test              # 10 unit tests (guardrails + signal), offline
npm run simulate      # offline demo: 48 cycles, no RPC, no key (see Proof of run)
npm run dev           # live loop (needs RPC + vault); chat UI at http://localhost:3000
```

Deploy the vault (Day 2, after faucet + pre-flight checks pass):

```bash
cd contracts
forge script script/Deploy.s.sol --rpc-url hsk_testnet --broadcast \
  --private-key $DEPLOYER_KEY   # testnet key only
# NOTE: deploy with OWNER = AGENT (same testnet wallet) so the chat UI kill
# switch (vault.pause()) works from the agent wallet. See BROWSER-RUNBOOK.md.
```

Env for deploy: `OWNER`, `AGENT`, `ROUTER=0xa6914E66690c6794244B5f66a09eAEbf66254237`,
`PER_TRADE_CAP`, `DAILY_LOSS_CAP`, `MAX_EXPOSURE` (raw token units).

## Project layout

```
trade-guardian/
├── contracts/            Foundry project (Solidity 0.8.24, OpenZeppelin 5.7)
│   ├── src/TradeGuardianVault.sol   risk vault (caps, daily loss, exposure, pause, executeSwap)
│   ├── src/IHSKSwapRouter.sol       minimal HSKSwap router interface
│   ├── script/Deploy.s.sol          deploy script (testnet)
│   └── test/TradeGuardianVault.t.sol + TradeGuardianVaultExecute.t.sol (22 Forge tests)
├── agent/                Node.js + TypeScript (ethers v6)
│   └── src/config.ts price.ts signal.ts guardrails.ts audit.ts index.ts price-smoke.ts
│       trade.ts runtime.ts server.ts faucet.ts   (Day 2: execution, UI state, faucet)
│       ui/index.html                              (chat UI)
│       test/guardrails.test.ts test/signal.test.ts (10 unit tests)
├── README.md
├── DAY1-SCAFFOLD.md      Day 1 results, blockers, next steps
├── DAY2-BUILD.md         Day 2 results + evidence
├── simulate-audit.jsonl  offline demo audit trail (48 cycles, 7 trades)
└── .env.example
```

## Proof of run (Day 1)

- `forge build` — Compiler run successful (Solc 0.8.24).
- `forge test` — **12 passed, 0 failed** (`contracts/test/TradeGuardianVault.t.sol`).
- `npm run check` (agent) — `tsc --noEmit` clean.
- Price smoke test — **was BLOCKED Day 1** (RPC POST from this VM returned
  403 `policy_denied`); **RESOLVED 2 Dec** — RPC works from the VM and the
  live price smoke ran (see "Proof of run (live testnet, 2 Dec 2026)").

## Proof of run (Day 2, 2 Dec 2026)

- `forge test` — **22 passed, 0 failed** (12 vault + 10 new `executeSwap`
  tests incl. negative tests: oversize trade refused, kill switch blocks
  swaps, slippage refused, settlement allowed while paused, daily-loss cap
  blocks the next swap after a loss, round-trip buy→sell).
- `npm test` (agent) — **10 passed, 0 failed** (guardrails + signal).
- `npm run check` — `tsc --noEmit` clean.
- `npm run simulate` — **48 cycles, 7 trades, 11 closes** (4 profit-lock
  half-closes, 7 full closes: 4 take-profit +5%, 3 stop-loss −3%), daily
  loss tracked 1.43 tUSDT, vault 500.67 tUSDT at end, 0 open positions.
  Audit trail: `simulate-audit.jsonl` (126 lines). **This is an offline
  simulation (synthetic prices, in-memory vault) — NOT testnet trades.**
  Real testnet trades are in "Proof of run (live testnet, 2 Dec 2026)" below.
- Chat UI server smoke-tested locally: `GET /` 200, `GET /api/state` 200,
  `POST /api/control` setSize works, unknown action rejected with help text.
- Signal bug found + fixed Day 2: the Day 1 mean-reversion term had no dead
  zone and cancelled momentum on every steady trend (score ≈ 0.28 ×
  momentum, always below the 0.35 BUY threshold) — the agent could never
  fire a trade. Fixed with a ±5% dead zone + stronger momentum; covered by
  the new signal unit tests.

## Proof of run (live testnet, 2 Dec 2026 — chain 133, all txs on testnet-explorer)

All steps ran from the VM (RPC works — see note in Pre-flight). Agent wallet:
`0xBc9861AeA89B89a33daFfd257603faA591AaCA32`. Explorer base:
`https://testnet-explorer.hskchain.net`.

### Two real interface bugs found live (both fixed, tests still green)

HSKSwap is **not** stock Uniswap V3 — its structs differ. The Day-2 code used
stock structs and every swap/quote reverted (empty revert, no data):

1. **Router `exactInputSingle` has NO `deadline` field.** HSKSwap params are
   `(tokenIn, tokenOut, fee, recipient, amountIn, amountOutMinimum,
   sqrtPriceLimitX96)` — selector `0x04e45aaf`, verified in the deployed
   router bytecode + verified ABI. The stock 8-field struct (`0x414bf389`)
   is absent from the router: the vault's first `executeSwap` reverted on
   the router call (trace-proven). Fixed in `src/IHSKSwapRouter.sol` +
   `TradeGuardianVault.sol`; vault **redeployed** (v2 below).
2. **QuoterV2 `quoteExactInputSingle` takes 5 fields, not 8.**
   `(tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96)` — selector
   `0xc6a5026a`. The agent's `quoteSwap` used the router's 8-field struct
   and always returned null, so the agent could never size a trade. Fixed in
   `agent/src/price.ts`; quotes verified live (e.g. 1000 tUSDT → 1,252,528
   raw tWBTC).

After the fixes: `forge test` **22/22**, agent `npm test` **10/10**.

### Vault

| | Address / tx |
|---|---|
| Vault v1 (buggy struct, superseded) | `0xfbe7D35D7e40f6BAC4424B8b78B4dBd1F4586939` — deploy `0xda3da4bf67ab20d354d35ad1305af5b6b5554e5107a2514fc92746b316040ce3`; 500 tUSDT withdrawn back to the wallet `0x198e99b0e411b7adb7e4a8ace9f316bb079bd7819553a4b138c58ab7c2a137ba` |
| **Vault v2 (live)** | **`0x5265b4b18fD7E15f278aeaeACA3EC0de8952aABA`** — deploy `0xb08ccb51dbb473ed463973219fa58b4586b406270822a0ddba6f9ba9e2f69a45`, setRouter `0xd17dc2c76c0dbc66d866a6183dae38ecdfaf1212559dd679c58d890fdbc77551`; `is_contract: true` |
| Fund v2 (500 tUSDT) | approve `0xa58eb224614f13298eba3a22292915e3e51895ab3ca41acefec0f3be8b6554ce`, deposit `0xdd1cd998b681651f43aa877d7dbec9644bf2be22a860894f5efd0e5a8aed070e` |
| Caps | per-trade 10 tUSDT, daily loss 5 tUSDT, max exposure 20 tUSDT; OWNER = AGENT (same wallet, so the chat-UI kill switch works) |

### Price smoke (2 Dec, block 36503327)

`npx tsx src/price-smoke.ts` — chain 133, **pools verified: true** (both
`getPool` checks OK), WHSK/USDT spot `0.08715`, WBTC/USDT spot `78,037.53`.
Full output saved in `../price-smoke-live.txt`. Caveats (honest): SUPRA Pull
read fails (needs a signed off-chain payload — not wired yet; the agent
trades off pool spot, which is the documented fallback), and the APRO
USDT/USD feed read `2195` (nonsense value, not used in the hot path).

### Test-token faucet (on-chain, no reCAPTCHA)

`npx tsx src/faucet.ts` — tUSDT `0xc5dd3d7959bbf399b34ec2eef8a93db3021552ec7643c97402452cc1faca0b42`
(1,000), tWBTC `0x8a8923b8059b7664935b7d717e36ad460ded2211323a9e888f8736691c3c81a8`
(0.01), tWHSK `0xcd66a9820c7004bb2aaa8e3bc1debbf2f1115996bf21d7d8805a758b38572366`
(10,000). One claim per hour per address; claimed again 07:35 UTC 2 Dec
(1,000 tUSDT + 0.01 tWBTC + 10,000 tWHSK — txs in the round-2 note below);
next claim 08:34 UTC.

### Live trades — agent loop, real txs (audit: `agent/audit.jsonl`)

The testnet pools are almost perfectly quiet (price flat for minutes), so the
agent's momentum signal cannot fire on its own — it needs a ~2.2% move
inside its 10-minute window (aggressive risk, threshold 0.2). The market was
bootstrapped with **real manual swaps from the agent wallet** (disclosed
here, not hidden): the agent's own decisions, quotes, guardrails and
executions are all genuine and on-chain.

| # | Agent trade | tx | Entry / score |
|---|---|---|---|
| 1 | BUY 10 tUSDT → 0.00012277 WBTC | `0xdee9e512ec19539a0ded9f7a2cae8955c03bfd645c47cb8cb94515d17176e1dd` (block 36503664, status ok) | @ 81,191.65, score 0.364 |
| 2 | BUY 10 tUSDT → 0.00012123 WBTC | `0x4f67351ffbebb6f043b9f1304891c5703dcb583c49fef124c805cbeef1f11725` | @ 82,218.81, score 0.325 |
| 3 | BUY 10 tUSDT → 0.00012107 WBTC | `0xf6d80ad5949e99400a6f80f6ac47abf44dbb76ac4ba4d36995821ff5d49215cc` | @ 82,332.39, score 0.282 |
| 4 | BUY 10 tUSDT → 0.00011738 WBTC | `0x8b51d7a4800744ea4d4f07bb30698efda7036d80d6ed10a188b94397aa9567e3` (14:37 WIB) | @ 84,918.69, score 0.227 — risk set to aggressive (2) via chat UI, threshold 0.2 |

Stop-losses (real closes by the agent's guardrails, not manual):

| Close | tx | Detail |
|---|---|---|
| #1 stop-loss | `0x448584c72bfe45d70200e3b292013204fcf3996d898d55c48c97e5daea2204cd` | exit @ 78,525.69, −3.28% vs stop 78,755.90, received 9.61 tUSDT, PnL −0.39 tUSDT |
| #2 stop-loss | `0xaad3cee80160ebb1440c89eb003ec77ffa17b02018318e90b5b6bb13ac231e3d` | exit @ 79,501.17, −3.31% vs stop 79,752.24, received ~9.61 tUSDT |
| #3 manual close (runtime restart killed the agent — see below) | `0xda922baf1ff4c3772ca00f39763b9b7866f8c305110a7a116564b06a6051a77d` + settle `0x256f3f82…` / `0xe5133933…` | exit @ 82,284.33, received 9.93 tUSDT, PnL −0.07 tUSDT |
| #4 **profit-lock +3.13% (LIVE)** | `0x7a41cfbe5638aa6bdc6…` | exit @ 87,577.88, **close half**, stop moved to breakeven 84,918.69, received 5.12 tUSDT, PnL **+0.12 tUSDT** |
| #4b breakeven stop (rest of #4) | `0xdf6b660f464942d9…` | exit @ 84,734.73, −0.22% vs stop 84,918.69, received 4.96 tUSDT, PnL −0.04 tUSDT; **net trade #4: +0.08 tUSDT** |

Trade #4's profit-lock is the first live proof of the +3% guardrail (previously
Forge tests + simulation only). Take-profit +5% (close rest) is still only
proven in tests + simulation — the +3% push was enough for the demo and the
breakeven stop closed the rest cleanly.

Manual seed swaps (wallet → router, disclosed): sell 10,000 tWHSK →
865.49 tUSDT `0x0ad09c19a6ff2baa8872aaee03195d763f15a6d1e8cb6e660238ef3cf4998f2d`;
seed buy 1,000 tUSDT → 0.01252528 WBTC `0xe84b0ca0b92d70407eafa8f1265b270ebe3795f32c90a6b687e90c8b8504c4fc`;
sell 0.011 WBTC → 876.29 tUSDT `0x364b17269512a2c8b5a13382289ecafc6bff1a0c96cad4cc97dd15e6d179b201`;
rebuy 1,200 tUSDT → 0.01489995 WBTC `0xdc09e2cccf6f3e29200734f04493e6b71bdb2dbcfe6f9335c8d4315a6ab2b3d6`;
sell 0.011 WBTC → 887.27 tUSDT `0x9ff6fb7aae7a43f00d20ee1145f8e606e468a4369dccd462f292f51f8e8b5a46`;
rebuy 900 tUSDT → 0.01109298 WBTC `0xef99bfbb47eadf35c886fa17d1fe8aff51579ed2b6838539bb56a0e6de3009e3`.

Round 2 (2 Dec 14:35–14:43 WIB, for the profit-lock demo): faucet claim
14:35 WIB — tUSDT `0x84c923d52f9c61769b46eb67d7b52c3eaff42378c8d9d7c5ecdf606c0777f6e4`
(1,000), tWBTC `0xeac850551238e6f6c7e90e65a666209f19c4f5d030bc9b99f8c50d7904fbe9b3`
(0.01), tWHSK `0xec0194ee2e92cb918069aabc8fb63bae92a3e083e69c4d3c206ab08d143ddf73`
(10,000). Buys: 400 tUSDT → 0.00481098 WBTC `0x7d156d2523e48f8746f8e6fb5a8fc05cb4b50d04cebd77836a5156c54e49bd44`
(spot 82,252.39 → 83,539.83); 400 tUSDT → WBTC `0x2c9a6d4a3b1296c4af996223cb1d3d7f6b4684f65622dc908df90ffadf9620e1`
(→ 84,918.69); sell 10,000 tWHSK → 858.70 tUSDT `0x135cdf0a746cc179d77fd5e0c10f331c8df32405cd6e5908cba6cdccbd3a8308`;
400 tUSDT → WBTC `0x36b3b4f2fd4c466fa3f2aec40a7e5094a9e598c8a86c44f8fb23f09cfecf5c64`
(→ 86,259.58); 400 tUSDT → WBTC `0xbcddc385432139567ccffc94d212390ee9ccd15f8fe3f5281d0cacf3df024b77`
(→ 87,577.88, +3.13% vs the agent's entry — profit-lock fired). Sells to the
breakeven stop: 0.005 WBTC `0xf55025487d0f561cc96d1fc2fd3a95b8a96639829d4c101d13b87d314e6005a6`
(→ 86,130.42); 0.005 WBTC `0xfc0671b4077e4561e8d16dfee881754f9fc270883b84b313eb1ab8a0a57efd81`
(→ 84,734.73 — stop hit, rest closed).

### Kill switch (on-chain, live)

- `pause()` tx `0x1a300d66adf5442f362008762f9b91bc9a9eb1e33deaad034c4c7e4a786e9672`
  → `paused() == true`; the agent loop logged `kill_switch_active` and made
  no trades while paused.
- `unpause()` tx `0xa9d432d180bb24334f17317d2f8b7f9cdf6dfdc35f877843425960040caf5346`
  → `paused() == false`; the loop resumed (signals + guardrail checks flowing).
- **VERIFIED VIA CHAT UI 2 Dec 14:44 WIB (fix live after restart):**
  `pause` via `POST /api/control` → kill switch ON, tx
  `0x324b7951a893ebec41869d7068ed84a52fedceebefb94faaf639691089ca8d02`
  (block 36505386, `Paused` event, status 1); `unpause` → tx
  `0x6de52a0a0e1ebd9b8b00169c852ba3197fe5b29969b924d8413785e998135495`
  (block 36505397, `Unpaused` event, status 1); `paused()` now `false`.
  The earlier "vault.pause is not a function" bug is gone.

### Final live state (2 Dec ~07:45 UTC / 14:45 WIB)

- Agent **restarted 14:31 WIB** (the runtime restarted and killed the old
  process; the new one runs `npm run dev`, live mode, aggressive risk set
  via chat UI, 10 s poll, UI at `http://localhost:3000`). Position 3 was
  still open on-chain when the old agent died — its in-memory position list
  was gone, so the vault's 0.00012107 WBTC was settled with a manual close
  that replicates the agent's own `closePosition(fraction=1)` (sell via
  vault + both `recordTrade` settles; txs above, PnL −0.07 tUSDT). Vault
  exposure back to 0, no funds stranded.
- **Profit-lock (+3%) PROVEN LIVE** (trade #4, see above): half closed at
  +3.13%, stop moved to breakeven, rest closed by the breakeven stop —
  net **+0.08 tUSDT**. Take-profit +5% still proven in Forge tests +
  simulation only (not demonstrated live).
- Vault **499.23 tUSDT**, exposure **0**, 0 open positions, `paused() ==
  false`. Realised PnL all live trades: −0.78 (trades 1–2) −0.07 (pos 3)
  +0.08 (trade 4) = **−0.77 tUSDT** — guardrails proven live; profitability
  NOT proven (and not claimed).
- WHSK never traded live: the WHSK pool is too deep (1,000 tUSDT moves it
  only +0.91%) for the signal to fire with faucet-sized capital.

## Known blockers

1. **~~RPC POST blocked from VM~~ — RESOLVED 2 Dec**: the VM reaches
   `https://testnet.hsk.xyz` fine (`eth_chainId` → `0x85`); deploy, faucet,
   quotes and trades all ran from the VM. The Day-1 finding is stale.
2. **~~Faucet needs a reCAPTCHA token~~ — NOT APPLICABLE**: the on-chain
   `faucet()` needs no captcha; it ran from the VM. (The *web* faucet may
   still need one — unused.)
3. **Test-token source: SOLVED Day 2** — public `faucet()` on all three Flow
   TestTokens (see "Getting test tokens" above). 1 claim/hour/address.
4. **No mainnet deploy in this sprint phase** — mainnet deploy is only required
   if selected for Demo Day (4 Dec); it needs real HSK (~$0.10) and a decision
   from Kak Farhan. Nothing here touches mainnet or real money.
5. **UI pause/unpause needs an agent restart** to pick up the fixed
   `VAULT_ABI` (see live section). Restart orphans the in-memory position
   list — close or withdraw open positions first.
6. **SUPRA Pull not wired** — the agent prices off pool spot (documented
   fallback). SUPRA needs a signed off-chain payload client; APRO USDT/USD
   reads a nonsense value and is not used.

## License

MIT — see `LICENSE`.
