/**
 * Chat UI server for Trade Guardian — a tiny dependency-free HTTP server.
 *
 *   GET  /            -> ui/index.html (chat + live state)
 *   GET  /api/state   -> runtime state, RUNTIME controls, vault snapshot
 *   GET  /api/audit   -> last 100 audit.jsonl lines
 *   POST /api/control -> { action: pause|unpause|halt|resume|setSize|
 *                          setPollInterval|setRisk|setAssets }
 *
 * pause/unpause act ON-CHAIN (vault.pause()/unpause() signed by the agent
 * wallet); halt/resume only stop the local loop. No private key is ever
 * served or logged.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ethers } from "ethers";
import { CONFIG, RUNTIME, RPC_URL } from "./config.js";
import { runtimeState } from "./runtime.js";
import { audit } from "./audit.js";
import { VAULT_ABI } from "./trade.js";

const UI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "ui");
const PORT = Number(process.env.UI_PORT ?? 3000);

function sendJson(res: ServerResponse, code: number, obj: unknown): void {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

async function handleControl(body: Record<string, unknown>): Promise<{ ok: boolean; message: string }> {
  const action = String(body.action ?? "");
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const signer =
    CONFIG.agentPrivateKey && CONFIG.vaultAddress
      ? new ethers.Wallet(CONFIG.agentPrivateKey, provider)
      : null;

  switch (action) {
    case "pause": {
      if (!signer || !CONFIG.vaultAddress) return { ok: false, message: "vault/signer not configured — deploy first" };
      const vault = new ethers.Contract(CONFIG.vaultAddress, VAULT_ABI, signer);
      const tx = await vault.pause();
      await tx.wait();
      audit("ui_pause", { tx: tx.hash });
      return { ok: true, message: `Kill switch ON — vault paused (tx ${tx.hash}). No new trades until unpause.` };
    }
    case "unpause": {
      if (!signer || !CONFIG.vaultAddress) return { ok: false, message: "vault/signer not configured — deploy first" };
      const vault = new ethers.Contract(CONFIG.vaultAddress, VAULT_ABI, signer);
      const tx = await vault.unpause();
      await tx.wait();
      audit("ui_unpause", { tx: tx.hash });
      return { ok: true, message: `Kill switch OFF — vault unpaused (tx ${tx.hash}). Trading resumes.` };
    }
    case "halt":
      RUNTIME.halted = true;
      audit("ui_halt", {});
      return { ok: true, message: "Loop halted locally (vault untouched). Type 'resume' to continue." };
    case "resume":
      RUNTIME.halted = false;
      audit("ui_resume", {});
      return { ok: true, message: "Loop resumed." };
    case "setSize": {
      const v = Number(body.value);
      if (!Number.isFinite(v) || v <= 0) return { ok: false, message: "size must be a positive number (tUSDT)" };
      RUNTIME.maxTradeSize = Math.floor(v * 1e6);
      audit("ui_set_size", { tUsdt: v });
      return { ok: true, message: `Max trade size set to ${v} tUSDT per trade.` };
    }
    case "setPollInterval": {
      const v = Number(body.value);
      if (!Number.isFinite(v) || v < 5000) return { ok: false, message: "poll interval must be >= 5000 ms" };
      RUNTIME.pollIntervalMs = Math.floor(v);
      audit("ui_set_poll", { ms: v });
      return { ok: true, message: `Poll interval set to ${v} ms.` };
    }
    case "setRisk": {
      const v = Number(body.value);
      if (![0, 1, 2].includes(v)) return { ok: false, message: "risk must be 0 (conservative), 1 (normal) or 2 (aggressive)" };
      RUNTIME.riskAppetite = v;
      audit("ui_set_risk", { risk: v });
      return { ok: true, message: `Risk appetite set to ${["conservative", "normal", "aggressive"][v]}.` };
    }
    case "setAssets": {
      const raw = String(body.value ?? "").toUpperCase();
      const assets = raw === "BOTH" ? ["WHSK/USDT", "WBTC/USDT"] : raw.split(/[,\s]+/).filter((a) => ["WHSK/USDT", "WBTC/USDT"].includes(a));
      if (assets.length === 0) return { ok: false, message: "assets: WHSK, WBTC or BOTH" };
      RUNTIME.assets = assets;
      audit("ui_set_assets", { assets });
      return { ok: true, message: `Watching: ${assets.join(", ")}.` };
    }
    default:
      return { ok: false, message: `Unknown action '${action}'. Try: status, pause, unpause, halt, resume, size <n>, poll <ms>, risk <0|1|2>, assets <WHSK|WBTC|BOTH>, help.` };
  }
}

export function startServer(): void {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
      if (req.method === "GET" && url.pathname === "/") {
        const html = readFileSync(join(UI_DIR, "index.html"), "utf-8");
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(html);
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/state") {
        sendJson(res, 200, {
          ...runtimeState,
          runtime: { ...RUNTIME },
          config: {
            chainId: 133,
            vaultAddress: CONFIG.vaultAddress,
            agentAddress: CONFIG.agentAddress,
            stopLossPct: CONFIG.stopLossPct,
            profitLockPct: CONFIG.profitLockPct,
            takeProfitPct: CONFIG.takeProfitPct,
            explorer: "https://testnet-explorer.hskchain.net",
          },
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/audit") {
        const logPath = process.env.AUDIT_LOG ?? "audit.jsonl";
        const lines = existsSync(logPath) ? readFileSync(logPath, "utf-8").trim().split("\n").slice(-100) : [];
        sendJson(res, 200, { lines });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/control") {
        const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
        const out = await handleControl(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }
      sendJson(res, 404, { ok: false, message: "not found" });
    } catch (e) {
      sendJson(res, 500, { ok: false, message: (e as Error).message });
    }
  });
  server.listen(PORT, () => {
    console.log(`[ui] chat UI at http://localhost:${PORT}`);
  });
}
