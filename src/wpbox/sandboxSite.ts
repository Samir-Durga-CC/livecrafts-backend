import { newId, type JsonStore } from "../store.js";
import { secrets } from "../secrets.js";
import { parseModelSpec } from "../models.js";
import type { Site } from "../types.js";
import { RUN_AS_LC, shQuote, shellSandboxProvider, type ExecResult, type ShellSandbox } from "../shellSandbox/index.js";
import { registerWpSite, type BoxBridge } from "./register.js";
import { WP_SITE_PORT, prefixedRouterCommand, wordpressTemplateNow } from "./railwayRecipe.js";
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
  /**
   * The site's FIXED address (the site router's https://…/<siteId>, siteRouter.ts): WordPress is served under it and
   * the site is registered with it, so it never changes between sandboxes. Without one, the sandbox's own address.
   */
  fixedUrl?: string;
  /** The sandbox answers at its own address (the site router may send visits to it from now on). */
  onLocalReady?: (sandboxUrl: string) => void;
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
  const fixed = o.fixedUrl?.replace(/\/+$/, "");
  const prefix = fixed ? new URL(fixed).pathname.replace(/\/+$/, "") : "";
  const start = `LC_BOX_URL=${shQuote(fixed || base)} nohup lc-wp up > /home/lc/wp.log 2>&1 &`;
  const ready = await o.exec(
    `${fixed ? prefixedRouterCommand() + " && " : ""}${RUN_AS_LC} sh -c ${shQuote(start)}; for i in $(seq 1 ${wait * 10}); do [ -s /state/box.json ] && [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:${WP_SITE_PORT}/wp-login.php)" = 200 ] && cat /state/box.json && exit 0; sleep 0.1; done; echo NOT_READY; tail -20 /home/lc/wp.log`,
    wait + 20);
  let creds: { user: string; adminPassword: string; appPassword: string; secret?: string; deployPass?: { token: string; id: number; expires: string } };
  try { creds = JSON.parse(ready.stdout.trim()); if (!creds.appPassword) throw new Error("no logins"); }
  catch { throw new Error(`WordPress in the sandbox did not come up: ${ready.stdout.replace(/NOT_READY/, "").trim().slice(-400) || ready.stderr.slice(0, 300) || "no output"}`); }
  // Links saved in the content with an earlier sandbox's address (images, menus) now point at the fixed one.
  if (fixed) {
    const sr = `lc-wp wp search-replace ${shQuote("https://livecrafts-8080-[a-z0-9]+\\.up\\.railway\\.app")} ${shQuote(fixed)} --regex --regex-delimiter=@ --all-tables --skip-columns=guid --quiet`;
    await o.exec(`${RUN_AS_LC} sh -c ${shQuote(sr + " || true")}`, 120).catch(() => {});
  }
  const t1 = Date.now();

  // 3. the public address routes after a few seconds
  const until = Date.now() + (o.limits?.public ?? 90_000);
  let last = "";
  for (let wait2 = 300; ; wait2 = Math.min(wait2 * 1.5, 3_000)) {
    try {
      const r = await f(`${base}${prefix}/wp-login.php`, { redirect: "manual", signal: AbortSignal.timeout(8_000) });
      if (r.status === 200) break;
      last = `HTTP ${r.status}`;
    } catch (e) { last = (e as Error).message; }
    if (Date.now() > until) throw new Error(`The sandbox's WordPress is running but its public address ${base} did not answer (${last}).`);
    await new Promise((r) => setTimeout(r, wait2));
  }
  const t2 = Date.now();
  o.onLocalReady?.(base);

  // 4. register
  const { site, notes } = await registerWpSite({
    sites: o.sites, siteId: o.siteId, name: o.name, url: fixed || base, user: creds.user, appPassword: creds.appPassword,
    adminPassword: creds.adminPassword, sandboxId: `wprw:${o.siteId}`, bridge: o.bridge, prepared: { secret: creds.secret, deployPass: creds.deployPass },
  });
  for (const n of notes) o.onLog?.("warn", `WordPress sandbox site: ${n}`);
  const t3 = Date.now();
  o.onLog?.("info", `WordPress ready at ${site.url} in ${((t3 - t0) / 1000).toFixed(1)}s (in the sandbox ${((t1 - t0) / 1000).toFixed(1)}s, public route ${((t2 - t1) / 1000).toFixed(1)}s, register ${((t3 - t2) / 1000).toFixed(1)}s)`);
  return { url: site.url, ms: { local: t1 - t0, publicRoute: t2 - t1, register: t3 - t2, total: t3 - t0 }, notes };
}

