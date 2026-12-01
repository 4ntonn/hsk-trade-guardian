/** Append-only JSONL audit trail — every decision the agent makes, one line each. */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type AuditEvent = Record<string, unknown> & { ts: string; kind: string };

const LOG_PATH = process.env.AUDIT_LOG ?? "audit.jsonl";

export function audit(kind: string, fields: Record<string, unknown>): void {
  const line: AuditEvent = { ts: new Date().toISOString(), kind, ...fields };
  try {
    mkdirSync(dirname(LOG_PATH) === "." ? "." : dirname(LOG_PATH), { recursive: true });
  } catch {
    /* ignore */
  }
  appendFileSync(LOG_PATH, JSON.stringify(line) + "\n");
  console.log(`[audit:${kind}]`, JSON.stringify(line));
}
