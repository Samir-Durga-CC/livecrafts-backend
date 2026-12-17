import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { JsonStore } from "../store.js";
import type { Site } from "../types.js";
import { siteBox } from "../opencode/sandboxHost.js";
import { isSandboxWordPressSite, websiteSummary } from "./sandboxSite.js";

/**
 * The agent's own website tools in a sandbox chat (registered on the chat's MCP endpoint, server.ts):
 *   create_website - makes the chat's website when the agent decides the request needs one: a fresh WordPress in its
 *                    own box (taken warm from the pool, sandboxPool.ts), returned as a short summary;
 *   list_websites  - this chat's website and the person's other websites.
 * Putting it on the person's screen is the existing show_in_workspace tool.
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
  try {
    await (box.startWp ? box.startWp() : box.wp);
  } catch (e) {
    return { ok: false, error: `The website could not be made: ${(e as Error).message.slice(0, 300)}` };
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

export function registerWebsiteTools(mcp: McpServer, d: WebsiteToolDeps) {
  mcp.registerTool("create_website", {
    description: "Make this chat's website: a fresh, empty WordPress of its own in your sandbox (a few seconds), with Livecrafts, ACF and Elementor active. "
      + "Call it when the request needs a website and the chat has none; one per chat (a second call returns the same one). Do not call it for questions. "
      + "Returns its address, wp-admin address, versions, theme and plugins. Then open it in your browser and build.",
    inputSchema: { name: z.string().describe("A short name for the website, from what it is for, e.g. 'Coffee shop'.") },
  }, async (args: any) => {
    d.record.start("create_website", args ?? {});
    const out = await createWebsite(d, args ?? {});
    d.record.end("create_website", args ?? {}, out, out.ok !== false, out.ok === false ? String((out as any).error) : undefined);
    return text(out, out.ok === false);
  });
  mcp.registerTool("list_websites", {
    description: "This chat's website (made or not yet) and the person's other websites (names and addresses). Read only.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => text(listWebsites(d)));
}
