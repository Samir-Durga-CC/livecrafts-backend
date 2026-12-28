import { DEFAULT_WORKSPACE, wsContext } from "./workspaceContext.js";
/// <reference lib="dom" />
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { config } from "./config.js";
import { assertPublic } from "./net.js";
import { newId } from "./store.js";
import { connector } from "./connector.js";
import { measureComponent, type ComponentReport } from "./library/check.js";
import { serverChromeEndpoint, serverChromeOn, stopServerChrome } from "./serverChrome.js";
import { ensureSteelSession, getSteelSession, isSingleSessionSteel, releaseSteelSession, steelConfig } from "./steel.js";

/**
 * A real browser for the agent (headless Edge/Chrome already on the machine via playwright-core - no download).
 *  - inspect: what an element actually looks like (computed styles) AND which CSS rule / file sets each style.
 *    That is how the agent finds the right place to edit instead of guessing or adding overrides.
 *  - screenshot: a picture of the page (or one element) at desktop / tablet / mobile size, shown in the chat.
 * Only URLs on the site's own origin are allowed.
 */
let browserP: Promise<Browser> | null = null;

/**
 * One browser context per site and screen size, kept open between checks.
 *
 * A context is a profile: its own cookies, and its own HTTP CACHE. Building a new one for every page open - which
 * is what this did - means every check re-downloads the theme's CSS, its JavaScript, its fonts and every image,
 * on a site that has just served them. Measured on a real page: 2.0s every time with a new context, 0.65s once a
 * reused one has them cached, and `make_change` opens four or five pages per change.
 *
 * Pages are still created and closed per check; only the profile survives. A context whose browser has gone is
 * dropped and rebuilt, and closeBrowser() takes them all with it.
 */
const contexts = new Map<string, Promise<BrowserContext>>();

export class NoLocalBrowserError extends Error {
  constructor(detail: string) {
    super(
      // Steel set up but failing: that is the thing to fix, not installing a browser on the server
      detail.startsWith("Steel: ")
        ? `No browser available for page checks. ${detail.slice(7)}`
        : "No browser available for page checks. Install Microsoft Edge or Google Chrome, set LC_BROWSER_PATH, or connect your computer (Integrations -> Your computer). (" + detail + ")",
    );
    this.name = "NoLocalBrowserError";
  }
}

/** The shared Steel session that stands in for a local browser on a host without one (Hostinger). */
const STEEL_SHARED = "shared-browser";
/** The Steel the shared session was made on, so it is released there even after the settings changed. */
let steelFrom: ReturnType<typeof steelConfig> | null = null;
async function viaSteel(): Promise<Browser | null> {
  const cfg = steelConfig();
  if (!cfg.configured) return null;
  // Page checks connect independently of the MCP relay. A cached Steel URL can outlive
  // Chromium, so resolve the session again before retrying. Never replay a page action.
  for (const timeout of [8_000, 12_000]) {
    const st = await ensureSteelSession(STEEL_SHARED, { width: 1280, height: 800, timeoutMs: 6 * 60 * 60_000 });
    if (!st) return null;
    try {
      const browser = await chromium.connectOverCDP(st.wsUrl, { timeout });
      steelFrom = cfg;
      return browser;
    } catch (error) {
      if (getSteelSession(STEEL_SHARED) === st) await releaseSteelSession(STEEL_SHARED, cfg);
      if (/response: (401|403)/.test(String(error))) throw new Error("Steel refused the browser connection. Check the API key in Browser settings.");
    }
  }
  throw new Error("Steel could not connect to Chromium after two attempts. Check the Steel service and retry the page check.");
}

async function launch(): Promise<Browser> {
  if (process.env.LC_DISABLE_LOCAL_BROWSER === "1") {
    const b = await viaSteel().catch((e) => { throw new NoLocalBrowserError(`Steel: ${(e as Error).message.split("\n")[0]}`); });
    if (b) return b;
    throw new NoLocalBrowserError("disabled by LC_DISABLE_LOCAL_BROWSER");
  }
  // The server's own Chrome, shared with the agents in the website boxes (serverChrome.ts).
  if (serverChromeOn()) {
    try { return await chromium.connectOverCDP(await serverChromeEndpoint(), { timeout: 20_000 }); }
    catch (e) { stopServerChrome(); throw new NoLocalBrowserError(`the server's Chrome: ${(e as Error).message.split("\n")[0]}`); }
  }
  if (process.env.LC_BROWSER_WS_ENDPOINT) {
    return chromium.connectOverCDP(process.env.LC_BROWSER_WS_ENDPOINT);
  }
  const tries: Array<() => Promise<Browser>> = [];
  // Short timeouts: Playwright's default is 180s per launch, so a browser that hangs while starting would stall every
  // browser tool (and Stop) for minutes before failing over to the remote connector.
  const timeout = 20_000;
  if (process.env.LC_BROWSER_PATH) tries.push(() => chromium.launch({ executablePath: process.env.LC_BROWSER_PATH, headless: true, timeout }));
  tries.push(() => chromium.launch({ channel: "msedge", headless: true, timeout }), () => chromium.launch({ channel: "chrome", headless: true, timeout }), () => chromium.launch({ headless: true, timeout }));
  let last: unknown;
  for (const t of tries) { try { return await t(); } catch (e) { last = e; } }
  // No browser on this machine: a configured Steel Browser is the browser (one shared session, a context per chat).
  try { const b = await viaSteel(); if (b) return b; }
  catch (e) { throw new NoLocalBrowserError(`Steel: ${(e as Error).message.split("\n")[0]}`); }
  // Printed to stdout on purpose: on Hostinger the runtime log is the only place this is visible from outside.
  console.log(`[browser pid ${process.pid}] no local browser (${String((last as Error)?.message ?? last).split("\n")[0].slice(0, 160)}); connector connected=${connector.connected()} hasBrowser=${connector.hasBrowser()}`);
  throw new NoLocalBrowserError(String((last as Error)?.message ?? last).split("\n")[0]);
}

export async function getBrowser() {
  // The Steel settings changed (saved in this process or another one): leave the old Steel, start from the new.
  const cfg = steelConfig();
  if (steelFrom && (cfg.apiUrl !== steelFrom.apiUrl || cfg.apiKey !== steelFrom.apiKey)) await closeBrowser(true);
  if (!browserP) browserP = launch().catch((e) => { browserP = null; throw e; });
  const b = await browserP;
  if (!b.isConnected()) { browserP = null; await releaseSteelSession(STEEL_SHARED); return getBrowser(); }
  return b;
}

/**
 * The Steel settings changed: close the browser that came from the old Steel and release its session there (a cloud
 * session left open is billed until it times out). The next use starts one from the new settings.
 */
export async function switchSteel() {
  if (steelFrom) await closeBrowser(true);
}

/** force: also end the session on a self-hosted Steel, which other chats and the other server process share (settings change only). */
export async function closeBrowser(force = false) {
  contexts.clear(); // closing the browser closes its contexts; the map must not outlive it
  if (browserP) { const b = await browserP.catch(() => null); browserP = null; await b?.close().catch(() => {}); }
  // A Steel session is billed until it is released or times out: release it where it was made.
  if (steelFrom) { const from = steelFrom; steelFrom = null; await releaseSteelSession(STEEL_SHARED, from, force); }
}

export const DEVICES = { desktop: { width: 1366, height: 850 }, tablet: { width: 820, height: 1180 }, mobile: { width: 390, height: 844 } } as const;
export type Device = keyof typeof DEVICES;

function sameOrigin(siteUrl: string, url?: string, preview?: string) {
  const s = new URL(siteUrl + "/");
  const u = new URL(url || s.href, s.href);
  if (u.origin !== s.origin) throw new Error(`Only pages on ${s.origin} can be opened.`);
  u.searchParams.set("lcv", String(Date.now())); // never a cached copy
  if (preview) u.searchParams.set("lc_preview", preview); // the draft view (a short-lived, view-only token from the plugin)
  return u.href;
}

/** Page address without our own parameters (never show a preview token). */
export const cleanUrl = (u: string) => { try { const x = new URL(u); for (const k of ["lcv", "lc_preview", "lc_login"]) x.searchParams.delete(k); return x.href; } catch { return u; } };

/** How a page is looked at: preview = a preview token (draft view); none = as a visitor (live site). */
export interface View {
  preview?: string;
  /** An HTML website's drafts (webBridge.ts): the file to answer an address of the site with instead of the live one. */
  files?: DraftFiles;
}
export type DraftFiles = (address: string) => { body: Buffer; type: string } | null;

const draftPages = new WeakSet<Page>();
async function serveDrafts(page: Page, siteUrl: string, files?: DraftFiles) {
  if (draftPages.has(page)) { draftPages.delete(page); await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {}); }
  if (!files) return;
  draftPages.add(page);
  const origin = new URL(siteUrl + "/").origin;
  const mine = (u: URL) => u.origin === origin;
  await page.route(mine, async (route) => {
    const f = route.request().method() === "GET" ? files(route.request().url()) : null;
    await (f ? route.fulfill({ status: 200, contentType: f.type, body: f.body, headers: { "Cache-Control": "no-store" } }) : route.fallback()).catch(() => {});
  });
}

/** The context for this site and screen size, built once and then reused. */
async function contextFor(siteUrl: string, device: Device): Promise<BrowserContext> {
  const origin = new URL(siteUrl + "/").origin;
  const key = `${origin}|${device}`;
  const existing = contexts.get(key);
  if (existing) {
    const ctx = await existing.catch(() => null);
    if (ctx && ctx.browser()?.isConnected()) return ctx;
    contexts.delete(key); // its browser died (a crash, closeBrowser): build a fresh one below
  }
  const made = (async () => {
    const b = await getBrowser();
    const ctx = await b.newContext({
      viewport: DEVICES[device], deviceScaleFactor: 1, ignoreHTTPSErrors: true,
      // An allow-list header / user agent the site owner configured (LC_BROWSER_HEADERS / LC_BROWSER_USER_AGENT), only sent to the site's own origin.
      userAgent: config.browserUserAgent || undefined,
    });
    if (Object.keys(config.browserHeaders).length) {
      await ctx.route("**/*", (route) => {
        const req = route.request();
        if (new URL(req.url()).origin !== origin) return route.continue();
        return route.continue({ headers: { ...req.headers(), ...config.browserHeaders } });
      });
    }
    // The server runs through tsx/esbuild, which wraps named functions in __name(); code sent to the page needs it too.
    await ctx.addInitScript("window.__name = window.__name || ((f) => f);");
    return ctx;
  })();
  contexts.set(key, made);
  made.catch(() => contexts.delete(key));
  return made;
}

/**
 * `settle` says how long to wait before reading the page.
 *
 *   "load"   stylesheets and images are in - what every check here is written against. The default.
 *   "idle"   also waits for the network to go quiet, for when final geometry is the question (component checks).
 *
 * It used to always be "idle", which on a page with analytics or a chat widget never arrives: measured on a real
 * site it hit the 30-second timeout on every single open. "load" sees the same page - same text, same 41 of 48
 * images - without that risk. "domcontentloaded" would be faster still and is NOT used: it sees 12 of 48 images,
 * and a broken-image check that runs before the images load is not a check.
 */