/** The site's fixed address through the site router, when one is set up (secrets.siteRouterUrl). */
export function fixedSiteUrl(siteId: string): string | undefined {
  const r = (secrets.shellSandboxSettings().siteRouterUrl ?? "").trim().replace(/\/+$/, "");
  return /^https:\/\//.test(r) ? `${r}/${siteId}` : undefined;
}

/** Is this site a WordPress that lives in the chat's sandbox? (site.build.sandboxId = "wprw:<id>") */
export const isSandboxWordPressSite = (site: Site) => !!site.build?.sandboxId?.startsWith("wprw:");

/** The sandbox host's WordPress option for this chat's site, or undefined for an ordinary site. */
export function sandboxWordPressFor(site: Site, sites: JsonStore<Site>, onLog?: SandboxSiteOptions["onLog"], onReady?: (url: string) => void,
  deps: Pick<SandboxSiteOptions, "fetchImpl" | "bridge" | "limits"> = {}): SandboxWordPress | undefined {
  if (!isSandboxWordPressSite(site)) return undefined;
  return {
    template: () => wordpressTemplateNow(), port: WP_SITE_PORT,
    start: async (c) => {
      const now = sites.get(site.id) ?? site; // the agent may have named it since (create_website)
      const r = await startSandboxSite({ ...c, ...deps, sites, siteId: site.id, name: now.name, onLog, fixedUrl: fixedSiteUrl(site.id), onLocalReady: c.onLocalReady });
      const made = sites.get(site.id);
      if (made?.build?.pending) { const { pending: _, ...build } = made.build; sites.put({ ...made, build }); }
      onReady?.(r.url); return r;
    },
    deferStart: () => !!sites.get(site.id)?.build?.pending,
    // The site's WordPress (and the agent's files) carry over to the next chat: its sandbox disk is saved when a chat ends.
    keep: {
      key: site.id,
      disk: () => sites.get(site.id)?.build?.disk,
      saved: (name) => { const s = sites.get(site.id); if (s) sites.put({ ...s, build: { ...(s.build ?? { since: new Date().toISOString() }), disk: name } }); },
      live: () => sites.get(site.id)?.build?.live,
      setLive: (id) => { const s = sites.get(site.id); if (s) sites.put({ ...s, build: { ...(s.build ?? { since: new Date().toISOString() }), live: id } }); },
    },
  };
}

/** The system prompt once the sandbox's WordPress is up: its real address in place of the old one, and in the note. */
export function withSandboxSiteUrl(system: string, oldUrl: string, url: string) {
  const out = oldUrl ? system.split(oldUrl.replace(/\/+$/, "")).join(url) : system;
  return out.split("{SITE_URL}").join(url);
}

/**
 * How to build in the box (both notes below): page bodies with Elementor's own MCP tools, the rest of the site (header,
 * footer, menus, colours, fonts, buttons) with the Astra theme's own MCP tools. Both come from lc-wp-mcp.
 */
