import type { JsonStore } from "../store.js";
import type { Site } from "../types.js";
import { RUN_AS_LC, shQuote, type ExecResult, type ShellSandbox } from "../shellSandbox/index.js";
import { registerWpSite, type BoxBridge } from "./register.js";
import { WP_SITE_PORT, wordpressTemplateNow } from "./railwayRecipe.js";
import type { SandboxWordPress } from "../opencode/sandboxHost.js";

/**
 * Starts the chat's WordPress inside its sandbox and makes it the chat's site.
 *
 * Runs while OpenCode starts (sandboxHost.ts `prepare`), so it adds no waiting. Steps:
 *   1. `lc-wp up` as user lc (the site is baked at /site; makes this box's logins, serves on :8080), and
 *   2. wait for it INSIDE the sandbox (fast, no routing involved), then read its logins from /state/box.json - one call;
 *   3. wait for the public https address to route;
 *   4. register / refresh the Livecrafts site with that address (build mode, motion, deploy pass).
 * The site's id stays the same between chats; only its address (a new sandbox, a new domain) and logins change.
 */

export interface SandboxSiteOptions {
  sandbox: ShellSandbox;
  exec: (command: string, timeoutSec?: number) => Promise<ExecResult>;
  sites: JsonStore<Site>;
  siteId: string;
  name: string;
  fetchImpl?: typeof fetch;
  bridge?: (site: Site) => BoxBridge;
  onLog?: (level: "info" | "warn" | "error", message: string) => void;
  /** Budgets in ms (tests shorten them). */
  limits?: { local?: number; public?: number };
}

export interface SandboxSiteResult { url: string; ms: { local: number; publicRoute: number; register: number; total: number }; notes: string[] }

export async function startSandboxSite(o: SandboxSiteOptions): Promise<SandboxSiteResult> {
  const t0 = Date.now();
  const f = o.fetchImpl ?? fetch;
  const base = o.sandbox.domains?.find((d) => d.port === WP_SITE_PORT)?.url?.replace(/\/+$/, "");
  if (!base) throw new Error("The sandbox came up without a public address for its WordPress site.");

  // 1+2. Start it and wait for it in ONE call (each call to the sandbox is a round trip to Railway): the loop runs there,
  // and ends when the site answers and this box's logins exist.
  const wait = Math.ceil((o.limits?.local ?? 60_000) / 1000);
  const start = `LC_BOX_URL=${shQuote(base)} nohup lc-wp up > /home/lc/wp.log 2>&1 &`;
  const ready = await o.exec(
    `${RUN_AS_LC} sh -c ${shQuote(start)}; for i in $(seq 1 ${wait * 10}); do [ -s /state/box.json ] && [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:${WP_SITE_PORT}/wp-login.php)" = 200 ] && cat /state/box.json && exit 0; sleep 0.1; done; echo NOT_READY; tail -20 /home/lc/wp.log`,
    wait + 20);
  let creds: { user: string; adminPassword: string; appPassword: string; secret?: string; deployPass?: { token: string; id: number; expires: string } };
  try { creds = JSON.parse(ready.stdout.trim()); if (!creds.appPassword) throw new Error("no logins"); }
  catch { throw new Error(`WordPress in the sandbox did not come up: ${ready.stdout.replace(/NOT_READY/, "").trim().slice(-400) || ready.stderr.slice(0, 300) || "no output"}`); }
  const t1 = Date.now();

  // 3. the public address routes after a few seconds
  const until = Date.now() + (o.limits?.public ?? 90_000);
  let last = "";
  for (let wait2 = 300; ; wait2 = Math.min(wait2 * 1.5, 3_000)) {
    try {
      const r = await f(`${base}/wp-login.php`, { redirect: "manual", signal: AbortSignal.timeout(8_000) });
      if (r.status === 200) break;
      last = `HTTP ${r.status}`;
    } catch (e) { last = (e as Error).message; }
    if (Date.now() > until) throw new Error(`The sandbox's WordPress is running but its public address ${base} did not answer (${last}).`);
    await new Promise((r) => setTimeout(r, wait2));
  }
  const t2 = Date.now();

  // 4. register
  const { site, notes } = await registerWpSite({
    sites: o.sites, siteId: o.siteId, name: o.name, url: base, user: creds.user, appPassword: creds.appPassword,
    adminPassword: creds.adminPassword, sandboxId: `wprw:${o.siteId}`, bridge: o.bridge, prepared: { secret: creds.secret, deployPass: creds.deployPass },
  });
  for (const n of notes) o.onLog?.("warn", `WordPress sandbox site: ${n}`);
  const t3 = Date.now();
  o.onLog?.("info", `WordPress ready at ${site.url} in ${((t3 - t0) / 1000).toFixed(1)}s (in the sandbox ${((t1 - t0) / 1000).toFixed(1)}s, public route ${((t2 - t1) / 1000).toFixed(1)}s, register ${((t3 - t2) / 1000).toFixed(1)}s)`);
  return { url: site.url, ms: { local: t1 - t0, publicRoute: t2 - t1, register: t3 - t2, total: t3 - t0 }, notes };
}

/** Is this site a WordPress that lives in the chat's sandbox? (site.build.sandboxId = "wprw:<id>") */
export const isSandboxWordPressSite = (site: Site) => !!site.build?.sandboxId?.startsWith("wprw:");

/** The sandbox host's WordPress option for this chat's site, or undefined for an ordinary site. */
export function sandboxWordPressFor(site: Site, sites: JsonStore<Site>, onLog?: SandboxSiteOptions["onLog"], onReady?: (url: string) => void,
  deps: Pick<SandboxSiteOptions, "fetchImpl" | "bridge" | "limits"> = {}): SandboxWordPress | undefined {
  if (!isSandboxWordPressSite(site)) return undefined;
  return {
    template: () => wordpressTemplateNow(), port: WP_SITE_PORT,
    start: async (c) => { const r = await startSandboxSite({ ...c, ...deps, sites, siteId: site.id, name: site.name, onLog }); onReady?.(r.url); return r; },
  };
}

/** The system prompt once the sandbox's WordPress is up: its real address in place of the old one, and in the note. */
export function withSandboxSiteUrl(system: string, oldUrl: string, url: string) {
  const out = oldUrl ? system.split(oldUrl.replace(/\/+$/, "")).join(url) : system;
  return out.split("{SITE_URL}").join(url);
}

/** Added to the agent's instructions when its site is the WordPress in its own sandbox. */
export const WP_SANDBOX_NOTE = "\n\nTHE SITE IS ON YOUR MACHINE: this site's WordPress is already installed and running inside your own sandbox "
  + "(folder /site, port 8080, SQLite database, build mode on). Active plugins: Livecrafts, Advanced Custom Fields (ACF) and Elementor; "
  + "add more with `lc-wp wp plugin install <slug> --activate`. Do NOT install or download WordPress, MySQL or a web server. "
  + "Its address in this chat is {SITE_URL} (a new address every chat; the livecraft_* tools already use it). "
  + "FIRST open {SITE_URL} in your browser (steel_browser_navigate): the person watches your browser live in the Browser pane, so that is "
  + "how they see the site. After each visible change, reload the page there and look at it before you say it is done. "
  + "WP-CLI for this site: `lc-wp wp <command>`. Build pages, themes and settings with the livecraft_* tools (they keep the history); "
  + "use your shell for files, images, plugins and checks.";