const BOT_CHECK = "BOT_CHECK: the site's bot protection showed a 'checking your browser' page to the server's browser, so it cannot see the page. Fix for the site owner: in the host's security settings (WAF / bot protection) add a rule that allows requests carrying a secret header, then set LC_BROWSER_HEADERS={\"X-Livecrafts-Check\":\"<secret>\"} in the backend .env and restart it. Until then ask the person to open the Livecrafts widget on this page (then you look through their own browser). Nothing was checked: do not claim the page looks right.";
const CHALLENGE = /just a moment|checking (your|the) browser|verify(ing)? (that )?you are (a )?human|attention required|ddos protection|security check|enable javascript and cookies/i;
/**
 * Sites whose bot protection just stopped the server's browser, until when. One change is checked with several page
 * opens (before, after, desktop, mobile); each used to wait out the full page load before it noticed the challenge
 * page - measured on a Hostinger site: 17-49s per change spent learning, again and again, that nothing could be seen.
 */
const blockedUntil = new Map<string, number>();
const BLOCK_MEMORY_MS = 2 * 60_000;
const isChallenge = (page: Page) => page.evaluate(() => ({ title: document.title, text: (document.body?.innerText ?? "").slice(0, 600), size: document.body?.innerText.length ?? 0 }))
  .then((c) => CHALLENGE.test(c.title + " " + c.text) && c.size < 3000, () => false);

/**
 * How many check pages may be open at once. A self-hosted Steel runs ONE Chrome in a small container (1 GB on
 * Railway's trial): four routine sites each opening a heavy WordPress page at the same time filled it and the
 * container was killed (2026-12-16, 14:31 IST). Pages wait their turn instead; each is closed after use anyway.
 */
export const pageSlots = (): number => {
  const env = Number(process.env.LC_BROWSER_MAX_PAGES);
  if (env > 0) return env;
  // The server's own Chrome shares the server's memory: heavy pages need ~0.5-0.7 GB each.
  if (serverChromeOn()) return 2;
  const cfg = steelConfig();
  return cfg && isSingleSessionSteel(cfg.apiUrl) ? 2 : 4;
};
let pagesOpen = 0;
/**
 * Fair between workspaces: while more than one workspace wants pages, each may hold an equal share of the slots
 * (at least one); a workspace alone may use them all.
 */
const openBy = new Map<string, number>();
const pageWaiters: Array<{ ws: string; go: () => void }> = [];
const waitStats = { waits: 0, waitedMs: 0, since: Date.now() };
const shareOf = (ws: string) => {
  const active = new Set<string>([ws, ...pageWaiters.map((w) => w.ws)]);
  for (const [w, n] of openBy) if (n > 0) active.add(w);
  return active.size > 1 ? Math.max(1, Math.floor(pageSlots() / active.size)) : pageSlots();
};
const canTake = (ws: string) => pagesOpen < pageSlots() && (openBy.get(ws) ?? 0) < shareOf(ws);
/** For the owner's Resources page: slots, who holds them, who waits. */
export function browserStats() {
  const waiting: Record<string, number> = {};
  for (const w of pageWaiters) waiting[w.ws] = (waiting[w.ws] ?? 0) + 1;
  return { slots: pageSlots(), open: pagesOpen, openBy: Object.fromEntries([...openBy].filter(([, n]) => n > 0)), waiting, waits: waitStats.waits, avgWaitMs: waitStats.waits ? Math.round(waitStats.waitedMs / waitStats.waits) : 0, since: new Date(waitStats.since).toISOString() };
}
/** Wait for a free page slot; the returned function frees it (once). A slot is freed after 3 min at the latest. */
export async function takePageSlot(): Promise<() => void> {
  const ws = wsContext.current() ?? DEFAULT_WORKSPACE;
  const t0 = Date.now();
  let waited = false;
  while (!canTake(ws)) { waited = true; await new Promise<void>((r) => pageWaiters.push({ ws, go: r })); }
  if (waited) { waitStats.waits++; waitStats.waitedMs += Date.now() - t0; }
  pagesOpen++;
  openBy.set(ws, (openBy.get(ws) ?? 0) + 1);
  let freed = false;
  const free = () => {
    if (freed) return; freed = true; clearTimeout(cap); pagesOpen--; openBy.set(ws, Math.max(0, (openBy.get(ws) ?? 1) - 1));
    for (const w of pageWaiters.splice(0)) w.go(); // each looks again: the next allowed one takes the slot
  };
  const cap = setTimeout(free, 3 * 60_000);
  cap.unref?.();
  return free;
}

async function openPage(siteUrl: string, url: string | undefined, device: Device, view: View = {}, before?: (page: Page) => void, settle: "load" | "idle" | "shot" = "load") {
  const origin = new URL(siteUrl).origin;
  if ((blockedUntil.get(origin) ?? 0) > Date.now()) throw new Error(BOT_CHECK);
  const ctx = await contextFor(siteUrl, device);
  const free = await takePageSlot();
  const page = await ctx.newPage().catch((e) => { free(); throw e; });
  page.once("close", free); // every caller closes its page when done; that frees the slot for the next one
  before?.(page);
  if (view.files) await serveDrafts(page, siteUrl, view.files);
  const target = sameOrigin(siteUrl, url, view.preview);
  const response = await page.goto(target, { waitUntil: "domcontentloaded", timeout: settle === "shot" ? 15000 : 30_000 }).catch(() => null);
  // Hosting/CDN bot protection shows a "checking your browser" page to automated browsers - say so, never pretend.
  // Looked for as soon as the HTML is in, not after the full load; a challenge that passes itself gets a few seconds.
  if (await isChallenge(page)) {
    let cleared = false;
    for (const until = Date.now() + 6_000; Date.now() < until && !cleared;) {
      await page.waitForTimeout(500);
      cleared = !(await isChallenge(page));
    }
    if (!cleared) {
      blockedUntil.set(origin, Date.now() + BLOCK_MEMORY_MS);
      await page.close().catch(() => {});
      throw new Error(BOT_CHECK);
    }
  }
  blockedUntil.delete(origin);
  if (settle !== "shot") await page.waitForLoadState(settle === "idle" ? "networkidle" : "load", { timeout: settle === "idle" ? 10_000 : 15_000 }).catch(() => { /* a page that never settles is read as it stands */ });
  const status = response ? response.status() : null;
  if (await isChallenge(page)) { // a challenge that only appeared once the page's scripts ran
    blockedUntil.set(origin, Date.now() + BLOCK_MEMORY_MS);
    await page.close().catch(() => {});
    throw new Error(BOT_CHECK);
  }
  return { page, status };
}

const PROPS = ["color", "background-color", "background-image", "font-family", "font-size", "font-weight", "line-height", "letter-spacing", "text-transform", "text-align", "margin", "padding", "border-radius", "display"];

export async function inspectElement(siteUrl: string, a: { url?: string; text?: string; selector?: string; device?: Device }, view: View = {}) {
  if (!a.text && !a.selector) throw new Error("Give the visible text of the element (text) or a CSS selector.");
  const { page } = await openPage(siteUrl, a.url, a.device ?? "desktop", view);
  try {
    const found = await page.evaluate(({ text, selector, PROPS }) => {
      const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
      let els: Element[] = [];
      if (selector) { try { els = Array.from(document.querySelectorAll(selector)); } catch { return { error: "Invalid CSS selector." }; } }
      else if (text) {
        const t = norm(text);
        const all = Array.from(document.body.querySelectorAll("*")).filter((e) => !/^(SCRIPT|STYLE|NOSCRIPT)$/.test(e.tagName));
        els = all.filter((e) => Array.from(e.childNodes).some((n) => n.nodeType === 3 && norm(n.textContent || "").includes(t)));
      }
      const out = els.slice(0, 3).map((el) => {
        const cs = getComputedStyle(el);
        const computed: Record<string, string> = {};
        for (const p of PROPS) computed[p] = cs.getPropertyValue(p);
        const rules: any[] = [];
        const visit = (list: CSSRuleList, sheet: CSSStyleSheet, media?: string) => {
          for (const r of Array.from(list)) {
            if (r instanceof CSSMediaRule) { if (window.matchMedia(r.conditionText).matches) visit(r.cssRules, sheet, r.conditionText); continue; }
            if (!(r instanceof CSSStyleRule)) continue;
            let hit = false; try { hit = el.matches(r.selectorText); } catch { /* unsupported selector */ }
            if (!hit) continue;
            const decl: Record<string, string> = {};
            for (const p of PROPS) { const v = r.style.getPropertyValue(p); if (v) decl[p] = v + (r.style.getPropertyPriority(p) ? " !important" : ""); }
            if (Object.keys(decl).length) rules.push({ selector: r.selectorText, stylesheet: sheet.href || "inline <style> in the page", media: media || undefined, declarations: decl });
          }
        };
        for (const sheet of Array.from(document.styleSheets)) { try { visit(sheet.cssRules, sheet as CSSStyleSheet); } catch { rules.push({ stylesheet: (sheet as CSSStyleSheet).href, note: "cross-origin stylesheet: cannot read its rules" }); } }
        return {
          tag: el.tagName.toLowerCase(), id: el.id || undefined, classes: Array.from(el.classList).join(" ") || undefined,
          text: norm(el.textContent || "").slice(0, 120), inlineStyle: el.getAttribute("style") || undefined, computed, rules,
        };
      });
      return { count: els.length, elements: out };
    }, { text: a.text, selector: a.selector, PROPS });
    if ((found as any).error) return { ok: false, error: (found as any).error };
    // Turn stylesheet URLs into paths the file tools understand (relative to the WordPress folder).
    for (const el of (found as any).elements) for (const r of el.rules) {
      if (typeof r.stylesheet === "string" && r.stylesheet.startsWith(siteUrl + "/")) r.file = r.stylesheet.slice(siteUrl.length + 1).split("?")[0];
    }
    return { ok: true, url: cleanUrl(page.url()), ...found, howToRead: "computed = what the visitor sees. rules = every CSS rule that sets those properties, in cascade order (later ones win unless !important). Edit the rule in `file` that sets the property." };
  } finally { await page.close().catch(() => {}); }
}

/**
 * The site's design language, measured on the live page: fonts and sizes per heading level, the colour palette,
 * buttons, container width, spacing, CSS variables and the breakpoints the theme uses. New work should match these.
 */
