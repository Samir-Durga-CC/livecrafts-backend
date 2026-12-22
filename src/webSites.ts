import path from "node:path";
import { config } from "./config.js";
import { assertPublic } from "./net.js";
import { JsonStore } from "./store.js";

/**
 * Websites that are not WordPress (a static site, Webflow, Shopify ...): DORA shows their picture, whether they answer
 * and how fast they are. They live in their own store, never in `sites`: the agent, Automation and every site picker
 * read `sites`, so nothing can try to edit a website that has no plugin.
 */
export interface WebSite { id: string; name: string; url: string; createdAt: string }

export const webSiteStore = () => new JsonStore<WebSite>(path.join(config.dataDir, "web-sites"));

/** What a person types ("vuzone.ai", "https://vuzone.ai/?x#y") as the address we keep: no query, hash or end slash. */
export function webAddress(input: string): string {
  const raw = input.trim();
  let u: URL;
  try { u = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { throw new Error("That is not a valid web address."); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Only http(s) addresses are allowed.");
  if (u.username || u.password) throw new Error("Addresses with a login inside are not allowed.");
  return (u.origin + u.pathname).replace(/\/+$/, "");
}

export interface WebCheck { ok: boolean; ms: number; error?: string; checkedAt: string }
export interface WebCheckDeps { fetchImpl?: typeof fetch; /** Tests only: allow 127.0.0.1. */ skipHostCheck?: boolean }

/**
 * Does the website answer? Every redirect's host must be public too. "Not for you" answers (401, 403, 429) still mean
 * the website is up: bot protection often gives them to a server.
 */
export async function checkWebSite(url: string, deps: WebCheckDeps = {}): Promise<WebCheck> {
  const t = Date.now();
  const done = (error?: string): WebCheck => ({ ok: !error, ms: Date.now() - t, ...(error ? { error } : {}), checkedAt: new Date().toISOString() });
  try {
    let u = new URL(url);
    for (let hop = 0; hop < 6; hop++) {
      if (!deps.skipHostCheck) await assertPublic(u);
      const res = await (deps.fetchImpl ?? fetch)(u, { redirect: "manual", signal: AbortSignal.timeout(15_000), headers: { "User-Agent": "DORA/1.0 (+website check)", Accept: "text/html,*/*" } });
      await res.body?.cancel().catch(() => {});
      const to = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && to) { u = new URL(to, u); continue; }
      return done(res.status < 400 || [401, 403, 429].includes(res.status) ? undefined : `The website answered HTTP ${res.status}.`);
    }
    return done("The website redirects too many times.");
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    if (err.name === "TimeoutError") return done("The website did not answer within 15 seconds.");
    return done(err.message === "fetch failed" ? `The website could not be reached${err.cause?.code ? ` (${err.cause.code})` : ""}.` : err.message);
  }
}
