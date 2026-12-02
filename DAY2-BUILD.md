# HSK Trade Guardian — Day 2 Build (2 Des 2026)

Sprint dipercepat atas perintah Farhan 13:21 WIB ("Gas HSK sekarang, kejar
submit besok"). Deadline submit 3 Des 11:00 WIB, freeze 3 Des 06:00 WIB.

## Status per tugas (§5 PLAN.md)

| # | Tugas | Status | Bukti |
|---|---|---|---|
| 2.1 | Vault lengkap + forge test incl. uji negatif | ✅ SELESAI | `forge test` **22/22 hijau** (12 lama + 10 baru). Baru: `executeSwap` (otorisasi + swap 1 tx), `recordTrade` boleh saat pause, `swapFee`. Uji negatif: oversize ditolak, kill switch blokir swap, slippage ditolak, daily-loss cap blokir trade berikutnya, round-trip buy→sell. |
| 2.2 | Agent loop observe→signal→act→verify→stop; act ter-wire ke vault | ✅ SELESAI (kode) | `agent/src/trade.ts` (baru): baca state vault, sizing = min(config, 50% saldo vault, per-trade cap, headroom exposure), quote QuoterV2 + minOut slippage 1%, `vault.executeSwap`, `recordTrade` berpasangan 1:1 per swap. `index.ts` loop penuh + flag `--once/--dry-run/--simulate`. **Belum dieksekusi live** — butuh browser (RPC POST diblokir VM). |
| 2.3 | Guardrails + audit JSONL | ✅ SELESAI | Sudah ada Day 1; Day 2: close HALF/ALL kini mengeksekusi sell nyata via vault + settle 2 leg. `npm test` **10/10** (guardrails + signal). Audit JSONL tiap keputusan. |
| 2.4 | Chat UI | ✅ SELESAI | `agent/src/server.ts` + `agent/ui/index.html`: posisi/PnL live, kontrol (size, poll, risk, aset), kill switch on-chain (`pause`/`unpause`), halt/resume lokal. Smoke test lokal: `GET /` 200, `/api/state` 200, `setSize` OK, aksi tak dikenal ditolak. |
| 2.5 | E2E testnet 3–5 trade + 1 stop-loss | ⏳ SEBAGIAN (offline) | Offline: `npm run simulate` 48 siklus → **7 trade, 11 close** (4 profit-lock half, 4 take-profit +5%, **3 stop-loss −3%**), daily loss 1,43 tUSDT, vault akhir 500,67 tUSDT, 0 posisi terbuka. Audit: `simulate-audit.jsonl` (126 baris). **Trade testnet nyata: BELUM — butuh browser** (lihat `../BROWSER-RUNBOOK.md`). Tx hash testnet: TIDAK ADA (jangan dikarang). |
| 2.6 | Self-review adversarial + README final | ✅ SELESAI | Temuan + perbaikan: (1) sinyal Day 1 TIDAK PERNAH bisa fire (mean-reversion tanpa dead zone membatalkan momentum; skor maks 0,28 < threshold 0,35) → diperbaiki dead zone ±5% + momentum ×15, ditutup unit test; (2) `remaining` posisi ke-halving ganda di close half → diperbaiki; (3) harga pool Day 1 salah skala desimal → diperbaiki (`raw × 10^(dec0−dec1)`, terverifikasi vs harga init Flow $78.577); (4) `recordTrade` saat pause harus tetap boleh (settlement ≠ trade baru). README diperbarui (bukti Day 2, faucet, runbook). |
| 2.7 | Demo video | ⏳ NASKAH SAJA | `../DEMO-SCRIPT.md` (≤3 menit, 7 segmen + checklist submit). Video TIDAK bisa direkam dari VM — rekam dari browser setelah runbook selesai. |

## Yang ditemukan Day 2 (di luar rencana)

- **Token testnet SOLVED**: Flow `TestToken` punya `faucet()` publik
  (1x/jam/alamat): tUSDT 1.000, tWBTC 0,01, tWHSK 10.000 per call.
  Script: `agent/src/faucet.ts` (+ mode `fund` deposit 500 tUSDT ke vault).
  Tidak perlu mock token / AMM sendiri.
- **Harga pool**: rumus skala desimal dibuktikan terhadap harga init Flow
  (sqrtPriceX96 WBTC/USDT → $78.570, cocok dengan SUPRA init $78.577).

## File baru / berubah (Day 2)

- `contracts/src/TradeGuardianVault.sol` — `executeSwap`, `_authorizeTrade`,
  `recordTrade` tanpa `whenNotPaused`, `swapFee`.
- `contracts/src/IHSKSwapRouter.sol` — komentar alamat terverifikasi; hapus
  quote palsu (quote lewat QuoterV2 off-chain).
- `contracts/test/TradeGuardianVaultExecute.t.sol` — 10 test + MockRouter/MockToken.
- `agent/src/config.ts` — `POOL_META` (desimal), `FAUCET`, `SLIPPAGE_BPS`, `RUNTIME`.
- `agent/src/price.ts` — harga skala desimal + `quoteSwap` (QuoterV2 staticCall).
- `agent/src/signal.ts` — perbaikan dead zone mean-reversion.
- `agent/src/trade.ts`, `runtime.ts`, `server.ts`, `faucet.ts` — baru.
- `agent/src/index.ts` — loop ter-wire + `--simulate/--dry-run/--once`.
- `agent/src/audit.ts` — audit tail untuk UI.
- `agent/ui/index.html` — chat UI.
- `agent/test/guardrails.test.ts`, `signal.test.ts` — baru; `package.json` script `test/simulate/faucet`.
- `README.md`, `../BROWSER-RUNBOOK.md`, `../DEMO-SCRIPT.md` — baru/diperbarui.
- `simulate-audit.jsonl` — bukti simulasi.

## Blocker tersisa (untuk main agent / browser)

1. **RPC POST diblokir dari VM** — deploy + trade testnet HANYA lewat browser.
   Runbook: `../BROWSER-RUNBOOK.md` (pre-flight `getPool`, deploy, faucet,
   fund, price smoke, 3–5 trade, kill switch).
2. **Video demo** — rekam dari browser setelah runbook selesai.
3. **Akun DoraHacks** — belum diputuskan (kemungkinan login Google
   antonmarbino732@gmail.com); submit butuh akun + form.
4. **Mainnet** — HANYA bila lolos demo (4 Des), butuh keputusan Farhan
   (beli HSK ~$0,10). Tidak disentuh di sprint ini.

## Perintah verifikasi ulang

```bash
cd ~/workspace/hsk/trade-guardian/contracts && forge test        # 22 passed
cd ../agent && npm test && npx tsc --noEmit && npm run simulate  # 10 passed, bersih, 48 siklus
```