export async function analyzeDesign(siteUrl: string, a: { url?: string; device?: Device }, view: View = {}) {
  const { page } = await openPage(siteUrl, a.url, a.device ?? "desktop", view);
  try {
    const data = await page.evaluate(() => {
      const cs = (el: Element) => getComputedStyle(el);
      const pick = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const s = cs(el);
        return { family: s.fontFamily.split(",")[0].replace(/["']/g, "").trim(), size: s.fontSize, weight: s.fontWeight, lineHeight: s.lineHeight, color: s.color, letterSpacing: s.letterSpacing, textTransform: s.textTransform };
      };
      const typography: Record<string, unknown> = {};
      for (const t of ["h1", "h2", "h3", "h4", "p", "a", "li", "button"]) typography[t] = pick(t);

      const count = (m: Map<string, number>, k: string) => { if (k && !/rgba\(0, 0, 0, 0\)|transparent/.test(k)) m.set(k, (m.get(k) ?? 0) + 1); };
      const text = new Map<string, number>(), bg = new Map<string, number>(), radius = new Map<string, number>(), gaps = new Map<string, number>();
      const all = Array.from(document.body.querySelectorAll("*")).filter((e) => !e.closest("[data-livecrafts]")).slice(0, 3000);
      for (const el of all) {
        const s = cs(el);
        if (el.childNodes.length && Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? "").trim())) count(text, s.color);
        count(bg, s.backgroundColor);
        if (s.borderRadius !== "0px") count(radius, s.borderRadius);
        for (const k of ["paddingTop", "paddingBottom"] as const) if (/^(section|header|footer)$/i.test(el.tagName) || /section|container|wrap/i.test(el.className?.toString?.() ?? "")) count(gaps, s[k]);
      }
      const top = (m: Map<string, number>, n: number) => [...m.entries()].sort((x, y) => y[1] - x[1]).slice(0, n).map(([v, c]) => ({ value: v, uses: c }));

      const btn = document.querySelector("a.btn, .btn, .button, .wp-block-button__link, .elementor-button, button:not([data-livecrafts] *)");
      const button = btn ? (() => { const s = cs(btn); return { selector: btn.className ? "." + String(btn.className).trim().split(/\s+/).join(".") : btn.tagName.toLowerCase(), background: s.backgroundColor, color: s.color, padding: s.padding, radius: s.borderRadius, font: `${s.fontWeight} ${s.fontSize} ${s.fontFamily.split(",")[0]}`, textTransform: s.textTransform }; })() : null;

      let container = 0;
      for (const el of all) { const s = cs(el); if (s.maxWidth !== "none" && /px$/.test(s.maxWidth)) { const v = parseFloat(s.maxWidth); if (v >= 900 && v <= 1600) { container = v; break; } } }

      const vars: Record<string, string> = {};
      const media = new Set<string>();
      for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList | null = null;
        try { rules = sheet.cssRules; } catch { continue; }
        for (const r of Array.from(rules)) {
          if (r instanceof CSSMediaRule) { const m = r.conditionText.match(/(max|min)-width:\s*([\d.]+)px/); if (m) media.add(`${m[1]}-width ${m[2]}px`); }
          if (r instanceof CSSStyleRule && /^(:root|html|body)$/.test(r.selectorText.trim())) {
            for (let i = 0; i < r.style.length; i++) { const p = r.style[i]; if (p.startsWith("--") && Object.keys(vars).length < 60) vars[p] = r.style.getPropertyValue(p).trim(); }
          }
        }
      }
      // The page's own rhythm: how wide the content of its sections is, how tall they are, how much padding they have.
      const vw = document.documentElement.clientWidth;
      const rawSections = Array.from(document.querySelectorAll("main section, body > section, .elementor-top-section, .e-con.e-parent, .wp-block-group.alignfull, .wp-block-cover.alignfull, [class*='section']"))
        .filter((e, i, a) => !e.closest("[data-livecrafts]") && !e.closest("header, footer, nav") && !a.some((o) => o !== e && o.contains(e) && o.getBoundingClientRect().width >= vw * 0.9 && o.getBoundingClientRect().height >= 120 && a.indexOf(o) < i && (o.matches("section, .elementor-top-section, .e-con.e-parent, .wp-block-group.alignfull"))));
      const sections: Array<{ tag: string; width: number; height: number; paddingTop: number; paddingBottom: number; contentWidth: number }> = [];
      for (const el of rawSections) {
        const r = el.getBoundingClientRect();
        if (r.width < vw * 0.85 || r.height < 120) continue;
        const s = cs(el);
        let contentWidth = 0;
        let probe: Element | null = el;
        for (let depth = 0; depth < 4 && probe; depth++) {
          const kid: Element | undefined = Array.from(probe.children).find((k) => { const w = k.getBoundingClientRect().width; return w >= 280 && w < r.width - 24; });
          if (kid) { contentWidth = Math.round(kid.getBoundingClientRect().width); break; }
          probe = probe.children.length === 1 ? probe.children[0] : null;
        }
        sections.push({ tag: el.tagName.toLowerCase(), width: Math.round(r.width), height: Math.round(r.height), paddingTop: parseFloat(s.paddingTop) || 0, paddingBottom: parseFloat(s.paddingBottom) || 0, contentWidth });
        if (sections.length >= 12) break;
      }
      const med = (n: number[]) => { const a = n.filter((x) => x > 0).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };
      const layout = {
        sections,
        typicalContentWidth: med(sections.map((x) => x.contentWidth)),
        typicalPaddingY: med(sections.map((x) => Math.max(x.paddingTop, x.paddingBottom))),
        typicalSectionHeight: med(sections.map((x) => x.height)),
        viewportWidth: vw,
      };
      const solid = (c: string) => (/rgba\(0, 0, 0, 0\)|transparent/.test(c) ? null : c);
      const pageBackground = solid(cs(document.body).backgroundColor) ?? solid(cs(document.documentElement).backgroundColor) ?? "rgb(255, 255, 255)";
      const pageColor = cs(document.body).color;

      const builder = document.querySelector("[data-elementor-id]") ? "elementor" : document.querySelector(".wp-block-group, .wp-site-blocks") ? "blocks" : "classic theme";
      return {
        builder, typography, textColors: top(text, 6), backgrounds: top(bg, 6), radii: top(radius, 4), sectionSpacing: top(gaps, 4),
        button, containerMaxWidth: container ? container + "px" : null, layout, pageBackground, pageColor, cssVariables: vars, breakpoints: [...media].slice(0, 12),
      };
    });
    return { ok: true, url: cleanUrl(page.url()), ...data, howToUse: "Reuse these fonts, sizes, colours (prefer the CSS variables), radii, spacing and breakpoints so new work looks native to this site." };
  } finally { await page.close().catch(() => {}); }
}

/** The visible content of a page: title, headings, text, images, links - what a visitor actually reads. */
export async function readPage(siteUrl: string, a: { url?: string; device?: Device }, view: View = {}) {
  const { page } = await openPage(siteUrl, a.url, a.device ?? "desktop", view);
  try {
    const data = await page.evaluate(() => {
      // Only what a visitor can see. A section hidden by CSS (an old theme hero replaced by a new one) is still in
      // the HTML: listing its heading as if it were on the page made an edit to the hidden copy look like it worked.
      const shown = (el: Element) => (el as any).checkVisibility ? (el as any).checkVisibility({ visibilityProperty: true }) : (el as HTMLElement).offsetParent !== null;
      const heading = (h: Element) => ({ tag: h.tagName.toLowerCase(), text: (h.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 160) });
      const all = Array.from(document.querySelectorAll("h1,h2,h3"));
      return {
        title: document.title,
        headings: all.filter(shown).slice(0, 40).map(heading),
        hiddenHeadings: all.filter((h) => !shown(h)).slice(0, 20).map(heading),
        text: (document.body?.innerText ?? "").replace(/\n{3,}/g, "\n\n").slice(0, 15000),
        images: Array.from(document.images).filter(shown).slice(0, 30).map((i) => ({ src: i.currentSrc || i.src, alt: i.alt, width: i.naturalWidth, height: i.naturalHeight })),
        links: Array.from(document.querySelectorAll("a[href]")).filter(shown).slice(0, 50).map((l) => ({ text: (l.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60), href: (l as HTMLAnchorElement).href })),
      };
    });
    const note = data.hiddenHeadings.length
      ? "hiddenHeadings are in the HTML but NOT shown to visitors (display:none, e.g. a section replaced by another). Editing them changes nothing anyone sees: edit the visible element instead."
      : undefined;
    return { ok: true, url: cleanUrl(page.url()), ...data, note };
  } finally { await page.close().catch(() => {}); }
}

export async function captureVisible(capture: () => Promise<Buffer>, file: string, page: Page, allowBlank = false) {
  const { default: sharp } = await import("sharp");
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await page.waitForTimeout(550);
    const png = await capture();
    const sample = await sharp(png).resize(256, 512, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
    const { channels } = await sharp(sample).stats();
    if (allowBlank || channels.slice(0, 3).some(c => c.max - c.min > 4)) {
      await fs.promises.writeFile(file, png);
      return;
    }
  }
  throw new Error("Screenshot was blank twice. Check the URL and page rendering before retrying.");
}

export async function screenshotPage(siteUrl: string, a: { url?: string; selector?: string; text?: string; device?: Device; fullPage?: boolean }, view: View = {}) {
  const device = a.device ?? "desktop";
  const { page, status } = await openPage(siteUrl, a.url, device, view, undefined, "shot");
  try {
    if (!status || status >= 400) throw new Error("Screenshot navigation failed: " + (status ?? "no response"));
    await page.waitForLoadState("load", { timeout: 1500 }).catch(() => {});
    const dir = path.join(config.dataDir, "screens");
    fs.mkdirSync(dir, { recursive: true });
    const id = newId("shot");
    const file = path.join(dir, id + ".png");
    let target = "page";
    let note = "The screenshot is shown to the person in the chat.";
    if (a.selector || a.text) {
      const loc = a.selector ? page.locator(a.selector).first() : page.getByText(a.text!, { exact: false }).first();
      if (await loc.count()) { await loc.scrollIntoViewIfNeeded({timeout: 2000}).catch(() => {}); await captureVisible(() => loc.screenshot({ animations: "disabled", timeout: 5000 }), file, page); target = a.selector ?? `text "${a.text}"`; }
      else await captureVisible(() => page.screenshot({ animations: "disabled", timeout: 5000 }), file, page);
    } else if (a.fullPage) {
      // A long page (a home page with ten sections, lazy images, animations) can take longer than Playwright's own
      // limit to paint in one piece. Rather than fail the step, fall back to what fits on the screen - a picture of
      // the top of the page is worth far more to the assistant than an error.
      try { await captureVisible(() => page.screenshot({ animations: "disabled", fullPage: true, timeout: 8000 }), file, page); }
      catch {
        await captureVisible(() => page.screenshot({ animations: "disabled", timeout: 5000 }), file, page);
        target = "page (top only)";
        note = "The whole page was too slow to capture in one piece, so this is what fits on the screen. Screenshot a single section (selector / text) to see further down.";
      }
    } else await captureVisible(() => page.screenshot({ animations: "disabled", timeout: 5000 }), file, page);
    return { ok: true, screenshotId: id, device, target, url: cleanUrl(page.url()), note };
  } finally { await page.close().catch(() => {}); }
}

/**
 * A small picture of a site's home page, as a visitor sees it, for the Websites dashboard. One per site, taken at most
 * once a day (or when asked to refresh) and kept in the data folder; a site the browser cannot see is not retried for
 * ten minutes. Returns the file, or null when there is no picture and none could be taken.
 */
const THUMB_TTL = 24 * 3600_000;
const thumbFails = new Map<string, number>();
const thumbRuns = new Map<string, Promise<string | null>>();
export async function siteThumbnail(siteId: string, siteUrl: string, fresh = false): Promise<string | null> {
  if (!/^[\w-]+$/.test(siteId)) return null;
  const dir = path.join(config.dataDir, "thumbs");
  const file = path.join(dir, siteId + ".jpg");
  const age = fs.existsSync(file) ? Date.now() - fs.statSync(file).mtimeMs : Infinity;
  if (age < THUMB_TTL && !fresh) return file;
  if ((thumbFails.get(siteId) ?? 0) > Date.now()) return age < Infinity ? file : null;
  const running = thumbRuns.get(siteId);
  if (running) return running;
  const run = (async () => {
    let page: Page | undefined;
    let timer: NodeJS.Timeout | undefined;
    let gaveUp = false;
    try {
      // a site that never finishes loading must not keep the dashboard waiting: give up after 40 s
      const giveUp = new Promise<never>((_, rej) => { timer = setTimeout(() => { gaveUp = true; rej(new Error("timed out after 40 s")); }, 40_000); });
      fs.mkdirSync(dir, { recursive: true });
      let status: number | null;
      const opened = openPage(siteUrl, undefined, "desktop");
      opened.then((o) => { if (gaveUp) void o.page.close().catch(() => {}); }, () => {}); // opened after we gave up: close it
      ({ page, status } = await Promise.race([opened, giveUp]));
      // no answer (the browser's own error page) or an error status: that is not a picture of the site
      if (status === null || status >= 400) throw new Error(`home page answered ${status ?? "nothing"}`);
      await page.waitForTimeout(600); // let entrance animations settle
      const tmp = file + ".tmp";
      await Promise.race([page.screenshot({ path: tmp, type: "jpeg", quality: 62, timeout: 20_000 }), giveUp]);
      fs.renameSync(tmp, file);
      thumbFails.delete(siteId);
      return file;
    } catch (e) {
      // the one place that says why a site has no picture (the dashboard then shows its initial)
      console.warn(`[thumbnail] ${siteId} ${siteUrl}: ${String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200)}`);
      thumbFails.set(siteId, Date.now() + 10 * 60_000);
      return age < Infinity ? file : null; // an older picture beats none
    } finally {
      clearTimeout(timer);
      await page?.close().catch(() => {});
      thumbRuns.delete(siteId);
    }
  })();
  thumbRuns.set(siteId, run);
  return run;
}