export const SITE_TOOLS_NOTE = " One independent website per chat. For two independent clones, explain that each needs a separate New website chat before changing anything. Never overwrite one with the other. For sandbox drafts use the returned temporary preview or call sandbox_preview with pageId, open it in the workspace and check the actual content before sharing. Never give preview=true links or publish to fix a preview. Anyone with the temporary link can view that page for 24 hours. If preview fails, report it." + " BEFORE DESIGNING a new site, page or section: livecraft_load_skill({\"name\": [\"frontend-design\", \"anti-slop\"]}) "
  + "(a Livecraft tool that returns the skill's text - not a skill, plugin or slash-command feature of your own program) "
  + "and decide palette, type and layout for THIS brief first, so it does not look AI-made; review your screenshots against "
  + "anti-slop before saying it is done. DESIGN TOOLS: the theme is Astra, and you have two sets of the site's own tools. "
  + "ELEMENTOR (the elementor server: elementor-create-page, elementor-get-widget-schemas, elementor-build-composition, "
  + "elementor-manage-elements, elementor-manage-global-variable, elementor-manage-classes, elementor-upload-media, "
  + "elementor-publish-document, elementor-manage-revisions to undo ...) builds PAGE BODIES: create the page, read the widget "
  + "schemas, build the composition, set elementor-update-page-settings {template: \"elementor_header_footer\", hide_title: \"yes\"} "
  + "(Astra's header and footer stay, the content goes edge to edge), then use sandbox_preview for a draft - a normal draft page shows \"not found\" to "
  + "visitors and in your browser. ASTRA (the astra server: astra-update-global-palette, astra-update-font-heading / -body, "
  + "astra-update-global-buttons, astra-update-header-builder and -design, astra-update-footer-builder and -design, "
  + "astra-update-site-title-logo, astra-update-container-layout, astra-update-post-meta for one page's own title and layout, "
  + "with astra-get-* and astra-list-* to read first) does the REST OF THE SITE: colours, fonts, buttons, header, footer and menus "
  + "placement. Set the palette and fonts first so pages and header/footer match, and check text contrast on dark backgrounds "
  + "(the site title and menu take palette colours). Header/footer with Elementor is Elementor Pro (not installed): do not "
  + "suggest buying it or Astra Pro. If the person wants a block theme instead (Twenty Twenty-Five), its pages use template "
  + "\"page-full-width\" and its header/footer are template parts (`lc-wp wp eval`); the astra tools then stop answering. "
  + "Only when asked to deploy to Hostinger, finish edits, call hostinger_prepare once and follow hostinger_status. Show the exact destination and direct the owner to the chat menu > Deploy to Hostinger for approval. "
  + "Only that owner workflow can approve a transfer. Never ask for an approval code in chat or claim a sandbox publish migrated the site.";

/**
 * Added instead of WP_SANDBOX_NOTE while the chat's website is not made yet: the agent decides whether the request
 * needs one, and makes it with create_website (a fresh WordPress in seconds).
 */
export const NO_WEBSITE_YET_NOTE = "\n\nNO WEBSITE YET: this chat has no website so far. You decide: if the request needs a website "
  + "(build, design, a page, a shop...), call livecraft_create_website with a short name (\"Coffee shop\") - it makes a fresh, empty "
  + "WordPress of its own in your sandbox in a few seconds and returns its address and setup. If the request is only a question, "
  + "just answer and make nothing. One website per chat. After making it, the site is on YOUR machine: folder /site, WP-CLI "
  + "`lc-wp wp <command>`, SQLite, Livecrafts + ACF + Elementor active, theme Astra; never install WordPress, MySQL or a web server. Open it "
  + "in your browser (steel_browser_navigate) - the person watches your browser live - and use livecraft_show_in_workspace "
  + "(view preview or browser) to put it on their screen. Build pages, themes and settings with the livecraft_* tools." + SITE_TOOLS_NOTE;

