import { sandboxPreview } from "./draftPreview.js";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { JsonStore } from "../store.js";
import type { Site } from "../types.js";
import { siteBox, siteBoxInfo } from "../opencode/sandboxHost.js";
import { RUN_AS_LC, shQuote } from "../shellSandbox/index.js";
import { isSandboxWordPressSite, websiteSummary } from "./sandboxSite.js";
import { WP_SITE_PORT } from "./railwayRecipe.js";

/**
 * The agent's own website tools in a sandbox chat (registered on the chat's MCP endpoint, server.ts):
 *   create_website - makes the chat's website when the agent decides the request needs one: a fresh WordPress in its
 *                    own box (taken warm from the pool, sandboxPool.ts), returned as a short summary;
 *   list_websites  - this chat's website and the person's other websites;
 *   website        - its machine: status, start (wake), restart WordPress, stop (saved, once the reply ends).
 * Putting it on the person's screen (open, reload, close) is the existing show_in_workspace tool.
 */

export interface WebsiteToolDeps {
  siteId: string;
  sites: JsonStore<Site>;
  record: { start: (tool: string, input: unknown) => void; end: (tool: string, input: unknown, value: unknown, ok: boolean, error?: string) => void };
  /** Test hook: the box to use (default: the site's running box). */
  box?: typeof siteBox;
}

const text = (v: unknown, isError = false) => ({ content: [{ type: "text" as const, text: JSON.stringify(v) }], ...(isError ? { isError: true } : {}) });