export function screenshotPath(id: string) {
  if (!/^shot_[a-f0-9]+$/.test(id)) return null;
  const f = path.join(config.dataDir, "screens", id + ".png");
  return fs.existsSync(f) ? f : null;
}

/* ------------------------------------------------------------------ page audits (the automatic checks after a change) */

export interface StyleCheck { prop: string; expected: string; actual: string; ok: boolean | null; note?: string }
export interface PageAudit {
  url: string; device: Device; status: number | null;
  /** A PHP / WordPress fatal error printed on the page. */
  fatal: string | null;
  /** How many pixels the page is wider than the screen (0 = no sideways scrolling). */
  overflowX: number;
  /** Visible elements that stick out past the screen edge and are not clipped by a scroller (a slider, a table wrapper). */
  offscreen: string[];
  brokenImages: string[];
  consoleErrors: string[];
  /** Visible text, one line per block of text. */
  lines: string[];
  element?: { selector: string; found: boolean; visible?: boolean; text?: string; styles?: StyleCheck[] };
  /** Layout checks of a library component on this page (see library/check.ts). */
  component?: ComponentReport;
  shot?: Buffer;
}

/**
 * Open a page like a visitor (or with a preview token: like an editor) and measure what matters after a change:
 * does it load, any PHP error, sideways scrolling, broken images, script errors, its text - and optionally one
 * element: does it exist, is it visible, do its computed styles equal the intended values.
 */
export async function auditPage(siteUrl: string, a: { url?: string; device?: Device; selector?: string; declarations?: Record<string, string>; shot?: boolean; component?: string }, view: View = {}): Promise<PageAudit> {
  const device = a.device ?? "desktop";
  const consoleErrors: string[] = [];
  const { page, status } = await openPage(siteUrl, a.url, device, view, (p) => {
    p.on("console", (m) => { if (m.type() === "error" && consoleErrors.length < 10) consoleErrors.push(m.text().slice(0, 200)); });
    p.on("pageerror", (e) => { if (consoleErrors.length < 10) consoleErrors.push(String(e.message).slice(0, 200)); });
    // Measuring a placed component means measuring final geometry, so that one waits for the network to go quiet.
  }, a.component ? "idle" : "load");
  try {
    const data = await page.evaluate(({ selector, declarations }) => {
      const body = document.body;
      const text = body ? body.innerText : "";
      const fatal = /(Fatal error|Parse error|There has been a critical error on this website)/i.exec(document.documentElement.innerHTML.slice(0, 400000));
      const broken = Array.from(document.images).filter((i) => i.complete && i.naturalWidth === 0 && i.src && !i.closest("[data-livecrafts]")).map((i) => i.currentSrc || i.src).slice(0, 10);
      const overflowX = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
      const vw = document.documentElement.clientWidth;
      const offscreen: string[] = [];
      const clipped = (el: Element) => { for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o !== "visible") return true; } return false; };
      for (const el of Array.from(body?.querySelectorAll("*") ?? [])) {
        if (offscreen.length >= 5) break;
        if (/^(SCRIPT|STYLE|NOSCRIPT|BR|HEAD|META|LINK|PATH|SVG|DEFS)$/i.test(el.tagName) || el.closest("[aria-hidden=true], svg")) continue;
        const s = getComputedStyle(el);
        if (s.display === "none" || s.visibility === "hidden" || s.position === "fixed") continue;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || (r.right <= vw + 1 && r.left >= -1)) continue;
        if (r.left > vw || r.right < 0) continue; // parked off-canvas (menus, sliders), not a layout bug
        if (clipped(el)) continue;
        const cls = typeof (el as HTMLElement).className === "string" ? (el as HTMLElement).className.trim().split(/\s+/)[0] : "";
        offscreen.push(`${el.tagName.toLowerCase()}${cls ? "." + cls : ""} ${Math.round(r.left)}..${Math.round(r.right)}px of ${vw}px`);
      }
      let element: any;
      if (selector) {
        let el: Element | null = null;
        try { el = document.querySelector(selector); } catch { el = null; }
        if (!el) element = { selector, found: false };
        else {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          const styles: any[] = [];
          if (declarations) {
            // What the intended value computes to, measured on a hidden twin of the element (so "#0b3d91" and
            // "rgb(11, 61, 145)" compare equal). Relative units depend on the element's place: reported, not judged.
            const probe = document.createElement(el.tagName);
            probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;left:-9999px;top:0";
            (el.parentElement ?? body).appendChild(probe);
            for (const [prop, value] of Object.entries(declarations)) {
              if (/^(animation|transition)/.test(prop)) continue;
              probe.style.setProperty(prop, value);
              const expected = getComputedStyle(probe).getPropertyValue(prop);
              const actual = cs.getPropertyValue(prop);
              const relative = /(%|em|vw|vh)\b/.test(value) && !/rem\b/.test(value);
              styles.push({ prop, expected, actual, ok: relative ? null : expected === actual, note: relative ? "relative unit: compare by eye" : undefined });
            }
            probe.remove();
          }
          element = { selector, found: true, visible: r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden", text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200), styles };
        }
      }
      return { text, fatal: fatal ? fatal[1] : null, broken, overflowX, offscreen, element };
    }, { selector: a.selector, declarations: a.declarations });
    const component = a.component ? await page.evaluate(measureComponent, a.component).catch(() => undefined) : undefined;
    const shot = a.shot ? await page.screenshot({ fullPage: true, type: "jpeg", quality: 50, timeout: 20_000 }).catch(() => undefined) : undefined;
    return {
      url: cleanUrl(page.url()), device, status, fatal: data.fatal, overflowX: data.overflowX, offscreen: data.offscreen, brokenImages: data.broken, consoleErrors,
      lines: data.text.split(/\n+/).map((l: string) => l.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 2000),
      element: data.element, component, shot,
    };
  } finally { await page.close().catch(() => {}); }
}

/**
 * Where two screenshots of the same page differ, as bands of the page height (percent from the top). Pages of
 * different heights are compared on their common width; extra height counts as changed.
 */
export async function compareShots(a: Buffer, b: Buffer): Promise<{ changed: number; bands: Array<{ from: number; to: number }> }> {
  const br = await getBrowser();
  const ctx = await br.newContext();
  await ctx.addInitScript("window.__name = window.__name || ((f) => f);"); // see openPage
  try {
    const page = await ctx.newPage();
    return await page.evaluate(async ({ a, b }) => {
      const load = (src: string) => new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("bad image")); i.src = src; });
      const [x, y] = await Promise.all([load(a), load(b)]);
      const W = 160, ROWS = 50;
      const hx = Math.round(x.height * W / x.width), hy = Math.round(y.height * W / y.width), h = Math.max(hx, hy, 1);
      const draw = (img: HTMLImageElement, ih: number) => { const c = document.createElement("canvas"); c.width = W; c.height = h; const g = c.getContext("2d")!; g.fillStyle = "#fff"; g.fillRect(0, 0, W, h); g.drawImage(img, 0, 0, W, ih); return g.getImageData(0, 0, W, h).data; };
      const dx = draw(x, hx), dy = draw(y, hy);
      const bandH = Math.max(1, Math.ceil(h / ROWS));
      const bands: Array<{ from: number; to: number }> = [];
      let changedPx = 0;
      for (let r = 0; r < ROWS; r++) {
        let diff = 0, n = 0;
        for (let yy = r * bandH; yy < Math.min(h, (r + 1) * bandH); yy++) for (let xx = 0; xx < W; xx++) {
          const k = (yy * W + xx) * 4; n++;
          if (Math.abs(dx[k] - dy[k]) + Math.abs(dx[k + 1] - dy[k + 1]) + Math.abs(dx[k + 2] - dy[k + 2]) > 60) diff++;
        }
        changedPx += diff;
        if (n && diff / n > 0.01) {
          const from = Math.round((r * bandH) / h * 100), to = Math.round(Math.min(h, (r + 1) * bandH) / h * 100);
          const last = bands[bands.length - 1];
          if (last && last.to >= from) last.to = to; else bands.push({ from, to });
        }
      }
      return { changed: Math.round(changedPx / (W * h) * 1000) / 10, bands };
    }, { a: "data:image/jpeg;base64," + a.toString("base64"), b: "data:image/jpeg;base64," + b.toString("base64") });
  } finally { await ctx.close().catch(() => {}); } // this one builds its own throwaway context: no site, no cache to keep
}

/**
 * PNG / JPEG -> WebP (quality 0.85, longest side at most 2400px) with the browser's own encoder: no extra dependency,
 * a few hundred milliseconds. Returns null when it cannot (callers then upload the original).
 */
export async function toWebp(buf: Buffer, mime: string): Promise<Buffer | null> {
  if (!/^image\/(png|jpe?g|bmp)$/.test(mime)) return null;
  let ctx;
  try {
    const b = await getBrowser();
    ctx = await b.newContext();
    await ctx.addInitScript("window.__name = window.__name || ((f) => f);");
    const page = await ctx.newPage();
    const dataUrl = await Promise.race([
      page.evaluate(async (src: string) => {
        const img = new Image();
        await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error("decode")); img.src = src; });
        const scale = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.naturalWidth * scale)); c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
        return c.toDataURL("image/webp", 0.85);
      }, `data:${mime};base64,${buf.toString("base64")}`),
      new Promise<null>((r) => setTimeout(() => r(null), 15_000)),
    ]);
    if (!dataUrl || !dataUrl.startsWith("data:image/webp")) return null;
    const out = Buffer.from(dataUrl.split(",")[1], "base64");
    return out.length && out.length < buf.length * 1.2 ? out : null; // keep the original if WebP is not smaller
  } catch { return null; }
  finally { await ctx?.close().catch(() => {}); }
}

/**
 * Scrape an external public reference URL using Playwright (rendered DOM, sections, palette, typography, text).
 * Includes stealth browser args and an HTTP / Markdown reader fallback when a site shows a bot challenge.
 * Protected against SSRF via assertPublic().
 */
const STEALTH_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