/** What the agent gets back from create_website: the website and its setup, read in one call to the box. */
export async function websiteSummary(exec: (command: string, timeoutSec?: number) => Promise<ExecResult>, site: Site) {
  const r = await exec(`${RUN_AS_LC} sh -c ${shQuote("cd /site && echo \"wp=$(wp core version 2>/dev/null)\"; echo \"php=$(php -r 'echo PHP_VERSION;')\"; echo \"theme=$(wp theme list --status=active --field=name 2>/dev/null)\"; echo \"plugins=$(wp plugin list --status=active --field=name 2>/dev/null | tr '\\n' ' ')\"")}`, 60).catch(() => null);
  const kv = Object.fromEntries((r?.stdout ?? "").split("\n").map((l) => l.split("=")).filter((x) => x.length >= 2).map(([k, ...v]) => [k.trim(), v.join("=").trim()]));
  const url = site.url.replace(/\/+$/, "");
  return {
    ok: true, siteId: site.id, name: site.name, url, adminUrl: `${url}/wp-admin/`,
    wordpress: kv.wp || undefined, php: kv.php || undefined, theme: kv.theme || undefined, plugins: kv.plugins ? kv.plugins.split(/\s+/).filter(Boolean) : undefined,
    files: "/site", wpCli: "lc-wp wp <command>", database: "SQLite",
    logins: "Handled by Livecraft: the livecraft_* tools act as the site's admin, and wp-admin sign-in is never needed from you.",
    next: "Open url in your browser (steel_browser_navigate), and livecraft_show_in_workspace {view: \"browser\"} so the person sees it. Then build.",
  };
}

/** Added to the agent's instructions when its site is the WordPress in its own sandbox. */
export const WP_SANDBOX_NOTE = "\n\nTHE SITE IS ON YOUR MACHINE: this site's WordPress is already installed and running inside your own sandbox "
  + "(folder /site, port 8080, SQLite database, build mode on). Active plugins: Livecrafts, Advanced Custom Fields (ACF) and Elementor; theme: Astra; "
  + "add more with `lc-wp wp plugin install <slug> --activate`. Do NOT install or download WordPress, MySQL or a web server. "
  + "Its address is {SITE_URL} (the livecraft_* tools already use it). "
  + "Any other up.railway.app address earlier in this conversation was an earlier start of this sandbox and no longer answers: "
  + "never open it, and if the person names one, use {SITE_URL} instead without checking the old one. "
  + "FIRST open {SITE_URL} in your browser (steel_browser_navigate): the person watches your browser live in the Browser pane, so that is "
  + "how they see the site. After each visible change, reload the page there and look at it before you say it is done. "
  + "WP-CLI for this site: `lc-wp wp <command>`. Build pages, themes and settings with the livecraft_* tools (they keep the history); "
  + "use your shell for files, images, plugins and checks. This WordPress and your files are kept between messages and chats "
  + "(the sandbox is saved when you finish), so build on what is there. If the person wants a brand-new empty WordPress, "
  + "tell them to start a New website chat." + SITE_TOOLS_NOTE;

// ---- choosing it for a chat ---------------------------------------------------------------------------------------

/** Providers the sandbox's model relay can reach (opencode/llmRelay.ts). */
const RELAY_PROVIDERS = new Set(["openai", "anthropic", "openrouter", "groq"]);

/** Can a chat get a WordPress in its sandbox here? Railway is set up and the sandbox can call this backend back (https). */
export function sandboxWordPressAvailable(): boolean {
  return !!shellSandboxProvider() && /^https:\/\//.test((secrets.shellSandboxSettings().publicUrl ?? "").trim());
}

/** The chat's model as the sandbox coding agent runs it ("gpt-5.5" -> "opencode:openai/gpt-5.5"); null if it cannot. */
/**
 * "claudecode:<model>" when this chat runs Claude Code in the site's sandbox: the person picked a Claude Code model
 * (claudecli:opus), or Claude Code is the sandbox agent on this server (then the picked Claude model, else the setting's).
 */
export function claudeCodeModelFor(spec: string): string | null {
  if (spec.startsWith("codexcli:")) return null;
  if (spec.startsWith("claudecode:")) return spec;
  if (spec.startsWith("claudecli:")) return `claudecode:${spec.slice("claudecli:".length) || "sonnet"}`;
  const s = secrets.shellSandboxSettings();
  if (s.sandboxAgent !== "claude-code") return null;
  const m = /^anthropic:(claude-[\w.-]+)$/.exec(spec);
  return `claudecode:${m ? m[1] : s.claudeModel || "sonnet"}`;
}