export async function createWebsite(d: WebsiteToolDeps, args: { name?: string }) {
  const site = d.sites.get(d.siteId);
  if (!site || !isSandboxWordPressSite(site)) return { ok: false, error: "This chat already works on a connected website: there is nothing to make." };
  const box = await (d.box ?? siteBox)(d.siteId);
  if (!box) return { ok: false, error: "Your machine is not running right now. Answer the person, and try again on the next message." };
  const exec = (command: string, timeoutSec?: number) => box.provider.exec(box.sandboxId, command, timeoutSec);
  if (!site.build?.pending) {
    await box.wp.catch(() => {});
    return { ...(await websiteSummary(exec, d.sites.get(d.siteId) ?? site)), already: true, note: "This chat's website exists already (one website per chat): keep building on it." };
  }
  const name = String(args.name ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (name) d.sites.put({ ...site, name });
  const t0 = Date.now();
  let tries = 0;
  for (;;) {
    try {
      await (box.startWp ? box.startWp() : box.wp);
      break;
    } catch (e) {
      // One quick retry: most failures are a passing network or gateway error.
      if (++tries < 2 && box.startWp) { await new Promise((r) => setTimeout(r, 3000)); continue; }
      return { ok: false, error: `The website could not be made: ${(e as Error).message.slice(0, 300)}`, canRetry: !!box.startWp };
    }
  }
  const made = d.sites.get(d.siteId) ?? site;
  return { ...(await websiteSummary(exec, made)), seconds: Math.round((Date.now() - t0) / 100) / 10 };
}

export function listWebsites(d: WebsiteToolDeps) {
  const mine = d.sites.get(d.siteId);
  const others = d.sites.list().filter((s) => s.id !== d.siteId && !s.build?.pending).slice(0, 30)
    .map((s) => ({ name: s.name, url: s.url, kind: isSandboxWordPressSite(s) ? "sandbox website" : "connected WordPress site" }));
  return {
    ok: true,
    thisChat: mine?.build?.pending ? { made: false, note: "No website yet: create_website makes one." } : mine ? { made: true, name: mine.name, url: mine.url } : null,
    others,
    note: "You work on this chat's website only. To work on another one, the person opens a chat on it.",
  };
}

/** Restarts the site's PHP server in the box (same start as the first one; the logins exist already, so ~1 s). */
export const RESTART_WP = `pkill -f -- '[-]S 0.0.0.0:${WP_SITE_PORT}' >/dev/null 2>&1; sleep 0.5; `
  + `${RUN_AS_LC} sh -c ${shQuote(`LC_BOX_URL="$(cat /state/url 2>/dev/null)" nohup lc-wp up > /home/lc/wp.log 2>&1 &`)}; `
  + `for i in $(seq 1 300); do [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:${WP_SITE_PORT}/wp-login.php)" = 200 ] && echo UP && exit 0; sleep 0.1; done; echo NOT_READY; tail -20 /home/lc/wp.log`;

export type WebsiteAction = "status" | "start" | "restart" | "stop";

/** The website's machine, for the agent: what it is doing, and start / restart / stop. */
export async function websiteControl(d: WebsiteToolDeps & { wake?: (site: Site) => { ok: boolean; error?: string } }, args: { action?: WebsiteAction }) {
  const site = d.sites.get(d.siteId);
  if (!site || !isSandboxWordPressSite(site)) return { ok: false, error: "This chat works on a connected website: it has no machine of its own to control." };
  if (site.build?.pending) return { ok: false, error: "This chat has no website yet: create_website makes one." };
  const action = args.action ?? "status";
  const info = () => ({ name: site.name, url: site.url, ...siteBoxInfo(d.siteId) });
  if (action === "status") {
    return { ok: true, ...info(), note: "It sleeps after 30 min with no chat, visit or open Livecrafts tab (saved first; it comes back from that save on the next visit or message)." };
  }
  if (action === "start") {
    const box = await (d.box ?? siteBox)(d.siteId);
    if (!box) {
      const woke = d.wake?.(site) ?? { ok: false, error: "Waking is not available here." };
      if (!woke.ok) return { ok: false, error: woke.error };
    }
    const up = await (d.box ?? siteBox)(d.siteId);
    await up?.wp.catch(() => {});
    return { ok: true, ...info() };
  }
  const box = await (d.box ?? siteBox)(d.siteId);
  if (!box) return { ok: false, error: "The website's machine is not running: website start wakes it." };
  if (action === "restart") {
    const r = await box.provider.exec(box.sandboxId, RESTART_WP, 60);
    if (!/UP/.test(r.stdout)) return { ok: false, error: `WordPress did not come back: ${r.stdout.replace("NOT_READY", "").trim().slice(-400) || r.stderr.slice(0, 200)}` };
    box.lastUsed = Date.now();
    return { ok: true, restarted: true, ...info(), note: "WordPress restarted (PHP server; files and database kept). Reload pages to see it." };
  }
  if (action === "stop") {
    box.stopWhenFree = "the agent stopped it";
    return { ok: true, ...info(), note: "The machine is saved and stops once this reply ends (you run in it, so not before). The website keeps its address: a visit or the next message brings it back from the save." };
  }
  return { ok: false, error: `Unknown action ${action}: status, start, restart or stop.` };
}

export function registerWebsiteTools(mcp: McpServer, d: WebsiteToolDeps & { wake?: (site: Site) => { ok: boolean; error?: string } }) {
  mcp.registerTool("sandbox_preview", {
    description: "Get a verified 24-hour guest link for one unprotected sandbox draft page. Anyone with this link can view it. Never publish to resolve a 404.",
    inputSchema: { pageId: z.number().int().positive() },
  }, async ({ pageId }) => {
    const site = d.sites.get(d.siteId);
    const preview = site && await sandboxPreview(site, pageId).catch(() => undefined);
    return preview ? text({ preview, expiresInHours: 24 }) : text({ error: "Guest preview unavailable. Check draft status and retry. Do not share an admin link." }, true);
  });
  mcp.registerTool("create_website", {
    description: "Make this chat's website: a fresh, empty WordPress of its own in your sandbox (a few seconds), with Livecrafts, ACF and Elementor active and the Astra theme. "
      + "Call it when the request needs a website and the chat has none; one per chat (a second call returns the same one). Do not call it for questions. "
      + "Returns its address, wp-admin address, versions, theme and plugins. Then open it in your browser and build.",
    inputSchema: { name: z.string().describe("A short name for the website, from what it is for, e.g. 'Coffee shop'.") },
  }, async (args: any) => {
    d.record.start("create_website", args ?? {});
    const out = await createWebsite(d, args ?? {});
    d.record.end("create_website", args ?? {}, out, out.ok !== false, out.ok === false ? String((out as any).error) : undefined);
    return text(out, out.ok === false);
  });
  mcp.registerTool("website", {
    description: "This chat's website machine (the sandbox it runs in, which you also run in). action: status (running or not, minutes up, "
      + "minutes until it sleeps), start (wake it from its save if it is off, and wait), restart (restart WordPress's PHP server: after a fatal "
      + "error, a hung page, or a PHP setting change; files and database are kept), stop (save it and stop the machine once this reply ends: "
      + "the person asked, or the work is finished for a long time). To open, reload or close the person's view of it use show_in_workspace "
      + "(view preview / reload true / layout chat closes the pane).",
    inputSchema: { action: z.enum(["status", "start", "restart", "stop"]).describe("What to do") },
  }, async (args: any) => {
    d.record.start("website", args ?? {});
    const out = await websiteControl(d, args ?? {});
    d.record.end("website", args ?? {}, out, out.ok !== false, out.ok === false ? String((out as any).error) : undefined);
    return text(out, out.ok === false);
  });
  mcp.registerTool("list_websites", {
    description: "This chat's website (made or not yet) and the person's other websites (names and addresses). Read only.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => text(listWebsites(d)));
}
