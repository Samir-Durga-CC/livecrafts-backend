import fs from "node:fs";
import { bridgeFor, WebBridge } from "./webBridge.js";
import { makeWebTools, webBrowser } from "./webTools.js";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { config } from "./config.js";
import { Bridge, htmlToText } from "./bridge.js";
import { FileStore } from "./files.js";
import { hostinger } from "./hostinger.js";
import { secrets } from "./secrets.js";
import { combineRemotes, pluginFiles, SiteFiles } from "./sitefiles.js";
import { analyzeDesign, inspectElement, readPage, screenshotPage } from "./browser.js";
import { APPROVAL_REQUIRED, makeTools } from "./tools.js";
import { BROWSER_TOOL_ACTIONS, INPUT_ACTIONS, browserPolicy } from "./browserPolicy.js";
import { Verifier } from "./verify.js";
import { Skills } from "./skills.js";
import { defaultSpeedRuns } from "./pagespeed.js";
import { loadImage } from "./vision.js";
import { JsonStore } from "./store.js";
import type { Site } from "./types.js";

/**
 * Livecrafts MCP Server (stdio):
 * Exposes all Livecrafts WordPress, Browser, PageSpeed, Plugin, File, Option, WP-REST, WP-CLI,
 * Figma, and URL-scraping tools to external MCP clients (Antigravity, Claude Code, Cursor, Codex).
 */

export function resolveMcpSite(argv = process.argv.slice(2)): Site {
  const envUrl = process.env.LC_SITE_URL?.trim();
  const envUser = process.env.LC_WP_USER?.trim();
  const envPass = process.env.LC_WP_APP_PASSWORD?.trim();
  if (envUrl && envUser && envPass) {
    return { id: process.env.LC_SITE_ID?.trim() || "mcp_env", name: new URL(envUrl).hostname, url: envUrl.replace(/\/+$/, ""), username: envUser, appPassword: envPass, createdAt: "" };
  }
  const argIdx = argv.indexOf("--site");
  const want = (argIdx !== -1 ? argv[argIdx + 1] : undefined) || process.env.LC_SITE_ID?.trim();
  const store = new JsonStore<Site>(path.join(config.dataDir, "sites"));
  const all = store.list();
  if (!all.length) {
    throw new Error("No WordPress site found. Set LC_SITE_URL, LC_WP_USER, LC_WP_APP_PASSWORD in env or connect a site in Livecrafts first.");
  }
  if (want) {
    const hit = all.find((s) => s.id === want || s.url === want.replace(/\/+$/, "") || s.name === want);
    if (!hit) throw new Error(`Site "${want}" not found in ${path.join(config.dataDir, "sites")}.`);
    return hit;
  }
  return all[0];
}

export interface LivecraftsMcpOptions {
  allowThemeWrites?: boolean;
  fullAccess?: boolean;
  allowCli?: boolean;
  role?: "owner" | "developer" | "client";
  files?: FileStore;
  browserKey?: string;
  ref?: string;
  onProgress?: (event: string, data: Record<string, unknown>) => void;
  onToolStart?: (toolName: string, input: any) => void;
  onToolEnd?: (toolName: string, input: any, result: any, ok: boolean, error?: string) => void;
  /**
   * Asked before EVERY tool call; the tool runs only on { ok: true }. For calls made on behalf of a chat this is the
   * backend's approval gate (JobRunner.gateToolCall): it may wait for the person's yes on an approval card.
   */
  gate?: (toolName: string, input: any) => Promise<{ ok: true } | { ok: false; error: string }>;
}