async function scrapeFallback(u: URL): Promise<any> {
  // First try direct HTML fetch (many WAFs allow standard fetch even when headless Chromium is flagged).
  const res = await fetch(u.href, {
    headers: { "User-Agent": STEALTH_UA, Accept: "text/html,application/xhtml+xml,*/*;q=0.8", "Accept-Language": "en-US,en;q=0.9" },
    redirect: "follow",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  const html = res?.ok ? await res.text().catch(() => "") : "";
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = (titleMatch?.[1] ?? "").replace(/\s+/g, " ").trim();
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (stripped.length > 200 && !CHALLENGE.test(title + " " + stripped.slice(0, 600))) {
    const headings = [...html.matchAll(/<(h[1-3])[^>]*>([\s\S]*?)<\/\1>/gi)].slice(0, 25).map((m) => ({
      tag: m[1].toLowerCase(),
      text: m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200),
    })).filter((h) => h.text);
    return {
      ok: true,
      via: "http-fallback",
      url: res?.url || u.href,
      title,
      description: html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)?.[1] ?? "",
      fonts: [],
      colors: [],
      headings,
      sections: [],
      links: [],
      bodyText: stripped.slice(0, 12_000),
    };
  }

  // Reader fallback (r.jina.ai) when the origin blocks direct requests with a JS/WAF challenge.
  const reader = await fetch(`https://r.jina.ai/${u.href}`, {
    headers: { Accept: "text/plain", "User-Agent": STEALTH_UA },
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (reader?.ok) {
    const text = (await reader.text().catch(() => "")).trim();
    if (text.length > 100) {
      const rTitle = text.match(/^Title:\s*(.+)$/m)?.[1]?.trim() ?? title;
      const headings = [...text.matchAll(/^(#{1,3})\s+(.+)$/gm)].slice(0, 25).map((m) => ({
        tag: `h${m[1].length}`,
        text: m[2].trim().slice(0, 200),
      }));
      return {
        ok: true,
        via: "reader-fallback",
        url: u.href,
        title: rTitle,
        description: "",
        fonts: [],
        colors: [],
        headings,
        sections: [],
        links: [],
        bodyText: text.slice(0, 12_000),
      };
    }
  }
  throw new Error(`Could not bypass bot protection on ${u.origin}. Try configuring Steel Browser (with proxy/captcha) or Firecrawl MCP in Settings.`);
}

export async function scrapeExternalUrl(url: string) {
  let u: URL;
  try { u = new URL(url.trim()); } catch { throw new Error("Provide a valid http(s) URL."); }
  await assertPublic(u);
  let b: Browser;
  try {
    b = await getBrowser();
  } catch (e) {
    if (e instanceof NoLocalBrowserError && connector.hasBrowser()) {
      return await connector.browserCmd("scrapeUrl", { url: u.href });
    }
    return await scrapeFallback(u);
  }
  const ctx = await b.newContext({
    viewport: DEVICES.desktop,
    userAgent: STEALTH_UA,
    locale: "en-US",
    extraHTTPHeaders: { "Accept-Language": "en-US,en;q=0.9" },
  });
  await ctx.addInitScript("window.__name = window.__name || ((f) => f); Object.defineProperty(navigator, 'webdriver', { get: () => undefined });");
  try {
    const page = await ctx.newPage();
    await page.goto(u.href, { waitUntil: "domcontentloaded", timeout: 25_000 });
    await page.waitForTimeout(1200);
    if (await isChallenge(page)) {
      return await scrapeFallback(u);
    }
    return await page.evaluate(() => {
      const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
      const headings = [...document.querySelectorAll("h1,h2,h3")].slice(0, 30).map((h) => ({ tag: h.tagName.toLowerCase(), text: text(h).slice(0, 200) })).filter((h) => h.text);
      const colors = new Set<string>(), fonts = new Set<string>();
      for (const el of [document.body, ...[...document.querySelectorAll("h1,h2,p,a,button,header,section")].slice(0, 40)]) {
        if (!el) continue;
        const s = getComputedStyle(el);
        if (s.color) colors.add(s.color);
        if (s.backgroundColor && s.backgroundColor !== "rgba(0, 0, 0, 0)") colors.add(s.backgroundColor);
        if (s.fontFamily) fonts.add(s.fontFamily.split(",")[0].replace(/["']/g, "").trim());
      }
      const sections = [...document.querySelectorAll("header,main > section,main > div > section,section,footer")].slice(0, 20).map((s, i) => ({
        index: i,
        tag: s.tagName.toLowerCase(),
        heading: text(s.querySelector("h1,h2,h3")).slice(0, 120),
        textPreview: text(s).slice(0, 300),
      }));
      const links = [...document.querySelectorAll("a[href]")].slice(0, 40).map((a) => ({ text: text(a).slice(0, 80), href: (a as HTMLAnchorElement).href })).filter((l) => l.text);
      return {
        ok: true,
        url: location.href,
        title: document.title,
        description: document.querySelector('meta[name="description"]')?.getAttribute("content") ?? "",
        fonts: [...fonts].slice(0, 12),
        colors: [...colors].slice(0, 16),
        headings,
        sections,
        links: links.slice(0, 25),
        bodyText: (document.body?.innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 12_000),
      };
    });
  } catch {
    return await scrapeFallback(u);
  } finally { await ctx.close().catch(() => {}); }
}

/**
 * Capture a screenshot of an external public reference URL (desktop or mobile) so the model can see its layout.
 */
export async function screenshotExternalUrl(url: string, device: Device = "desktop") {
  let u: URL;
  try { u = new URL(url.trim()); } catch { throw new Error("Provide a valid http(s) URL."); }
  await assertPublic(u);
  let b: Browser;
  try {
    b = await getBrowser();
  } catch (e) {
    if (e instanceof NoLocalBrowserError && connector.hasBrowser()) {
      const res = await connector.browserCmd("screenshotUrl", { url: u.href, device, ...(DEVICES[device] ?? DEVICES.desktop) });
      return normalizeRemoteSnap(res);
    }
    throw e;
  }
  const ctx = await b.newContext({ viewport: DEVICES[device] });
  await ctx.addInitScript("window.__name = window.__name || ((f) => f);");
  try {
    const page = await ctx.newPage();
    await page.goto(u.href, { waitUntil: "domcontentloaded", timeout: 25_000 });
    await page.waitForTimeout(1200);
    const dir = path.join(config.dataDir, "screens");
    fs.mkdirSync(dir, { recursive: true });
    const id = newId("shot");
    await captureVisible(() => page.screenshot({ animations: "disabled", timeout: 5000 }), path.join(dir, id + ".png"), page, page.url() === "about:blank");
    return { ok: true, screenshotId: id, device, url: page.url(), title: await page.title().catch(() => "") };
  } finally { await ctx.close().catch(() => {}); }
}

/**
 * Stateful interactive Playwright session for navigating, clicking, filling forms, and inspecting live DOM
 * (e.g. wp-admin pages or web apps that have no REST/CLI equivalent). External hosts are SSRF-checked via
 * assertPublic(); the connected WordPress site's own origin is always permitted.
 */
interface InteractiveSession {
  ctx: BrowserContext;
  page: Page;
  authFile?: string;
  steelDebugUrl?: string;
  ownsBrowser?: Browser;
  screencastDisp?: { dispose?: () => Promise<void> } | null;
  actionsDisp?: { dispose?: () => Promise<void> } | null;
}

const interactiveSessions = new Map<string, InteractiveSession>();
const remoteSessions = new Set<string>();
/** A remote session's auth file: the browser is on the person's computer, so the login is kept here. */
const remoteAuthFiles = new Map<string, string>();
type StreamListener = (frame: { dataBase64: string; width: number; height: number; url: string; ts: number }) => void;
const streamListeners = new Map<string, Set<StreamListener>>();

const CURSOR_OVERLAY_SCRIPT = `(() => {
  if (window.__lcOverlayReady) return;
  window.__lcOverlayReady = true;
  const ensure = () => {
    if (!document.body || document.getElementById("__lc_cursor_root")) return;
    const style = document.createElement("style");
    style.id = "__lc_cursor_style";
    style.textContent = \`
      #__lc_cursor_root { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; }
      #__lc_hover_box { position: fixed; border: 2px solid #7c86ff; background: rgba(124,134,255,0.12); border-radius: 6px; transition: all 140ms cubic-bezier(.2,.8,.2,1); opacity: 0; box-shadow: 0 0 0 3px rgba(124,134,255,0.18); }
      #__lc_cursor_dot { position: fixed; width: 20px; height: 20px; margin: -2px 0 0 -2px; transition: left 120ms ease-out, top 120ms ease-out; filter: drop-shadow(0 2px 6px rgba(0,0,0,0.55)); opacity: 0; }
      #__lc_cursor_label { position: fixed; background: rgba(14,18,26,0.92); color: #eef1f8; border: 1px solid rgba(124,134,255,0.65); padding: 2px 8px; border-radius: 999px; font: 600 11px/1.4 system-ui, sans-serif; white-space: nowrap; transition: left 120ms ease-out, top 120ms ease-out; opacity: 0; box-shadow: 0 4px 12px rgba(0,0,0,0.4); }
      @keyframes __lc_ripple_anim { 0% { transform: translate(-50%,-50%) scale(0.35); opacity: 0.95; } 100% { transform: translate(-50%,-50%) scale(2.1); opacity: 0; } }
      .__lc_ripple { position: fixed; width: 32px; height: 32px; border-radius: 50%; border: 2.5px solid #7c86ff; background: rgba(124,134,255,0.28); animation: __lc_ripple_anim 550ms ease-out forwards; }
    \`;
    (document.head || document.documentElement).appendChild(style);
    const root = document.createElement("div");
    root.id = "__lc_cursor_root";
    // Only the target highlight and the click ripple live in the page. The cursor itself (arrow + label) is drawn
    // once, by the app over the live picture; an in-page arrow too made two cursors.
    root.innerHTML = '<div id="__lc_hover_box"></div>';
    document.body.appendChild(root);
  };
  document.addEventListener("DOMContentLoaded", ensure);
  window.__lcMoveCursor = (x, y, box, label) => {
    ensure();
    const dot = document.getElementById("__lc_cursor_dot");
    const hb = document.getElementById("__lc_hover_box");
    const lbl = document.getElementById("__lc_cursor_label");
    if (dot) { dot.style.opacity = "1"; dot.style.left = x + "px"; dot.style.top = y + "px"; }
    if (hb) {
      if (box && box.w > 0 && box.h > 0) {
        hb.style.opacity = "1"; hb.style.left = box.x + "px"; hb.style.top = box.y + "px"; hb.style.width = box.w + "px"; hb.style.height = box.h + "px";
      } else { hb.style.opacity = "0"; }
    }
    if (lbl) {
      if (label) { lbl.textContent = label; lbl.style.opacity = "1"; lbl.style.left = Math.min(window.innerWidth - 180, x + 16) + "px"; lbl.style.top = (y + 18) + "px"; }
      else { lbl.style.opacity = "0"; }
    }
  };
  window.__lcClickRipple = (x, y) => {
    ensure();
    const root = document.getElementById("__lc_cursor_root");
    if (!root) return;
    const r = document.createElement("div");
    r.className = "__lc_ripple";
    r.style.left = x + "px";
    r.style.top = y + "px";
    root.appendChild(r);
    setTimeout(() => r.remove(), 600);
  };
})();`;

async function moveCursorVisually(page: Page, x: number, y: number, box?: { x: number; y: number; width: number; height: number } | null, label?: string) {
  await page.evaluate(
    ({ cx, cy, b, lbl }) => { (window as any).__lcMoveCursor?.(cx, cy, b, lbl); },
    { cx: x, cy: y, b: box ? { x: box.x, y: box.y, w: box.width, h: box.height } : null, lbl: label ?? "" },
  ).catch(() => {});
  await page.mouse.move(x, y, { steps: 10 }).catch(() => {});
}

async function pulseClickVisually(page: Page, x: number, y: number) {
  await page.evaluate(({ cx, cy }) => { (window as any).__lcClickRipple?.(cx, cy); }, { cx: x, cy: y }).catch(() => {});
}

async function ensureScreencast(sessionKey: string) {
  const sess = interactiveSessions.get(sessionKey);
  if (!sess || sess.page.isClosed() || sess.screencastDisp) return;
  const listeners = streamListeners.get(sessionKey);
  if (!listeners?.size) return;
  const sc = (sess.page as any).screencast;
  if (!sc?.start) return;
  let lastEmit = 0;
  try {
    // No Playwright showActions here: it paints its own pointer into the frames, and the app already draws the one
    // cursor the person sees (BrowserPane / LiveBrowserPane). Two cursors on one picture looked broken.
    sess.screencastDisp = await sc.start({
      size: { width: 1280, height: 800 },
      quality: 68,
      onFrame: ({ data, viewportWidth, viewportHeight }: { data: Buffer; viewportWidth: number; viewportHeight: number }) => {
        const now = Date.now();
        if (now - lastEmit < 65) return; // cap ~15 fps per viewer
        lastEmit = now;
        const set = streamListeners.get(sessionKey);
        if (!set?.size) return;
        const msg = { dataBase64: data.toString("base64"), width: viewportWidth, height: viewportHeight, url: sess.page.url(), ts: now };
        for (const fn of set) { try { fn(msg); } catch { /* ignore */ } }
      },
    });
  } catch { /* screencast optional */ }
}

export function subscribeBrowserStream(sessionKey: string, listener: StreamListener): () => void {
  let set = streamListeners.get(sessionKey);
  if (!set) streamListeners.set(sessionKey, (set = new Set()));
  set.add(listener);
  void ensureScreencast(sessionKey);
  return () => {
    set!.delete(listener);
    if (!set!.size) {
      streamListeners.delete(sessionKey);
      const sess = interactiveSessions.get(sessionKey);
      if (sess?.screencastDisp) {
        void sess.screencastDisp.dispose?.().catch(() => {});
        sess.screencastDisp = null;
      }
      if (sess?.actionsDisp) {
        void sess.actionsDisp.dispose?.().catch(() => {});
        sess.actionsDisp = null;
      }
    }
  };
}

export function getInteractiveSessionInfo(sessionKey: string) {
  const sess = interactiveSessions.get(sessionKey);
  const steel = getSteelSession(sessionKey);
  if (!sess || sess.page.isClosed()) {
    return { active: false, liveViewUrl: steel?.debugUrl };
  }
  return {
    active: true,
    url: sess.page.url(),
    liveViewUrl: sess.steelDebugUrl ?? steel?.debugUrl,
  };
}

function saveConnectorShot(pngBase64?: string): string {
  const dir = path.join(config.dataDir, "screens");
  fs.mkdirSync(dir, { recursive: true });
  const id = newId("shot");
  if (pngBase64) {
    fs.writeFileSync(path.join(dir, id + ".png"), Buffer.from(pngBase64, "base64"));
  }
  return id;
}

function normalizeRemoteSnap<T extends { pngBase64?: string }>(res: T): Omit<T, "pngBase64"> & { screenshotId: string } {
  const { pngBase64, ...rest } = res;
  const screenshotId = saveConnectorShot(pngBase64);
  return { ...rest, screenshotId };
}

function useRemoteSession(sessionKey: string): boolean {
  if (!remoteSessions.has(sessionKey)) return false;
  if (!connector.hasBrowser()) {
    remoteSessions.delete(sessionKey);
    throw new Error("Your computer's browser disconnected. Keep `node livecrafts-connector.mjs` running and call browser_open again.");
  }
  return true;
}

async function assertUrlAllowed(raw: string, siteUrl?: string): Promise<URL> {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new Error("Provide a valid http(s) URL."); }
  const siteOrigin = siteUrl ? new URL(siteUrl + "/").origin : null;
  if (!siteOrigin || u.origin !== siteOrigin) await assertPublic(u);
  return u;
}

async function interactiveSnap(page: Page) {
  const dir = path.join(config.dataDir, "screens");
  fs.mkdirSync(dir, { recursive: true });
  const id = newId("shot");
  await page.evaluate(() => {
    if (!document.getElementById("__lc_no_sb")) {
      const s = document.createElement("style");
      s.id = "__lc_no_sb";
      s.textContent = "*{scrollbar-width:none!important}::-webkit-scrollbar{display:none!important}";
      (document.head || document.documentElement).appendChild(s);
    }
  }).catch(() => {});
  await captureVisible(() => page.screenshot({ animations: "disabled", timeout: 5000 }), path.join(dir, id + ".png"), page, page.url() === "about:blank");
  const info = await page.evaluate(() => {
    const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
    const interactive = [...document.querySelectorAll("a[href],button,input,select,textarea")].slice(0, 60).map((el, idx) => {
      const h = el as HTMLInputElement;
      return {
        i: idx,
        tag: el.tagName.toLowerCase(),
        id: el.id || undefined,
        name: h.name || undefined,
        type: h.type || undefined,
        text: (text(el) || h.placeholder || h.value || el.getAttribute("aria-label") || "").slice(0, 80),
      };
    });
    return {
      title: document.title,
      url: location.href,
      viewport: { w: window.innerWidth, h: window.innerHeight },
      scrollY: Math.round(window.scrollY),
      scrollHeight: Math.round(document.documentElement?.scrollHeight ?? 0),
      interactive,
      textPreview: (document.body?.innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 3000),
    };
  });
  return { ok: true, screenshotId: id, ...info };
}

/** Cookies saved earlier for this site, in the shape the connector sets through CDP. */
function savedCookies(authFile?: string): any[] {
  if (!authFile || !fs.existsSync(authFile)) return [];
  try {
    const st = JSON.parse(fs.readFileSync(authFile, "utf8"));
    return Array.isArray(st.cookies) ? st.cookies : [];
  } catch { return []; }
}

/**
 * Ask the remote browser for its cookies and write them where a local session would.
 *
 * WHY: a remote session returned before authStatePath() was ever read or written, so logging in to wp-admin on the
 * person's own browser was forgotten the moment the session closed - they had to type it again every time. The file
 * is the same one the local and Steel paths use, so a login made on either is reused by the other.
 */
async function saveRemoteAuth(sessionKey: string): Promise<void> {
  const authFile = remoteAuthFiles.get(sessionKey);
  if (!authFile) return;
  try {
    const res: any = await connector.browserCmd("cookies", { sessionKey });
    const cookies = Array.isArray(res?.cookies) ? res.cookies : [];
    if (!cookies.length) return;
    fs.mkdirSync(path.dirname(authFile), { recursive: true });
    fs.writeFileSync(authFile, JSON.stringify({ cookies, origins: [] }, null, 2), { mode: 0o600 });
  } catch { /* best effort: never fail a browser action because the login could not be saved */ }
}

function authStatePath(siteUrl?: string): string | undefined {
  if (!siteUrl) return undefined;
  try {
    const host = new URL(siteUrl + "/").hostname.replace(/[^a-zA-Z0-9._-]/g, "_");
    const dir = path.join(config.dataDir, "browser-auth");
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, `${host}.json`);
  } catch {
    return undefined;
  }
}

async function saveSessionAuth(sess: { ctx: BrowserContext; authFile?: string }) {
  if (!sess.authFile) return;
  await sess.ctx.storageState({ path: sess.authFile }).catch(() => {});
}

export async function interactiveOpen(sessionKey: string, url: string, siteUrl?: string, device: Device = "desktop", view: View = {}) {
  const u = await assertUrlAllowed(url, siteUrl);
  // The draft view, the same way every check tool does it: a short-lived, view-only token from the plugin shows the
  // unpublished changes WITHOUT anyone signing in. Without this the only way to see a draft in this browser was
  // wp-admin, which needs a login the agent must not type.
  if (view.preview && siteUrl) {
    try {
      if (new URL(u.href).origin === new URL(siteUrl + "/").origin) u.searchParams.set("lc_preview", view.preview);
    } catch { /* not our origin: open it as it is */ }
  }
  let sess = interactiveSessions.get(sessionKey);
  if (!sess || sess.page.isClosed()) {
    if (useRemoteSession(sessionKey)) {
      const authFile = authStatePath(siteUrl || u.origin);
      if (authFile) remoteAuthFiles.set(sessionKey, authFile);
      const res = await connector.browserCmd("open", { sessionKey, url: u.href, device, cookies: savedCookies(authFile), ...(DEVICES[device] ?? DEVICES.desktop) });
      await saveRemoteAuth(sessionKey);
      return normalizeRemoteSnap(res);
    }
    const authFile = authStatePath(siteUrl || u.origin);
    const hasAuth = authFile && fs.existsSync(authFile);
    const spec = DEVICES[device] ?? DEVICES.desktop;

    // 1) Prefer Steel Browser fleet (isolated Docker container + live debugUrl iframe) when configured.
    // With the server's own Chrome (LC_BROWSER=server) every browser user shares that one; a Steel still saved in the
    // settings is not used.
    const steel = serverChromeOn() ? null : await ensureSteelSession(sessionKey, { width: spec.width, height: spec.height, userAgent: STEALTH_UA }).catch(() => null);
    if (steel) {
      const steelBrowser = await chromium.connectOverCDP(steel.wsUrl);
      const ctx = steelBrowser.contexts()[0] ?? await steelBrowser.newContext({ viewport: spec, ignoreHTTPSErrors: true });
      if (hasAuth) {
        try {
          const st = JSON.parse(fs.readFileSync(authFile!, "utf8"));
          if (Array.isArray(st.cookies) && st.cookies.length) await ctx.addCookies(st.cookies).catch(() => {});
        } catch { /* ignore invalid auth state */ }
      }
      await ctx.addInitScript(`window.__name = window.__name || ((f) => f); ${CURSOR_OVERLAY_SCRIPT}`);
      const page = ctx.pages()[0] ?? await ctx.newPage();
      await page.setViewportSize(spec).catch(() => {});
      sess = { ctx, page, authFile, steelDebugUrl: steel.debugUrl, ownsBrowser: steelBrowser };
      interactiveSessions.set(sessionKey, sess);
    } else {
      // 2) Fallback: local Playwright Chromium or remote connector.
      let b: Browser;
      try {
        b = await getBrowser();
      } catch (e) {
        if (e instanceof NoLocalBrowserError && connector.hasBrowser()) {
          remoteSessions.add(sessionKey);
          if (authFile) remoteAuthFiles.set(sessionKey, authFile);
          const res = await connector.browserCmd("open", { sessionKey, url: u.href, device, cookies: savedCookies(authFile), ...spec });
          await saveRemoteAuth(sessionKey);
          return normalizeRemoteSnap(res);
        }
        throw e;
      }
      const ctx = await b.newContext({
        viewport: spec,
        ignoreHTTPSErrors: true,
        ...(hasAuth ? { storageState: authFile } : {}),
      });
      await ctx.addInitScript(`window.__name = window.__name || ((f) => f); ${CURSOR_OVERLAY_SCRIPT}`);
      const page = await ctx.newPage();
      sess = { ctx, page, authFile };
      interactiveSessions.set(sessionKey, sess);
    }
  }
  await ensureScreencast(sessionKey);
  if (siteUrl) await serveDrafts(sess.page, siteUrl, view.files);
  await sess.page.goto(u.href, { waitUntil: "domcontentloaded", timeout: 25_000 });
  await sess.page.waitForLoadState("load", { timeout: 6_000 }).catch(() => {});
  await sess.page.waitForTimeout(450);
  await saveSessionAuth(sess);
  const snap = await interactiveSnap(sess.page);
  const needsLogin = /wp-login\.php/i.test(snap.url) || (await sess.page.locator("#user_login").count().catch(() => 0)) > 0;
  return { ...snap, action: "open" as const, needsLogin, liveViewUrl: sess.steelDebugUrl };
}

export async function interactiveHover(sessionKey: string, selector: string) {
  if (useRemoteSession(sessionKey)) {
    const res = await connector.browserCmd("eval", { sessionKey, script: `document.querySelector(${JSON.stringify(selector)})?.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}))` });
    return res;
  }
  const sess = interactiveSessions.get(sessionKey);
  if (!sess || sess.page.isClosed()) throw new Error("No open browser session. Call browser_open first.");
  await ensureScreencast(sessionKey);
  const loc = sess.page.locator(selector).first();
  await loc.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => {});
  const box = await loc.boundingBox().catch(() => null);
  const cx = box ? Math.round(box.x + box.width / 2) : 0;
  const cy = box ? Math.round(box.y + box.height / 2) : 0;
  if (box) await moveCursorVisually(sess.page, cx, cy, box, `hover: ${selector.slice(0, 28)}`);
  await loc.hover({ timeout: 8_000 }).catch(() => {});
  await sess.page.waitForTimeout(300);
  const snap = await interactiveSnap(sess.page);
  const click = box ? { x: cx, y: cy, width: Math.round(box.width), height: Math.round(box.height), selector } : { selector };
  return { ...snap, action: "hover" as const, click, liveViewUrl: sess.steelDebugUrl };
}

export async function interactiveClick(sessionKey: string, selector: string) {
  if (useRemoteSession(sessionKey)) {
    const res = await connector.browserCmd("click", { sessionKey, selector });
    await saveRemoteAuth(sessionKey);
    return normalizeRemoteSnap(res);
  }
  const sess = interactiveSessions.get(sessionKey);
  if (!sess || sess.page.isClosed()) throw new Error("No open browser session. Call browser_open first.");
  await ensureScreencast(sessionKey);
  const loc = sess.page.locator(selector).first();
  await loc.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => {});
  const box = await loc.boundingBox().catch(() => null);
  const cx = box ? Math.round(box.x + box.width / 2) : 0;
  const cy = box ? Math.round(box.y + box.height / 2) : 0;
  if (box) {
    await moveCursorVisually(sess.page, cx, cy, box, `click: ${selector.slice(0, 28)}`);
    await sess.page.waitForTimeout(140);
    await pulseClickVisually(sess.page, cx, cy);
  }
  await loc.click({ timeout: 10_000 });
  await sess.page.waitForLoadState("domcontentloaded", { timeout: 4_000 }).catch(() => {});
  await sess.page.waitForTimeout(600);
  await saveSessionAuth(sess);
  const snap = await interactiveSnap(sess.page);
  const click = box
    ? { x: cx, y: cy, width: Math.round(box.width), height: Math.round(box.height), selector }
    : { selector };
  return { ...snap, action: "click" as const, click, liveViewUrl: sess.steelDebugUrl };
}

export async function interactiveClickAt(sessionKey: string, x: number, y: number) {
  const rx = Math.max(0, Math.round(x));
  const ry = Math.max(0, Math.round(y));
  if (useRemoteSession(sessionKey)) {
    const res = await connector.browserCmd("clickAt", { sessionKey, x: rx, y: ry });
    await saveRemoteAuth(sessionKey);
    return normalizeRemoteSnap(res);
  }
  const sess = interactiveSessions.get(sessionKey);
  if (!sess || sess.page.isClosed()) throw new Error("No open browser session. Call browser_open first.");
  await ensureScreencast(sessionKey);
  await moveCursorVisually(sess.page, rx, ry, null, `click (${rx},${ry})`);
  await pulseClickVisually(sess.page, rx, ry);
  await sess.page.mouse.click(rx, ry);
  await sess.page.waitForLoadState("domcontentloaded", { timeout: 4_000 }).catch(() => {});
  await sess.page.waitForTimeout(550);
  await saveSessionAuth(sess);
  const snap = await interactiveSnap(sess.page);
  return { ...snap, action: "click" as const, click: { x: rx, y: ry, selector: `point(${rx},${ry})` }, liveViewUrl: sess.steelDebugUrl };
}

export async function interactiveFill(sessionKey: string, selector: string, value: string, submit = false) {
  if (useRemoteSession(sessionKey)) {
    const res = await connector.browserCmd("fill", { sessionKey, selector, value, submit });
    await saveRemoteAuth(sessionKey);
    return normalizeRemoteSnap(res);
  }
  const sess = interactiveSessions.get(sessionKey);
  if (!sess || sess.page.isClosed()) throw new Error("No open browser session. Call browser_open first.");
  await ensureScreencast(sessionKey);
  const loc = sess.page.locator(selector).first();
  await loc.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => {});
  const box = await loc.boundingBox().catch(() => null);
  if (box) {
    const cx = Math.round(box.x + box.width / 2);
    const cy = Math.round(box.y + box.height / 2);
    await moveCursorVisually(sess.page, cx, cy, box, `type: ${selector.slice(0, 26)}`);
    await pulseClickVisually(sess.page, cx, cy);
  }
  await loc.fill(value, { timeout: 10_000 });
  if (submit) {
    await loc.press("Enter");
    await sess.page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => {});
    await sess.page.waitForTimeout(700);
  } else {
    await sess.page.waitForTimeout(250);
  }
  await saveSessionAuth(sess);
  const snap = await interactiveSnap(sess.page);
  const click = box
    ? { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), width: Math.round(box.width), height: Math.round(box.height), selector }
    : { selector };
  return { ...snap, action: "fill" as const, click, liveViewUrl: sess.steelDebugUrl };
}

