import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";

/**
 * The pass a chat's sandbox carries back to the backend: for its MCP calls (livecraft_* tools), the model relay and
 * the Steel relay. Signed, not stored, because Hostinger runs two server processes and a call can land on either:
 * both read the same signing key from the data folder. Bound to one chat and one site, and it runs out.
 *
 * Inside the sandbox anything can leak (it has a shell and reads web pages), so this pass is all a leak can give
 * away: one chat's tools, the model through our relay, one browser session - for a few hours at most.
 */

export interface SandboxPass { jobId: string; siteId: string; exp: number }

const PREFIX = "lcsb_";
let cachedKey: Buffer | null = null;

/** One key for every process: created once with an exclusive write, so two processes starting together agree. */
function signingKey(): Buffer {
  if (cachedKey) return cachedKey;
  const file = path.join(config.dataDir, "sandbox-signing.key");
  fs.mkdirSync(config.dataDir, { recursive: true });
  try { fs.writeFileSync(file, crypto.randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 }); } catch { /* exists */ }
  const hex = fs.readFileSync(file, "utf8").trim();
  if (hex.length < 64) throw new Error("The sandbox signing key is damaged: delete data/sandbox-signing.key and restart.");
  return (cachedKey = Buffer.from(hex, "hex"));
}

const mac = (body: string) => crypto.createHmac("sha256", signingKey()).update(body).digest("base64url");

export function signSandboxPass(p: { jobId: string; siteId: string }, ttlMs = 4 * 60 * 60_000): string {
  const body = Buffer.from(JSON.stringify({ jobId: p.jobId, siteId: p.siteId, exp: Date.now() + ttlMs })).toString("base64url");
  return `${PREFIX}${body}.${mac(body)}`;
}

export function verifySandboxPass(token: string | undefined | null): SandboxPass | null {
  if (!token || !token.startsWith(PREFIX)) return null;
  const [body, sig] = token.slice(PREFIX.length).split(".");
  if (!body || !sig) return null;
  const want = Buffer.from(mac(body)), got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (typeof p?.jobId !== "string" || typeof p?.siteId !== "string" || typeof p?.exp !== "number" || p.exp < Date.now()) return null;
    return { jobId: p.jobId, siteId: p.siteId, exp: p.exp };
  } catch { return null; }
}

/** The pass from a request: our header, a bearer token (OpenAI SDK), x-api-key (Anthropic SDK), or ?token= (websocket). */
export function passFrom(headers: Record<string, string | string[] | undefined>, url?: URL): SandboxPass | null {
  const h = (k: string) => { const v = headers[k]; return Array.isArray(v) ? v[0] : v; };
  const bearer = String(h("authorization") ?? "").replace(/^Bearer\s+/i, "");
  return verifySandboxPass(h("x-livecrafts-sandbox") || (bearer.startsWith(PREFIX) ? bearer : "") || h("x-api-key") || url?.searchParams.get("token"));
}