/**
 * Does a chat with no website get one in the sandbox? When sandboxes are set up and the chat's model can run there:
 * as OpenCode (OpenAI, Anthropic... API models) or as Claude Code (claudecli:*, or any model when Claude Code is the
 * sandbox agent here).
 */
export function newWebsiteInSandbox(model: string): boolean {
  return sandboxWordPressAvailable() && !!(model.startsWith("codexcli:") || sandboxEngineModel(model) || claudeCodeModelFor(model));
}

export function sandboxEngineModel(spec: string): string | null {
  if (spec.startsWith("opencode:")) return spec;
  const m = parseModelSpec(spec);
  return RELAY_PROVIDERS.has(m.provider) ? `opencode:${m.provider}/${m.model}` : null;
}

/**
 * The model a chat runs with: on a site whose WordPress lives in the sandbox, always the sandbox coding agent (its
 * WordPress, shell and browser are there), on the model the person picked. Says plainly when that cannot work.
 */
export function chatModelFor(site: Site, spec: string): string {
  if (!isSandboxWordPressSite(site)) return spec;
  if (!sandboxWordPressAvailable()) throw new Error("This website's WordPress runs in a sandbox, but sandboxes are not set up on this server: save a Railway token, environment and this server's public https address (PUT /integrations/shell-sandbox).");
  // Codex stays on the connected machine and uses Livecrafts tools against the sandbox.
  if (spec.startsWith("codexcli:")) return spec;
  // Claude Code in the sandbox: when it is the sandbox agent, or when the person picked a Claude Code model.
  const cc = claudeCodeModelFor(spec);
  if (cc) return cc;
  const oc = sandboxEngineModel(spec);
  if (!oc) throw new Error(`This website's WordPress runs in a sandbox, and the model "${spec}" cannot run there. Pick an OpenAI, Anthropic, OpenRouter or Groq model.`);
  return oc;
}

/**
 * A name for a new website from the chat's first message, so every new website is told apart in the sidebar and the
 * site switcher ("Coffee shop" for "Make a one-page website for a coffee shop, then..."), instead of all being
 * "New website". Falls back to the first words, then to "New website".
 */
export function siteNameFromPrompt(prompt: string): string {
  const p = String(prompt ?? "").replace(/\s+/g, " ").trim();
  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
  const clean = (t: string) => t.split(/,|\.|;|!|\?| then | and then | with | that | which /i)[0].replace(/^(an?|the|my|our)\s+/i, "").trim();
  const m = /\b(?:web ?site|site|page|landing page|store|shop|blog|portfolio)\s+(?:for|about|of)\s+(.+)/i.exec(p);
  const named = m ? clean(m[1]) : "";
  if (named && named.split(" ").length <= 6) return cap(named).slice(0, 60);
  const words = clean(p.replace(/^(please\s+)?(make|build|create|design|set up|start)\s+(me\s+)?/i, "")).split(" ").slice(0, 5).join(" ");
  return words ? cap(words).slice(0, 60) : "New website";
}

/** A new site whose WordPress starts with each sandbox chat (the address is set when it comes up). */
export function newSandboxWordPressSite(sites: JsonStore<Site>, name = "New website", o: { pending?: boolean } = {}): Site {
  const id = newId("site");
  const now = new Date().toISOString();
  const site: Site = {
    // With the site router the address is known now and never changes (it shows "starting" until the sandbox is up).
    id, name: name.trim().slice(0, 60) || "New website", url: fixedSiteUrl(id) ?? "https://sandbox-pending.invalid", username: "lc", appPassword: "pending",
    createdAt: now, build: { sandboxId: `wprw:${id}`, since: now, ...(o.pending ? { pending: true } : {}) },
  };
  sites.put(site);
  return site;
}
