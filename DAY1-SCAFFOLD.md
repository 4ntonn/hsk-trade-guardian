# Trade Guardian — Day 1 Scaffold Report

**Tanggal:** 1 Des 2026 (sprint Hari 1, deadline submit 3 Des 2026 11:00 WIB)
**Lokasi scaffold:** `~/workspace/hsk/trade-guardian/` (lokal; repo GitHub
`4ntonn/hsk-trade-guardian` dibuat terpisah via browser — bukan oleh agen ini)
**Status:** ✅ Scaffold selesai. Kontrak + agen jalan lokal, semua test hijau.
Live testnet (harga/deploy/transaksi) **TERBLOKIR dari VM** — lihat § Blokir.

## 1. Tooling

| Tool | Hasil |
|---|---|
| Foundry | ❌ belum ada di VM → ✅ **di-install via foundryup, v1.10.1** (forge/cast/anvil/chisel, commit 7c15a1dd0c, 2026-11-26). Install ~15 dtk, dalam timebox 30 menit. |
| Node | v24.22.1 (sudah ada) |
| npm | 10.9.4 (sudah ada) |
| pnpm | ❌ tidak ada — tidak dibutuhkan (npm dipakai) |
| OpenZeppelin | v5.7.0 via `forge install` (Ownable, Pausable, SafeERC20, ReentrancyGuard) |
| ethers.js | v6.17.0 (agent, `npm install` sukses, 16 packages) |

## 2. File yang dibuat

```
trade-guardian/
├── README.md                      konsep, arsitektur, cara jalan <15 mnt, alamat, blokir
├── DAY1-SCAFFOLD.md               file ini
├── LICENSE                        MIT
├── .gitignore                     node_modules, out, cache, .env, broadcast
├── .env.example                   (juga disalin ke agent/.env.example)
├── contracts/                     Foundry, Solidity 0.8.24
│   ├── foundry.toml               solc 0.8.24, optimizer, rpc_endpoints hsk testnet/mainnet
│   ├── src/TradeGuardianVault.sol vault risiko on-chain (lihat §3)
│   ├── src/IHSKSwapRouter.sol     interface minimal HSKSwap SwapRouter02
│   ├── script/Deploy.s.sol        deploy script (testnet, env-driven)
│   └── test/TradeGuardianVault.t.sol  12 test Forge
└── agent/                         Node.js + TypeScript, ethers v6
    ├── package.json / tsconfig.json
    └── src/
        ├── config.ts      RPC/chainId 133 + SEMUA alamat testnet terverifikasi
        ├── price.ts       SUPRA Pull + APRO fallback + pool spot + verifyPools()
        ├── signal.ts      momentum + mean-reversion deterministik (skor [-1,1])
        ├── guardrails.ts  stop-loss -3% / +3% tutup separuh + breakeven / +5% tutup sisa
        ├── audit.ts       audit trail JSONL
        ├── index.ts       loop observe → signal → act → verify → stop (act stub Day 1)
        └── price-smoke.ts one-shot smoke test harga
```

Semua kode ditulis BARU selama sprint; pola/desain (loop, guardrails, kill
switch) diadaptasi dari pekerjaan sebelumnya, tidak ada copy kode repo lama.

## 3. Kontrak — TradeGuardianVault.sol

OpenZeppelin `Ownable` + `Pausable` + `ReentrancyGuard`. State: `agent` yang
diizinkan, `perTradeCap`, `dailyLossCap`, `maxExposure`, `dailyLossTracked`
(reset otomatis per hari UTC via `rolloverDay()`), `currentExposure`, `router`.

Fungsi: `deposit`, `withdraw` (owner), `authorizeTrade` (hanya agent; menolak
bila: pause aktif, router belum di-set, amount > perTradeCap, loss harian sudah
habis, exposure baru > maxExposure, saldo vault kurang), `recordTrade`
(pnl negatif menambah loss harian; exposure berkurang), `pause`/`unpause`
(kill switch, hanya owner), `setAgent`/`setRouter`/`setLimits`,
`dailyLossRemaining()` / `vaultBalance()` (view).

## 4. Hasil `forge build` / `forge test`

- `forge build` — **Compiler run successful** (Solc 0.8.24). Hanya warning
  lint (block-timestamp di daily rollover — disengaja, toleransi ±detik tidak
  berpengaruh pada batas harian; unsafe-typecast di forge-std).
- `forge test` — **12 passed, 0 failed, 0 skipped** (39 ms).
  Lolos: authorize dalam batas; per-trade cap ditolak (+batas tepat di cap
  lolos); exposure cap ditolak; loss harian ditolak; loss reset hari berikut;
  pause memblokir + unpause memulihkan; hanya agent boleh authorize; hanya
  owner boleh pause; trade menang mengurangi exposure; trade tanpa router
  ditolak; deposit + withdraw.
- Catatan jujur: 7 test sempat gagal di run pertama karena bug di file test
  sendiri (jumlah trade ditulis 18 desimal sementara token mock 6 desimal) —
  diperbaiki di test, bukan di kontrak; kontrak tidak diubah untuk lolos test.
