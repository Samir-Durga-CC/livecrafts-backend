import { previewTarget, resolvePreview } from "./wpbox/draftPreview.js";
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import nodeCrypto from "node:crypto";
import { migration, receiveMigration } from "./hostingerMigration.js";
import fs from "node:fs";
import sharp from "sharp";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { JsonStore, newId } from "./store.js";
import { FileStore, attachmentKind } from "./files.js";
import { Bridge, BridgeError } from "./bridge.js";
import { pluginJobs } from "./pluginJobs.js";
import { readSectionUses, recordSectionUse, sectionUsageReport } from "./sections/usage.js";
import { SectionError, addSection, catalogue, cleanLayout, mergeLayout, pageInfo, previewDocument, siteLook, syncSiteContainer, type SiteLayout } from "./sections/place.js";
import { buildAgent } from "./agent.js";
import { JobRunner } from "./jobs.js";
import type { Job, Site } from "./types.js";
import { hostinger, type HostingerHealth } from "./hostinger.js";
import { secrets, type ProviderId } from "./secrets.js";
import { PROVIDERS, providerStatus, testModel } from "./models.js";

/**
 * The Integrations routes come straight from the provider list, so adding a provider in models.ts is all it takes:
 * the hand-written list that used to be here was a second place to forget.
 */
const SETTABLE = PROVIDERS.filter((p) => !p.needsNoKey).map((p) => p.id).join("|");
const PROVIDER_RE = new RegExp(`^/integrations/models/(${SETTABLE})$`);
const PROVIDER_MODELS_RE = new RegExp(`^/integrations/models/(${PROVIDERS.map((p) => p.id).join("|")})/models$`);
/**
 * The site look (brand, ink, fonts) the section previews use. Reading it costs a round trip to WordPress - about
 * 700ms - while drawing a preview from it takes about 15ms, so it is remembered per site and primed the moment the
 * gallery opens. A kit's colours and fonts change rarely; half an hour of memory is not a stale preview.
 */
const sectionLooks = new Map<string, { at: number; value: Awaited<ReturnType<typeof siteLook>> }>();
const sectionLooksBusy = new Map<string, Promise<Awaited<ReturnType<typeof siteLook>>>>();
import { codexCliStatus } from "./codexCli.js";
import { claudeCliStatus } from "./claudeCli.js";
import { connector } from "./connector.js";
import { deploySite, deployState, revokeDeployPass } from "./deploy.js";
import { accounts, overLimit } from "./accounts.js";
import { AUTH_PUBLIC_ROUTES, CLIENT_EXTRA_ROUTES, handleAccountRoutes } from "./adminRoutes.js";
import { handleProjectRoutes } from "./projectRoutes.js";
import { handleDocumentRoutes } from "./documentRoutes.js";
import { handleBoardRoutes } from "./boardRoutes.js";
import { handleAutopilotRoutes } from "./autopilotRoutes.js";
import { handleWpboxRoutes } from "./wpboxRoutes.js";
import { handleSkillRoutes } from "./skillRoutes.js";
import { autopilot } from "./autopilot.js";
import { board } from "./board.js";
import { inputDetail } from "./runView.js";
import { documents, extractText } from "./documents.js";
import { defaultProjectId, projects } from "./projects.js";
import { diffOf } from "./changes.js";
import { callerName, canUseJob, canUseSite, isStaff, verifyWidgetToken, type Caller } from "./auth.js";
import { DEFAULT_WORKSPACE, wsContext } from "./workspaceContext.js";
import { workspaces } from "./workspaces.js";
import { actorOf, handleWorkspaceRoutes } from "./workspaceRoutes.js";
import { followLog, log, usageMonths, usageReport } from "./usage.js";
import { eyes } from "./eyes.js";
import { assistantSettings, forgetAssistantSettings } from "./persona.js";
import { analyzeDesign, closeBrowser, switchSteel, getInteractiveSessionInfo, screenshotPath, siteThumbnail, subscribeBrowserStream } from "./browser.js";
import { BrowserApprovalRequired, runBrowserAction } from "./browserActions.js";
import { BrowserPolicyError, type BrowserAction } from "./browserPolicy.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createLivecraftsMcpServer } from "./mcpServer.js";
import { MCP_PRESETS, testMcpServer } from "./mcpClients.js";
import { steelConfig, steelHealth, steelOptions } from "./steel.js";
import { latestPluginRelease, latestPluginZip } from "./sandbox.js";
import { browserError, browserState, checkBrowser, markBrowser, scrub, wpAdmin, type WpMessage } from "./wpadmin.js";
import { snapshotPage } from "./browser.js";
import { fitFromDesign } from "./library/templates.js";
import { speak, siteWordsFromMap, transcribe, voiceInfo } from "./voice.js";
import { Dictation, DICTATE_RATE, dictateModel } from "./dictation.js";
import { voiceSession } from "./sessions.js";
import { passFrom } from "./opencode/sandboxAuth.js";
import { z } from "zod";
import { registerWebsiteTools } from "./wpbox/agentTools.js";
import { startSandboxPool } from "./opencode/sandboxPool.js";
import { ensureSandboxImage, SANDBOX_OC_PORT, siteBoxInfo } from "./opencode/sandboxHost.js";
import { isSandboxWordPressSite } from "./wpbox/sandboxSite.js";
import { WP_SITE_PORT, wordpressTemplateNow } from "./wpbox/railwayRecipe.js";
import { handleLlmRelay, LLM_RELAY_PREFIX } from "./opencode/llmRelay.js";
import { handleSiteRouterLookup, SITE_ROUTER_PREFIX, wakeSandboxSite } from "./wpbox/siteRouter.js";
import { relayCdp, signInManagedWordPress, requestSandboxSignIn, SANDBOX_PANE_TYPES, sandboxBrowserActive, sandboxPane, watchSandboxBrowser } from "./opencode/cdpRelay.js";
import { connectSandboxCdp } from "./steel.js";
import { shellSandboxProvider } from "./shellSandbox/index.js";
import { createSession as createRealtimeSession, realtimeAvailable, realtimeModel, realtimeVoice } from "./realtime.js";
import { bridgeFor, configureWebBridge, forgetWebSite, WebBridge } from "./webBridge.js";
import { handleWebPreview, webPage } from "./webPreview.js";
import { centralKit } from "./centralAgent.js";
import { asSite, checkWebSite, everySite, findSite, isWeb, webAddress, webSiteStore, type WebCheckDeps, type WebSite } from "./webSites.js";
import { assertPublic as assertPublicHost } from "./net.js";
import { defaultSpeedRuns, needsLocalRun, runSummary, runView, sameHost, type SpeedDevice, type SpeedRuns } from "./pagespeed.js";

