import type http from "node:http";
import { Readable } from "node:stream";
import { secrets } from "../secrets.js";
import { passFrom } from "./sandboxAuth.js";

/**
 * The model relay for OpenCode in a sandbox: `/sandbox/llm/<provider>/<path>` → the provider's API with the backend's
 * own key. The sandbox only holds its chat pass (sandboxAuth.ts), which works here and nowhere else, so a key that
 * leaks from the sandbox (it has a shell and reads web pages) is never a provider key. Responses stream through as
 * they come (OpenCode streams every answer).
 */

const UPSTREAM: Record<string, { base: string; auth: (key: string) => Record<string, string> }> = {
  openai: { base: "https://api.openai.com", auth: (k) => ({ authorization: `Bearer ${k}` }) },
  anthropic: { base: "https://api.anthropic.com", auth: (k) => ({ "x-api-key": k }) },
  openrouter: { base: "https://openrouter.ai/api", auth: (k) => ({ authorization: `Bearer ${k}` }) },
  groq: { base: "https://api.groq.com/openai", auth: (k) => ({ authorization: `Bearer ${k}` }) },
};
/** Request headers passed on (everything else - cookies, our pass, hop-by-hop - stays here). */
const PASS_HEADERS = ["content-type", "accept", "anthropic-version", "anthropic-beta", "openai-beta", "user-agent"];

export const LLM_RELAY_PREFIX = "/sandbox/llm/";

/** Handles a relay request. Returns false when the path is not the relay's. */
export async function handleLlmRelay(req: http.IncomingMessage, res: http.ServerResponse, url: URL,
  keyFor: (provider: string) => string | undefined = (p) => secrets.providerKey(p as any)): Promise<boolean> {
  if (!url.pathname.startsWith(LLM_RELAY_PREFIX)) return false;
  const fail = (code: number, message: string) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message } })); return true; };
  const pass = passFrom(req.headers, url);
  if (!pass) return fail(401, "This relay needs a chat pass.");
  const rest = url.pathname.slice(LLM_RELAY_PREFIX.length);
  const provider = rest.split("/")[0];
  const up = UPSTREAM[provider];
  if (!up) return fail(404, `No relay for "${provider}".`);
  const key = keyFor(provider);
  if (!key) return fail(503, `The backend has no ${provider} key: add one in Settings › Models.`);

  const headers: Record<string, string> = { ...up.auth(key) };
  for (const h of PASS_HEADERS) { const v = req.headers[h]; if (typeof v === "string") headers[h] = v; }
  const target = `${up.base}/${rest.slice(provider.length + 1)}${url.search.replace(/([?&])token=[^&]*&?/, "$1").replace(/[?&]$/, "")}`;
  const ctl = new AbortController();
  res.on("close", () => { if (!res.writableEnded) ctl.abort(); });
  try {
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const r = await fetch(target, { method: req.method, headers, body: hasBody ? (Readable.toWeb(req) as any) : undefined, signal: ctl.signal, duplex: "half" } as RequestInit);
    const out: Record<string, string> = {};
    for (const h of ["content-type", "cache-control", "x-request-id", "request-id", "retry-after"]) { const v = r.headers.get(h); if (v) out[h] = v; }
    res.writeHead(r.status, out);
    if (!r.body) return res.end(), true;
    for await (const chunk of r.body as any) res.write(chunk);
    res.end();
  } catch (e) {
    if (!res.headersSent) return fail(502, `The ${provider} API did not answer: ${(e as Error).message}`);
    res.destroy();
  }
  return true;
}