export async function interactiveSelect(sessionKey: string, selector: string, value: string) {
  if (useRemoteSession(sessionKey)) {
    const res = await connector.browserCmd("select", { sessionKey, selector, value });
    return normalizeRemoteSnap(res);
  }
  const sess = interactiveSessions.get(sessionKey);
  if (!sess || sess.page.isClosed()) throw new Error("No open browser session. Call browser_open first.");
  await ensureScreencast(sessionKey);
  const loc = sess.page.locator(selector).first();
  await loc.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => {});
  const box = await loc.boundingBox().catch(() => null);
  if (box) await moveCursorVisually(sess.page, Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2), box, `select: ${value.slice(0, 24)}`);
  await loc.selectOption(value, { timeout: 8_000 });
  await sess.page.waitForTimeout(350);
  await saveSessionAuth(sess);
  const snap = await interactiveSnap(sess.page);
  const click = box ? { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), width: Math.round(box.width), height: Math.round(box.height), selector } : { selector };
  return { ...snap, action: "click" as const, click, liveViewUrl: sess.steelDebugUrl };
}

export async function interactivePress(sessionKey: string, key: string) {
  // Remote browser (the person's computer via the connector): Enter is how a login form is submitted, so this
  // must work there too - without it the agent can fill wp-admin and then never send it.
  if (useRemoteSession(sessionKey)) {
    const res = await connector.browserCmd("press", { sessionKey, key });
    await saveRemoteAuth(sessionKey);
    return normalizeRemoteSnap(res);
  }
  const sess = interactiveSessions.get(sessionKey);
  if (!sess || sess.page.isClosed()) throw new Error("No open browser session. Call browser_open first.");
  await ensureScreencast(sessionKey);
  await sess.page.keyboard.press(key);
  await sess.page.waitForLoadState("domcontentloaded", { timeout: 3_000 }).catch(() => {});
  await sess.page.waitForTimeout(300);
  await saveSessionAuth(sess);
  const snap = await interactiveSnap(sess.page);
  return { ...snap, action: "fill" as const, liveViewUrl: sess.steelDebugUrl };
}

