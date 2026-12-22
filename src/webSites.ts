import path from "node:path";
import { config } from "./config.js";
import { assertPublic } from "./net.js";
import { JsonStore } from "./store.js";
import type { Site } from "./types.js";

/**
 * Websites that are not WordPress (a static HTML site, Webflow, Shopify ...). The chat edits the files of one whose
 * hosting is connected (webBridge.ts). They live in their own store, never in `sites`: Automation, plugins and
 * sections read `sites`, so WordPress-only work never meets a website without the plugin. Whatever works for both
 * kinds looks a site up with findSite / everySite.
 */
export interface WebSite { id: string; name: string; url: string; createdAt: string; hosting?: Site["hosting"] }

let store: JsonStore<WebSite> | null = null;
export const webSiteStore = () => (store ??= new JsonStore<WebSite>(path.join(config.dataDir, "web-sites")));

/** A website as the code for sites sees it: no login, kind "web". */
export const asSite = (w: WebSite): Site => ({ ...w, kind: "web", username: "", appPassword: "" });
export const isWeb = (s: { kind?: string } | undefined | null) => s?.kind === "web";
export const findSite = (sites: { get(id: string): Site | undefined }, id: string): Site | undefined => {
  if (!/^[\w-]+$/.test(id ?? "")) return undefined;
  const w = id.startsWith("web_") ? webSiteStore().get(id) : undefined;
  return w ? asSite(w) : sites.get(id);
};
export const everySite = (sites: { list(): Site[] }): Site[] => [...sites.list(), ...webSiteStore().list().map(asSite)];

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
export interface WebCheckDeps { fetchImpl?: typeof fetch; /** Tests only: allow 127.0.0.1. */ skipHostCheck?: boolean; /** Tests only: a fake hosting account. */ remoteFor?: (site: Site) => import("./hostinger.js").RemoteFiles | null }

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