- Agent: `npm run check` (`tsc --noEmit`) — **bersih, exit 0**.

## 5. Smoke test harga — GAGAL karena BLOKIR, bukan karena kode

Satu percobaan via `npx tsx src/price-smoke.ts`:

```
[price smoke] FAILED: server response 403 Forbidden
  "error":"policy_denied","policy":"sentinel-policy","rule":"POST /"
  requestUrl: "https://testnet.hsk.xyz"
```

RPC POST dari VM diblokir kebijakan runtime. **Tidak di-retry** (sesuai
instruksi). Akibatnya harga WHSK/USDT **belum terbaca** dari VM; kode smoke
test (`agent/src/price-smoke.ts`) sudah siap dan tinggal dijalankan dari
lingkungan yang bisa mencapai RPC.

## 6. Alamat testnet — DIPAKAI di config (tidak perlu fallback AMM)

HSKSwap testnet **ditemukan & terverifikasi** (detail + bukti di
`~/workspace/hsk/testnet-addresses.md`). Scaffold memakai alamat ini di
`agent/src/config.ts` dan `contracts/script/Deploy.s.sol` (`ROUTER` default
`0xa6914E66690c6794244B5f66a09eAEbf66254237`); fallback AMM sendiri **tidak
dibangun** — tidak diperlukan lagi.

| Kontrak | Alamat |
|---|---|
| Factory | `0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0` |
| SwapRouter02 | `0xa6914E66690c6794244B5f66a09eAEbf66254237` |
| QuoterV2 | `0x73820d9eE5Bf1BfcD429580320FC7A374E8fa1cC` |
| PositionManager | `0x73dEc6bfa6751509b08480bd97f54b874E3b20e8` |
| WHSK | `0xCA8aAceEC5Db1e91B9Ed3a344bA026c4a2B3ebF6` |
| tUSDT / tWBTC / tWHSK | `0xD57a…36ca` / `0x2C7A…04aA2` / `0x198c…6995` |
| Pool tWBTC/tUSDT (3000) | `0x9d6A06ae873aD5d34ef13Ac8afE3BA80d1A5eF07` |
| Pool tWHSK/tUSDT (3000) | `0x840fa6e439F52cEa60dABec8BBB820DE80dDb542` |

### ⚠️ LANGKAH WAJIB sebelum transaksi pertama (verifikasi level fungsi BELUM dilakukan)

Dari lingkungan yang bisa mencapai RPC testnet, wajib cek:

1. `factory.getPool(tUSDT, tWBTC, 3000)` → harus `0x9d6A06ae873aD5d34ef13Ac8afE3BA80d1A5eF07`
2. `factory.getPool(tUSDT, tWHSK, 3000)` → harus `0x840fa6e439F52cEa60dABec8BBB820DE80dDb542`

Agen menjalankan cek ini otomatis saat startup (`verifyPools()` di
`agent/src/price.ts`) dan **menolak trade bila tidak cocok**. Cek ini juga
tercantum di `README.md` (§ Pre-flight checks).

## 7. Blokir & yang belum bisa dilakukan dari VM

| # | Blokir | Dampak | Jalur |
|---|---|---|---|
| 1 | RPC POST dari VM diblokir (403 `policy_denied`, sentinel) | Tidak bisa: baca harga, verifikasi pool, deploy vault, transaksi testnet | Jalankan dari browser / mesin lokal / agen dengan akses RPC |
| 2 | Faucet butuh token reCAPTCHA v2 valid | Klaim tHSK hanya lewat browser | Tugas parent (browser) |
| 3 | Cara dapat tUSDT/tWBTC/tWHSK belum dipetakan (holder Flow hanya 13–22) | Vault belum bisa di-fund token Flow | Cek script faucet/mint di repo `AceVikings/horizon-hack-flow` (`faucetAmount` di `deployments/133.json`); fallback: deploy token mock sendiri + `createPool` di factory testnet (permissionless) |
| 4 | Wallet testnet `0xBc9861AeA89B89a33daFfd257603faA591AaCA32` (key di `~/workspace/hsk/testnet-wallet.json` mode 600) | — | Alamat publik dipakai di `.env.example`; private key TIDAK pernah ditampilkan/ditulis di repo |

**Tidak ada deploy ke mainnet. Tidak ada pembelian. Tidak ada submit DoraHacks.**
Semua secret tidak ada di repo (hanya placeholder di `.env.example`).

## 8. Langkah berikut (Hari 2)

1. Pre-flight `factory.getPool` dari lingkungan ber-RPC (wajib, §6).
2. Faucet tHSK via browser + petakan sumber tUSDT/tWBTC/tWHSK (atau mock + createPool).
3. Deploy vault ke testnet (`forge script … --broadcast`), isi `VAULT_ADDRESS`.
4. Aktifkan `act` di agen (authorize → exactInputSingle → recordTrade) + Chat UI.
5. Uji end-to-end: 3–5 trade testnet, minimal 1 stop-loss terpicu; rekam footage demo.