export async function interactiveTypeActive(sessionKey: string, text: string, submit = false) {
  if (useRemoteSession(sessionKey)) {
    const res = await connector.browserCmd("type", { sessionKey, text, submit });
    await saveRemoteAuth(sessionKey);
    return normalizeRemoteSnap(res);
  }
  const sess = interactiveSessions.get(sessionKey) as any;
  if (!sess || sess.page.isClosed()) throw new Error("No open browser session. Call browser_open first.");
  await sess.page.keyboard.type(text, { delay: 12 });
  if (submit) {
    await sess.page.keyboard.press("Enter");
    await sess.page.waitForLoadState("domcontentloaded", { timeout: 4_000 }).catch(() => {});
    await sess.page.waitForTimeout(600);
  } else {
    await sess.page.waitForTimeout(200);
  }
  await saveSessionAuth(sess);
  const snap = await interactiveSnap(sess.page);
  return { ...snap, action: "fill" as const };
}

export async function interactiveEval(sessionKey: string, script: string) {
  if (useRemoteSession(sessionKey)) {
    return await connector.browserCmd("eval", { sessionKey, script });
  }
  const sess = interactiveSessions.get(sessionKey);
  if (!sess || sess.page.isClosed()) throw new Error("No open browser session. Call browser_open first.");
  const result = await sess.page.evaluate((code: string) => (0, eval)(code), script);
  return { ok: true, url: sess.page.url(), result };
}

/**
 * A text snapshot of the open page for the MODEL: title, address, headings, the interactive elements with a selector to
 * use for each, and the visible text. Read-only (it only reads the DOM) and far cheaper than a picture, so it is what
 * routine browser actions report back; a screenshot is taken only when one is asked for (interactiveScreenshot).
 */
export const PAGE_SNAPSHOT_JS = `(() => {
  const clean = (s) => String(s ?? "").replace(/\\s+/g, " ").trim();
  const visible = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none"; };
  const sel = (el) => {
    const tag = el.tagName.toLowerCase();
    if (el.id && /^[A-Za-z][\\w-]*$/.test(el.id)) return "#" + el.id;
    const name = el.getAttribute("name"); if (name) return tag + '[name="' + name.replace(/"/g, '\\\\"') + '"]';
    const aria = el.getAttribute("aria-label"); if (aria) return tag + '[aria-label="' + aria.replace(/"/g, '\\\\"').slice(0, 60) + '"]';
    const t = clean(el.innerText || el.value).slice(0, 40); if (t && (tag === "a" || tag === "button")) return tag + ':has-text("' + t.replace(/"/g, "'") + '")';
    return tag;
  };
  const interactive = [...document.querySelectorAll("a[href],button,input:not([type=hidden]),select,textarea,[role=button],[contenteditable=true]")]
    .filter(visible).slice(0, 80).map((el) => ({
      role: el.getAttribute("role") || el.tagName.toLowerCase(), type: el.type || undefined, selector: sel(el),
      text: clean(el.innerText || el.placeholder || el.getAttribute("aria-label") || (el.type === "password" ? "" : el.value)).slice(0, 80) || undefined,
      disabled: el.disabled || undefined,
    }));
  const headings = [...document.querySelectorAll("h1,h2,h3")].filter(visible).slice(0, 30).map((h) => h.tagName.toLowerCase() + ": " + clean(h.innerText).slice(0, 100));
  return {
    title: document.title, url: location.href,
    viewport: { w: window.innerWidth, h: window.innerHeight },
    scrollY: Math.round(window.scrollY), scrollHeight: Math.round(document.documentElement?.scrollHeight ?? 0),
    needsLogin: /wp-login\\.php/i.test(location.href) || !!document.querySelector("#user_login"),
    headings, interactive, textPreview: clean(document.body?.innerText).slice(0, 3000),
  };
})()`;

export async function interactiveSnapshot(sessionKey: string) {
  if (useRemoteSession(sessionKey)) {
    const res: any = await connector.browserCmd("eval", { sessionKey, script: PAGE_SNAPSHOT_JS });
    return { ok: true as const, action: "snapshot" as const, ...(res?.result ?? {}) };
  }
  const sess = interactiveSessions.get(sessionKey);
  if (!sess || sess.page.isClosed()) throw new Error("No open browser session. Call browser_open first.");
  const info = await sess.page.evaluate(PAGE_SNAPSHOT_JS);
  return { ok: true as const, action: "snapshot" as const, ...(info as object), liveViewUrl: sess.steelDebugUrl };
}

/**
 * A picture of the open page, only when one is asked for. With a selector: just that element (a crop - fewer pixels
 * for the model to read than the whole screen). Without: the visible screen.
 */