export function createApp(runner: JobRunner, sites: JsonStore<Site>, files: FileStore, opts: { speed?: SpeedRuns; web?: WebCheckDeps } = {}) {
  const internalMcpToken = nodeCrypto.randomBytes(24).toString("hex");
  runner.internalMcpToken = internalMcpToken;
  /** What the Section Gallery measured on each site (content box, theme container class, brand). */
  const sectionLayouts = new JsonStore<{ id: string; layout: SiteLayout; at: string }>(path.join(config.dataDir, "section-layouts"));
  const speed = opts.speed ?? defaultSpeedRuns();
  // The central agent (one conversation over every website): its tools read the same stores as these routes.
  const central = centralKit({ runner, sites, speed, web: opts.web });
  runner.central = (job) => central.forRun(job);
  /** Websites that are not WordPress (webSites.ts): picture, uptime and speed only. */
  const webSites = webSiteStore();
  /** Every website, WordPress or not, for what works on both. `sites` alone = WordPress only. */
  const anySite = { get: (id: string) => findSite(sites, id), list: () => everySite(sites) };
  // Workspaces (workspaces.ts): loaded once; every site saved joins the workspace it was made in, a deleted one leaves it.
  const workspacesReady = workspaces.ensure({ accounts: accounts.list(), sites: everySite(sites) });
  // Every error the server logs becomes a failure of the workspace it happened in (the owner's Resources page, notifications).
  followLog((row) => {
    if (row.level !== "error") return;
    const { msg, level: _l, at: _a, site, job, error, ...rest } = row as Record<string, any>;
    wsContext.reportFailure({ kind: "error", title: String(msg ?? "Error").slice(0, 160), detail: String(error ?? (Object.keys(rest).length ? JSON.stringify(rest) : "")).slice(0, 600), siteId: typeof site === "string" ? site : undefined, jobId: typeof job === "string" ? job : undefined });
  });
  for (const st of [sites, webSites] as JsonStore<{ id: string; url: string }>[]) {
    if ((st as any).__ws) continue;
    (st as any).__ws = true;
    const put = st.put.bind(st), putSoon = st.putSoon.bind(st), del = st.delete.bind(st);
    st.put = (r) => { const out = put(r); workspaces.sawSite(out); return out; };
    st.putSoon = (r) => { const out = putSoon(r); workspaces.sawSite(out); return out; };
    st.delete = (id) => { del(id); workspaces.forgetSite(id); };
  }
  configureWebBridge({ skipHostCheck: opts.web?.skipHostCheck, fetchImpl: opts.web?.fetchImpl, remoteFor: opts.web?.remoteFor });
  const publicWebSite = (s: WebSite) => ({ kind: "web" as const, id: s.id, name: s.name, url: s.url, username: "", createdAt: s.createdAt, hosting: s.hosting ? { provider: "hostinger" as const, domain: s.hosting.domain } : null });
  const publicSite = (s: Site) => ({ sandbox: !!s.build?.sandboxId?.startsWith("wprw:"), id: s.id, name: s.name, url: s.url, username: s.username, createdAt: s.createdAt, hosting: s.hosting ?? null }); // never expose the password
  let lastHealth: HostingerHealth | null = null;
  const checkHostinger = async () => (lastHealth = await hostinger.health());
  /** Find the site's folder on Hostinger. Best effort: the site still works for content edits without it. */
  const linkSite = async (site: Site): Promise<string | null> => {
    if (!secrets.hostingerToken()) return "Hostinger is not connected.";
    try {
      const p = await hostinger.findPlacement(site.url);
      if (!p) return "This site was not found on the connected Hostinger account.";
      site.hosting = p;
      sites.put(site);
      return null;
    } catch (e) { return (e as Error).message; }
  };
  const publicJob = (j: Job) => ({ id: j.id, siteId: j.siteId, projectId: j.projectId ?? (j.siteId ? defaultProjectId(j.siteId) : ""), prompt: j.prompt, title: j.origin?.title ?? board.originForJob(j.id)?.title ?? j.title, origin: j.origin ?? board.originForJob(j.id) ?? null, status: j.status, pending: j.pending, result: j.result, error: j.error, createdAt: j.createdAt, updatedAt: j.updatedAt, lastEventSeq: j.events.at(-1)?.seq ?? 0, changes: j.changes ?? [],
    approvalMode: j.approvalMode ?? "every", model: j.model ?? null, layoutPicker: j.layoutPicker !== false, requestSeq: j.requestSeq ?? 1, pageUrl: j.pageUrl ?? null, actor: j.actor ?? null, usage: j.usage ?? null,
    plan: j.plan && j.plan.requestId === (j.requestSeq ?? 1) ? j.plan : null, runStartedAt: j.runStartedAt ?? null, activity: activityOf(j),
    scope: j.scope ?? null, parentJobId: j.parentJobId ?? null, waitingFor: j.waitingFor ?? null, workspaceId: j.workspaceId });
  /** What a busy chat is doing this moment (the newest tool still running), for the background list. */
  const activityOf = (j: Job): { tool: string; detail?: string; since: string } | null => {
    if (j.status !== "running") return null;
    for (let i = j.events.length - 1; i >= Math.max(0, j.events.length - 40); i--) {
      const e = j.events[i];
      if (e.type === "tool_end" || e.type === "text" || e.type === "status") return null;
      if (e.type === "tool_start") return { tool: String(e.data.tool ?? ""), detail: inputDetail(e.data.input), since: e.ts };
    }
    return null;
  };
  /** Fetch the site secret its widget tokens are signed with (needs an administrator's Application Password). */
  const connectWidget = async (site: Site): Promise<string | null> => {
    try { const c = await new Bridge(site).connect(); secrets.setSiteSecret(site.id, c.secret); log("info", "site connected", { site: site.id, url: site.url, plugin: c.version }); return null; }
    catch (e) { log("warn", "site secret not available", { site: site.id, error: (e as Error).message }); return `The chat widget cannot sign in people on this site yet: ${(e as Error).message} (connect with an administrator's Application Password and Livecrafts 0.10+).`; }
  };
  const sameSite = (a: string, b: string) => a.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "").toLowerCase() === b.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "").toLowerCase();
  /**
   * Tickets for the browser pane's socket. A WebSocket cannot carry the Authorization header, so the pane first asks
   * for a ticket over plain HTTP (where the caller is checked), then opens the socket with it: one use, 30 seconds,
   * for that one chat.
   */
  const browserTickets = (() => {
    const all = new Map<string, { jobId: string; control: boolean; until: number }>();
    return {
      issue(jobId: string, control: boolean) {
        const now = Date.now();
        for (const [k, t] of all) if (t.until < now) all.delete(k);
        const id = nodeCrypto.randomBytes(18).toString("base64url");
        all.set(id, { jobId, control, until: now + 30_000 });
        return id;
      },
      take(id: string, jobId: string) {
        const t = all.get(id);
        all.delete(id);
        return t && t.jobId === jobId && t.until >= Date.now() ? t : null;
      },
    };
  })();
  const requestOpts = (b: any, caller: Caller) => ({
    approvalMode: b.approvalMode, model: typeof b.model === "string" ? b.model.trim() : undefined, kind: ["new", "note", "edit"].includes(b.kind) ? b.kind : undefined,
    layoutPicker: b.layoutPicker === false ? false : undefined,
    pageUrl: typeof b.pageUrl === "string" && /^https?:\/\//.test(b.pageUrl) ? b.pageUrl : undefined,
    voice: b.voice === true,
    actor: caller.via === "widget" ? { token: caller.token, name: caller.user.name, login: caller.user.login } : undefined,
    account: caller.via === "account" ? { id: caller.account.id, name: caller.account.name } : undefined,
    projectId: typeof b.projectId === "string" ? b.projectId : undefined,
    // The assistant's own wp-admin browser acts as the site's Livecrafts administrator, so a widget editor gets it
    // only when they may deploy (publish) anyway. Staff and client accounts may: every live save still asks them.
    wpAdmin: caller.via !== "widget" || caller.user.deploy === true,
  });
  // What the chat inside the WordPress widget may call (with its signed per-person token).
  /**
   * What the widget's own token may call. Both template routes are read-only and were added for the layout
   * picker: the person in the widget is a signed-in editor of this site, the list only names templates and the
   * pages they are already on, and the render route returns a template filled with SAMPLE content, never theirs.
   */
  /** The site's look, from memory when it is there, and never fetched twice at once while the gallery opens. */
  /**
   * The site's brand as its own buttons show it, for the Section Gallery. The plugin measures it on the page
   * (lc:measure, 0.24+); an older plugin never answers, and the gallery then had no brand at all - so every section
   * fell back to Elementor's global Accent, which on a kit nobody customised is Elementor's own default green. On a
   * navy-blue site that is a green section. So when nothing was measured, the backend looks at the home page in its
   * own browser, once per site, and keeps what it found with the rest of the site's layout.
   */
  const brandBusy = new Map<string, Promise<SiteLayout | null>>();
  // A host's bot protection can show the server's browser a "checking your browser" page instead of the site. That
  // does not get better by asking again on every gallery open, and each try starts a browser - so a failure is
  // remembered for half an hour. The plugin's own measurement (in the person's browser) still fills it in.
  const brandFailed = new Map<string, number>();
  const ensureBrand = async (site: Site): Promise<SiteLayout | null> => {
    const saved = sectionLayouts.get(site.id)?.layout ?? null;
    if (saved?.brand) return saved;
    if (Date.now() - (brandFailed.get(site.id) ?? 0) < 30 * 60_000) return saved;
    const inflight = brandBusy.get(site.id);
    if (inflight) return inflight;
    const p = (async () => {
      const design = await analyzeDesign(site.url, { url: site.url + "/", device: "desktop" }).catch((e) => {
        log("warn", "could not measure the site's brand in the server's browser", { site: site.id, error: String((e as Error).message).slice(0, 160) });
        return null;
      });
      const { fit } = fitFromDesign(design as any);
      if (!fit.brand) { brandFailed.set(site.id, Date.now()); return saved; }
      const radius = parseFloat(String(fit.radius ?? ""));
      const layout = mergeLayout(saved, cleanLayout({ brand: { color: fit.brand, radius: Number.isFinite(radius) ? radius : undefined } }));
      if (layout) {
        sectionLayouts.put({ id: site.id, layout, at: new Date().toISOString() });
        log("info", "section brand measured from the site's buttons", { site: site.id, brand: layout.brand?.color });
      }
      return layout;
    })().finally(() => brandBusy.delete(site.id));
    brandBusy.set(site.id, p);
    return p;
  };

  const lookFor = async (siteId: string, b: Bridge) => {
    const hit = sectionLooks.get(siteId);
    if (hit && Date.now() - hit.at < 30 * 60_000) return hit.value;
    const inflight = sectionLooksBusy.get(siteId);
    if (inflight) return inflight;
    const p = siteLook(b)
      .then((value) => { sectionLooks.set(siteId, { at: Date.now(), value }); return value; })
      .finally(() => sectionLooksBusy.delete(siteId));
    sectionLooksBusy.set(siteId, p);
    return p;
  };

  /** Answered without LC_API_TOKEN: the app asks /health whether it needs a token, and the connector program is only code. */
  const PUBLIC_ROUTES = new Set(["GET /health", "GET /connector.mjs", "GET /integrations/connector/script", ...AUTH_PUBLIC_ROUTES]);
  const rootKeyMatches = (t: string) => { const a = Buffer.from(t), b = Buffer.from(config.apiToken); return !!config.apiToken && a.length === b.length && nodeCrypto.timingSafeEqual(a, b); };
  const WIDGET_ROUTES = /^(GET \/(health|sites|models|models\/usage|voice)|POST \/sites|POST \/voice\/(transcribe|speak|realtime\/session)|GET \/voice\/stream|GET \/sites\/[\w-]+\/(assistant|eyes|media|terms|pagespeed|templates|templates\/render|sections|sections\/preview)|POST \/sites\/[\w-]+\/sections\/(add|site)|(POST \/sites\/[\w-]+\/pagespeed|GET \/sites\/[\w-]+\/pagespeed\/speed_[a-f0-9]+|PUT \/sites\/[\w-]+\/pagespeed\/speed_[a-f0-9]+\/fix|GET \/sites\/[\w-]+\/plugins(\/(history|versions|jobs\/plj_[a-f0-9]+))?|POST \/sites\/[\w-]+\/plugins\/(update|rollback))|POST \/sites\/[\w-]+\/eyes\/eye_[a-f0-9]+|POST \/files|GET \/(files|screens)\/[\w-]+|GET \/jobs|POST \/jobs|(GET|DELETE) \/jobs\/[\w-]+|POST \/jobs\/[\w-]+\/(messages|ask|approvals|stop|resume|browser\/(ticket|open|admin))|PUT \/jobs\/[\w-]+\/approval-mode|GET \/jobs\/[\w-]+\/(events|changes\/lc_\d+\/diff)|POST \/jobs\/[\w-]+\/(changes\/lc_\d+\/revert|requests\/\d+\/revert))$/;

  async function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
    const chunks: Buffer[] = []; let size = 0;
    for await (const c of req) { size += (c as Buffer).length; if (size > limit) throw Object.assign(new Error("Body too large"), { status: 413 }); chunks.push(c as Buffer); }
    return Buffer.concat(chunks);
  }
  const readJson = async (req: http.IncomingMessage) => { const b = await readBody(req, 1_000_000); return b.length ? JSON.parse(b.toString("utf8")) : {}; };
  const send = (res: http.ServerResponse, status: number, body: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };

  // Builds the "what the user attached / is looking at" lines that go in front of the prompt.
  function contextFor(b: any): string | undefined {
    const ctx: string[] = [];
    if (b.pageUrl) ctx.push(`The user is looking at: ${b.pageUrl}`);
    if (b.selectedTarget) ctx.push(`The user selected this element (target id): ${b.selectedTarget}`);
    if (typeof b.extraContext === "string" && b.extraContext.trim()) ctx.push(b.extraContext.trim().slice(0, 6000)); // e.g. the element picked in the widget
    if (Array.isArray(b.fileIds) && b.fileIds.length) {
      const names = b.fileIds.map((id: string) => { try { return `${id} (${files.read(String(id)).meta.filename})`; } catch { return String(id); } });
      ctx.push(`The user attached image file(s): ${names.join(", ")}. You can see them below. To put one on the site, upload it with upload_media_from_chat.`);
    }
    return ctx.join("\n") || undefined;
  }
  const fileIdsOf = (b: any): string[] => (Array.isArray(b.fileIds) ? b.fileIds.map(String) : []);

  /**
   * Read the site ONCE for a voice session: status, notes and the page map, in parallel, into the session's cache
   * (sessions.ts). Every turn of that session then starts with all three in hand instead of fetching them again,
   * and the page map also gives the vocabulary hint the realtime engine needs to hear the site's own names.
   * Best effort: a site that cannot be reached must not stop the voice from starting.
   */
  async function warmVoiceSession(site: Site, pageUrl?: string): Promise<string> {
    const cache = voiceSession(site.id, pageUrl);
    const bridge = new Bridge(site);
    const url = pageUrl || bridge.homeUrl;
    const [map] = await Promise.all([
      cache.get(`map:${url}:draft`, () => bridge.map({ url, view: "draft" })).catch(() => null),
      cache.get("status", () => bridge.status()).catch(() => null),
    ]);
    const post = Number((map as any)?.post?.id) || undefined;
    await cache.get(`notes:${post ?? ""}`, () => bridge.notes(post)).catch(() => null);
    return map ? siteWordsFromMap(map) : "";
  }

  // The chat UI is a static React build in web/dist, served from the same origin (so no CORS, and the plugin can iframe it).
  const webRoot = path.resolve(process.cwd(), "web", "dist");
  const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".woff2": "font/woff2", ".map": "application/json" };
  function serveStatic(pathname: string, res: http.ServerResponse): boolean {
    if (!fs.existsSync(webRoot)) return false;
    let rel = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
    let file = path.resolve(webRoot, "." + rel);
    if (!file.startsWith(webRoot)) return false; // path traversal guard
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { file = path.join(webRoot, "index.html"); rel = "/index.html"; } // single-page-app fallback
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream", "Cache-Control": rel.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-store" }); // the page itself is never cached, so an update shows at once
    // A file that vanishes mid-request (web/dist being rebuilt) ends this response; it must never take the server down.
    fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
    return true;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const route = `${req.method} ${url.pathname}`;
    try {
      await workspacesReady;
      // The model relay for OpenCode in a sandbox: its own pass check, nothing else of the API.
      if (url.pathname.startsWith(LLM_RELAY_PREFIX)) { await handleLlmRelay(req, res, url); return; }
      // The site router asks where a sandbox website runs now (its own secret, nothing else of the API).
      if (url.pathname === "/integrations/hostinger/package") return await receiveMigration(req,res);
      if (url.pathname.startsWith(SITE_ROUTER_PREFIX)) { await handleSiteRouterLookup(req, res, url, sites); return; }
      // An HTML website with its drafts: its own pass, its own origin (webPreview.ts).
      if (await handleWebPreview(req, res, url)) return;
      const wantsHtml = req.method === "GET" && String(req.headers.accept ?? "").includes("text/html");
      const isApi = (!wantsHtml || url.pathname !== "/autopilot") && (/^\/(health|sites|sections|jobs|files|integrations|screens|models|voice|projects|documents|mcp|background-tasks|board|autopilot|design|wpbox|skills|web-sites|workspaces)(\/|$)/.test(url.pathname) || /^\/(auth|admin)\//.test(url.pathname) || url.pathname === "/connector.mjs"); // "/admin" and browser "/autopilot" serve the page
      if (!isApi && req.method === "GET" && serveStatic(url.pathname, res)) return; // UI files are public; the API below is protected
      // Who is calling: the chat in the WordPress widget (signed per-person token, only its own site) or the app / admin.
      let caller: Caller = { via: "admin" };
      const internalHdr = String(req.headers["x-livecrafts-internal"] ?? "");
      const internalBuf = Buffer.from(internalHdr);
      const expectedBuf = Buffer.from(internalMcpToken);
      let isInternalMcp = internalHdr.length > 0 && internalBuf.length === expectedBuf.length && nodeCrypto.timingSafeEqual(internalBuf, expectedBuf);
      // OpenCode in a sandbox: its chat pass opens this chat's MCP endpoint and nothing else.
      if (!isInternalMcp && req.headers["x-livecrafts-sandbox"]) {
        const pass = passFrom(req.headers);
        if (!pass || url.pathname !== `/mcp/${pass.siteId}` || url.searchParams.get("jobId") !== pass.jobId) return send(res, 401, { error: "This chat pass does not open this address." });
        isInternalMcp = true;
      }
      const widgetToken = String(req.headers["x-livecrafts-widget"] ?? "");
      if (isInternalMcp) {
        caller = { via: "admin" };
      } else if (widgetToken) {
        // No sign-in (owner's decision): the chat works with or without the plugin's token. A valid token only adds who
        // made the change (credit in the history); a missing, expired or invalid one is NOT an error. The widget still
        // only gets the chat routes. Access control is the network: keep the backend on localhost or behind a tunnel.
        if (!WIDGET_ROUTES.test(route)) return send(res, 403, { error: "Not available from the widget." });
        const w = verifyWidgetToken(widgetToken, sites.list());
        // ...except on a backend that is reachable from anywhere: with LC_API_TOKEN set, the network is no longer the
        // access control, so only a token a connected site signed opens the chat routes.
        if (!w && (config.apiToken || !accounts.isEmpty())) return send(res, 401, { error: "Sign in to WordPress again: your Livecrafts session is not valid for this backend." });
        if (w) {
          if (!w.user.edit) return send(res, 403, { error: "Your WordPress account may not edit with Livecrafts." });
          caller = { via: "widget", site: w.site, user: w.user, token: widgetToken };
          const jm = url.pathname.match(/^\/jobs\/([\w-]+)/);
          if (jm) { const j = runner.get(jm[1]); if (j && !canUseJob(caller, j)) return send(res, 404, { error: "Unknown job" }); }
          const sm = url.pathname.match(/^\/sites\/([\w-]+)/);
          if (sm && !canUseSite(caller, sm[1])) return send(res, 404, { error: "Unknown site" });
        }
      } else {
        // The app: a signed-in account (accounts.ts), or the root key. Open without either only on a developer's own
        // machine that has neither a root key nor a single account.
        const bearer = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
        if (bearer.startsWith("lcs_")) {
          const acc = accounts.fromToken(bearer);
          if (!acc) return send(res, 401, { error: "Your sign-in has ended. Sign in again.", signIn: true });
          caller = { via: "account", account: acc };
          if (acc.role === "client") {
            // A client gets what the widget gets - the chat on their own sites - plus their own account.
            if (!WIDGET_ROUTES.test(route) && !CLIENT_EXTRA_ROUTES.test(route)) return send(res, 403, { error: "Not available to client accounts." });
            const jm = url.pathname.match(/^\/jobs\/([\w-]+)/);
            if (jm) { const j = runner.get(jm[1]); if (j && !canUseJob(caller, j)) return send(res, 404, { error: "Unknown job" }); }
            const sm = url.pathname.match(/^\/sites\/([\w-]+)/);
            if (sm && !canUseSite(caller, sm[1])) return send(res, 404, { error: "Unknown site" });
          }
        } else if (bearer && rootKeyMatches(bearer)) {
          caller = { via: "admin" };
        } else if ((config.apiToken || !accounts.isEmpty()) && !PUBLIC_ROUTES.has(route)) {
          return send(res, 401, { error: "Sign in to continue.", signIn: true });
        }
      }

      // The workspace this request runs in (workspaces.ts): the one the app shows (X-Workspace) when the caller may open it.
      {
        const asked = String(req.headers["x-workspace"] ?? "").trim() || undefined;
        if (caller.via === "account") caller.workspaceId = workspaces.resolve(actorOf(caller), asked) ?? "ws_none";
        else if (caller.via === "admin" && asked && workspaces.get(asked)) caller.workspaceId = asked;
        const pathSite = url.pathname.match(/^\/(?:mcp|sites|web-sites)\/([\w-]+)/)?.[1];
        const pathJob = url.pathname.match(/^\/jobs\/([\w-]+)/)?.[1];
        const job = pathJob ? runner.get(pathJob) : undefined;
        const fromPath = job ? (job.siteId ? wsContext.siteWorkspace(job.siteId) : job.workspaceId) : pathSite ? wsContext.siteWorkspace(pathSite) : undefined;
        wsContext.enter(caller.via === "widget" ? wsContext.siteWorkspace(caller.site.id) : caller.workspaceId ?? fromPath ?? DEFAULT_WORKSPACE);
        // One guard for every address that names a website or a chat: another workspace's do not exist here.
        if (caller.via !== "widget" && caller.workspaceId) {
          if (job && !canUseJob(caller, job)) return send(res, 404, { error: "Unknown job" });
          if (!job && pathSite && anySite.get(pathSite) && !canUseSite(caller, pathSite)) return send(res, 404, { error: "Unknown site" });
        }
      }

      if (route === "GET /health") {
        const steel = await steelHealth().catch(() => ({ configured: false, connected: false, source: "none", activeSessions: 0 }));
        const effFull = secrets.fullAccess();
        return send(res, 200, {
          ok: true,
          model: secrets.defaultModel(),
          authRequired: !!config.apiToken || !accounts.isEmpty(),
          accounts: !accounts.isEmpty(),
          instance: process.pid,
          fullAccess: effFull,
          themeWrites: config.allowThemeWrites || effFull,
          allowCli: config.allowCli || effFull,
          fullAccessSource: secrets.fullAccessSource(),
          browser: browserState(steel.connected),
          steel,
        });
      }
      // The connector program itself: public, it is only code - what it may do is decided by the token it is started with.
      if (route === "GET /connector.mjs" || route === "GET /integrations/connector/script") {
        const body = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools", "connector.mjs"));
        res.writeHead(200, {
          "Content-Type": route === "GET /integrations/connector/script" ? "text/plain; charset=utf-8" : "application/javascript; charset=utf-8",
          "Content-Length": body.length,
          "Cache-Control": "no-cache",
          ...(route === "GET /connector.mjs" ? {} : { "Content-Disposition": 'inline; filename="livecrafts-connector.mjs"' }),
        });
        return res.end(body);
      }
      // ---- the newest Livecrafts plugin from the update feed: what it is, and the zip itself (staff only)
      if (route === "GET /integrations/plugin" || route === "GET /integrations/plugin/download") {
        if (caller.via === "widget" || (caller.via === "account" && caller.account.role === "client")) return send(res, 403, { error: "Only owners and developers can download the plugin." });
        try {
          const rel = await latestPluginRelease();
          if (route === "GET /integrations/plugin") return send(res, 200, { ok: true, ...rel, fileName: "livecrafts.zip" });
          const zip = await latestPluginZip();
          res.writeHead(200, {
            "Content-Type": "application/zip",
            "Content-Length": zip.length,
            "Cache-Control": "no-store",
            "Content-Disposition": `attachment; filename="livecrafts-${rel.version}.zip"`,
            "X-Livecrafts-Plugin-Version": rel.version,
          });
          return res.end(zip);
        } catch (e) {
          return send(res, 502, { error: (e as Error).message });
        }
      }

      // ---- accounts and the admin panel (adminRoutes.ts)
      const bearer = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
      const rc = { req, res, url, route, caller, bearer, sites, runner, send, readJson, readBody };
      const rcAll = { ...rc, sites: anySite as typeof sites }; // these only read sites: HTML websites are theirs too
      if (await handleAccountRoutes(rcAll)) return;
      if (await handleProjectRoutes(rcAll)) return;
      if (await handleDocumentRoutes(rc)) return;
      if (await handleBoardRoutes(rcAll)) return;
      if (await handleAutopilotRoutes(rcAll)) return;
      if (await handleWpboxRoutes(rc)) return;
      if (await handleSkillRoutes(rc)) return;
      if (await handleWorkspaceRoutes(rc, { siteName: (id) => anySite.get(id)?.name })) return;

      // ---- sites
      // ---- the workspace's Comment mode: a full-page picture of a page and where its elements are on it
      const sn = url.pathname.match(/^\/sites\/([\w-]+)\/snapshot$/);
      if (sn && req.method === "POST") {
        const ss = anySite.get(sn[1]);
        if (!ss || !canUseSite(caller, ss.id)) return send(res, 404, { error: "Unknown site" });
        const b = await readJson(req);
        const device = b.device === "mobile" || b.device === "tablet" ? b.device : "desktop";
        const page = typeof b.url === "string" && b.url ? b.url : ss.url;
        if (!sameHost(ss.url, page)) return send(res, 400, { error: "Only pages of this site can be commented on." });
        let preview: string | undefined;
        const drafts = isWeb(ss) && b.view !== "live" ? (u: string) => new WebBridge(ss).draftAt(u) : undefined;
        if (b.view !== "live" && !isWeb(ss)) preview = await new Bridge(ss).previewToken().then((t) => t.token).catch(() => undefined);
        try { return send(res, 200, await snapshotPage(ss.url, { url: page, device }, { preview, files: drafts })); }
        catch (e) { return send(res, 502, { error: (e as Error).message }); }
      }
      // ---- a sandbox website's box: GET its state; POST wakes it / keeps it awake while the person has it open (the app
      // calls it every few minutes), so the next message does not wait for the box to come back.
      const bx = url.pathname.match(/^\/sites\/([\w-]+)\/box$/);
      if (bx && (req.method === "GET" || req.method === "POST")) {
        const ss = anySite.get(bx[1]);
        if (!ss || !canUseSite(caller, ss.id)) return send(res, 404, { error: "Unknown site" });
        if (!isSandboxWordPressSite(ss)) return send(res, 200, { sandbox: false });
        if (req.method === "GET" || ss.build?.pending) return send(res, 200, { sandbox: true, ...siteBoxInfo(ss.id) });
        const woke = wakeSandboxSite(ss, sites, "the person opening it");
        return send(res, woke.ok ? 200 : 503, woke.ok ? { sandbox: true, ...siteBoxInfo(ss.id) } : { sandbox: true, error: woke.error });
      }
      // ---- the Websites dashboard's picture of a site's home page (the live site, as a visitor sees it; one a day)
      const tn = url.pathname.match(/^\/sites\/([\w-]+)\/thumbnail$/);
      if (tn && req.method === "GET") {
        const web = webSites.get(tn[1]);
        const ss = sites.get(tn[1]) ?? web;
        if (!ss || !canUseSite(caller, ss.id)) return send(res, 404, { error: "Unknown site" });
        if (web && !opts.web?.skipHostCheck) {
          try { await assertPublicHost(new URL(web.url)); } catch (e) { return send(res, 404, { error: (e as Error).message }); }
        }
        const f = await siteThumbnail(ss.id, ss.url, url.searchParams.get("fresh") === "1");
        if (!f) return send(res, 404, { error: "No picture of this site yet: the server's browser could not open it." });
        res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600" });
        return void fs.createReadStream(f).pipe(res);
      }
      const guest = url.pathname.match(/^\/sites\/([\w-]+)\/guest-preview$/);
      if (guest && req.method === "POST") {
        const site = sites.get(guest[1]);
        if (!site || !canUseSite(caller, site.id)) return send(res, 404, { error: "Unknown site" });
        if (caller.via === "widget" || (caller.via === "account" && caller.account.role === "client"))
          return send(res, 403, { error: "Ask a workspace developer for a draft link." });
        const body = await readJson(req);
        const preview = await resolvePreview(site, String(body.url)).catch(() => undefined);
        return preview ? send(res, 200, { preview }) : send(res, 422, { error: "No verified preview available. Open a specific saved page or retry after the draft is ready." });
      }
      const pt = url.pathname.match(/^\/sites\/([\w-]+)\/preview-token$/);
      if (pt && req.method === "POST") { // the console preview shows the DRAFT view (what editors see) with a short-lived view-only token
        const ps = anySite.get(pt[1]);
        if (!ps || !canUseSite(caller, ps.id)) return send(res, 404, { error: "Unknown site" });
        if (isWeb(ps)) return send(res, 200, await new WebBridge(ps).previewToken());
        const r = await new Bridge(ps, caller.via === "widget" ? caller.token : undefined).previewToken();
        return send(res, 200, { token: r.token, param: r.param });
      }
      const ph = url.pathname.match(/^\/sites\/([\w-]+)\/preview-html$/);
      if (ph && req.method === "POST") {
        const ps = anySite.get(ph[1]);
        if (!ps || !canUseSite(caller, ps.id)) return send(res, 404, { error: "Unknown site" });
        const b = await readJson(req);
        const page = typeof b.url === "string" && b.url ? b.url : ps.url;
        if (!sameHost(ps.url, page)) return send(res, 400, { error: "Only pages of this site can be commented on." });
        try {
          const target = new URL(page);
          const web = isWeb(ps) ? { base: (await new WebBridge(ps).previewToken()).base as string } : null;
          if (b.view !== "live" && !web) {
            const ptRes = await new Bridge(ps).previewToken().catch(() => null);
            if (ptRes?.token) target.searchParams.set(ptRes.param || "lc_preview", ptRes.token);
          }
          const r = web ? await webPage(ps, target.href, web.base, b.view !== "live") : await fetch(target.href, {
            headers: { "User-Agent": "Livecrafts-Preview/1.0", Accept: "text/html,application/xhtml+xml" },
            redirect: "follow",
            signal: AbortSignal.timeout(15_000),
          });
          if (!r.ok) return send(res, 502, { error: `Page returned HTTP ${r.status}` });
          let html = await r.text();
          const finalUrl = web ? web.base + target.href.slice(ps.url.replace(/\/+$/, "").length + 1) : r.url || target.href;
          if (!/<base\b/i.test(html)) {
            const baseTag = `<base href="${finalUrl.replace(/"/g, "&quot;")}">`;
            html = /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, (m) => `${m}\n${baseTag}`) : `${baseTag}\n${html}`;
          }
          const pickerScript = `<script>(function(){
if(window.__lcPicker)return;window.__lcPicker=true;
var on=true,box=null,cur=null;
function ensureBox(){
  if(box)return box;
  box=document.createElement('div');
  box.setAttribute('data-lc-picker-ui','1');
  box.style.cssText='position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #2563eb;background:rgba(37,99,235,0.08);border-radius:3px;display:none;transition:all 60ms ease-out;';
  document.documentElement.appendChild(box);
  return box;
}
function cssPath(el){
  if(!el||el.nodeType!==1)return '';
  if(el.id&&/^[a-zA-Z_][\\w-]*$/.test(el.id))return '#'+el.id;
  var parts=[];
  while(el&&el.nodeType===1&&el!==document.documentElement){
    var tag=el.tagName.toLowerCase();
    if(el.id&&/^[a-zA-Z_][\\w-]*$/.test(el.id)){parts.unshift('#'+el.id);break;}
    var cls=typeof el.className==='string'?el.className.trim().split(/\\s+/).filter(function(c){return c&&!/^(elementor-element-|wp-block-)/.test(c)&&/^[a-zA-Z_][\\w-]*$/.test(c);}).slice(0,2):[];
    var seg=tag+(cls.length?'.'+cls.join('.'):'');
    var p=el.parentElement;
    if(p){
      var same=Array.prototype.filter.call(p.children,function(c){return c.tagName===el.tagName;});
      if(same.length>1)seg+=':nth-of-type('+(same.indexOf(el)+1)+')';
    }
    parts.unshift(seg);
    el=p;
    if(parts.length>=4)break;
  }
  return parts.join(' > ');
}
function describe(el){
  var tag=el.tagName.toLowerCase();
  var role=el.getAttribute('role')||'';
  if(/^h[1-6]$/.test(tag))return 'Heading';
  if(tag==='button'||role==='button'||el.classList.contains('elementor-button'))return 'Button';
  if(tag==='a')return 'Link';
  if(tag==='img'||tag==='svg')return 'Image';
  if(tag==='nav')return 'Navigation';
  if(tag==='header')return 'Header';
  if(tag==='footer')return 'Footer';
  if(tag==='section'||el.dataset&&el.dataset.element_type==='section')return 'Section';
  if(tag==='p')return 'Paragraph';
  if(tag==='input'||tag==='textarea'||tag==='select')return 'Form field';
  return tag.charAt(0).toUpperCase()+tag.slice(1);
}
function elementorOf(el){
  var node=el;
  while(node&&node.nodeType===1){
    if(node.dataset&&node.dataset.id&&node.dataset.element_type){
      return {id:node.dataset.id,type:node.dataset.element_type,widget:node.dataset.widget_type||undefined};
    }
    node=node.parentElement;
  }
  return undefined;
}
function pickTarget(t){
  while(t&&t.nodeType===1){
    if(t.getAttribute&&t.getAttribute('data-lc-picker-ui'))return null;
    if(t===document.body||t===document.documentElement)return null;
    var r=t.getBoundingClientRect();
    if(r.width>4&&r.height>4)return t;
    t=t.parentElement;
  }
  return null;
}
function show(el){
  var b=ensureBox();
  if(!el){b.style.display='none';return;}
  var r=el.getBoundingClientRect();
  b.style.left=r.left+'px';b.style.top=r.top+'px';b.style.width=r.width+'px';b.style.height=r.height+'px';
  b.style.display='block';
}
document.addEventListener('mousemove',function(e){
  if(!on)return;
  var el=pickTarget(e.target);
  cur=el;
  show(el);
},true);
document.addEventListener('mouseleave',function(){cur=null;show(null);},true);
document.addEventListener('click',function(e){
  if(!on)return;
  var el=pickTarget(e.target);
  if(!el)return;
  e.preventDefault();e.stopPropagation();
  var r=el.getBoundingClientRect();
  var txt=(el.innerText||el.getAttribute('alt')||el.getAttribute('aria-label')||'').replace(/\\s+/g,' ').trim().slice(0,80);
  window.parent.postMessage({
    type:'lc-element-picked',
    label:describe(el),
    selector:cssPath(el),
    snippet:txt,
    elementor:elementorOf(el),
    box:{x:Math.round(r.left+window.scrollX),y:Math.round(r.top+window.scrollY),w:Math.round(r.width),h:Math.round(r.height)}
  },'*');
},true);
var st=document.createElement('style');
st.setAttribute('data-lc-picker-ui','1');
st.textContent='html.lc-pick,html.lc-pick *{cursor:pointer !important;}';
document.head.appendChild(st);
document.documentElement.classList.add('lc-pick');
window.addEventListener('message',function(e){
  if(e.data&&e.data.type==='lc-comment-mode'){
    on=!!e.data.on;
    document.documentElement.classList.toggle('lc-pick',on);
    if(!on){cur=null;show(null);}
  }
});
})();</script>`;
          html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${pickerScript}</body>`) : `${html}${pickerScript}`;
          return send(res, 200, { ok: true, html, url: finalUrl });
        } catch (e) {
          return send(res, 502, { error: (e as Error).message });
        }
      }
      // ---- plugin updates with backup + health check + rollback (Livecrafts plugin 0.19+). Live at once, so from the
      // widget only a signed-in person whose WordPress account may update plugins (the plugin checks that too).
      const pl = url.pathname.match(/^\/sites\/([\w-]+)\/plugins(?:\/(history|versions|update|rollback|jobs\/plj_[a-f0-9]+))?$/);
      if (pl) {
        const site = sites.get(pl[1]);
        if (!site || !canUseSite(caller, site.id)) return send(res, 404, { error: "Unknown site" });
        if (req.headers["x-livecrafts-widget"] && caller.via !== "widget") return send(res, 403, { error: "Plugin updates need you to be signed in to WordPress. Reload the page while logged in." });
        const b = new Bridge(site, caller.via === "widget" ? caller.token : undefined);
        const what = pl[2] ?? "";
        if (req.method === "GET" && what === "") return send(res, 200, await b.plugins(url.searchParams.get("refresh") === "1"));
        if (req.method === "GET" && what === "history") return send(res, 200, await b.pluginHistory());
        if (req.method === "GET" && what === "versions") return send(res, 200, await b.pluginVersions(String(url.searchParams.get("plugin") ?? "")));
        if (req.method === "GET" && what.startsWith("jobs/")) {
          const j = pluginJobs().get(what.slice(5));
          return j && j.siteId === site.id ? send(res, 200, j) : send(res, 404, { error: "Unknown update" });
        }
        if (req.method === "POST" && (what === "update" || what === "rollback")) {
          const body = await readJson(req);
          const plugin = String(body.plugin ?? "");
          if (!plugin || plugin.length > 200) return send(res, 400, { error: "Which plugin?" });
          if (what === "update") return send(res, 202, pluginJobs().start(site.id, b, plugin));   // poll GET plugins/jobs/<id>
          return send(res, 200, await b.rollbackPlugin(plugin, { backup: body.backup ? String(body.backup) : undefined, version: body.version ? String(body.version) : undefined }));
        }
        return send(res, 405, { error: "Not allowed" });
      }
      const tm = url.pathname.match(/^\/sites\/([\w-]+)\/terms$/);
      if (tm && req.method === "GET") { // the blog form's category picker
        const ts = sites.get(tm[1]);
        if (!ts || !canUseSite(caller, ts.id)) return send(res, 404, { error: "Unknown site" });
        const b = new Bridge(ts);
        const [categories, tags] = await Promise.all([b.terms("categories"), b.terms("tags")]);
        const view = (t: any) => ({ id: t.id, name: t.name, count: t.count });
        return send(res, 200, { categories: categories.map(view), tags: tags.slice(0, 60).map(view) });
      }
      const md = url.pathname.match(/^\/sites\/([\w-]+)\/media$/);
      if (md && req.method === "GET") { // the blog form's Media Library picker
        const ms = anySite.get(md[1]);
        if (!ms || !canUseSite(caller, ms.id)) return send(res, 404, { error: "Unknown site" });
        const list = await bridgeFor(ms).mediaList(url.searchParams.get("search") || undefined, Math.max(1, Number(url.searchParams.get("page")) || 1));
        return send(res, 200, list.map((m: any) => ({ id: m.id, url: m.media_details?.sizes?.medium?.source_url ?? m.source_url, full: m.source_url, alt: m.alt_text ?? "", title: m.title?.rendered ?? "" })));
      }
      // ---- PageSpeed reports (Google PageSpeed Insights, or Lighthouse on this machine for a local site)
      const ps = url.pathname.match(/^\/sites\/([\w-]+)\/pagespeed(?:\/(speed_[a-f0-9]+)(\/fix)?)?$/);
      if (ps) {
        const ss = sites.get(ps[1]) ?? webSites.get(ps[1]);
        if (!ss || !canUseSite(caller, ss.id)) return send(res, 404, { error: "Unknown site" });
        if (ps[3]) {
          if (req.method !== "PUT") return send(res, 405, { error: "Use PUT" });
          const b = await readJson(req);
          const key = String(b.key ?? "");
          const status = b.status === null || b.status === "open" ? null : String(b.status);
          if (!/^(mobile|desktop):[\w-]{1,80}$/.test(key) || (status !== null && !["progress", "fixed", "done", "skipped"].includes(status))) return send(res, 400, { error: "Bad fix key or status" });
          const prev = speed.get(ps[2]!);
          if (!prev || prev.siteId !== ss.id) return send(res, 404, { error: "Unknown report" });
          const jobId = typeof b.jobId === "string" && /^job_[a-f0-9]+$/.test(b.jobId) ? b.jobId : undefined;
          const requestId = Number.isInteger(b.requestId) && b.requestId > 0 && b.requestId < 1e6 ? Number(b.requestId) : undefined;
          const r = speed.markFix(ps[2]!, key, status ? { status: status as "progress", jobId, requestId } : null);
          return r ? send(res, 200, runView(r)) : send(res, 404, { error: "Unknown fix" });
        }
        if (ps[2] && req.method === "GET") {
          const r = speed.get(ps[2]);
          return r && r.siteId === ss.id ? send(res, 200, runView(r)) : send(res, 404, { error: "Unknown report" });
        }
        if (!ps[2] && req.method === "GET") {
          const page = url.searchParams.get("url") || undefined;
          return send(res, 200, { runs: speed.history(ss.id, page).map(runSummary), google: { keySource: secrets.pagespeedSource() }, local: needsLocalRun(page || ss.url) });
        }
        if (!ps[2] && req.method === "POST") {
          const b = await readJson(req);
          const page = String(b.url || ss.url).trim();
          if (!sameHost(ss.url, page)) return send(res, 400, { error: "Only pages of this site can be tested." });
          const devices: SpeedDevice[] = b.device === "both" ? ["mobile", "desktop"] : b.device === "desktop" ? ["desktop"] : ["mobile"];
          const busy = speed.history(ss.id, page, 1)[0];
          if (busy?.status === "running") return send(res, 409, { error: "A report for this page is already running.", run: runSummary(busy) });
          return send(res, 202, runSummary(speed.start(ss.id, page, devices)));
        }
      }
      // ---- websites that are not WordPress (staff only: neither route is open to the widget or client accounts)
      if (route === "GET /web-sites") return send(res, 200, webSites.list().filter((x) => canUseSite(caller, x.id)).map(publicWebSite));
      if (route === "POST /web-sites") {
        const b = await readJson(req);
        let address: string;
        try { address = webAddress(String(b.url ?? "")); } catch (e) { return send(res, 400, { error: (e as Error).message }); }
        try { workspaces.assertAddressFree(address, wsContext.current() ?? DEFAULT_WORKSPACE); } catch (e) { return send(res, 409, { error: (e as Error).message }); }
        if ([...sites.list(), ...webSites.list()].some((x) => sameSite(x.url, address))) return send(res, 409, { error: "This website is already in DORA." });
        const up = await checkWebSite(address, opts.web);
        if (!up.ok) return send(res, 400, { error: up.error });
        const web: WebSite = { id: newId("web"), name: String(b.name ?? "").trim().slice(0, 80) || new URL(address).hostname.replace(/^www\./, ""), url: address, createdAt: new Date().toISOString() };
        webSites.put(web);
        void new WebBridge(asSite(web)).remote().catch(() => null); // finds its hosting, so the chat can deploy to it
        speed.start(web.id, web.url, ["mobile", "desktop"]); // the first scores, so the tile is not empty
        return send(res, 201, publicWebSite(web));
      }
      const wb = url.pathname.match(/^\/web-sites\/([\w-]+)$/);
      if (wb && req.method === "DELETE") {
        if (!webSites.get(wb[1])) return send(res, 404, { error: "Unknown website" });
        webSites.delete(wb[1]);
        forgetWebSite(wb[1]);
        return send(res, 200, { ok: true });
      }
      if (route === "GET /sites") return send(res, 200, sites.list().filter((x) => canUseSite(caller, x.id)).map(publicSite));
      if (route === "POST /sites") {
        const b = await readJson(req);
        const siteUrl = String(b.url ?? "").trim().replace(/\/+$/, "");
        if (!/^https?:\/\//.test(siteUrl) || !b.username || !b.appPassword) return send(res, 400, { error: "url (http/https), username and appPassword are required." });
        // The same site added again = reconnect it (new login) instead of creating a duplicate.
        const existing = sites.list().find((x) => sameSite(x.url, siteUrl));
        // One address, one workspace: a website another workspace has is refused here (no name of that workspace given).
        try { workspaces.assertAddressFree(siteUrl, wsContext.current() ?? DEFAULT_WORKSPACE); } catch (e) { return send(res, 409, { error: (e as Error).message }); }
        if (existing && !canUseSite(caller, existing.id)) return send(res, 409, { error: "This website is already connected in another workspace. Ask that workspace's admin to remove it first." });
        const site: Site = existing
          ? { ...existing, url: siteUrl, username: String(b.username), appPassword: String(b.appPassword), name: String(b.name || existing.name) }
          : { id: newId("site"), name: String(b.name || new URL(siteUrl).host), url: siteUrl, username: String(b.username), appPassword: String(b.appPassword), createdAt: new Date().toISOString() };
        let info: any = null;
        try { info = await new Bridge(site).ping(); } catch (e) { return send(res, 400, { error: `Could not connect: ${(e as Error).message}` }); } // validate credentials BEFORE saving
        sites.put(site);
        forgetAssistantSettings(site.id);
        const widgetNote = await connectWidget(site);
        const hostingNote = await linkSite(site); // automatic, best effort
        return send(res, existing ? 200 : 201, { ...publicSite(site), plugin: info, hostingNote, widgetNote, reconnected: !!existing });
      }
      let m = url.pathname.match(/^\/sites\/([\w-]+)$/);
      if (m && req.method === "DELETE") { sites.delete(m[1]); secrets.setSiteSecret(m[1], null); forgetAssistantSettings(m[1]); return send(res, 200, { ok: true }); }
      if (m && req.method === "PUT") { // rename / reconnect with a new Application Password (checked before saving)
        const cur = sites.get(m[1]);
        if (!cur) return send(res, 404, { error: "Unknown site" });
        const b = await readJson(req);
        const next: Site = { ...cur, name: b.name ? String(b.name).slice(0, 80) : cur.name, username: b.username ? String(b.username) : cur.username, appPassword: b.appPassword ? String(b.appPassword) : cur.appPassword };
        let info: any = null;
        try { info = await new Bridge(next).ping(); } catch (e) { return send(res, 400, { error: `Could not connect with these details: ${(e as Error).message}` }); }
        sites.put(next); forgetAssistantSettings(next.id);
        return send(res, 200, { ...publicSite(next), plugin: info, widgetNote: await connectWidget(next) });
      }
      // ---- Section Gallery: ready-made sections added with one click (no AI). See src/sections.
      if (route === "GET /sections/usage") { // the Section Gallery's counter (admin only: not a widget route)
        const only = url.searchParams.get("site") ?? ""; // one website, or all
        const uses = readSectionUses().filter((u) => !only || u.site === only);
        return send(res, 200, { ok: true, site: only || null, brand: only ? sectionLayouts.get(only)?.layout.brand ?? null : null,
          ...sectionUsageReport(uses, sites.list().map((x) => ({ id: x.id, name: x.name, url: x.url }))) });
      }
      // ---- what the models cost: every call the agent made, added up (admin only: not a widget route)
      if (route === "GET /models/usage") {
        const months = usageMonths();
        const month = url.searchParams.get("month") || months[0] || new Date().toISOString().slice(0, 7);
        // From the widget: that one website and nothing else, whatever was asked for.
        const site = caller.via === "widget" ? caller.site.id : url.searchParams.get("site") || undefined;
        const visible = anySite.list().filter((x) => canUseSite(caller, x.id));
        const named = new Map(visible.map((x) => [x.id, x.name || x.url]));
        return send(res, 200, { ok: true, site: site ?? null, sites: visible.map((x) => ({ id: x.id, name: x.name, url: x.url })),
          // A client sees only what they spent themselves; owners and developers see everyone, or one account.
          ...(() => {
            const client = caller.via === "account" && caller.account.role === "client";
            const account = client && caller.via === "account" ? caller.account.id : url.searchParams.get("account") || undefined;
            const people = new Map(accounts.list().map((a) => [a.id, a.name || a.email]));
            return { accounts: client ? [] : accounts.list().map((a) => ({ id: a.id, name: a.name, email: a.email })),
              ...usageReport(month, { site, account, siteName: (id) => named.get(id), accountName: (id) => people.get(id) }) };
          })() });
      }
      m = url.pathname.match(/^\/sites\/([\w-]+)\/sections(\/preview|\/add|\/site)?$/);
      if (m) {
        const s = sites.get(m[1]);
        if (!s) return send(res, 404, { error: "Unknown site" });
        const b = new Bridge(s);
        try {
          if (!m[2] && req.method === "GET") { // the catalogue + how the open page is built and where a section can go
            const post = Number(url.searchParams.get("post") ?? 0) || 0;
            let page: any = null;
            if (post) page = await pageInfo(b, post).catch((e) => ({ builder: null, places: [], unsupported: (e as Error).message }));
            void lookFor(s.id, b).catch(() => {}); // the gallery is open; the previews are moments away
            void ensureBrand(s).catch(() => {}); // and the brand, if the plugin could not measure it
            return send(res, 200, { ok: true, ...catalogue(), page });
          }
          if (m[2] === "/preview" && req.method === "GET") { // one section as a standalone page in this site's colours and fonts
            const id = String(url.searchParams.get("id") ?? "");
            if (!/^[a-z0-9-]{2,40}$/.test(id)) return send(res, 400, { error: "id must be a section id, e.g. hero-split" });
            const look = { value: await lookFor(s.id, b) };
            const measured = cleanLayout({ brand: { color: url.searchParams.get("brand"), on: url.searchParams.get("on"), radius: url.searchParams.get("radius") ?? undefined } });
            return send(res, 200, { ok: true, html: previewDocument(id, look.value, measured ?? sectionLayouts.get(s.id)?.layout ?? null), look: look.value });
          }
          if (m[2] === "/site" && req.method === "POST") { // the gallery opened: what it measured on the page (nothing is drafted)
            const body = await readJson(req);
            const layout = mergeLayout(sectionLayouts.get(s.id)?.layout, cleanLayout(body.layout));
            if (layout) sectionLayouts.put({ id: s.id, layout, at: new Date().toISOString() });
            return send(res, 200, { ok: true, layout, containerSynced: await syncSiteContainer(b, layout) });
          }
          if (m[2] === "/add" && req.method === "POST") { // put it on the page as a draft
            const body = await readJson(req);
            const out = await addSection(b, { id: String(body.id ?? ""), postId: Number(body.post ?? 0) || 0, place: body.place ? String(body.place) : undefined, layout: body.layout, saved: await ensureBrand(s) });
            if (out.layout) sectionLayouts.put({ id: s.id, layout: out.layout, at: new Date().toISOString() });
            recordSectionUse({ site: s.id, section: out.section, post: Number(body.post ?? 0) || 0, place: out.place, builder: String(out.builder ?? ""), user: caller.via === "widget" ? caller.user?.name || caller.user?.login : undefined });
            log("info", `section added: ${out.section}`, { site: s.id, post: body.post, place: out.place, builder: out.builder, layout: out.layout });
            return send(res, 200, out);
          }
        } catch (e) {
          if (e instanceof SectionError) return send(res, e.status, { error: e.message });
          if (e instanceof BridgeError) return send(res, e.status >= 400 && e.status < 600 ? e.status : 502, { error: e.message });
          throw e;
        }
      }
      m = url.pathname.match(/^\/sites\/([\w-]+)\/templates\/render$/);
      if (m && req.method === "GET") { // one template rendered with sample content (the component gallery)
        const s = sites.get(m[1]);
        if (!s) return send(res, 404, { error: "Unknown site" });
        const id = String(url.searchParams.get("id") ?? "");
        if (!/^[a-z0-9_-]{2,40}$/.test(id)) return send(res, 400, { error: "id must be a template id, e.g. testimonials" });
        const variant = String(url.searchParams.get("variant") ?? "");
        try { return send(res, 200, await new Bridge(s).renderTemplate(id, /^[a-z0-9_-]{0,20}$/.test(variant) ? variant : "")); }
        catch (e) {
          const msg = String((e as Error).message);
          // The route only exists from plugin 0.17.3: say that, instead of showing "rest_no_route" in every tile.
          return send(res, 502, {
            error: /rest_no_route|404|No route was found/i.test(msg)
              ? "This site's Livecrafts plugin is older than the gallery. Upload the latest plugin zip in WordPress → Plugins → Add New → Upload, then press Refresh."
              : msg,
          });
        }
      }
      m = url.pathname.match(/^\/sites\/([\w-]+)\/templates$/);
      if (m && req.method === "GET") { // which templates of the site's template library exist and where each one is used
        const s = sites.get(m[1]);
        if (!s) return send(res, 404, { error: "Unknown site" });
        try { return send(res, 200, await new Bridge(s).templates()); }
        catch (e) {
          if (e instanceof BridgeError && e.status === 404) return send(res, 200, { ok: true, active: false, components: [], note: "The Livecrafts plugin on this site is older than 0.14, so it has no template library. Upload the new plugin zip." });
          return send(res, 200, { ok: false, active: false, components: [], error: (e as Error).message });
        }
      }
      m = url.pathname.match(/^\/sites\/([\w-]+)\/hostinger-migration$/);
      if (m && (req.method === "GET" || req.method === "POST")) {
        if (isInternalMcp || caller.via === "widget" || (caller.via==="admin" && !config.apiToken) || (caller.via === "account" && caller.account.role !== "owner")) return send(res, 403, {error:"Sign in as an owner or use a configured root key to migrate a site."});
        const site = sites.get(m[1]);
        if (!site || !canUseSite(caller,site.id)) return send(res,404,{error:"Unknown site"});
        const b = req.method==="POST" ? await readJson(req) : {};
        try { return send(res,200,await migration(site,req.method==="GET"?"status":b.action,b,()=>wakeSandboxSite(site,sites,"Hostinger migration"))); }
        catch (e) { return send(res,409,{error:(e as Error).message}); }
      }
      // ---- deploy from the app (deploy.ts): the password goes to the plugin, a deploy pass stays here, never in a prompt
      m = url.pathname.match(/^\/sites\/([\w-]+)\/(deploy|deploy-pass)$/);
      if (m) {
        const s = anySite.get(m[1]);
        if (!s || !canUseSite(caller, s.id)) return send(res, 404, { error: "Unknown site" });
        if (caller.via === "widget" || (caller.via === "account" && caller.account.role === "client")) return send(res, 403, { error: "Deploy from your site's Livecrafts widget." });
        try {
          if (m[2] === "deploy" && req.method === "GET") return send(res, 200, await deployState(s));
          if (m[2] === "deploy" && req.method === "POST") {
            const b = await readJson(req);
            const keep = b.keepPass === "today" || b.keepPass === "week" ? b.keepPass : null;
            const out = await deploySite(s, { password: typeof b.password === "string" && b.password ? b.password : undefined, keepPass: keep,
              notes: typeof b.notes === "string" ? b.notes.slice(0, 2000) : "", force: b.force === true, by: callerName(caller) });
            return send(res, 200, { ok: true, result: out, ...(await deployState(s).catch(() => ({}))) });
          }
          if (m[2] === "deploy-pass" && req.method === "DELETE") return send(res, 200, await revokeDeployPass(s));
        } catch (e) {
          const err = e as BridgeError;
          return send(res, err.status && err.status < 600 ? err.status : 502, { error: err.message, code: err.code });
        }
        return send(res, 405, { error: "Method not allowed" });
      }
      m = url.pathname.match(/^\/sites\/([\w-]+)\/status$/);
      if (m && req.method === "GET") { // connection check for the Sites screen
        const web = webSites.get(m[1]);
        if (web) return send(res, 200, await checkWebSite(web.url, opts.web));
        const s = sites.get(m[1]);
        if (!s) return send(res, 404, { error: "Unknown site" });
        const t = Date.now();
        try {
          const info: any = await new Bridge(s).ping();
          return send(res, 200, { ok: true, ms: Date.now() - t, plugin: info?.version ?? null, wp: info?.site?.wp ?? null, php: info?.site?.php ?? null, user: info?.user ?? null, themeFiles: !!info?.capabilities?.theme_files, theme: info?.capabilities?.theme ?? null, acf: !!info?.capabilities?.acf, elementor: !!info?.capabilities?.elementor, checkedAt: new Date().toISOString() });
        } catch (e) { return send(res, 200, { ok: false, ms: Date.now() - t, error: (e as Error).message, checkedAt: new Date().toISOString() }); }
      }
      // ---- "eyes": the widget lends the person's browser to the assistant (live line + answers)
      m = url.pathname.match(/^\/sites\/([\w-]+)\/eyes$/);
      if (m && req.method === "GET") {
        if (!anySite.get(m[1])) return send(res, 404, { error: "Unknown site" });
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
        const off = eyes.connect(m[1], res, String(url.searchParams.get("pageUrl") ?? ""), Number(url.searchParams.get("viewport") ?? 0));
        req.on("close", off);
        return;
      }
      m = url.pathname.match(/^\/sites\/([\w-]+)\/eyes\/(eye_[a-f0-9]+)$/);
      if (m && req.method === "POST") {
        const b = await readBody(req, 8_000_000).then((x) => (x.length ? JSON.parse(x.toString("utf8")) : {}));
        return eyes.respond(m[2], b) ? send(res, 200, { ok: true }) : send(res, 404, { error: "That request is no longer waiting." });
      }
      m = url.pathname.match(/^\/sites\/([\w-]+)\/assistant$/);
      if (m && req.method === "GET") { // bot name / welcome text / defaults set in WordPress
        const s = anySite.get(m[1]);
        if (!s) return send(res, 404, { error: "Unknown site" });
        return send(res, 200, (await assistantSettings(s, { fresh: url.searchParams.has("fresh") })) ?? {});
      }
      m = url.pathname.match(/^\/sites\/([\w-]+)\/link-hosting$/);
      if (m && req.method === "POST") {
        const web = webSites.get(m[1]);
        if (web) {
          const linked = await new WebBridge(asSite(web)).remote({ again: true }).catch(() => null);
          return linked ? send(res, 200, publicWebSite(webSites.get(m[1])!)) : send(res, 400, { error: `${new URL(web.url).hostname} is not on the hosting account connected in Settings.` });
        }
        const s = sites.get(m[1]);
        if (!s) return send(res, 404, { error: "Unknown site" });
        const note = await linkSite(s);
        return note ? send(res, 400, { error: note }) : send(res, 200, publicSite(sites.get(m[1])!));
      }

      // ---- integrations: Hostinger, Models, MCP Servers, Voice, Image, Figma, Steel Browser
      if (route === "GET /integrations") {
        const effFull = secrets.fullAccess();
        const figma = secrets.figmaSettings();
        return send(res, 200, {
          hostinger: lastHealth ?? (await checkHostinger()),
          models: await providerStatus(),
          defaultModel: secrets.defaultModel(),
          pagespeed: { keySource: secrets.pagespeedSource() },
          fullAccess: {
            enabled: effFull,
            themeWrites: config.allowThemeWrites || effFull,
            allowCli: config.allowCli || effFull,
            source: secrets.fullAccessSource(),
          },
          mcp: {
            servers: secrets.mcpServers().map((s) => ({ ...s, hasHeaders: !!(s.headers && Object.keys(s.headers).length), hasEnv: !!(s.env && Object.keys(s.env).length) })),
            presets: MCP_PRESETS,
          },
          voice: {
            ...voiceInfo(),
            realtime: { available: realtimeAvailable(), model: realtimeModel(), voice: realtimeVoice() },
            settings: secrets.voiceSettings(),
          },
          image: {
            settings: secrets.imageSettings(),
            openaiAvailable: !!secrets.providerKey("openai"),
            geminiAvailable: !!secrets.providerKey("google"),
          },
          figma: {
            keySource: secrets.figmaSource(),
            trialLimit: figma.trialLimit ?? Number(process.env.LC_FIGMA_TRIAL_LIMIT ?? 10),
            cacheTtlMinutes: figma.cacheTtlMinutes ?? 15,
          },
          steel: { ...(await steelHealth()), options: steelOptions() },
        });
      }
      // Outside the default workspace the global settings are not this workspace's: keys and the sandbox token it saves
      // go to its own credentials (workspaces.ts), everything else stays as Samir's workspace set it.
      if (wsContext.isolated() && req.method !== "GET" && url.pathname.startsWith("/integrations/")) {
        const ws = wsContext.current()!;
        const pm = url.pathname.match(PROVIDER_RE);
        if (pm && (req.method === "PUT" || req.method === "DELETE")) {
          const b = req.method === "PUT" ? await readJson(req) : {};
          const apiKey = typeof b.apiKey === "string" ? b.apiKey.trim() : "";
          if (req.method === "PUT" && !apiKey) return send(res, 400, { error: "Paste this workspace's own key." });
          const before = workspaces.credentials(ws).providers?.[pm[1]] ?? "";
          workspaces.setCredentials(ws, { providers: { [pm[1]]: req.method === "PUT" ? apiKey : "" } });
          const testWith = typeof b.testModel === "string" && b.testModel.trim() ? `${pm[1]}:${b.testModel.trim()}` : null;
          if (testWith) {
            const t = await testModel(testWith);
            if (!t.ok) { workspaces.setCredentials(ws, { providers: { [pm[1]]: before } }); return send(res, 400, { error: t.error, test: t }); }
            return send(res, 200, { ok: true, test: t, models: await providerStatus() });
          }
          return send(res, 200, { ok: true, models: await providerStatus() });
        }
        if (route === "PUT /integrations/shell-sandbox") {
          const b = await readJson(req);
          const str = (v: unknown) => (v === undefined ? undefined : String(v).trim());
          workspaces.setCredentials(ws, {
            ...(b.railwayToken !== undefined ? { railwayToken: str(b.railwayToken) } : {}),
            ...(b.railwayTokenKind === "project" || b.railwayTokenKind === "account" ? { railwayTokenKind: b.railwayTokenKind } : {}),
            ...(b.railwayEnvironmentId !== undefined ? { railwayEnvironmentId: str(b.railwayEnvironmentId) } : {}),
            ...(b.claudeOauthToken !== undefined ? { claudeOauthToken: str(b.claudeOauthToken) } : {}),
          });
          return send(res, 200, { ok: true, workspace: true, configured: !!shellSandboxProvider() });
        }
        if (route === "PUT /integrations/claude-cli-token") {
          const b = await readJson(req);
          workspaces.setCredentials(ws, { claudeOauthToken: typeof b.token === "string" ? b.token.trim() : "" });
          await claudeCliStatus(true);
          return send(res, 200, { ok: true, source: workspaces.credentials(ws).claudeOauthToken ? "saved" : "none", cli: await claudeCliStatus() });
        }
        const ok = new Set(["POST /integrations/connector/token", "DELETE /integrations/connector/token", "POST /integrations/models/recheck", "POST /integrations/models/test", "POST /integrations/steel/test", "POST /integrations/hostinger/test"]);
        if (!ok.has(route)) return send(res, 403, { error: "This setting is shared by the whole platform and only changes in the owner's workspace. This workspace's own keys are in Settings › AI connections." });
      }
      // Claude Code on this server: the token pasted in the browser (default workspace here; others just above).
      if (route === "GET /integrations/claude-cli-token") {
        const has = wsContext.isolated() ? !!wsContext.credentials().claudeOauthToken : !!secrets.claudeCliToken();
        return send(res, 200, { source: has ? "saved" : "none", cli: await claudeCliStatus() });
      }
      if (route === "PUT /integrations/claude-cli-token") {
        const b = await readJson(req);
        secrets.setClaudeCliToken(typeof b.token === "string" ? b.token : "");
        await claudeCliStatus(true);
        return send(res, 200, { ok: true, source: secrets.claudeCliToken() ? "saved" : "none", cli: await claudeCliStatus() });
      }
      if (route === "PUT /integrations/default-model") {
        const b = await readJson(req);
        const model = typeof b.model === "string" ? b.model.trim() : "";
        secrets.setDefaultModel(model);
        return send(res, 200, { ok: true, defaultModel: secrets.defaultModel() });
      }
      if (route === "GET /integrations/mcp") {
        return send(res, 200, { servers: secrets.mcpServers(), presets: MCP_PRESETS });
      }
      if (route === "PUT /integrations/mcp") {
        const b = await readJson(req);
        const id = String(b.id || newId("mcp")).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
        const name = String(b.name || id).trim().slice(0, 80);
        const transport = (["http", "sse", "stdio"].includes(String(b.transport)) ? String(b.transport) : "http") as "http" | "sse" | "stdio";
        const list = secrets.mcpServers();
        const existing = list.find((x) => x.id === id);
        const entry = id === "hunyuan3d" ? { ...MCP_PRESETS.find(p => p.id === id)!, enabled: b.enabled !== false } : {
          id,
          name,
          transport,
          enabled: b.enabled !== false,
          url: typeof b.url === "string" ? b.url.trim() : existing?.url,
          headers: b.headers && typeof b.headers === "object" ? b.headers : existing?.headers,
          command: typeof b.command === "string" ? b.command.trim() : existing?.command,
          args: Array.isArray(b.args) ? b.args.map(String) : existing?.args,
          env: b.env && typeof b.env === "object" ? b.env : existing?.env,
          description: typeof b.description === "string" ? b.description.slice(0, 240) : existing?.description,
        };
        const next = existing ? list.map((x) => (x.id === id ? entry : x)) : [...list, entry];
        secrets.saveMcpServers(next);
        return send(res, 200, { ok: true, server: entry, servers: next });
      }
      m = url.pathname.match(/^\/integrations\/mcp\/([\w-]+)(?:\/(test))?$/);
      if (m) {
        const list = secrets.mcpServers();
        const entry = list.find((x) => x.id === m![1]);
        if (req.method === "DELETE" && !m[2]) {
          const next = list.filter((x) => x.id !== m![1]);
          secrets.saveMcpServers(next);
          return send(res, 200, { ok: true, servers: next });
        }
        if (req.method === "POST" && m[2] === "test") {
          if (!entry) return send(res, 404, { error: "Unknown MCP server." });
          return send(res, 200, await testMcpServer(entry));
        }
      }
      if (route === "PUT /integrations/voice") {
        const b = await readJson(req);
        secrets.setVoiceSettings({
          ...(b.sttProvider !== undefined ? { sttProvider: b.sttProvider } : {}),
          ...(b.sttModel !== undefined ? { sttModel: String(b.sttModel).trim() || undefined } : {}),
          ...(b.sttLanguage !== undefined ? { sttLanguage: String(b.sttLanguage).trim().toLowerCase() } : {}),
          ...(b.ttsProvider !== undefined ? { ttsProvider: b.ttsProvider } : {}),
          ...(b.ttsModel !== undefined ? { ttsModel: String(b.ttsModel).trim() || undefined } : {}),
          ...(b.ttsVoice !== undefined ? { ttsVoice: String(b.ttsVoice).trim() || undefined } : {}),
          ...(b.ttsSpeed !== undefined ? { ttsSpeed: Number(b.ttsSpeed) || 1.15 } : {}),
          ...(b.realtimeEnabled !== undefined ? { realtimeEnabled: Boolean(b.realtimeEnabled) } : {}),
          ...(b.realtimeModel !== undefined ? { realtimeModel: String(b.realtimeModel).trim() || undefined } : {}),
          ...(b.realtimeVoice !== undefined ? { realtimeVoice: String(b.realtimeVoice).trim() || undefined } : {}),
          ...(b.vadMode !== undefined ? { vadMode: b.vadMode === "server" ? "server" : "semantic" } : {}),
        });
        return send(res, 200, { ok: true, voice: voiceInfo(), settings: secrets.voiceSettings() });
      }
      if (route === "PUT /integrations/image") {
        const b = await readJson(req);
        secrets.setImageSettings({
          ...(b.provider !== undefined ? { provider: b.provider } : {}),
          ...(b.openaiModel !== undefined ? { openaiModel: String(b.openaiModel).trim() || undefined } : {}),
          ...(b.geminiModel !== undefined ? { geminiModel: String(b.geminiModel).trim() || undefined } : {}),
          ...(b.quality !== undefined ? { quality: b.quality } : {}),
        });
        return send(res, 200, { ok: true, settings: secrets.imageSettings() });
      }
      if (route === "PUT /integrations/figma") {
        const b = await readJson(req);
        if (b.token !== undefined && secrets.figmaSource() === "env" && String(b.token).trim()) {
          return send(res, 409, { error: "FIGMA_TOKEN is set in backend .env, which always wins." });
        }
        secrets.setFigmaSettings({
          ...(b.token !== undefined ? { token: String(b.token).trim() || undefined } : {}),
          ...(b.trialLimit !== undefined ? { trialLimit: Math.max(0, Number(b.trialLimit) || 0) } : {}),
          ...(b.cacheTtlMinutes !== undefined ? { cacheTtlMinutes: Math.max(1, Number(b.cacheTtlMinutes) || 15) } : {}),
        });
        const figma = secrets.figmaSettings();
        return send(res, 200, { ok: true, keySource: secrets.figmaSource(), trialLimit: figma.trialLimit ?? 10, cacheTtlMinutes: figma.cacheTtlMinutes ?? 15 });
      }
      if (route === "DELETE /integrations/figma") {
        secrets.setFigmaSettings({ token: undefined });
        return send(res, 200, { ok: true, keySource: secrets.figmaSource() });
      }
      if (route === "PUT /integrations/steel") {
        const b = await readJson(req);
        const before = steelConfig();
        secrets.setSteelSettings({
          ...(b.apiUrl !== undefined ? { apiUrl: String(b.apiUrl).trim().replace(/\/+$/, "") || undefined } : {}),
          ...(b.apiKey !== undefined ? { apiKey: String(b.apiKey).trim() || undefined } : {}),
          ...(b.useProxy !== undefined ? { useProxy: Boolean(b.useProxy) } : {}),
          ...(b.solveCaptcha !== undefined ? { solveCaptcha: Boolean(b.solveCaptcha) } : {}),
        });
        const after = steelConfig();
        if (before.apiUrl !== after.apiUrl || before.apiKey !== after.apiKey) { await wpAdmin.closeAll(); await switchSteel(); }
        const steel = await steelHealth();
        // New settings: look for a browser again now, and say whether one starts.
        const browser = steel.connected ? await checkBrowser() : browserState();
        return send(res, 200, { ok: true, steel: { ...steel, options: steelOptions(), browser, browserError: browserError() || undefined }, config: { ...steelConfig(), apiKey: undefined } });
      }
      if (route === "PUT /integrations/shell-sandbox") {
        // Railway sandboxes for OpenCode chats (src/opencode/sandboxHost.ts). The token is never sent back.
        const b = await readJson(req);
        const str = (v: unknown) => (v === undefined ? undefined : String(v).trim());
        secrets.setShellSandboxSettings({
          ...(b.railwayToken !== undefined ? { railwayToken: str(b.railwayToken) } : {}),
          ...(b.railwayTokenKind === "project" || b.railwayTokenKind === "account" ? { railwayTokenKind: b.railwayTokenKind } : {}),
          ...(b.railwayEnvironmentId !== undefined ? { railwayEnvironmentId: str(b.railwayEnvironmentId) } : {}),
          ...(b.publicUrl !== undefined ? { publicUrl: str(b.publicUrl)?.replace(/\/+$/, "") } : {}),
          // the site router (router/server.mjs): fixed addresses for websites built in sandboxes
          ...(b.siteRouterUrl !== undefined ? { siteRouterUrl: str(b.siteRouterUrl)?.replace(/\/+$/, "") } : {}),
          ...(b.siteRouterSecret !== undefined ? { siteRouterSecret: str(b.siteRouterSecret) } : {}),
          ...(b.sandboxAgent === "claude-code" || b.sandboxAgent === "opencode" || b.sandboxAgent === "" ? { sandboxAgent: b.sandboxAgent || undefined } : {}),
          ...(b.claudeOauthToken !== undefined ? { claudeOauthToken: str(b.claudeOauthToken) } : {}),
          ...(b.claudeModel !== undefined ? { claudeModel: str(b.claudeModel) } : {}),
          ...(b.sandboxPool !== undefined ? { sandboxPool: Math.max(0, Math.min(5, Math.floor(Number(b.sandboxPool) || 0))) } : {}),
        });
        const p = shellSandboxProvider();
        let check: { ok: boolean; error?: string } = { ok: false, error: "not configured" };
        if (p) check = await p.listActive().then(() => ({ ok: true }), (e) => ({ ok: false, error: (e as Error).message.slice(0, 200) }));
        const s = secrets.shellSandboxSettings();
        return send(res, 200, { ok: check.ok, error: check.error, configured: !!p, publicUrl: s.publicUrl ?? null, tokenKind: s.railwayTokenKind ?? null, siteRouterUrl: s.siteRouterUrl ?? null, siteRouterSecretSet: !!s.siteRouterSecret, sandboxAgent: s.sandboxAgent ?? "opencode", claudeModel: s.claudeModel ?? "sonnet", claudeAuth: s.claudeOauthToken ? "subscription" : "api-key", sandboxPool: s.sandboxPool ?? 0 });
      }
      if (route === "POST /integrations/steel/test") {
        const steel = await steelHealth();
        const browser = steel.connected ? await checkBrowser() : browserState();
        return send(res, 200, { ...steel, options: steelOptions(), browser, browserError: browserError() || undefined });
      }
      if (route === "GET /integrations/full-access") {
        const effFull = secrets.fullAccess();
        return send(res, 200, {
          enabled: effFull,
          themeWrites: config.allowThemeWrites || effFull,
          allowCli: config.allowCli || effFull,
          source: secrets.fullAccessSource(),
        });
      }
      if (route === "PUT /integrations/full-access") {
        if (caller.via === "account" && caller.account.role !== "owner") {
          return send(res, 403, { error: "Only owner accounts can change Full-Access Mode." });
        }
        const b = await readJson(req);
        if (secrets.fullAccessSource() === "env") {
          return send(res, 409, { error: "LC_FULL_ACCESS is forced in the backend .env file. Remove LC_FULL_ACCESS there to toggle from the UI." });
        }
        secrets.setFullAccess(Boolean(b.enabled));
        const effFull = secrets.fullAccess();
        return send(res, 200, {
          ok: true,
          enabled: effFull,
          themeWrites: config.allowThemeWrites || effFull,
          allowCli: config.allowCli || effFull,
          source: secrets.fullAccessSource(),
        });
      }
      if (route === "PUT /integrations/pagespeed") {
        const b = await readJson(req);
        const key = typeof b.apiKey === "string" ? b.apiKey.trim() : "";
        if (!/^[A-Za-z0-9_-]{20,80}$/.test(key)) return send(res, 400, { error: "That does not look like a Google API key (it starts with AIza…)." });
        if (secrets.pagespeedSource() === "env") return send(res, 409, { error: "LC_PAGESPEED_API_KEY is set in the backend .env, which always wins. Change it there." });
        secrets.setPagespeedKey(key);
        return send(res, 200, { ok: true, pagespeed: { keySource: secrets.pagespeedSource() } });
      }
      if (route === "DELETE /integrations/pagespeed") { secrets.setPagespeedKey(""); return send(res, 200, { ok: true, pagespeed: { keySource: secrets.pagespeedSource() } }); }

      // ---- AI providers: keys are stored on the backend only, never sent back
      // "Check again": re-reads the Claude CLI on this machine at once, so logging in does not need a restart.
      // ---- your computer: the connector that runs the Claude CLI on the person's own machine (connector.ts)
      if (route === "GET /integrations/connector") return send(res, 200, connector.info());
      if (route === "POST /integrations/connector/token") return send(res, 200, { token: connector.newToken(), ...connector.info() });
      if (route === "DELETE /integrations/connector/token") { connector.revoke(); return send(res, 200, connector.info()); }
      if (route === "POST /integrations/models/recheck") { await Promise.all([claudeCliStatus(true), codexCliStatus(true)]); return send(res, 200, { ok: true, models: await providerStatus() }); }

      // Add or drop a model name by hand, so a key can be used with models these lists have never heard of.
      m = url.pathname.match(PROVIDER_MODELS_RE);
      if (m && (req.method === "POST" || req.method === "DELETE")) {
        const id = m[1] as ProviderId;
        const b = await readJson(req);
        const name = typeof b.model === "string" ? b.model.trim() : "";
        if (!name) return send(res, 400, { error: "model is required (the model's name at this provider)." });
        if (name.includes(":")) return send(res, 400, { error: 'A model name cannot contain ":" - give the name only, the provider is already chosen.' });
        // Remove first, THEN read the status back - an object literal is built in writing order, so asking for the
        // status on the same line would report the list as it was a moment before.
        if (req.method === "DELETE") { secrets.removeProviderModel(id, name); return send(res, 200, { ok: true, models: await providerStatus() }); }
        if (b.test !== false) {
          const t = await testModel(`${id}:${name}`);
          if (!t.ok) return send(res, 400, { error: t.error, test: t });
        }
        secrets.addProviderModel(id, name);
        return send(res, 200, { ok: true, models: await providerStatus() });
      }

      m = url.pathname.match(PROVIDER_RE);
      if (m && req.method === "PUT") {
        const id = m[1] as ProviderId;
        const b = await readJson(req);
        const apiKey = typeof b.apiKey === "string" ? b.apiKey.trim() : undefined;
        const baseUrl = typeof b.baseUrl === "string" ? b.baseUrl.trim().replace(/\/+$/, "") : undefined;
        if (baseUrl && !/^https?:\/\//.test(baseUrl)) return send(res, 400, { error: "The address must start with http:// or https://" });
        if (apiKey && secrets.providerSource(id) === "env") return send(res, 409, { error: "This provider's key is set in the backend .env, which always wins. Change it there." });
        const before = (await providerStatus()).find((x) => x.id === id);
        secrets.setProvider(id, { ...(apiKey ? { apiKey } : {}), ...(baseUrl !== undefined ? { baseUrl } : {}) });
        const testWith = typeof b.testModel === "string" && b.testModel.trim() ? `${id}:${b.testModel.trim()}` : null;
        if (testWith) {
          const t = await testModel(testWith);
          if (!t.ok && apiKey && before?.keySource !== "saved") secrets.setProvider(id, null); // do not keep a key that does not work
          if (!t.ok) return send(res, 400, { error: t.error, test: t });
          return send(res, 200, { ok: true, test: t, models: await providerStatus() });
        }
        return send(res, 200, { ok: true, models: await providerStatus() });
      }
      if (m && req.method === "DELETE") { secrets.setProvider(m[1] as ProviderId, null); return send(res, 200, { ok: true, models: await providerStatus() }); }
      if (route === "POST /integrations/models/test") {
        const b = await readJson(req);
        if (!b.model) return send(res, 400, { error: "model is required (provider:model)." });
        return send(res, 200, await testModel(String(b.model)));
      }
      if (route === "GET /models") {
        const providers = await providerStatus();
        // Ready to pick right now: every model of every provider that can answer, as "provider:model".
        const choices = providers.filter((p) => p.ready).flatMap((p) => p.models.map((model) => ({ id: `${p.id}:${model}`, provider: p.id, providerName: p.name, model })));
        // OpenCode's own agent in a sandbox (subagents, shell, files, browser), when Railway sandboxes are set up.
        if (shellSandboxProvider() && /^https:\/\//.test(secrets.shellSandboxSettings().publicUrl ?? "")) {
          for (const p of providers.filter((x) => x.ready && (x.id === "openai" || x.id === "anthropic"))) {
            for (const model of p.models.slice(0, 3)) choices.push({ id: `opencode:${p.id}/${model}`, provider: "opencode" as ProviderId, providerName: "OpenCode (sandbox)", model: `${model}` });
          }
        }
        return send(res, 200, { defaultModel: secrets.defaultModel(), providers, choices });
      }
      if (route === "POST /integrations/hostinger/test") return send(res, 200, await checkHostinger());
      if (route === "PUT /integrations/hostinger") {
        const b = await readJson(req);
        const token = String(b.token ?? "").trim();
        if (!token) return send(res, 400, { error: "Paste a Hostinger API token." });
        if (secrets.hostingerSource() === "env") return send(res, 409, { error: "HOSTINGER_API_TOKEN is set in the backend .env, which always wins. Change it there." });
        const previous = secrets.hostingerSource() === "saved" ? secrets.hostingerToken() : "";
        secrets.setHostingerToken(token);
        await hostinger.reset();
        const h = await checkHostinger();
        if (!h.connected) { // never keep a token that does not work: put the previous one back
          secrets.setHostingerToken(previous ?? ""); await hostinger.reset();
          lastHealth = null;
          return send(res, 400, { error: h.error ?? "Could not connect with this token." });
        }
        for (const s of sites.list()) if (!s.hosting) await linkSite(s); // link existing sites automatically
        return send(res, 200, h);
      }
      if (route === "DELETE /integrations/hostinger") { secrets.setHostingerToken(""); await hostinger.reset(); return send(res, 200, await checkHostinger()); }

      // ---- screenshots taken by the agent
      const shot = url.pathname.match(/^\/screens\/(shot_[a-f0-9]+)$/);
      if (shot && req.method === "GET") {
        const f = screenshotPath(shot[1]);
        if (!f) return send(res, 404, { error: "Unknown screenshot" });
        if (url.searchParams.get("preview") === "webp") {
          const preview = await sharp(f).resize({ width: 1280, height: 1000, fit: "inside", withoutEnlargement: true })
            .webp({ quality: 76, effort: 2 }).toBuffer();
          res.writeHead(200, { "Content-Type": "image/webp", "Cache-Control": "private, max-age=86400" });
          return res.end(preview);
        }
        res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "private, max-age=86400" });
        return void fs.createReadStream(f).pipe(res);
      }

      m = url.pathname.match(/^\/sites\/([\w-]+)\/ping$/);
      if (m && req.method === "POST") { const s = sites.get(m[1]); if (!s) return send(res, 404, { error: "Unknown site" }); return send(res, 200, await new Bridge(s).ping()); }

      // ---- voice: what the person says -> text; the assistant's answer -> speech
      if (route === "GET /voice") {
        /**
         * Warm the site's own words while the person is still deciding to press the button.
         *
         * They are what keeps "AEROMATIC" from being heard as "aromatic", but reading them means reading the
         * site - seconds on a slow host - and the dictation socket only waits 400ms for them before starting
         * without. The widget asks for this endpoint when it opens, so the read happens then and the cache is
         * warm by the time anybody speaks. Fire and forget: nothing here waits for it.
         */
        const ws = sites.get(String(url.searchParams.get("siteId") ?? ""));
        const wp = url.searchParams.get("pageUrl");
        if (ws) void warmVoiceSession(ws, wp && /^https?:\/\//.test(wp) ? wp.slice(0, 300) : undefined).catch(() => {});
        return send(res, 200, {
        ...voiceInfo(),
        realtime: { available: realtimeAvailable(), model: realtimeModel(), voice: realtimeVoice() },
        // Streaming dictation: words while you talk. The widget falls back to uploading a file when it is off.
        stream: { available: realtimeAvailable(), model: dictateModel(), rate: DICTATE_RATE },
        });
      }
      // A short-lived client secret for ONE realtime call. The API key never leaves this machine.
      if (route === "POST /voice/realtime/session") {
        const b = await readJson(req).catch(() => ({} as any));
        const site = typeof b.siteId === "string" ? sites.get(b.siteId) : undefined;
        const voicePage = typeof b.pageUrl === "string" && /^https?:\/\//.test(b.pageUrl) ? b.pageUrl.slice(0, 300) : undefined;
        // The site is read once here, so the first thing the person says does not wait for it - and its own words go
        // to the realtime model, which otherwise hears "AEROMATIC" as "aromatic".
        const siteWords = site ? await warmVoiceSession(site, voicePage) : "";
        try {
          return send(res, 200, await createRealtimeSession({
            botName: typeof b.botName === "string" ? b.botName.slice(0, 60) : undefined,
            siteName: site?.name,
            pageUrl: voicePage,
            siteWords,
          }));
        } catch (e) {
          const raw = Number((e as any).status);
          return send(res, raw >= 400 && raw <= 599 ? raw : 502, { error: (e as Error).message });
        }
      }
      if (route === "POST /voice/transcribe") {
        const buf = await readBody(req, 12_000_000);
        return send(res, 200, await transcribe(buf, String(req.headers["content-type"] ?? ""), "", String(url.searchParams.get("lang") ?? "")));
      }
      if (route === "POST /voice/speak") {
        const b = await readJson(req);
        const audio = await speak(String(b.text ?? ""), typeof b.voice === "string" ? b.voice : undefined);
        res.writeHead(200, { "Content-Type": "audio/mpeg", "Content-Length": audio.length, "Cache-Control": "no-store" });
        return void res.end(audio);
      }

      // ---- files (images from the user's computer)
      if (route === "POST /files") {
        const buf = await readBody(req, 15_000_000);
        const name = path.basename(String(req.headers["x-filename"] ?? "image"));
        const mime = String(req.headers["content-type"] ?? "");
        const what = attachmentKind(mime, name);
        if (!what) return send(res, 415, { error: "That file cannot be attached. Images (png, jpg, gif, webp, avif, svg) and documents (pdf, docx, txt, md, csv) can." });
        // A document is read ONCE, here: the chat message is built synchronously later and cannot await.
        let text: string | undefined;
        if (what.kind === "document") {
          try {
            text = await extractText(buf, what.ext ?? ".txt");
          } catch (e: any) {
            return send(res, 422, { error: `That ${what.ext?.replace(".", "") ?? "document"} could not be read (${e?.message ?? "unreadable"}). A scanned PDF has no text in it - attach it as images instead.` });
          }
          if (!String(text).trim()) return send(res, 422, { error: "No text could be read from that file. If it is a scan or a picture of a document, attach it as an image instead." });
        }
        const meta = files.save(buf, name, mime, text);
        return send(res, 201, meta);
      }
      const fileMatch = url.pathname.match(/^\/files\/(file_[a-f0-9]+)$/);
      if (fileMatch && req.method === "GET") { // show an attached image in the chat
        try { const f = files.read(fileMatch[1]); res.writeHead(200, { "Content-Type": f.meta.mime, "Cache-Control": "private, max-age=3600" }); return void res.end(f.buf); }
        catch { return send(res, 404, { error: "Unknown file" }); }
      }

      // ---- live background task tracker (active/recent agent jobs, PageSpeed runs, plugin updates)
      if (route === "GET /background-tasks") {
        const visibleSites = anySite.list().filter((s) => canUseSite(caller, s.id));
        const activeJobs = runner.summaries("public", publicJob)
          .filter((j) => canUseJob(caller, j) && (j.status === "running" || j.status === "queued" || j.status === "waiting_approval"));
        const speedRuns = visibleSites.flatMap((s) => speed.history(s.id, undefined, 5).filter((r) => r.status === "running").map(runSummary));
        return send(res, 200, { jobs: activeJobs, speedRuns });
      }

      // ---- StreamableHTTP MCP endpoint: /mcp/:siteId (for Claude CLI --mcp-config, Antigravity, Codex, Cursor)
      const mcpMatch = url.pathname.match(/^\/mcp\/([\w-]+)$/);
      if (mcpMatch) {
        const ms = anySite.get(mcpMatch[1]);
        if (!ms || !canUseSite(caller, ms.id)) return send(res, 404, { error: "Unknown site" });
        const mcpJobId = url.searchParams.get("jobId") || undefined;
        // A call made for a chat: it must be that site's chat, it acts with the chat's own role, and every tool call
        // passes the backend's approval gate (browser policy, approvals, approval mode) - whatever engine made it.
        const mcpJob = mcpJobId ? runner.get(mcpJobId) : undefined;
        if (mcpJobId && (!mcpJob || mcpJob.siteId !== ms.id)) return send(res, 404, { error: "Unknown chat for this site" });
        const jobRole = mcpJob?.accountId ? accounts.get(mcpJob.accountId)?.role : undefined;
        const role = jobRole ?? (caller.via === "account" ? caller.account.role : "owner");
        const isOwner = role === "owner";
        const effFull = config.fullAccess || secrets.fullAccess();
        const body = req.method === "POST" ? await readJson(req) : undefined;
        const { server: mcp } = createLivecraftsMcpServer(ms, {
          files,
          allowThemeWrites: config.allowThemeWrites || effFull,
          fullAccess: isOwner && effFull,
          allowCli: isOwner && (config.allowCli || effFull),
          role,
          browserKey: mcpJobId ?? ms.id, // a chat's calls drive that chat's browser session (the one its Browser pane shows)
          ref: mcpJobId ? `${mcpJobId}#mcp` : "mcp-http",
          onProgress: mcpJobId ? (ev, d) => runner.emitExternal(mcpJobId, ev as any, d) : undefined,
          onToolStart: mcpJobId ? (t, inp) => runner.recordMcpToolStart(mcpJobId, t, inp) : undefined,
          onToolEnd: mcpJobId ? (t, inp, val, ok, err) => runner.recordMcpToolEnd(mcpJobId, t, inp, val, ok, err) : undefined,
          gate: mcpJobId ? (t, inp) => runner.gateToolCall(mcpJobId, t, inp ?? {}) : undefined,
        });
        // A sandbox chat's agent can hand its browser page to the person (a sign-in, a captcha, a code) and wait.
        if (mcpJobId && req.headers["x-livecrafts-sandbox"]) { // (the pass was checked above: this chat's own)
          // The agent makes its own website when the request needs one (wpbox/agentTools.ts).
          if (isOwner && (jobRole === "owner" || (!mcpJob?.accountId && config.apiToken))) {
            for (const action of ["prepare","status"] as const) {
              mcp.registerTool("hostinger_"+action, {
                description: action==="prepare"
                  ? "Only when the owner asks to deploy this clone to Hostinger. Prepare a package for owner review. Never publishes. Stop edits and check hostinger_status."
                  : "Check this chat's Hostinger migration progress. Only the owner can approve from the chat menu.",
                inputSchema:{},
              }, async () => {
                const name="hostinger_"+action;
                runner.recordMcpToolStart(mcpJobId,name,{});
                try {
                  const plan=await migration(ms,action,{},()=>wakeSandboxSite(ms,sites,"Hostinger migration"),true);
                  const error="error" in plan ? plan.error : undefined;
                  const result={destination:plan.domain,phase:plan.phase,error,expires:"until" in plan ? plan.until : undefined};
                  runner.recordMcpToolEnd(mcpJobId,name,{},result,!error,error);
                  return {content:[{type:"text" as const,text:JSON.stringify(result)}],isError:!!error};
                } catch(e) {
                  const error=(e as Error).message;
                  runner.recordMcpToolEnd(mcpJobId,name,{},{error},false,error);
                  return {content:[{type:"text" as const,text:error}],isError:true};
                }
              });
            }
          }
          registerWebsiteTools(mcp, { siteId: ms.id, sites, wake: (st) => wakeSandboxSite(st, sites, "the agent"), record: { start: (t, i) => runner.recordMcpToolStart(mcpJobId, t, i), end: (t, i, v, ok, err) => runner.recordMcpToolEnd(mcpJobId, t, i, v, ok, err) } });
          const gone = new AbortController(); // the agent stopped (Stop, a crash): the wait ends with it
          res.on("close", () => gone.abort());
          mcp.registerTool("request_sign_in", {
            description: "On a managed WordPress wp-login.php page this signs you in automatically. Otherwise hand YOUR browser page (the steel browser) to the person so they can sign in, solve a captcha or enter a code themselves, then wait until they give it back. "
              + "Use it when a page needs credentials or a human check: never ask for passwords in chat and never type them. Open the sign-in page first, then call this. "
              + "When it returns, take a fresh browser_snapshot (the page changed) and carry on with your task.",
            inputSchema: { reason: z.string().describe("One short sentence for the person: what to do, e.g. 'Sign in to your Google account so I can open Search Console.'") },
            annotations: { readOnlyHint: true },
          }, async (args: any) => {
            const reason = String(args?.reason ?? "Please sign in on this page.").slice(0, 300);
            if (!sandboxBrowserActive(mcpJobId)) return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: "Your browser is not open: open the sign-in page with browser_navigate first." }) }], isError: true };
            runner.recordMcpToolStart(mcpJobId, "request_sign_in", { reason });
            const managed = sites.get(ms.id);
            if (managed) {
              const url = await signInManagedWordPress(mcpJobId, managed, redirect =>
                new Bridge(managed).adminLogin({ redirect, actor: "Livecrafts", job: mcpJobId })
              ).catch(() => false as const);
              if (url !== null) {
                const out = url ? { ok: true, signedIn: true, url, note: "Sandbox signed in. Take a fresh browser_snapshot and continue." }
                  : { ok: false, signedIn: false, note: "Automatic sandbox sign-in failed. Use the Livecrafts WordPress tools instead. Do not ask for a password." };
                runner.recordMcpToolEnd(mcpJobId, "request_sign_in", { reason }, out, !!url, url ? undefined : out.note);
                return { content: [{ type: "text", text: JSON.stringify(out) }] };
              }
            }
            const r = await requestSandboxSignIn(mcpJobId, reason, 10 * 60_000, gone.signal);
            const out = r.done
              ? { ok: true, signedIn: true, url: r.url, title: r.title, note: "The person gave the page back. Take a browser_snapshot to see where it is now, then continue." }
              : { ok: false, signedIn: false, url: r.url, note: "The person did not finish within the time. Tell them in your answer what you need, or call request_sign_in again." };
            runner.recordMcpToolEnd(mcpJobId, "request_sign_in", { reason }, out, r.done, r.done ? undefined : "No sign-in yet");
            return { content: [{ type: "text", text: JSON.stringify(out) }] };
          });
        }
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on("close", () => { void transport.close().catch(() => {}); void mcp.close().catch(() => {}); });
        await mcp.connect(transport);
        await transport.handleRequest(req, res, body);
        return;
      }

      // ---- direct interactive Playwright / Steel control from the Workbench Browser pane (isolated per jobId)
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/browser\/info$/);
      if (m && req.method === "GET") {
        const j = runner.get(m[1]);
        const s = j ? anySite.get(j.siteId) : undefined;
        if (!j || !s || !canUseSite(caller, s.id)) return send(res, 404, { error: "Unknown job or site" });
        return send(res, 200, getInteractiveSessionInfo(j.id));
      }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/browser\/(open|click|hover|type|select|press|scroll|viewport)$/);
      if (m && req.method === "POST") {
        if (caller.via === "widget" || (caller.via === "account" && caller.account.role === "client")) return send(res, 403, { error: "Interactive browser control is limited to owner/developer accounts." });
        const j = runner.get(m[1]);
        const s = j ? anySite.get(j.siteId) : undefined;
        if (!j || !s || !canUseSite(caller, s.id)) return send(res, 404, { error: "Unknown job or site" });
        const b = await readJson(req);
        const action = m[2];
        const bKey = j.id;
        // The person's own clicks and keys, through the same policy as the assistant's (actor "person": their input
        // is allowed, a client account is refused, and there is no script route).
        const role = caller.via === "account" ? caller.account.role : undefined;
        const ROUTE_ACTION: Record<string, BrowserAction> = { open: "navigate", click: "click", hover: "hover", type: "type", select: "select", press: "press", scroll: "scroll", viewport: "viewport" };
        let out: any;
        try {
          out = await runBrowserAction({ actor: { kind: "person", role }, site: { url: s.url }, sessionKey: bKey, tool: `pane:${action}` }, ROUTE_ACTION[action],
            action === "open" ? { ...b, url: String(b.url || s.url).trim(), view: "live" } : action === "press" ? { key: String(b.key ?? "Enter") } : b);
        } catch (e) {
          if (e instanceof BrowserPolicyError || e instanceof BrowserApprovalRequired) return send(res, 403, { error: e.message });
          throw e;
        }
        const frame = { screenshotId: out.screenshotId, url: out.url, title: out.title, viewport: out.viewport, liveViewUrl: out.liveViewUrl };
        if (action === "open") runner.emitExternal(j.id, "browser_frame", { ...frame, action: "open", label: String(b.url || s.url).trim() });
        else if (action === "hover") runner.emitExternal(j.id, "browser_frame", { ...frame, action: "hover", click: out.click, label: out.click?.selector });
        else if (action === "click") runner.emitExternal(j.id, "browser_frame", { ...frame, action: "click", click: out.click, label: out.click?.selector });
        else if (action === "type") runner.emitExternal(j.id, "browser_frame", { ...frame, action: "fill", label: String(b.text ?? "").slice(0, 40) });
        else if (action === "select") runner.emitExternal(j.id, "browser_frame", { ...frame, action: "click", click: out.click, label: `${b.selector} = ${b.value}` });
        else if (action === "press") runner.emitExternal(j.id, "browser_frame", { ...frame, action: "fill", label: `Key: ${b.key}` });
        else if (action === "scroll") runner.emitExternal(j.id, "browser_frame", { ...frame, action: "scroll", scrolled: out.scrolled, label: `Scroll y=${out.scrolled?.y}` });
        else runner.emitExternal(j.id, "browser_frame", { ...frame, action: "viewport", device: b.device, label: `Viewport: ${b.device}` });
        return send(res, 200, out);
      }

      // ---- jobs
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/meshes\/([a-f0-9-]{36}\.glb)$/);
      if (m && req.method === "GET") {
        const job = runner.get(m[1]);
        if (!job || !canUseJob(caller, job)) return send(res, 404, { error: "Unknown job" });
        const mesh = await fs.promises.readFile(path.join(config.dataDir, "meshes", m[1], m[2])).catch(() => null);
        if (!mesh) return send(res, 404, {error:"Mesh unavailable"});
        res.writeHead(200, {"Content-Type":"model/gltf-binary","Cache-Control":"private, no-store",
          "X-Content-Type-Options":"nosniff","Content-Disposition":"attachment; filename=mesh.glb"});
        return res.end(mesh);
      }
      if (route === "GET /jobs") return send(res, 200, runner.summaries("public", publicJob).filter((j) => canUseJob(caller, j)));
      if (route === "POST /jobs") {
        const b = await readJson(req);
        const siteId = typeof b.siteId === "string" ? b.siteId : "";
        if (!b.prompt) return send(res, 400, { error: "prompt is required." });
        if (siteId && !canUseSite(caller, siteId)) return send(res, 404, { error: "Unknown site." });
        if (!siteId && caller.via === "widget") return send(res, 400, { error: "siteId is required." });
        // The central agent sees every website, Automation and tickets: the team only, never a client account.
        const workspace = b.scope === "workspace";
        if (workspace && siteId) return send(res, 400, { error: "The central agent works across websites: leave siteId out." });
        if (workspace && !isStaff(caller)) return send(res, 403, { error: "The central agent is for your team." });
        const limit = caller.via === "account" ? overLimit(caller.account) : null;
        if (limit) return send(res, 429, { error: limit });
        // A session started in a project: the project must be on the same site, and not archived.
        if (b.projectId && siteId) {
          const p = projects.get(String(b.projectId));
          if (!p || p.siteId !== siteId) return send(res, 400, { error: "That project is not on this site." });
          if (p.archived) return send(res, 409, { error: "That project is archived. Restore it to start a session in it." });
        }
        return send(res, 201, publicJob(runner.create(siteId, String(b.prompt), contextFor(b), fileIdsOf(b), { ...requestOpts(b, caller), ...(workspace ? { scope: "workspace" as const } : {}) })));
      }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/messages$/);
      if (m && req.method === "POST") { // follow-up message in the same conversation
        const b = await readJson(req);
        if (!b.prompt) return send(res, 400, { error: "prompt is required." });
        const limit = caller.via === "account" ? overLimit(caller.account) : null;
        if (limit) return send(res, 429, { error: limit });
        return send(res, 200, publicJob(runner.continue(m[1], String(b.prompt), contextFor(b), fileIdsOf(b), requestOpts(b, caller))));
      }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/ask$/);
      if (m && req.method === "POST") { // a question while the chat is working: answered on the side, the run goes on
        const b = await readJson(req);
        if (!b.prompt) return send(res, 400, { error: "prompt is required." });
        const limit = caller.via === "account" ? overLimit(caller.account) : null;
        if (limit) return send(res, 429, { error: limit });
        try { return send(res, 202, runner.ask(m[1], String(b.prompt))); }
        catch (e) { return send(res, 409, { error: (e as Error).message }); }
      }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/steer$/);
      if (m && req.method === "POST") { // "Stop and do this now": stop the running work, then send this as the corrected request
        const j = runner.get(m[1]);
        if (!j || !canUseJob(caller, j)) return send(res, 404, { error: "Unknown job" });
        const b = await readJson(req);
        const prompt = String(b.prompt ?? "").trim();
        if (!prompt) return send(res, 400, { error: "prompt is required." });
        const limit = caller.via === "account" ? overLimit(caller.account) : null;
        if (limit) return send(res, 429, { error: limit });
        try { return send(res, 200, publicJob(await runner.steer(m[1], prompt, requestOpts(b, caller)))); }
        catch (e) { return send(res, 409, { error: (e as Error).message }); }
      }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/queue$/);
      if (m && req.method === "POST") {
        const j = runner.get(m[1]);
        if (!j || !canUseJob(caller, j)) return send(res, 404, { error: "Unknown job" });
        const b = await readJson(req);
        const prompt = String(b.prompt ?? "").trim();
        const fileIds = fileIdsOf(b);
        if (!prompt && !fileIds.length) return send(res, 400, { error: "prompt or fileIds is required." });
        return send(res, 202, runner.enqueue(m[1], prompt || "Use the attached file(s).", contextFor(b), fileIds, requestOpts(b, caller)));
      }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/queue\/([\w-]+)$/);
      if (m && req.method === "DELETE") {
        const j = runner.get(m[1]);
        if (!j || !canUseJob(caller, j)) return send(res, 404, { error: "Unknown job" });
        return send(res, 200, runner.unqueue(m[1], m[2]));
      }
      m = url.pathname.match(/^\/jobs\/([\w-]+)$/);
      if (m && req.method === "DELETE") { try { runner.delete(m[1]); return send(res, 200, { ok: true }); } catch (e) { return send(res, 409, { error: (e as Error).message }); } }
      if (m && req.method === "GET") { await runner.syncChanges(m[1]); const j = runner.get(m[1]); return j ? send(res, 200, { ...publicJob(j), events: j.events }) : send(res, 404, { error: "Unknown job" }); }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/context$/);
      if (m && req.method === "GET") { try { return send(res, 200, runner.context(m[1])); } catch (e) { return send(res, 404, { error: (e as Error).message }); } }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/compact$/);
      if (m && req.method === "POST") { try { return send(res, 200, runner.compact(m[1])); } catch (e) { return send(res, 409, { error: (e as Error).message }); } }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/approvals$/);
      if (m && req.method === "POST") {
        const b = await readJson(req);
        if (!b.approvalId || typeof b.approved !== "boolean") return send(res, 400, { error: "approvalId and approved (true/false) are required." });
        return send(res, 200, publicJob(runner.respond(m[1], String(b.approvalId), b.approved, b.reason ? String(b.reason) : undefined, caller.via === "widget" ? caller.token : undefined)));
      }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/stop$/);
      if (m && req.method === "POST") { try { return send(res, 200, publicJob(runner.stop(m[1]))); } catch (e) { return send(res, 409, { error: (e as Error).message }); } }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/approval-mode$/);
      if (m && req.method === "PUT") { const b = await readJson(req); return send(res, 200, publicJob(runner.setApprovalMode(m[1], b.mode))); }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/requests\/(\d+)\/revert$/);
      if (m && req.method === "POST") { // revert everything one request changed
        try { return send(res, 200, await runner.revertRequest(m[1], Number(m[2]))); }
        catch (e) { return send(res, 409, { error: (e as Error).message }); }
      }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/changes\/(lc_\d+)\/diff$/);
      if (m && req.method === "GET") { // GitHub-style diff of one change (from the site history)
        const j = runner.get(m[1]);
        const c = j?.changes?.find((x) => x.id === m![2]);
        const s = j ? anySite.get(j.siteId) : undefined;
        if (!j || !c || !s) return send(res, 404, { error: "Unknown change" });
        const d = await diffOf(c, bridgeFor(s, j.actorToken)).catch(() => null);
        return d ? send(res, 200, d) : send(res, 404, { error: "No diff stored for this change." });
      }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/changes\/(lc_\d+)\/revert$/);
      if (m && req.method === "POST") { // the Revert button on a change
        try { return send(res, 200, await runner.revertChange(m[1], m[2], "button")); }
        catch (e) { return send(res, 409, { error: (e as Error).message }); }
      }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/resume$/);
      if (m && req.method === "POST") {
        const body = await readJson(req);
        return send(res, 200, publicJob(runner.resume(m[1], typeof body?.model === "string" ? body.model.trim() : undefined)));
      }
      // ---- the assistant's own browser (wp-admin), watched live in the browser pane: a one-time ticket for the socket
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/browser\/inspect$/);
      if (m && req.method === "POST") {
        const j = runner.get(m[1]);
        if (!j || !canUseJob(caller, j)) return send(res, 404, { error: "Unknown job" });
        const b = await readJson(req).catch(() => ({}));
        const el = await wpAdmin.inspectAt(j.id, Number(b.x) || 0, Number(b.y) || 0).catch(() => null);
        return send(res, 200, { element: el });
      }
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/browser\/ticket$/);
      if (m && req.method === "POST") {
        const j = runner.get(m[1]);
        if (!j || !canUseJob(caller, j)) return send(res, 404, { error: "Unknown job" });
        const b = await readJson(req).catch(() => ({}));
        if (typeof b.width === "number" && typeof b.height === "number") wpAdmin.setPreferredView(j.id, b.width, b.height);
        // Taking over = acting in wp-admin as the site's Livecrafts administrator: the same people who get the tools.
        const control = caller.via !== "widget" || caller.user.deploy === true;
        return send(res, 200, { ticket: browserTickets.issue(j.id, control), expiresIn: 30, control, available: browserState() !== false, status: await wpAdmin.status(j.id) });
      }
      // The pane's "Open wp-admin": the chat's browser on a wp-admin screen (the Dashboard), without asking the model.
      // (/browser/open is the interactive Workbench browser above; this one is the wp-admin browser.)
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/browser\/admin$/);
      if (m && req.method === "POST") {
        const j = runner.get(m[1]);
        const s = j ? anySite.get(j.siteId) : undefined;
        if (isWeb(s)) return send(res, 400, { error: "This is an HTML website: it has no wp-admin." });
        if (!j || !s || !canUseJob(caller, j)) return send(res, 404, { error: "Unknown job" });
        if (caller.via === "widget" && caller.user.deploy !== true) return send(res, 403, { error: "Only people who can deploy changes may use the assistant's browser." });
        if (browserState() === false) return send(res, 503, { error: "This server has no browser (Chrome or Edge), so the assistant cannot work in wp-admin here." });
        const b = await readJson(req).catch(() => ({}));
        if (typeof b.width === "number" && typeof b.height === "number") wpAdmin.setPreferredView(j.id, b.width, b.height);
        const where = typeof b.path === "string" && b.path.length <= 400 ? b.path : "index.php";
        const who = caller.via === "account" ? caller.account.name : caller.via === "widget" ? caller.user.name : (j.actor?.name ?? j.accountName ?? "");
        const r = await wpAdmin.open(j.id, s, { bridge: new Bridge(s, j.actorToken), actor: who, path: where })
          .catch((e) => ({ ok: false as const, error: scrub((e as Error).message.split("\n")[0]) })) as { ok: boolean; error?: string; note?: string; url?: string; title?: string };
        // Only what the pane shows: never the screen listing (it is the model's), never a sign-in address.
        return send(res, r.ok ? 200 : 409, { ok: r.ok, error: r.error, note: r.note, url: r.url, title: r.title });
      }

      // ---- live progress (Server-Sent Events). Close the browser any time: the job keeps running; reconnect with ?after=<last seq>.
      m = url.pathname.match(/^\/jobs\/([\w-]+)\/events$/);
      if (m && req.method === "GET") {
        if (!runner.get(m[1])) return send(res, 404, { error: "Unknown job" });
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
        const after = Number(url.searchParams.get("after") ?? req.headers["last-event-id"] ?? 0) || 0;
        const off = runner.subscribe(m[1], (e) => res.write(`id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`), after);
        const ping = setInterval(() => res.write(": keep-alive\n\n"), 15_000);
        req.on("close", () => { off(); clearInterval(ping); });
        return;
      }

      return send(res, 404, { error: "Not found" });
    } catch (e) {
      // An error's status is whatever its thrower put there: a failed fetch to WordPress or OpenAI arrives as 0, and
      // writeHead(0) throws - inside this very handler - so the person got no answer at all, not even this one.
      const raw = Number((e as any).status);
      const status = raw >= 400 && raw <= 599 ? raw : raw === 0 ? 502 : 400;
      if (status >= 500) log("error", "request failed", { route, error: (e as Error).message });
      return send(res, status, { error: (e as Error).message });
    }
  });

  /**
   * Dictation, streamed: /voice/stream.
   *
   * The widget opens this socket, says which site and page it is on, and then sends raw 16-bit PCM at
   * DICTATE_RATE as it records, with a "commit" whenever its own voice detector says a sentence ended. Words come
   * back as they are heard. The OpenAI key stays here (see dictation.ts).
   *
   * The site is named so the session can be given the site's OWN words - the page map is already read and cached
   * for every voice session, and it is the difference between "AEROMATIC" and "aromatic".
   */
  // WebSocket upgrades, by path. One router: a WebSocketServer bound to the http server answers 400 to every path that
  // is not its own, so two of them on one server would refuse each other's connections.
  const wss = new WebSocketServer({ noServer: true });
  const browserWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
  const cdpWss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 * 1024, perMessageDeflate: false });
  server.on("upgrade", (req, socket, head) => {
    const u = new URL(req.url ?? "/", "http://x");
    const p = u.pathname;
    if (p === "/connector") return connector.handleUpgrade(req, socket, head);
    if (p === "/voice/stream") return wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
    if (p === "/browser/stream") return browserWss.handleUpgrade(req, socket, head, (ws) => browserWss.emit("connection", ws, req));
    if (p === "/sandbox/cdp") {
      // OpenCode's browser (Playwright MCP in a chat's sandbox) → the shared Chromium on Steel, key added here.
      const pass = passFrom(req.headers, u);
      if (!pass || !runner.get(pass.jobId)) { socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"); return socket.destroy(); }
      void connectSandboxCdp().then((upstream) => {
        if (socket.destroyed) { upstream.close(); return; }
        socket.once("close", () => upstream.close());
        cdpWss.handleUpgrade(req, socket, head, (ws) => relayCdp(ws, pass.jobId, upstream, href => {
          const site = sites.get(pass.siteId);
          if (!site?.build?.sandboxId?.startsWith("wprw:") || !URL.canParse(href)) return;
          const url = new URL(href);
          if (!url.searchParams.has("preview") || /\/wp-admin\//.test(url.pathname) ||
              !URL.canParse(site.url) || previewTarget(site.url, href) === undefined) return;
          return resolvePreview(site, href).then(link => {
            if (!link) throw Error("Draft unavailable");
            return link;
          });
        }));
      }, (error: Error) => {
        log("warn", "Sandbox browser unavailable", { jobId: pass.jobId, message: error.message });
        runner.emitExternal(pass.jobId, "bg_log", { level: "error", message: error.message });
        if (!socket.destroyed) socket.end("HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\nConnection: close\r\n\r\n");
      });
      return;
    }
    const bm = p.match(/^\/jobs\/([\w-]+)\/browser$/);
    if (bm) {
      // The ticket (one use, 30 seconds) came from POST /jobs/:id/browser/ticket, which checked who is asking.
      const t = browserTickets.take(String(u.searchParams.get("ticket") ?? ""), bm[1]);
      if (!t || !runner.get(bm[1])) { socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"); return socket.destroy(); }
      return browserWss.handleUpgrade(req, socket, head, (ws) => watchBrowser(ws, bm[1], t.control));
    }
    socket.destroy();
  });
  browserWss.on("connection", (client, req) => {
    const q = new URL(req.url ?? "/", "http://x").searchParams;
    const jobId = String(q.get("jobId") ?? "").trim();
    if (!jobId) { client.close(); return; }
    const info = getInteractiveSessionInfo(jobId);
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify({ type: "meta", ...info }));
    }
    const off = subscribeBrowserStream(jobId, (frame) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify({ type: "frame", ...frame }));
      }
    });
    client.on("close", off);
  });

  /** One browser pane: frames (binary JPEG) and events (JSON) out; take over, tabs and the person's input in. */
  const watchBrowser = (ws: WebSocket, jobId: string, control: boolean) => {
    let off: (() => void) | null = null;
    let closed = false;
    const toPane = (m: WpMessage) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (m.type === "frame") {
        if (ws.bufferedAmount > 200_000) return; // drop stale frames immediately so live control stays zero-lag
        ws.send(m.data, { binary: true });
      } else ws.send(JSON.stringify(m));
    };
    // OpenCode's browser in a sandbox chat (cdpRelay.ts) shows in the same pane - except while the person drives their
    // own browser for the chat (wpAdmin.openForPerson): then the pane is theirs, like a browser window.
    const navigationError = (type: string) => {
      if (["newtab", "goto", "start"].includes(type) && ws.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify({ type: "navigation_error" }));
    };
    let personView = false;
    const offSandbox = watchSandboxBrowser(jobId, (m) => { if (!personView) toPane(m); });
    ws.on("close", () => { closed = true; off?.(); offSandbox(); });
    void wpAdmin.watch(jobId, (m) => { if (personView || !sandboxBrowserActive(jobId)) toPane(m); }).then((stop) => { if (closed) stop(); else off = stop; });
    // One at a time, in the order they came: a key's down and up, or a click's press and release, must not overtake
    // each other. Pointer moves that pile up behind a slow step are dropped (only the newest one matters).
    let chain: Promise<unknown> = Promise.resolve();
    let queued = 0;
    ws.on("message", (raw, isBinary) => {
      if (isBinary) return;
      // The pane's size goes from anyone watching: it only fits the page to their window.
      if (!control) { try { const v = JSON.parse(String(raw)); if (v?.type === "viewport") void wpAdmin.resize(jobId, Number(v.width) || 0, Number(v.height) || 0); } catch { /* not for us */ } return; }
      let m: any;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (!m || typeof m !== "object") return;
      if (m.type === "mouse" && m.action === "move" && queued > 2) return;
      // The pane shows the agent's own browser (a sandbox chat): tabs, addresses and input go to that browser - the
      // person's tabs there, and the agent's page while it is handed to them (request_sign_in). cdpRelay.ts sandboxPane.
      if (sandboxBrowserActive(jobId) && !personView && SANDBOX_PANE_TYPES.has(m.type)) {
        queued++;
        chain = chain.then(() => sandboxPane(jobId, m)).catch(() => navigationError(m.type)).finally(() => { queued--; });
        return;
      }
      queued++;
      if (m.type === "start" || m.type === "newtab" || m.type === "goto" || (m.type === "control" && m.on === true)) personView = true;
      if (m.type === "control" && m.on === false) personView = false;
      chain = chain.then(() => {
        if (m.type === "viewport") return wpAdmin.resize(jobId, Number(m.width) || 0, Number(m.height) || 0);
        if (m.type === "control") return wpAdmin.takeOver(jobId, m.on === true);
        if (m.type === "tab" && typeof m.tab === "string" && /^(admin|preview|t\d{1,4})$/.test(m.tab)) return wpAdmin.showTab(jobId, m.tab);
        // The person's own browser for this chat: started when they ask for it (Open browser, +, an address), also
        // in a chat where the assistant has not opened one - or where only its sandbox browser showed.
        if (m.type === "start" || ((m.type === "newtab" || m.type === "goto") && !wpAdmin.has(jobId))) {
          const job = runner.get(jobId);
          const site = job ? anySite.get(job.siteId) : undefined;
          if (!site) return;
          if (m.type === "start" && isWeb(site)) return wpAdmin.startPersonTab(jobId, site);
          if (m.type === "start") return wpAdmin.openForPerson(jobId, site, new Bridge(site));
          return wpAdmin.startPersonTab(jobId, site, typeof m.url === "string" ? m.url : undefined);
        }
        if (m.type === "newtab" || m.type === "closetab" || m.type === "goto") return wpAdmin.personTab(jobId, m);
        return wpAdmin.input(jobId, m);
      }).catch(() => navigationError(m.type)).finally(() => { queued--; });
    });
  };
  wss.on("connection", async (client, req) => {
    const q = new URL(req.url ?? "/", "http://x").searchParams;
    const site = sites.get(String(q.get("siteId") ?? ""));
    const pageUrl = q.get("pageUrl") && /^https?:\/\//.test(q.get("pageUrl")!) ? q.get("pageUrl")!.slice(0, 300) : undefined;
    const say = (o: Record<string, unknown>) => { if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(o)); };

    const d = new Dictation({
      onReady: (model) => say({ type: "ready", model }),
      onSpeech: (speaking) => say({ type: "speech", speaking }),
      onPartial: (text, id) => say({ type: "partial", text, id }),
      onFinal: (text, id) => say({ type: "final", text, id }),
      onError: (message) => say({ type: "error", message }),
    });

    /**
     * The listener goes on NOW, before anything is awaited.
     *
     * Reading the site's words needs the site, which can take a second or be unreachable altogether - and ws
     * drops messages that arrive with no listener attached. Someone who presses the button and speaks straight
     * away would have had that first sentence thrown away here, with no error anywhere: an open socket, an idle
     * session and a person repeating themselves.
     */
    let frames = 0, commits = 0;
    const early: Array<{ bin: boolean; data: Buffer | string }> = [];
    let ready = false;
    const handle = (bin: boolean, data: Buffer | string) => {
      if (bin) { frames++; return d.send(data as Buffer); }
      let m: any;
      try { m = JSON.parse(String(data)); } catch { return; }
      if (m.type === "commit") { commits++; d.commit(); }
      /**
       * "Stop" means the microphone is off, not that the last sentence is forfeit.
       *
       * The widget commits whatever it was in the middle of and says stop in the same breath. Tearing the
       * upstream session down here would cancel that transcript on its way back - the one sentence the person
       * most expects to see, because they pressed Stop as they finished saying it. The socket closing (below)
       * ends the session for good either way.
       */
      if (m.type === "stop") setTimeout(() => d.stop(), 1_500).unref?.();
    };
    client.on("message", (data, isBinary) => {
      if (!ready) { if (early.length < 500) early.push({ bin: isBinary, data: isBinary ? (data as Buffer) : String(data) }); return; }
      handle(isBinary, isBinary ? (data as Buffer) : String(data));
    });
    client.on("close", () => {
      log("info", "dictation closed", { site: site?.id, frames, commits });
      d.stop();
    });

    /**
     * The site's own words are worth a SHORT wait and no more.
     *
     * They are what keeps "AEROMATIC" from coming back as "aromatic", and they are usually already cached for
     * this site and page, which costs nothing. But reading them means talking to WordPress, which can hang when
     * the site is slow or archived, and nobody should wait on a web server before their microphone works. So:
     * wait a moment, start either way, and apply them later if they were slow - the first sentence then guesses
     * the brand names, which beats a microphone that takes five seconds to open.
     */
    const words = site ? warmVoiceSession(site, pageUrl).catch(() => "") : Promise.resolve("");
    const inTime = await Promise.race([words, new Promise<"">((r) => setTimeout(() => r(""), 400))]);
    d.start({ siteWords: inTime, language: q.get("lang") ?? undefined });
    ready = true;
    for (const e of early.splice(0)) handle(e.bin, e.data);
    if (!inTime) void words.then((w) => d.addSiteWords(w));
  });

  // The chat's own MCP address (Claude CLI native MCP, OpenCode) is known as soon as this server listens - also when
  // it is embedded (tests) rather than started by main().
  server.on("listening", () => {
    const addr = server.address();
    if (!runner.localServerUrl && addr && typeof addr !== "string") runner.localServerUrl = `http://127.0.0.1:${addr.port}`;
  });
  return server;
}

