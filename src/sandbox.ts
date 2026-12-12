import crypto from "node:crypto";
import path from "node:path";
import { config } from "./config.js";
import { JsonStore, newId } from "./store.js";
import { secrets } from "./secrets.js";
import { Bridge } from "./bridge.js";
import { log } from "./usage.js";
import type { Site } from "./types.js";

/**
 * Sandboxes: a brand-new WordPress site the assistant builds from scratch, on a subdomain of the team's hosting.
 *
 *   subdomain -> WordPress -> https -> sign-in -> Livecrafts plugin -> connect -> build mode -> ready
 *
 * The WordPress administrator is generated here and kept in secrets.json: it is never shown to the model, written in a
 * log, or sent anywhere but the new site itself. Everything after the WordPress install talks to the site the way a
 * person would (wp-login, the plugin upload screen, the REST API with the login's nonce), so no extra hosting access is
 * needed for it. Each step is safe to run again, so a failed sandbox can be resumed.
 */
export const SANDBOX_STEPS = [
  { id: "subdomain", label: "Create the subdomain" },
  { id: "wordpress", label: "Install WordPress" },
  { id: "https", label: "Wait for HTTPS" },
  { id: "signin", label: "Sign in" },
  { id: "plugin", label: "Install the Livecrafts plugin" },
  { id: "connect", label: "Connect the site" },
  { id: "build", label: "Turn on build mode" },
] as const;
export type SandboxStep = (typeof SANDBOX_STEPS)[number]["id"];

export interface Sandbox {
  id: string;
  label: string;
  slug: string;
  host: string;
  url: string;
  parentDomain: string;
  username?: string;     // hosting account
  software?: string;     // WordPress installation id at the host
  siteId?: string;
  reference?: string;    // the site it is meant to recreate or follow
  status: "creating" | "ready" | "failed";
  step: SandboxStep | "ready";
  done: SandboxStep[];
  error?: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export interface HostingApi { execute(operation: string, params?: Record<string, unknown>): Promise<any> }

export interface SandboxDeps {
  hosting: () => HostingApi | null;
  sites: JsonStore<Site>;
  store?: JsonStore<Sandbox>;
  fetchImpl?: typeof fetch;
  /** The plugin zip to install (default: the newest from the update feed). */
  pluginZip?: () => Promise<Buffer>;
  /** Called once the site is connected (the server fetches the widget secret and links the hosting folder). */
  onConnected?: (site: Site) => Promise<void>;
  /** Motion defaults for new sites (AI settings). */
  motion?: () => { level: string; smoothScroll: boolean; enabled: boolean };
  wait?: (ms: number) => Promise<void>;
  /** Poll budgets in ms (tests shorten them). */
  limits?: Partial<Record<"subdomain" | "wordpress" | "https", number>>;
}

const LIMITS = { subdomain: 3 * 60_000, wordpress: 8 * 60_000, https: 20 * 60_000 };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const UA = "Livecrafts sandbox builder";

export function sandboxSlug(label: string) {
  const base = label.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/, "") || "site";
  return `${base}-${crypto.randomBytes(2).toString("hex")}`;
}

/** A strong password WordPress and Hostinger both accept (mixed case, digits, symbols). */
export function strongPassword() {
  const raw = crypto.randomBytes(24).toString("base64").replace(/[+/=]/g, "");
  return `${raw.slice(0, 20)}#A7k${raw.slice(20, 24)}`;
}

