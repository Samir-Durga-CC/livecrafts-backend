import type http from "node:http";
import { bridgeFor, mimeOf, previewSiteId, WEB_PREVIEW_PREFIX, WebBridge } from "./webBridge.js";
import type { Site } from "./types.js";
import { asSite, webSiteStore } from "./webSites.js";

/**
 * The preview of an HTML website with its drafts, for the app's preview frame: draft files from here, everything else
 * from the live site. The address carries a pass that opens this one website, to look at, for a few hours.
 *
 * The website's own scripts run in it, on OUR address. The sandbox header without allow-same-origin gives the page an
 * origin of its own, so they cannot read the app's sign-in or call its API as the person.
 */
const HEADERS = {
  "Content-Security-Policy": "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals",
  "Access-Control-Allow-Origin": "*", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store", "X-Robots-Tag": "noindex",
};
const MAX = 40 * 1024 * 1024;

// A page with an origin of its own may not touch localStorage: many scripts stop at the error, so give them one that forgets.
const STORAGE = `<script>(function(){function m(){var d={};return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}["localStorage","sessionStorage"].forEach(function(n){try{window[n]}catch(e){try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(x){}}})})();</script>`;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Addresses that start at the site's root or name the site itself lead back into the preview. */
export function rewrite(text: string, type: string, siteUrl: string, base: string): string {
  const root = siteUrl.replace(/\/+$/, ""), prefix = new URL(root + "/").pathname; // "/" or "/sub/"
  const own = new RegExp(`(["'(=\\s])${esc(root).replace(/^https?/, "https?")}(?:/|(?=["')?#]))`, "gi");
  if (/html/.test(type)) {
    const html = text
      .replace(/url\(\s*(["']?)\/(?!\/)/gi, `url($1${base}`)
      .replace(/<(a|link|script|img|source|video|audio|iframe|form|use|image|track)\b[^>]*>/gi, (tag) => /\brel\s*=\s*["']?canonical/i.test(tag) ? tag : tag
        .replace(/(\s(?:src|href|action|poster|data-src)\s*=\s*["'])\/(?!\/)([^"']*)/gi, (m, a: string, rest: string) => ("/" + rest).startsWith(prefix) ? a + base + ("/" + rest).slice(prefix.length) : m)
        .replace(/(\ssrcset\s*=\s*["'])([^"']*)/gi, (_m, a: string, list: string) => a + list.replace(/(^|,\s*)\/(?!\/)/g, `$1${base}`))
        .replace(own, (_m, q: string) => q + base)); // last: what it writes starts with "/" too
    return /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, (m) => m + STORAGE) : STORAGE + html;
  }
  if (/css/.test(type)) return text.replace(/url\(\s*(["']?)\/(?!\/)/gi, `url($1${base}`).replace(/(@import\s+["'])\/(?!\/)/gi, `$1${base}`).replace(own, (_m, q: string) => q + base);
  return text;
}

export async function handleWebPreview(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith(WEB_PREVIEW_PREFIX)) return false;
  const fail = (status: number, text: string) => { res.writeHead(status, { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" }); res.end(text); return true; };
  if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "The preview is only for looking: forms are not sent.");
  const rest = url.pathname.slice(WEB_PREVIEW_PREFIX.length), cut = rest.indexOf("/");
  const pass = cut < 0 ? rest : rest.slice(0, cut);
  const id = previewSiteId(pass);
  const w = id ? webSiteStore().get(id) : undefined;
  if (!w) return fail(403, "This preview has ended. Reload the preview in DORA.");
  const site = asSite(w), bridge = bridgeFor(site) as WebBridge, base = `${WEB_PREVIEW_PREFIX}${pass}/`;
  const root = w.url.replace(/\/+$/, "") + "/";
  const target = new URL(rest.slice(cut + 1).replace(/^\/+/, "") || ".", root);
  if (target.origin !== new URL(root).origin || !target.pathname.startsWith(new URL(root).pathname)) return fail(400, "Not a page of this website.");
  if (/(^|\/)(\.|%2e)/i.test(target.pathname)) return fail(404, "Hidden files are not shown.");
  target.search = url.search;
  const answer = (status: number, type: string, body: Buffer, extra: Record<string, string> = {}) => {
    if (/html|css/.test(type)) body = Buffer.from(rewrite(body.toString("utf8"), type, w.url, base));
    res.writeHead(status, { ...HEADERS, "Content-Type": type, "Content-Length": body.length, ...extra });
    res.end(req.method === "HEAD" ? undefined : body);
    return true;
  };
  const draft = url.searchParams.get("dora_view") === "live" ? null : bridge.draftAt(target.href);
  if (draft) return answer(200, draft.type, draft.body);
  try {
    target.searchParams.delete("dora_view");
    const live = await bridge.fetchLive(target.href, req.headers.range ? { Range: String(req.headers.range) } : {});
    if (Number(live.headers.get("content-length") ?? 0) > MAX) { await live.body?.cancel().catch(() => {}); return fail(413, "This file is too large for the preview."); }
    const extra: Record<string, string> = {};
    for (const h of ["content-range", "accept-ranges"]) { const v = live.headers.get(h); if (v) extra[h] = v; }
    return answer(live.status, live.headers.get("content-type") ?? mimeOf(target.pathname), Buffer.from(await live.arrayBuffer()), extra);
  } catch (e) { return fail(502, `The website did not answer: ${(e as Error).message}`); }
}

/** One page of the site as HTML whose addresses lead into the preview (for the workspace's property editor). */
export async function webPage(site: Site, address: string, base: string, drafts: boolean) {
  const bridge = new WebBridge(site), draft = drafts ? bridge.draftAt(address) : null;
  const live = draft ? null : await bridge.fetchLive(address);
  const html = draft ? draft.body.toString("utf8") : await live!.text();
  return { ok: live?.ok ?? true, status: live?.status ?? 200, url: address, text: async () => rewrite(html, "text/html", site.url, base) };
}