export function createLivecraftsMcpServer(site: Site, opts: LivecraftsMcpOptions = {}) {
  const server = new McpServer({ name: "livecrafts", version: "1.0.0" }, {
    instructions: 'For an explicit WordPress page clone use load_skill({"name":"clone"}), then clone_reference_page once with url and reason. Compare the draft preview with the original and repair that draft. For style inspiration use study_reference instead.',
  });
  const files = opts.files ?? new FileStore();
  const bridge = bridgeFor(site);
  const web = bridge instanceof WebBridge ? bridge : null; // an HTML website: its files as drafts, no WordPress
  const hg = secrets.hostingerToken() ? hostinger : null;
  const effFull = config.fullAccess || secrets.fullAccess();
  const fullAccess = opts.fullAccess ?? effFull;
  const allowCli = opts.allowCli ?? (config.allowCli || effFull);
  const allowThemeWrites = opts.allowThemeWrites ?? (config.allowThemeWrites || effFull);
  const remote = web ? null : combineRemotes(pluginFiles(bridge), hg ? hg.filesFor(site) : null);
  const siteFiles = !remote ? null : new SiteFiles({ siteId: site.id, siteUrl: site.url, remote, ref: () => opts.ref ?? "mcp", fullAccess });
  const skills = new Skills();
  const tok = () => bridge.previewToken().then((r) => r.token);
  const optTok = () => tok().catch(() => undefined);

  const browser = web ? webBrowser(web) : {
    inspect: async (a: any) => inspectElement(site.url, a, { preview: await optTok() }),
    screenshot: async (a: any) => screenshotPage(site.url, a, { preview: await optTok() }),
    design: async (a: any) => analyzeDesign(site.url, a, { preview: await optTok() }),
    read: async (a: any) => (a.view === "live" ? readPage(site.url, a) : readPage(site.url, a, { preview: await optTok() })),
  };

  const verifier = config.verifyChanges && !web
    ? new Verifier({
        siteUrl: site.url,
        previewToken: tok,
        liveText: async (url) => {
          const u = bridge.assertSameOrigin(url);
          u.searchParams.set("lcv", String(Date.now()));
          const res = await fetch(u, { signal: AbortSignal.timeout(config.bridgeTimeoutMs), redirect: "follow" });
          return htmlToText(await res.text());
        },
      })
    : null;

  const tools: Record<string, any> = (web ? makeWebTools.bind(null, web) : makeTools.bind(null, bridge))(files, {
    draftFiles: web ? (u: string) => web.draftAt(u) : undefined,
    siteFiles,
    allowThemeWrites,
    fullAccess,
    allowCli,
    hostinger: hg,
    browser,
    verifier,
    skills,
    planTool: false,
    layoutPicker: false,
    ref: () => opts.ref ?? "mcp",
    speed: defaultSpeedRuns(),
    siteId: site.id,
    siteUrl: site.url,
    role: opts.role ?? "owner",
    browserKey: opts.browserKey ?? site.id,
    // Browser tools ask browserPolicy as actor "mcp": a deny is refused here; needs_approval is left to the MCP
    // client, which asks its user because those tools are annotated as not read-only (below).
    actorKind: "mcp",
    onProgress: opts.onProgress,
  });

  // Skip interactive chat-only UI forms (ask_person / offer_layouts) when running as an MCP server.
  const skip = new Set(["ask_person", "offer_layouts", "propose_plan"]);
  const registeredNames: string[] = [];
  const needsApproval = new Set<string>(APPROVAL_REQUIRED);
  /** Browser tools: from the browser policy (only DOM reads and pictures are read-only). Other tools that ask in the chat: not read-only. */
  const toolAnnotations = (name: string) => {
    const action = BROWSER_TOOL_ACTIONS[name];
    if (action) {
      const p = browserPolicy({ kind: "mcp", role: opts.role ?? "owner" }, { url: site.url }, name, action, action === "navigate" ? { url: site.url } : {});
      return { readOnlyHint: p.readOnly, destructiveHint: INPUT_ACTIONS.has(action) };
    }
    return needsApproval.has(name) ? { readOnlyHint: false, destructiveHint: true } : undefined;
  };

  for (const [name, t] of Object.entries(tools)) {
    if (skip.has(name) || !t || typeof (t as any).execute !== "function") continue;
    registeredNames.push(name);
    server.registerTool(
      name,
      {
        description: String((t as any).description ?? name), inputSchema: (t as any).inputSchema,
        // The MCP client asks its user before tools that are not read-only. Every tool the chat asks approval for is
        // marked as such here too (browser input and browser_eval included), so no client treats it as a harmless read.
        ...(toolAnnotations(name) ? { annotations: toolAnnotations(name) } : {}),
      },
      async (args: any) => {
        opts.onToolStart?.(name, args ?? {});
        const allowed = opts.gate ? await opts.gate(name, args ?? {}) : { ok: true as const };
        const res = allowed.ok ? await (t as any).execute(args ?? {}, {}) : { ok: false, error: allowed.error };
        const ok = (res as any)?.ok !== false;
        opts.onToolEnd?.(name, args ?? {}, res, ok, ok ? undefined : String((res as any)?.error ?? ""));
        const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
          { type: "text", text: JSON.stringify(res, null, 2) },
        ];
        if (res && typeof res === "object" && typeof res.imageForModel === "string") {
          const img = loadImage(res.imageForModel, files);
          if ("data" in img) {
            content.push({ type: "image", data: Buffer.from(img.data).toString("base64"), mimeType: img.mediaType });
          }
        }
        return { content, isError: res?.ok === false };
      },
    );
  }

  return { server, registeredNames };
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url));
if (isMain) {
  const site = resolveMcpSite();
  const { server } = createLivecraftsMcpServer(site);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