/** Cookie-carrying client for one WordPress site: what a person's browser does, without a browser. */
export class WpSession {
  private jar = new Map<string, string>();
  constructor(private base: string, private f: typeof fetch = fetch) {}
  private cookieHeader() { return [...this.jar.entries()].map(([k, v]) => `${k}=${v}`).join("; "); }
  private keep(res: Response) {
    const list: string[] = (res.headers as any).getSetCookie?.() ?? (res.headers.get("set-cookie") ? [res.headers.get("set-cookie")!] : []);
    for (const c of list) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      if (i < 1) continue;
      const k = pair.slice(0, i).trim(), v = pair.slice(i + 1).trim();
      if (/expires=Thu, 01[- ]Jan[- ]1970|max-age=0/i.test(c) || v === "deleted") this.jar.delete(k); else this.jar.set(k, v);
    }
  }
  async req(p: string, init: RequestInit & { timeoutMs?: number } = {}) {
    const res = await this.f(this.base + p, {
      ...init, redirect: "manual",
      headers: { "User-Agent": UA, ...(this.jar.size ? { Cookie: this.cookieHeader() } : {}), ...(init.headers as Record<string, string> ?? {}) },
      signal: AbortSignal.timeout(init.timeoutMs ?? 60_000),
    });
    this.keep(res);
    return res;
  }
  loggedIn() { return [...this.jar.keys()].some((k) => k.startsWith("wordpress_logged_in_")); }

  async login(user: string, password: string) {
    await this.req("/wp-login.php"); // sets the test cookie
    this.jar.set("wordpress_test_cookie", "WP%20Cookie%20check");
    const body = new URLSearchParams({ log: user, pwd: password, "wp-submit": "Log In", redirect_to: this.base + "/wp-admin/", testcookie: "1", rememberme: "forever" });
    const res = await this.req("/wp-login.php", { method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    if (!this.loggedIn()) {
      const html = await res.text().catch(() => "");
      const msg = html.match(/id="login_error"[^>]*>([\s\S]*?)<\/div>/)?.[1]?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      throw new Error(`Signing in to the new site failed${msg ? `: ${msg.slice(0, 160)}` : ` (HTTP ${res.status})`}.`);
    }
  }

  /** The nonce the REST API wants from a signed-in browser. */
  async restNonce() {
    const res = await this.req("/wp-admin/admin-ajax.php?action=rest-nonce");
    const t = (await res.text()).trim();
    if (res.status !== 200 || !/^[a-f0-9]{6,20}$/i.test(t)) throw new Error("The new site did not give a REST nonce (signed out?).");
    return t;
  }

  async rest(method: string, route: string, nonce: string, json?: unknown) {
    const res = await this.req(`/?rest_route=${encodeURIComponent(route).replace(/%2F/g, "/")}`, {
      method, headers: { "X-WP-Nonce": nonce, ...(json ? { "Content-Type": "application/json" } : {}) }, body: json ? JSON.stringify(json) : undefined,
    });
    const text = await res.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    if (res.status >= 400) throw new Error(`${method} ${route}: ${data?.message ?? `HTTP ${res.status}`}`);
    return data;
  }

  /** A wp-admin form's hidden _wpnonce (and referer), read from the screen it is on. */
  async formNonce(screen: string, formMatch: RegExp) {
    const res = await this.req(screen);
    const html = await res.text();
    if (res.status !== 200) throw new Error(`${screen} answered HTTP ${res.status}.`);
    const forms = html.match(/<form[\s\S]*?<\/form>/gi) ?? [];
    const form = forms.find((f) => formMatch.test(f)) ?? html;
    const nonce = form.match(/name=["']_wpnonce["'][^>]*value=["']([^"']+)/)?.[1] ?? form.match(/value=["']([^"']+)["'][^>]*name=["']_wpnonce/)?.[1];
    if (!nonce) throw new Error(`No form nonce on ${screen}.`);
    return { nonce, referer: form.match(/name=["']_wp_http_referer["'][^>]*value=["']([^"']+)/)?.[1] ?? screen };
  }
}

export class Sandboxes {
  private store: JsonStore<Sandbox>;
  private running = new Set<string>();
  private f: typeof fetch;
  private wait: (ms: number) => Promise<void>;
  constructor(private d: SandboxDeps) {
    this.store = d.store ?? new JsonStore<Sandbox>(path.join(config.dataDir, "sandboxes"));
    this.f = d.fetchImpl ?? fetch;
    this.wait = d.wait ?? sleep;
  }

  list() { return this.store.list().sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
  get(id: string) { return this.store.get(id); }

  /** Start a new sandbox; the steps run in the background (poll get()). */
  start(o: { label: string; parentDomain: string; email: string; reference?: string; by: string }): Sandbox {
    if (!this.d.hosting()) throw new Error("Connect Hostinger first (Settings): new sites are made on the team's hosting account.");
    const parent = o.parentDomain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(parent)) throw new Error("Choose the domain new sites are made under (AI → New sites).");
    if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(o.email)) throw new Error("A valid email address is needed for the new site's administrator.");
    const label = o.label.trim().slice(0, 60) || "New site";
    const slug = sandboxSlug(label);
    const now = new Date().toISOString();
    const sb: Sandbox = {
      id: newId("sbx"), label, slug, host: `${slug}.${parent}`, url: `https://${slug}.${parent}`, parentDomain: parent,
      reference: o.reference?.trim() || undefined, status: "creating", step: "subdomain", done: [], createdAt: now, updatedAt: now, createdBy: o.by,
    };
    secrets.setSandboxAdmin(sb.id, { login: `lc_${crypto.randomBytes(3).toString("hex")}`, password: strongPassword(), email: o.email.trim() });
    this.store.put(sb);
    void this.run(sb.id);
    return sb;
  }

  /** Continue a failed sandbox from the step that failed. */
  resume(id: string) {
    const sb = this.store.get(id);
    if (!sb) throw new Error("Unknown sandbox.");
    if (sb.status === "ready") return sb;
    if (this.running.has(id)) return sb;
    const next = this.store.put({ ...sb, status: "creating", error: undefined, updatedAt: new Date().toISOString() });
    void this.run(id);
    return next;
  }

  private patch(id: string, p: Partial<Sandbox>) {
    const cur = this.store.get(id)!;
    return this.store.put({ ...cur, ...p, updatedAt: new Date().toISOString() });
  }

  async run(id: string) {
    if (this.running.has(id)) return;
    this.running.add(id);
    try {
      for (const s of SANDBOX_STEPS) {
        const sb = this.store.get(id)!;
        if (sb.done.includes(s.id)) continue;
        this.patch(id, { step: s.id });
        await this.steps[s.id](this.store.get(id)!);
        const after = this.store.get(id)!;
        this.patch(id, { done: [...after.done, s.id] });
      }
      this.patch(id, { status: "ready", step: "ready" });
      log("info", "sandbox ready", { sandbox: id, url: this.store.get(id)!.url });
    } catch (e) {
      const msg = (e as Error).message.slice(0, 500);
      this.patch(id, { status: "failed", error: msg });
      log("warn", "sandbox failed", { sandbox: id, step: this.store.get(id)?.step, error: msg });
    } finally {
      this.running.delete(id);
    }
  }

  private admin(sb: Sandbox) {
    const a = secrets.sandboxAdmin(sb.id);
    if (!a) throw new Error("The new site's administrator login is missing; start a new sandbox.");
    return a;
  }

  private hg() {
    const h = this.d.hosting();
    if (!h) throw new Error("Hostinger is not connected.");
    return h;
  }

  private async poll<T>(what: string, budget: number, every: number, check: () => Promise<T | null | undefined>): Promise<T> {
    const until = Date.now() + budget;
    let last = "";
    for (;;) {
      try { const v = await check(); if (v) return v; } catch (e) { last = (e as Error).message; }
      if (Date.now() > until) throw new Error(`${what} took too long${last ? ` (last answer: ${last.slice(0, 200)})` : ""}. Try Resume in a few minutes.`);
      await this.wait(every);
    }
  }

  private steps: Record<SandboxStep, (sb: Sandbox) => Promise<void>> = {
    subdomain: async (sb) => {
      const hg = this.hg();
      const res = await hg.execute("hosting_websites_list", { per_page: 100, domain: sb.parentDomain });
      const site = (Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : []).find((w: any) => String(w.domain).replace(/^www\./, "") === sb.parentDomain);
      if (!site?.username) throw new Error(`${sb.parentDomain} is not a website on the connected Hostinger account.`);
      this.patch(sb.id, { username: String(site.username) });
      const listed = async () => JSON.stringify(await hg.execute("hosting_domains_list-website-subdomains", { username: site.username, domain: sb.parentDomain })).includes(sb.host);
      if (!(await listed().catch(() => false))) {
        await hg.execute("hosting_domains_create-website-subdomain", { username: site.username, domain: sb.parentDomain, subdomain: sb.slug });
      }
      await this.poll("Creating the subdomain", this.d.limits?.subdomain ?? LIMITS.subdomain, 5000, listed);
    },

    wordpress: async (sb) => {
      const hg = this.hg();
      const a = this.admin(sb);
      const find = async () => {
        const res = await hg.execute("wordpress_installations_list", { username: sb.username, domain: sb.host });
        const list: any[] = Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : [];
        return list.find((w) => String(w.domain) === sb.host && !String(w.directory ?? ""));
      };
      let found = await find().catch(() => null);
      if (!found) {
        await hg.execute("wordpress_installations_install", {
          username: sb.username, domain: sb.host, site_title: sb.label, language: "en_US", auto_updates: "minor",
          credentials: { email: a.email, login: a.login, password: a.password },
        });
        found = await this.poll("Installing WordPress", this.d.limits?.wordpress ?? LIMITS.wordpress, 10_000, find);
      }
      this.patch(sb.id, { software: String(found.id ?? "") || undefined });
    },

    https: async (sb) => {
      await this.poll("HTTPS for the new subdomain", this.d.limits?.https ?? LIMITS.https, 15_000, async () => {
        const res = await this.f(`${sb.url}/wp-login.php`, { redirect: "manual", headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20_000) });
        const text = await res.text();
        if (res.status === 200 && /user_login|loginform/.test(text)) return true;
        throw new Error(`HTTP ${res.status}`);
      });
    },

    signin: async (sb) => {
      const a = this.admin(sb);
      await new WpSession(sb.url, this.f).login(a.login, a.password);
    },

    plugin: async (sb) => {
      const a = this.admin(sb);
      const wp = new WpSession(sb.url, this.f);
      await wp.login(a.login, a.password);
      let nonce = await wp.restNonce();
      const installed = async () => {
        const list: any[] = await wp.rest("GET", "/wp/v2/plugins", nonce);
        return list.find((p) => String(p.plugin) === "livecrafts/livecrafts");
      };
      let lc = await installed();
      if (!lc) {
        const zip = await (this.d.pluginZip ?? (() => latestPluginZip(this.f)))();
        const form = await wp.formNonce("/wp-admin/plugin-install.php?tab=upload", /upload-plugin/);
        const fd = new FormData();
        fd.set("_wpnonce", form.nonce);
        fd.set("_wp_http_referer", form.referer);
        fd.set("pluginzip", new Blob([new Uint8Array(zip)], { type: "application/zip" }), "livecrafts.zip");
        fd.set("install-plugin-submit", "Install Now");
        const res = await wp.req("/wp-admin/update.php?action=upload-plugin", { method: "POST", body: fd, timeoutMs: 180_000 });
        const html = await res.text();
        if (res.status !== 200 || !/installed successfully|action=activate/i.test(html)) {
          const why = html.match(/<div class="(?:error|notice notice-error)[^"]*">([\s\S]*?)<\/div>/)?.[1]?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
          throw new Error(`Installing the Livecrafts plugin failed${why ? `: ${why.slice(0, 200)}` : ` (HTTP ${res.status})`}.`);
        }
        nonce = await wp.restNonce();
        lc = await installed();
        if (!lc) throw new Error("The plugin was uploaded but WordPress does not list it.");
      }
      if (lc.status !== "active") await wp.rest("POST", "/wp/v2/plugins/livecrafts/livecrafts", nonce, { status: "active" });
      // Readable addresses (/about/ instead of /?page_id=2), as on any real site.
      try {
        const form = await wp.formNonce("/wp-admin/options-permalink.php", /permalink_structure/);
        await wp.req("/wp-admin/options-permalink.php", {
          method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ _wpnonce: form.nonce, _wp_http_referer: form.referer, selection: "/%postname%/", permalink_structure: "/%postname%/", category_base: "", tag_base: "", submit: "Save Changes" }),
        });
      } catch (e) { log("warn", "sandbox permalinks", { sandbox: sb.id, error: (e as Error).message }); }
      // The sample post, page and comment are not part of anyone's site.
      for (const r of ["/wp/v2/posts/1", "/wp/v2/pages/2"]) await wp.rest("DELETE", `${r}&force=true`, nonce).catch(() => {});
    },

    connect: async (sb) => {
      const a = this.admin(sb);
      const existing = sb.siteId ? this.d.sites.get(sb.siteId) : undefined;
      if (existing) {
        try { await new Bridge(existing).ping(); return; } catch { /* make a new application password below */ }
      }
      const wp = new WpSession(sb.url, this.f);
      await wp.login(a.login, a.password);
      const nonce = await wp.restNonce();
      const made = await wp.rest("POST", "/wp/v2/users/me/application-passwords", nonce, { name: `Livecrafts (${new Date().toISOString().slice(0, 10)})` });
      if (!made?.password) throw new Error("WordPress did not create an application password (is HTTPS working?).");
      const site: Site = {
        id: existing?.id ?? newId("site"), name: sb.label, url: sb.url, username: a.login, appPassword: String(made.password),
        createdAt: existing?.createdAt ?? new Date().toISOString(), build: { sandboxId: sb.id, since: new Date().toISOString(), reference: sb.reference },
      };
      await new Bridge(site).ping();
      this.d.sites.put(site);
      this.patch(sb.id, { siteId: site.id });
      if (this.d.onConnected) await this.d.onConnected(site).catch((e) => log("warn", "sandbox connect extras", { sandbox: sb.id, error: (e as Error).message }));
    },

    build: async (sb) => {
      const a = this.admin(sb);
      const site = this.d.sites.get(this.store.get(sb.id)!.siteId!)!;
      const bridge = new Bridge(site);
      await bridge.request("POST", "livecrafts/v1/build-mode", { json: { password: a.password, hours: 720 } });
      const m = this.d.motion?.() ?? { enabled: true, level: "standard", smoothScroll: false };
      await bridge.request("POST", "livecrafts/v1/motion", { json: { enabled: m.enabled, level: m.level === "off" ? "standard" : m.level, smooth: m.smoothScroll } }).catch(() => {});
      // The assistant deploys its own sandbox by itself: a pass for 7 days (renewed when it runs out).
      const made = await bridge.createDeployPass(a.password, "week", "Livecrafts sandbox");
      secrets.setDeployPass(site.id, { token: made.token, id: made.pass.id, expires: made.pass.expires });
    },
  };
}

export interface PluginRelease { version: string; channel: string; downloadUrl: string; lastUpdated: string; requires: string; requiresPhp: string }

/** What the update feed this backend follows offers right now (version, channel, where the zip is). */
export async function latestPluginRelease(f: typeof fetch = fetch): Promise<PluginRelease> {
  const feed = process.env.LC_PLUGIN_FEED || "https://project-in-progress.com/updates/staging/livecrafts.json";
  const r = await f(feed, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`The plugin update feed did not answer (HTTP ${r.status}).`);
  const meta: any = await r.json();
  const url = String(meta?.download_url ?? "");
  if (!/^https:\/\//.test(url)) throw new Error("The plugin update feed has no download address.");
  return { version: String(meta?.version ?? ""), channel: String(meta?.channel ?? ""), downloadUrl: url,
    lastUpdated: String(meta?.last_updated ?? ""), requires: String(meta?.requires ?? ""), requiresPhp: String(meta?.requires_php ?? "") };
}

/** The newest Livecrafts plugin zip from the update feed this backend follows. */
export async function latestPluginZip(f: typeof fetch = fetch): Promise<Buffer> {
  const { downloadUrl: url } = await latestPluginRelease(f);
  const res = await f(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Downloading the plugin failed (HTTP ${res.status}).`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1000 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error("The plugin download is not a zip file.");
  return buf;
}

/** What the app may see of a sandbox (never the administrator login). */
export function publicSandbox(sb: Sandbox) {
  return { ...sb, steps: SANDBOX_STEPS.map((s) => ({ ...s, state: sb.done.includes(s.id) ? "done" : sb.step === s.id ? (sb.status === "failed" ? "failed" : "running") : "waiting" })) };
}