export async function interactiveScreenshot(sessionKey: string, selector?: string) {
  if (useRemoteSession(sessionKey)) {
    try {
      return { ...normalizeRemoteSnap(await connector.browserCmd("screenshot", { sessionKey, selector })), action: "screenshot" as const };
    } catch (e) {
      // A connector from before "screenshot" existed: a zero scroll returns the visible screen without moving anything.
      if (!/Unknown browser action/i.test(String((e as Error).message))) throw e;
      return { ...normalizeRemoteSnap(await connector.browserCmd("scroll", { sessionKey, deltaY: 0 })), action: "screenshot" as const, cropped: false };
    }
  }
  const sess = interactiveSessions.get(sessionKey);
  if (!sess || sess.page.isClosed()) throw new Error("No open browser session. Call browser_open first.");
  if (!selector) return { ...(await interactiveSnap(sess.page)), action: "screenshot" as const, liveViewUrl: sess.steelDebugUrl };
  const loc = sess.page.locator(selector).first();
  await loc.scrollIntoViewIfNeeded({ timeout: 5_000 });
  const dir = path.join(config.dataDir, "screens");
  fs.mkdirSync(dir, { recursive: true });
  const id = newId("shot");
  await captureVisible(() => loc.screenshot({ animations: "disabled", timeout: 5000 }), path.join(dir, id + ".png"), sess.page);
  const box = await loc.boundingBox().catch(() => null);
  return { ok: true as const, action: "screenshot" as const, screenshotId: id, url: sess.page.url(), title: await sess.page.title().catch(() => ""), selector, cropped: true,
    box: box ? { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) } : undefined, liveViewUrl: sess.steelDebugUrl };
}

export async function interactiveScroll(
  sessionKey: string,
  opts: { selector?: string; y?: number; deltaY?: number; to?: "top" | "bottom" | "next" } = {},
) {
  if (useRemoteSession(sessionKey)) {
    const res = await connector.browserCmd("scroll", { sessionKey, ...opts });
    return normalizeRemoteSnap(res);
  }
  const sess = interactiveSessions.get(sessionKey);
  if (!sess) throw new Error("No active browser session. Call browser_open first.");
  const scrolled = await sess.page.evaluate((o) => {
    let target: HTMLElement | null = null;
    if (o.selector) {
      target = document.querySelector<HTMLElement>(o.selector);
      if (!target) throw new Error(`Scroll target not found: ${o.selector}`);
    } else {
      const docEl = document.scrollingElement as HTMLElement | null;
      const docScrollable = docEl ? docEl.scrollHeight > window.innerHeight + 20 : false;
      if (docScrollable) {
        target = docEl;
      } else {
        let best: HTMLElement | null = null;
        let bestArea = 0;
        for (const el of Array.from(document.querySelectorAll<HTMLElement>("*"))) {
          const st = getComputedStyle(el);
          if ((st.overflowY === "auto" || st.overflowY === "scroll" || st.overflowY === "overlay") && el.scrollHeight > el.clientHeight + 30) {
            const area = el.clientWidth * el.clientHeight;
            if (area > bestArea) {
              bestArea = area;
              best = el;
            }
          }
        }
        target = best || docEl || document.documentElement;
      }
    }

    const isDoc = !target || target === document.scrollingElement || target === document.documentElement || target === document.body;
    const cur = isDoc ? window.scrollY : target!.scrollTop;
    const clientH = isDoc ? window.innerHeight : target!.clientHeight;
    const maxY = Math.max(0, (isDoc ? (document.scrollingElement?.scrollHeight ?? 0) : target!.scrollHeight) - clientH);
    let nextY = cur;
    if (o.to === "top") nextY = 0;
    else if (o.to === "bottom") nextY = maxY;
    else if (typeof o.y === "number") nextY = o.y;
    else if (typeof o.deltaY === "number") nextY = cur + o.deltaY;
    else nextY = cur + Math.round(clientH * 0.85);
    nextY = Math.max(0, Math.min(maxY, Math.round(nextY)));

    if (isDoc) window.scrollTo({ top: nextY, behavior: "instant" as ScrollBehavior });
    else target!.scrollTop = nextY;

    return {
      target: isDoc ? "window" : target!.tagName.toLowerCase() + (target!.id ? `#${target!.id}` : target!.className ? `.${String(target!.className).trim().split(/\s+/)[0]}` : ""),
      y: nextY,
      maxScroll: Math.round(maxY),
      clientHeight: Math.round(clientH),
    };
  }, opts);
  await sess.page.waitForTimeout(250);
  const snap = await interactiveSnap(sess.page);
  return { ...snap, scrolled };
}

export async function interactiveViewport(sessionKey: string, device: Device) {
  if (useRemoteSession(sessionKey)) {
    const spec = DEVICES[device] ?? DEVICES.desktop;
    const res = await connector.browserCmd("viewport", { sessionKey, device, ...spec });
    return normalizeRemoteSnap(res);
  }
  const sess = interactiveSessions.get(sessionKey);
  if (!sess) throw new Error("No active browser session. Call browser_open first.");
  const spec = DEVICES[device] ?? DEVICES.desktop;
  await sess.page.setViewportSize(spec);
  await sess.page.waitForTimeout(250);
  const snap = await interactiveSnap(sess.page);
  return { ...snap, device };
}

export async function interactiveClose(sessionKey: string) {
  if (remoteSessions.has(sessionKey)) {
    await saveRemoteAuth(sessionKey);
    remoteSessions.delete(sessionKey);
    remoteAuthFiles.delete(sessionKey);
    if (connector.hasBrowser()) {
      await connector.browserCmd("close", { sessionKey }).catch(() => {});
    }
    return { ok: true };
  }
  const sess = interactiveSessions.get(sessionKey);
  interactiveSessions.delete(sessionKey);
  streamListeners.delete(sessionKey);
  await sess?.screencastDisp?.dispose?.().catch(() => {});
  await sess?.actionsDisp?.dispose?.().catch(() => {});
  await sess?.ctx.close().catch(() => {});
  await sess?.ownsBrowser?.close().catch(() => {});
  await releaseSteelSession(sessionKey);
  return { ok: true };
}

/* ------------------------------------------------------------------ comment snapshot (the workspace's Comment mode) */

export interface SnapElement {
  /** Position and size on the full page, in CSS pixels of this device. */
  x: number; y: number; w: number; h: number;
  tag: string; label: string; selector: string; text?: string;
  /** Elementor: the element's id and widget type, when the page is built with it. */
  elementor?: { id: string; type: string; widget?: string };
}

/**
 * A full-page picture of a page with the elements a person may want to comment on: headings, text, buttons, links,
 * images, form fields and the builder's sections and widgets, each with where it sits on the picture. The workspace
 * draws the picture, highlights the element under the pointer and sends the chosen elements with the comments.
 */
export async function snapshotPage(siteUrl: string, a: { url?: string; device?: Device }, view: View = {}) {
  const device = a.device ?? "desktop";
  const { page } = await openPage(siteUrl, a.url, device, view);
  try {
    const dir = path.join(config.dataDir, "screens");
    fs.mkdirSync(dir, { recursive: true });
    const id = newId("shot");
    const file = path.join(dir, id + ".png");
    const elements: SnapElement[] = await page.evaluate(() => {
      const CHROME = "[data-livecrafts],#wpadminbar,.lcw-hoverbox,.lcw-pickhint";
      const sx = window.scrollX, sy = window.scrollY;
      const pick = "h1,h2,h3,h4,h5,h6,p,li,blockquote,a,button,img,picture,video,input,textarea,select,label,figure,table," +
        "[data-element_type],section,header,footer,nav,form,[class*='wp-block-']";
      const out: any[] = [];
      const seen = new Set<Element>();
      const css = (s: string) => (window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/[^\w-]/g, "\$&"));
      const selectorOf = (el: Element): string => {
        if (el.id && !/^\d/.test(el.id) && document.querySelectorAll("#" + css(el.id)).length === 1) return "#" + css(el.id);
        const eid = el.getAttribute("data-id");
        if (eid && el.hasAttribute("data-element_type")) return `[data-id="${eid}"]`;
        const parts: string[] = [];
        let cur: Element | null = el;
        while (cur && cur !== document.body && parts.length < 6) {
          const p: Element | null = cur.parentElement;
          let part = cur.tagName.toLowerCase();
          if (p) {
            const same = Array.from(p.children).filter((c) => c.tagName === cur!.tagName);
            if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
          }
          parts.unshift(part);
          const sel = parts.join(" > ");
          try { if (document.querySelectorAll(sel).length === 1) return sel; } catch { /* keep going */ }
          const pid = p?.getAttribute("data-id");
          if (p && pid && p.hasAttribute("data-element_type")) { const s2 = `[data-id="${pid}"] > ${sel}`; try { if (document.querySelectorAll(s2).length === 1) return s2; } catch { /* keep going */ } }
          cur = p;
        }
        return parts.join(" > ");
      };
      const NAMES: Record<string, string> = { h1: "Heading", h2: "Heading", h3: "Heading", h4: "Heading", h5: "Heading", h6: "Heading", p: "Text", li: "List item",
        blockquote: "Quote", a: "Link", button: "Button", img: "Image", picture: "Image", video: "Video", input: "Field", textarea: "Field", select: "Field",
        label: "Label", figure: "Figure", table: "Table", section: "Section", header: "Header", footer: "Footer", nav: "Menu", form: "Form" };
      for (const el of Array.from(document.querySelectorAll(pick))) {
        if (out.length >= 600) break;
        if (seen.has(el) || el.closest(CHROME)) continue;
        seen.add(el);
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8) continue;
        const st = getComputedStyle(el);
        if (st.visibility === "hidden" || st.display === "none" || Number(st.opacity) === 0) continue;
        const tag = el.tagName.toLowerCase();
        const text = ((el as HTMLElement).innerText || (el as HTMLImageElement).alt || "").replace(/\s+/g, " ").trim().slice(0, 120);
        const etype = el.getAttribute("data-element_type");
        const wtype = el.getAttribute("data-widget_type");
        const elementor = etype ? { id: el.getAttribute("data-id") || "", type: etype, widget: wtype ? wtype.replace(/\.default$/, "") : undefined } : undefined;
        let label = NAMES[tag] ?? (el.className && typeof el.className === "string" && el.className.includes("wp-block-") ? "Block" : tag);
        if (elementor) label = elementor.widget ? `Elementor ${elementor.widget.replace(/-/g, " ")} widget` : `Elementor ${elementor.type}`;
        else if (/^h\d$/.test(tag)) label = `Heading ${tag.slice(1)}`;
        const block = typeof el.className === "string" ? /wp-block-([\w-]+)/.exec(el.className)?.[1] : undefined;
        if (!elementor && block && !NAMES[tag]) label = `${block.replace(/-/g, " ")} block`;
        out.push({ x: Math.round(r.left + sx), y: Math.round(r.top + sy), w: Math.round(r.width), h: Math.round(r.height), tag, label, selector: selectorOf(el), text: text || undefined, elementor });
      }
      return out;
    });
    let full = true;
    try { await captureVisible(() => page.screenshot({ animations: "disabled", fullPage: true, timeout: 8000 }), file, page); }
    catch { full = false; await captureVisible(() => page.screenshot({ animations: "disabled", timeout: 5000 }), file, page); }
    const size = await page.evaluate(() => ({ width: document.documentElement.clientWidth, height: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0) }));
    return { ok: true, screenshotId: id, device, url: cleanUrl(page.url()), width: size.width, height: full ? size.height : Math.min(size.height, 900), full, elements };
  } finally { await page.close().catch(() => {}); }
}