// Start only when run directly (the tests import createApp), or through server.js on a host.
const runDirectly = !!process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
if (runDirectly || process.env.LC_START_SERVER === "1") {
  const sites = new JsonStore<Site>(path.join(config.dataDir, "sites"));
  const jobs = new JsonStore<Job>(path.join(config.dataDir, "jobs"));
  const files = new FileStore();
  const runner = new JobRunner(jobs, sites, buildAgent(files, { connectedUrls: () => sites.list().map((x) => x.url) }));
  const cutOff = runner.recover();
  board.attach(runner, { get: (id) => findSite(sites, id), list: () => everySite(sites) }); // queued board work goes on after a restart
  autopilot.attach(); // scheduled AMC routines tick every minute from boot
  documents.recover((d) => projects.get(d.projectId)?.model || config.model);
  const server = createApp(runner, sites, files);
  server.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code === "EADDRINUSE") {
      console.error(`\nPort ${config.port} is already in use - another Livecrafts backend (or another program) is running.\n` +
        `  • Close the other terminal window running "npm start" (or press Ctrl+C there), then run npm start again.\n` +
        `  • Or start this one on another port:   $env:PORT=8792; npm start\n`);
      process.exit(1);
    }
    throw e;
  });
  const shutdown = async () => { await wpAdmin.closeAll(); await closeBrowser(); await hostinger.reset(); process.exit(0); };
  process.on("SIGINT", shutdown);
  // Can this machine run a browser at all? (The Hostinger-hosted backend cannot: the assistant then gets no wp-admin
  // browser tools.) Checked once, a moment after start, so starting is not slowed down.
  // With Steel configured, only its connection is checked: a Steel browser costs while it is open, so it starts when
  // something needs it.
  setTimeout(() => { void (steelConfig().configured && process.env.LC_BROWSER !== "server" ? steelHealth().then((h) => markBrowser(h.connected, h.error ?? "")) : checkBrowser()).then((ok) => log(ok ? "info" : "warn", ok ? "browser ready" : "no browser on this server: wp-admin browser, screenshots and visual checks are off", {})); }, 3000).unref();
  // A crash is written to data/backend-errors.log (the window may be closed before anyone reads it). A failed promise
  // nobody waited for (e.g. a browser that could not be cleaned up) is logged but does not stop the backend.
  const crashLog = (kind: string, e: unknown) => {
    const line = `[${new Date().toISOString()}] ${kind}: ${(e as Error)?.stack ?? String(e)}\n`;
    try { fs.mkdirSync(config.dataDir, { recursive: true }); fs.appendFileSync(path.join(config.dataDir, "backend-errors.log"), line); } catch { /* disk full / read-only: console only */ }
    console.error(line);
  };
  process.on("unhandledRejection", (e) => crashLog("unhandled promise rejection (backend keeps running)", e));
  process.on("uncaughtException", (e) => { crashLog("CRASH", e); process.exit(1); });
  process.on("SIGTERM", shutdown);
  const onListening = () => {
    // One-process hosts (Railway, a VPS: LC_AUTO_RESUME=1 or Railway's own variable) carry on with the chats a deploy
    // cut off. Hostinger runs two processes, so there the person presses Resume.
    if (cutOff.length && (process.env.LC_AUTO_RESUME === "1" || (process.env.RAILWAY_ENVIRONMENT_ID && process.env.LC_AUTO_RESUME !== "0"))) {
      setTimeout(() => {
        const resumed = runner.resumeAfterRestart(cutOff);
        if (resumed.length) log("info", `carried on with ${resumed.length} chat(s) cut off by the restart`, { jobs: resumed });
      }, 2000).unref();
    }
    const addr = server.address();
    if (addr && typeof addr !== "string") {
      runner.localServerUrl = `http://127.0.0.1:${addr.port}`;
    }
    console.log(typeof config.port === "number"
      ? `Livecrafts backend on http://${config.host}:${config.port}  (model: ${config.model})`
      : `Livecrafts backend on socket ${config.port}  (model: ${config.model})`);
    if (!config.apiToken) console.log("WARNING: LC_API_TOKEN is not set - fine on localhost, set it before exposing this server.");
    if (config.model.startsWith("claudecli:")) {
      void claudeCliStatus(true).then((c) => console.log(c.ready
        ? `Claude CLI ready (${c.version}, ${c.authMethod ?? "signed in"}) - it answers in the background, no API credit needed.`
        : `WARNING: LC_MODEL is ${config.model} but the Claude CLI cannot answer: ${c.error ?? "unknown reason"}
   -> ${c.fix ?? 'Run "claude auth login" on the backend machine.'}`));
    } else if (!process.env.OPENAI_API_KEY && !config.model.includes("/") && !config.model.includes(":")) {
      console.log("WARNING: OPENAI_API_KEY is not set - jobs will fail until it is (or switch the model, e.g. LC_MODEL=claudecli:sonnet).");
    }
  };
  // Fresh website boxes kept warm (opencode/sandboxPool.ts): nothing happens while sandboxes are off or the size is 0.
  startSandboxPool({
    dataDir: config.dataDir, provider: () => shellSandboxProvider(), size: () => secrets.shellSandboxSettings().sandboxPool ?? 0,
    template: () => wordpressTemplateNow(), prepare: (p, t) => ensureSandboxImage(p, t, (_l, m) => log("info", "sandbox pool", { message: m })),
    ports: { publicPort: SANDBOX_OC_PORT, extraPublicPorts: [WP_SITE_PORT] },
    onLog: (level, message) => log(level, "sandbox pool", { message }),
  });
  if (typeof config.port === "number") server.listen(config.port, config.host, onListening);
  else server.listen(config.port, onListening);
}
