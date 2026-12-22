import { sandboxPreview } from "./wpbox/draftPreview.js";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { tool } from "ai";
import { z } from "zod";
import { Bridge, BridgeError, type PostType } from "./bridge.js";
import type { FileStore } from "./files.js";
import type { SiteFiles } from "./sitefiles.js";
import type { HostingerClient } from "./hostinger.js";
import type { Device } from "./browser.js";
import { scrapeExternalUrl, screenshotExternalUrl, screenshotPath } from "./browser.js";
import { forModel, runBrowserAction } from "./browserActions.js";
import { BROWSER_TOOL_ACTIONS, INPUT_ACTIONS, type BrowserAction, type PolicyActor } from "./browserPolicy.js";
import { config } from "./config.js";
import { MOCKUP_PRESETS, renderStudioMockup } from "./mockups.js";
import { runSubagentTask, runSubagentsBatch } from "./subagents.js";
import { notRun, type Verifier } from "./verify.js";
import { downloadImage, webSearch } from "./net.js";
import { kb, optimizeImage } from "./imageOptimize.js";
import { healthFindings, HEALTHY_SCORE } from "./shared/healthFindings.js";
import { board } from "./board.js";

/** Can this server run a shell at all? Asked once (a hosted plan may have no usable bash). */
let shellOk: Promise<boolean> | null = null;
function localShellWorks(): Promise<boolean> {
  if (process.env.LC_LOCAL_SHELL === "0") return Promise.resolve(false);
  shellOk ??= execFileAsync("/bin/bash", ["-lc", "echo ok"], { timeout: 5000 }).then((r) => r.stdout.trim() === "ok").catch(() => false);
  return shellOk;
}
import type { Skills } from "./skills.js";
import { captureReference, buildClone, type CloneStage } from "./clone.js";
import { studyReference } from "./reference.js";
import { referenceTools, type HouseStyles } from "./houseStyle.js";
import { builderTools, BUILD_TOOLS, motionTools } from "./builder.js";
import { makeComponentTools } from "./componentTools.js";
import { generateImage, geminiImage, imageEditAvailable, imagesAvailable, type ImageShape, type InputImage } from "./images.js";
import { chooseTerms } from "./terms.js";
import { compareRuns, sameHost, summarize, type SpeedDevice, type SpeedRuns } from "./pagespeed.js";
import { workspaceTools } from "./workspace.js";
import { pluginJobs } from "./pluginJobs.js";
import { Abilities } from "./abilities.js";
import type { SiteCache } from "./sessions.js";
import { readFigma } from "./figma.js";
import { documents } from "./documents.js";
import { deploySite, passInfo } from "./deploy.js";

/**
 * The assistant's tools. Every write goes to the site as a DRAFT through the Livecrafts plugin (POST /changes):
 * editors see it in the preview, visitors only after a person deploys. The plugin validates each change against its
 * real source (Elementor control, block markup, ACF field type ...), stores it and reads it back; the backend then
 * checks the page in a real browser (verify.ts) and hands the result to the model with the tool result.
 */

const execFileAsync = promisify(execFile);

/** Expected failures become a normal tool result the model can read and react to (instead of crashing the loop). */
async function safe<T>(fn: () => Promise<T>): Promise<T | { ok: false; error: string; status?: number; code?: string; data?: unknown }> {
  try { return await fn(); }
  catch (e) {
    if (e instanceof BridgeError) return { ok: false, error: e.message, status: e.status, code: e.code };
    return { ok: false, error: (e as Error).message };
  }
}

/** Words of an article's visible text (block comments and tags removed). */
/** Inline styling in block markup that would override the site's brand (colours, fonts, sizes). */
export function brandOverrides(html: string): string[] {
  const found = new Set<string>();
  if (/<[a-z][^>]*\sstyle\s*=/i.test(html)) found.add("inline styles");
  const attrs = [...String(html).matchAll(/<!--\s*wp:[a-z0-9/-]+\s+(\{[\s\S]*?\})\s*\/?-->/gi)].map((m) => m[1]).join(" ");
  if (/"(textColor|backgroundColor|gradient|borderColor)"\s*:|"color"\s*:\s*\{/.test(attrs)) found.add("colours");
  if (/"(fontFamily|fontSize)"\s*:|"typography"\s*:\s*\{/.test(attrs)) found.add("fonts / sizes");
  if (/class="[^"]*\bhas-[a-z0-9-]+-(color|background-color|font-size|font-family)\b/i.test(html)) found.add("colour / font classes");
  return [...found];
}

/** Added to a tool's note when the browser check of a new page / post did not pass (failed, incomplete or not run). */
function failedNote(r: any): string {
  const v = r?.verification;
  if (!v || v.status === "passed" || (v.status === undefined && v.passed === true)) return "";
  if (v.status === "failed" || (v.status === undefined && v.passed === false))
    return ` THE BROWSER CHECK FAILED: ${v.summary} ${(v.checks ?? []).filter((c: any) => c.ok === false).map((c: any) => c.detail).join(" ")} Tell the person what is wrong instead of reporting success.`;
  return ` NOT VERIFIED (${v.status}): ${v.summary}`;
}

export function htmlWords(html: string): number {
  const t = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").trim();
  return t ? t.split(/\s+/).length : 0;
}

/**
 * The page map can be big; give the model a compact, stable view of it.
 *
 * Exported because the SAME shape is now put in front of the model at the start of a run (see siteContext in
 * jobs.ts). Two renderings of a page map would drift, and the model would be told two different things.
 */
export function compactMap(m: any) {
  const values = [...(m.acf ?? []).filter((e: any) => e.kind === "acf"), ...(m.elementor ?? []), ...(m.divi ?? [])].slice(0, 200).map((e: any) => ({
    target: e.tid, label: e.label, type: e.ftype,
    value: e.ftype === "image" ? `[image id ${e.value}] ${e.url}` : String(e.value).slice(0, 200),
  }));
  const rows = (m.acf ?? []).filter((e: any) => e.kind === "acf-rows").map((e: any) => ({ rows: e.name, label: e.label, type: e.ftype, count: e.rows, min: e.min, max: e.max, layouts: e.layouts }));
  return {
    ok: true, view: m.view, post: m.post, builders: m.builders, drafts: m.drafts, values, acfRows: rows.length ? rows : undefined,
    elementorOutline: m.elementor_outline?.length ? m.elementor_outline.slice(0, 250) : undefined,
    diviOutline: m.divi_outline?.length ? m.divi_outline.slice(0, 250) : undefined,
    howToChange: "acf:<field key>:<post> → make_change kind acf.field target <field key>; acfv:<meta>:<post> → kind acf.value target <meta>; el:<post>:<id>:<setting> → kind el.setting target <id>:<setting>; divi:<post>:<path>:<field> → kind divi.text (or divi.link) target <path>:<field>.",
  };
}

/** A change as the model needs to see it: short, with its id for revert_change. */
const changeView = (c: any) => c && ({ id: c.id, status: c.status, summary: c.summary, kind: c.kind, target: c.target, object: c.object?.label, by: c.user?.name, source: c.source, at: c.at, release: c.release ?? undefined, reverts: c.reverts ?? undefined });

export interface ToolExtras {
  siteFiles?: SiteFiles | null;         // theme files (read; writes only when allowed)
  allowThemeWrites?: boolean;
  hostinger?: HostingerClient | null;   // read-only API questions
  abilities?: boolean;                  // false = no WordPress Abilities tools (tests)
  browser?: {
    inspect: (a: { url?: string; text?: string; selector?: string; device?: Device; view?: "draft" | "live" }) => Promise<unknown>;
    screenshot: (a: { url?: string; selector?: string; text?: string; device?: Device; fullPage?: boolean; view?: "draft" | "live" }) => Promise<unknown>;
    design?: (a: { url?: string; device?: Device; view?: "draft" | "live" }) => Promise<unknown>;
    read?: (a: { url?: string; device?: Device; view?: "draft" | "live" }) => Promise<unknown>;
  } | null;
  verifier?: Verifier | null;
  /** The page the person is on (default page for checks). */
  pageUrl?: () => string | undefined;
  /** Reference stored with every change: which chat and request made it. */
  ref?: () => string;
  /** A fresh view-only token so the live browser can show drafts without a login (agent.ts supplies it). */
  previewToken?: () => Promise<string | undefined>;
  /** An HTML website's drafts for the browser (webBridge.ts). */
  draftFiles?: import("./browser.js").DraftFiles;
  skills?: Skills | null;
  /** House styles and AI settings (study_reference / save_house_style); null = no reference tools (tests). */
  houseStyles?: HouseStyles | null;
  /** Addresses of the team's connected sites: they may be cloned with study_reference purpose "clone". */
  connectedUrls?: () => string[];
  /** The site is in build mode: offer build_theme, activate_theme, site_settings, set_navigation, set_motion. */
  buildTools?: boolean;
  planTool?: boolean;                   // "once per request" approval mode: offer propose_plan
  /** Offer offer_layouts: the person picks a section's layout from pictures. Off = the assistant decides alone. */
  layoutPicker?: boolean;
  fetchImpl?: typeof fetch;             // tests: fake the internet for image downloads
  allowPrivateImageHosts?: boolean;     // tests/demo only
  generateImage?: typeof generateImage; // tests: fake the image model
  /** PageSpeed reports (Google PageSpeed Insights / local Lighthouse); null = off. */
  speed?: SpeedRuns | null;
  siteId?: string;
  siteUrl?: string;
  projectId?: string;
  accountId?: string;
  role?: "owner" | "developer" | "client";
  fullAccess?: boolean;                 // owner-only: Hostinger write ops + plugin/functions file edits
  allowCli?: boolean;                   // owner-only: run_command scratch/shell tool
  browserKey?: string;                  // interactive browser session key (jobId for isolation)
  /** Who drives the interactive browser through these tools, for the browser policy: the chat agent (default) or an MCP client. */
  actorKind?: "agent" | "mcp";
  modelId?: string;                     // resolved model spec for subagent workers
  subagentRunner?: boolean;             // internal: prevent recursive subagent spawning
  extraTools?: Record<string, any>;     // external MCP server tools merged into this session
  abortSignal?: AbortSignal;
  onProgress?: (event: string, data: Record<string, unknown>) => void;
  /**
   * A voice session's memory of the site (sessions.ts): site_status, read_notes and get_page_map are read once and
   * then answered from here, instead of once per turn. Every write empties it, so a changed page is never read stale.
   */
  cache?: SiteCache | null;
  /** The assistant has its own wp-admin browser in this chat (wpadminTools.ts): also offer section_markup. */
  blockMarkup?: boolean;
}

const deviceSchema = z.enum(["desktop", "tablet", "mobile"]).optional().describe("Screen size (default desktop)");
const viewSchema = z.enum(["draft", "live"]).optional().describe("draft = with the unpublished changes, as editors see it (default); live = what visitors see now");
const postTypeSchema = z
  .string()
  .min(1)
  .max(40)
  .default("pages")
  .describe("A post type's REST base: \"pages\", \"posts\", or a Custom Post Type's base from list_content_types (e.g. \"cc_case_study\"). Call list_content_types first when the person names something that is not a page or a blog post.");
const reasonSchema = z.string().max(300).describe("One short sentence for the person approving: what changes and why");

export const CHANGE_KINDS = [
  "post.field", "post.meta", "acf.field", "acf.value", "acf.rows",
  "el.setting", "el.insert", "el.remove", "el.duplicate", "el.move",
  "block.text", "block.link", "block.image", "block.class", "block.replace", "block.insert", "block.remove", "block.move", "block.duplicate",
  "divi.text", "divi.link",
  "css.rule", "css.block",
  "meta.set", "meta.patch", "content.replace",
] as const;

/** Values that are objects/lists travel as JSON text (works with every model provider). */
function parseValue(v: string): unknown {
  const t = v.trim();
  if (/^[[{]/.test(t)) { try { return JSON.parse(t); } catch { /* plain text that starts with a bracket */ } }
  return v;
}

/** Share of the whole clone each stage covers, measured on stayflh.com (study 17 s in parallel, capture 14 s, uploads). */
const CLONE_SPAN: Record<CloneStage | "done", [number, number]> = {
  open: [2, 10], scroll: [10, 40], measure: [40, 46], motion: [46, 52], hover: [52, 58], sizes: [58, 64], upload: [64, 94], save: [94, 99], done: [100, 100],
};

/**
 * Live progress of clone_reference_page as "clone_progress" job events: the stage, how far (px scrolled, images
 * uploaded), elapsed time, an estimate of what is left, and - from a reference study that runs alongside - the
 * page's sections, fonts, colours and a picture, so the chat can show which part was looked at and which is left.
 */
export function cloneProgress(url: string, emit?: (event: string, data: Record<string, unknown>) => void) {
  const t0 = Date.now();
  let last = 0, lastStage = "", study: Record<string, unknown> | null = null;
  let state: { stage: CloneStage | "done"; done?: number; total?: number } = { stage: "open" };
  let sections: { heading: string; top: number; height: number }[] | undefined;
  const send = (force = false, extra: Record<string, unknown> = {}) => {
    if (!emit) return;
    const now = Date.now();
    if (!force && state.stage === lastStage && now - last < 700) return;
    last = now; lastStage = state.stage;
    const [a, b] = CLONE_SPAN[state.stage];
    const part = state.total ? Math.min(1, (state.done ?? 0) / state.total) : 0;
    const percent = Math.round(a + (b - a) * part);
    const elapsed = (now - t0) / 1000;
    const etaS = state.stage === "done" ? 0 : percent >= 12 ? Math.max(1, Math.round((elapsed / percent) * (100 - percent))) : Math.max(5, Math.round(45 - elapsed));
    emit("clone_progress", { url, ...state, percent, elapsedS: Math.round(elapsed), etaS, study, sections, ...extra });
  };
  let studied = false;
  // The style study opens its own page: it starts once the capture has closed its page (two heavy pages at once
  // on a shared browser stalled the capture), and is tried again once if its page had no body yet.
  const startStudy = () => {
    if (!emit || studied) return;
    studied = true;
    void studyReference(url, "style").catch(() => new Promise((r) => setTimeout(r, 1500)).then(() => studyReference(url, "style"))).then((p) => {
      study = {
        screenshotId: p.screenshotId, title: p.title,
        sections: p.sections.map((s) => ({ heading: s.heading.slice(0, 80), height: s.height, dark: s.dark })),
        fonts: [p.type.headingFont, p.type.bodyFont, ...p.type.accentFonts].filter((f, i, all) => f && all.indexOf(f) === i),
        colors: [p.colors.background, p.colors.text, ...p.colors.accents].filter(Boolean).slice(0, 6),
        button: p.shape.button ? { background: p.shape.button.background, radius: p.shape.button.radius } : null,
        stack: [p.stack.cms, p.stack.builder, ...p.motion.sliders].filter((x) => x && x !== "none" && x !== "unknown"),
      };
      send(true);
    }).catch(() => {});
  };
  send(true);
  return {
    step: ({ sections: found, ...p }: { stage: CloneStage; done?: number; total?: number; sections?: { heading: string; top: number; height: number }[] }) => {
      if (p.stage === "upload" || p.stage === "save") startStudy();
      if (found?.length) sections = found;
      state = p; send(p.stage !== lastStage || !!found?.length);
    },
    finish: (summary: Record<string, unknown>) => { state = { stage: "done" }; send(true, { summary }); startStudy(); },
  };
}

export function makeTools(bridge: Bridge, files: FileStore, extras: ToolExtras = {}) {
  const ref = () => extras.ref?.() ?? "";
  /** Read once per voice session (and once per run otherwise). */
  const once = <T>(key: string, read: () => Promise<T>): Promise<T> => (extras.cache ? extras.cache.get(key, read) : read());
  /** The site was written to: the session's status, notes and page maps are stale from here on. */
  const changed = () => extras.cache?.invalidate();
  const postCache = new Map<string, number>();
  const postIdOf = async (url?: string, post?: number) => {
    if (post) return post;
    const u = url || extras.pageUrl?.() || bridge.homeUrl;
    if (!postCache.has(u)) postCache.set(u, Number((await once(`map:${u}:draft`, () => bridge.map({ url: u, view: "draft" })))?.post?.id));
    return postCache.get(u)!;
  };
  /** Run a write; for one that changed a page, check it in a real browser before the model hears back. */
  const checked = async (pageUrl: string | undefined, write: () => Promise<any>, opts: { component?: string; softH1?: boolean } = {}) => {
    const v = extras.verifier;
    const before = v && pageUrl ? await v.before(pageUrl) : null;
    const res = await write();
    // The page is not what the session read any more. Done before the browser check, so nothing can read it stale.
    if (res?.ok !== false && !res?.unchanged) changed();
    if (res?.ok === false || res?.unchanged || !res?.change) return res;
    // A change that was made but not checked says so: a missing verification must never read as a pass.
    if (!v) return { ...res, verification: notRun("page checks are switched off (LC_VERIFY_CHANGES=0).") };
    if (!pageUrl) return { ...res, verification: notRun("no page address is known for this change.") };
    return { ...res, verification: await v.after(pageUrl, res.change, before, opts) };
  };
  /** A NEW page / post: open its preview the way the theme / page builder renders it (title, content, image, health). */
  const checkedNew = async (res: any, e: { title: string; content?: string; imageUrl?: string }) => {
    const v = extras.verifier;
    if (res?.ok) changed();
    if (!res?.ok || !res?.preview) return res;
    const verification = v ? await v.newPost(res.preview, e) : notRun("page checks are switched off (LC_VERIFY_CHANGES=0).");
    if (bridge.site?.build?.sandboxId?.startsWith("wprw:") && /[?&]page_id=/.test(res.preview)) {
      const preview = await sandboxPreview(bridge.site, Number(res.id)).catch(() => undefined);
      return { ...res, verification, preview, previewInfo: preview
        ? "Anyone with this link can view this draft page for 24 hours. Check its content before sharing."
        : "Draft saved. Guest link unavailable. Retry sandbox_preview with pageId. Never share preview=true." };
    }
    return { ...res, verification };
  };

  const reading = {
    site_status: tool({
      description:
        "What is going on on this site right now, like `git status`: the draft changes not deployed yet (per page, with ids), conflicts (someone changed the live site under a draft), " +
        "the last release, and changes made OUTSIDE Livecrafts since then (WP admin, Elementor editor - by whom). " +
        "THIS IS ALREADY IN YOUR SITE CONTEXT below, read fresh for this request: do not call this to start a request. Call it only to see changes made since you started working, or before reverting.",
      inputSchema: z.object({}),
      execute: async () => safe(async () => {
        const s = await once("status", () => bridge.status());
        return {
          ok: true,
          drafts: (s.drafts?.objects ?? []).map((o: any) => ({ object: o.object.label, url: o.object.url, changes: o.changes.map(changeView) })),
          draftCount: s.drafts?.count ?? 0, conflicts: s.conflicts, broken: s.broken, lastRelease: s.last_release,
          outsideChangesSinceRelease: (s.outside_changes_since_release ?? []).map(changeView), legacyOverlay: s.legacy_overlay ?? undefined, note: s.note,
        };
      }),
    }),
    site_history: tool({
      description: "The change history (like `git log`), newest first: who changed what, when, from where (assistant, widget, wp-admin, elementor), draft/live/discarded. Filter by page URL. Use it to answer 'what changed' and to find a change to revert.",
      inputSchema: z.object({ url: z.string().optional().describe("Only changes of this page"), status: z.enum(["draft", "live", "discarded"]).optional(), limit: z.number().int().min(1).max(100).optional() }),
      execute: async ({ url, status, limit }) => safe(async () => {
        const post = url ? await postIdOf(url) : undefined;
        const r = await bridge.changes({ post, status, limit: limit ?? 30 });
        return { ok: true, changes: r.changes.map(changeView) };
      }),
    }),
    change_details: tool({
      description: "One change in full: its before and after values (for changes made outside Livecrafts: what differed). Use it before reverting or to explain exactly what happened.",
      inputSchema: z.object({ id: z.number().int() }),
      execute: async ({ id }) => safe(async () => {
        const r = await bridge.change(id);
        const c = r.change ?? {};
        const cut = (v: unknown) => { const s = typeof v === "string" ? v : JSON.stringify(v ?? null); return s.length > 6000 ? s.slice(0, 6000) + "…" : s; };
        return { ok: true, ...changeView(c), before: cut(c.payload?.before), after: cut(c.payload?.after), diff: c.diff?.map((d: any) => ({ path: d.path, before: cut(d.before), after: cut(d.after) })) };
      }),
    }),
    read_notes: tool({
      description: "Your notes about this site and about a page (what you learned last time: where things are stored, brand rules, pitfalls). " +
        "The notes for the site and for the page the person is on are ALREADY IN YOUR SITE CONTEXT: call this only for a DIFFERENT page.",
      inputSchema: z.object({ url: z.string().optional().describe("Page URL (default: the page the person is on)") }),
      execute: async ({ url }) => safe(async () => {
        const post = await postIdOf(url);
        const r = await once(`notes:${post ?? ""}`, () => bridge.notes(post));
        return { ok: true, site: r.site?.text ?? "", page: r.page?.text ?? "", pageUpdated: r.page?.updated ?? null };
      }),
    }),
    write_notes: tool({
      description:
        "Replace your notes (site-wide, or for one page) with an updated version - short, factual, current. Write down what makes the next change faster and safer: where values are stored " +
        "(\"hero title = Elementor heading 3f2a1c\"), the page structure, the design tokens in use, things that did not work and why. Never personal data or passwords. Max ~2000 words.",
      inputSchema: z.object({ scope: z.enum(["site", "page"]), url: z.string().optional().describe("For page notes: the page URL (default: the page the person is on)"), text: z.string().max(20000) }),
      execute: async ({ scope, url, text }) => safe(async () => {
        const r = await bridge.setNotes(scope === "page" ? await postIdOf(url) : undefined, text);
        changed();
        return { ok: true, saved: scope, updated: r.notes?.updated };
      }),
    }),
    list_pages: tool({
      description: "List the pages of this WordPress site (id, title, url, status). Use it when the user names a page but gives no URL.",
      inputSchema: z.object({}),
      execute: async () => safe(async () => ({ ok: true, pages: (await bridge.listPages()).map((p) => ({ id: p.id, title: p.title?.rendered, url: p.link, status: p.status })) })),
    }),
    list_content_types: tool({
      description:
        "What kinds of content this site has: pages, blog posts AND its Custom Post Types (Case Studies, Projects, Team, ...), plus the taxonomies that classify them. " +
        "Call this FIRST whenever the person names something that is not a plain page or blog post. Use the returned `base` as the `type` for find_posts / create_page, and a taxonomy's `base` for list_terms / set_post_terms. " +
        "A type missing from this list was registered without show_in_rest and cannot be reached at all - say so instead of creating a page in its place.",
      inputSchema: z.object({}),
      execute: async () => safe(async () => {
        const [types, taxonomies] = await Promise.all([bridge.contentTypes(), bridge.contentTaxonomies()]);
        return {
          ok: true,
          types: types.map((t) => ({ base: t.base, label: t.label, taxonomies: t.taxonomies })),
          taxonomies: taxonomies.map((t) => ({ base: t.base, label: t.label, usedBy: t.types })),
          note: "Use `base` wherever a type or taxonomy is asked for. Anything not listed here is not exposed to the REST API.",
        };
      }),
    }),
    find_posts: tool({
      description:
        "Search content by title/text (published, drafts, private). Returns id, title, status, url, template. " +
        "type = a REST base: \"pages\", \"posts\", or a Custom Post Type's base from list_content_types.",
      inputSchema: z.object({ type: postTypeSchema, search: z.string().optional() }),
      execute: async ({ type, search }) => safe(async () => ({ ok: true, items: (await bridge.listPosts(type as PostType, search)).map((p: any) => ({ id: p.id, title: p.title?.raw ?? p.title?.rendered, status: p.status, url: p.link, template: p.template || "default" })) })),
    }),
    get_page_map: tool({
      description:
        "Everything editable on a page with its CURRENT value: ACF fields (also inside groups and repeater/flexible rows), Elementor content settings, ACF row lists, and the Elementor outline " +
        "(element ids, types, nesting, short text). Choose change targets from here. view draft (default) includes unpublished changes. " +
        "THE PAGE THE PERSON IS ON IS ALREADY MAPPED IN YOUR SITE CONTEXT below: call this only for a DIFFERENT page, for the live view, or to re-read a page AFTER you have changed it.",
      inputSchema: z.object({ url: z.string().optional().describe("Full page URL (default: the page the person is on, else the home page)"), view: viewSchema }),
      execute: async ({ url, view }) => safe(async () => {
        const u = url || extras.pageUrl?.() || bridge.homeUrl;
        const v = view ?? "draft";
        return compactMap(await once(`map:${u}:${v}`, () => bridge.map({ url: u, view: v })));
      }),
    }),
    read_meta: tool({
      description:
        "The content meta of a page or post (custom fields, SEO fields, builder data such as _elementor_data, gallery lists, anything a plugin stores): without key, every key with a short preview; " +
        "with key, that value in full (JSON decoded, so you can read the exact paths for a meta.patch). view draft (default) includes unpublished changes.",
      inputSchema: z.object({ id: z.number().int().optional(), url: z.string().optional(), key: z.string().max(255).optional(), view: viewSchema }),
      execute: async ({ id, url, key, view }) => safe(async () => {
        const r = await bridge.meta(await postIdOf(url, id), key, view ?? "draft");
        if (!key) return r;
        const text = JSON.stringify(r.value ?? null);
        return text.length > 60_000 ? { ...r, value: undefined, valueText: text.slice(0, 60_000), truncated: true, note: "Large value: patch by exact path; the beginning is shown." } : r;
      }),
    }),
    read_post: tool({
      description: "The title, status, template and RAW content (block markup) of a page/post as editors see it now (draft view), or as visitors do (live). Use it before changing blocks or content.",
      inputSchema: z.object({ id: z.number().int().optional(), url: z.string().optional(), view: viewSchema }),
      execute: async ({ id, url, view }) => safe(async () => {
        const p = await bridge.post(await postIdOf(url, id), view ?? "draft");
        const raw = String(p.content ?? "");
        return { ...p, content: raw.slice(0, 60_000), truncated: raw.length > 60_000, length: raw.length, blocks: /<!-- wp:/.test(raw) ? "Blocks are addressed by path: 0, 1, 2.0 ... (the n-th block, then the n-th block inside it)." : undefined };
      }),
    }),
    read_target: tool({
      description: "One ACF / Elementor value straight from the database: draft value, live value, definition, recent changes.",
      inputSchema: z.object({ target: z.string().describe("A target id from get_page_map (acf:…, acfv:…, el:…)") }),
      execute: async ({ target }) => safe(() => bridge.readTarget(target)),
    }),
    find_text: tool({
      description: "Find where given texts are stored in the database (post content, menu, widget, Elementor JSON, options ...). Use it when a text the user mentions is NOT in get_page_map.",
      inputSchema: z.object({ postId: z.number().int(), texts: z.array(z.string()).min(1).max(10) }),
      execute: async ({ postId, texts }) => safe(() => bridge.locate(postId, texts)),
    }),
    get_menus: tool({
      description: "Navigation menus: theme menu locations, every menu and its items (id, title, url). Menu link text/address can be changed with make_change (post.field title / post.meta _menu_item_url on the item id).",
      inputSchema: z.object({}),
      execute: async () => safe(async () => {
        const [locations, menus] = await Promise.all([bridge.menuLocations(), bridge.menus()]);
        const withItems = await Promise.all(menus.map(async (m: any) => ({
          id: m.id, name: m.name, locations: m.locations,
          items: (await bridge.menuItems(m.id)).map((i: any) => ({ id: i.id, title: i.title?.raw ?? i.title?.rendered, url: i.url, type: i.type, order: i.menu_order, parent: i.parent })),
        })));
        return { ok: true, locations: Object.values(locations ?? {}).map((l: any) => ({ location: l.name, description: l.description, menuId: l.menu || null })), menus: withItems };
      }),
    }),
    list_terms: tool({
      description:
        "Terms of a taxonomy with how many items use each (most used first). Without `taxonomy` it returns the blog's categories and tags. " +
        "Pass a taxonomy base from list_content_types (e.g. \"case_study_category\") for a Custom Post Type's own taxonomy. " +
        "Call it before create_blog_post and reuse existing names; only suggest a new one when nothing fits.",
      inputSchema: z.object({
        search: z.string().optional(),
        taxonomy: z.string().max(40).optional().describe("A taxonomy's REST base from list_content_types. Omit for the blog's categories + tags."),
      }),
      execute: async ({ search, taxonomy }) => safe(async () => {
        const view = (t: any) => ({ id: t.id, name: t.name, posts: t.count });
        if (taxonomy) return { ok: true, taxonomy, terms: (await bridge.terms(taxonomy, search)).map(view) };
        const [cats, tags] = await Promise.all([bridge.terms("categories", search), bridge.terms("tags", search)]);
        return { ok: true, categories: cats.map(view), tags: tags.slice(0, 60).map(view) };
      }),
    }),
  };

  /** A whole section pasted as HTML into one Elementor text-editor / HTML widget: editors could not edit it and it overlays the page. */
  const handWrittenSection = (kind: string, target: string, value: string): string | null => {
    if (/\[ai_[a-z_]+/.test(value) && /^(el\.|block\.)/.test(kind)) return "Refused: template shortcodes ([ai_...]) are not written by hand. Use place_component source \"template\": it applies the measured fit, checks the section on desktop / tablet / mobile and returns the proof. If place_component returns an error, tell the person the error instead of working around it.";
    const isWidgetHtml = (kind === "el.setting" && /:(editor|html|code|custom_html|content)$/.test(target)) || (kind === "el.insert" && /"(text-editor|html)"/.test(value.slice(0, 400)));
    if (!isWidgetHtml) return null;
    const blocks = (value.match(/<(div|section|article|figure|ul|h[1-6]|style)\b/gi) ?? []).length;
    if (blocks < 4 && !/<style\b/i.test(value)) return null;
    return "Refused: this pastes a whole section as HTML into one Elementor text-editor / HTML widget. Editors could not edit it and it breaks the page layout. " +
      "Use place_component (source \"template\" first - find_components shows it) or build it from containers, heading, text-editor, image and button widgets with el.insert. A text-editor widget holds paragraphs and lists only.";
  };

  const writing = {
    make_change: tool({
      description:
        "Make ONE draft change on the site (editors see it in the preview; visitors after a person deploys). The plugin checks it against the real source and reads it back; " +
        "then the page is checked in a real browser and you get `verification` - if it did not pass, fix or revert before saying it worked.\n" +
        "kind / target / value:\n" +
        "- post.field: title|content|excerpt|status (publish/draft/private) / text. Prefer block.* for parts of block content.\n" +
        "- post.meta: _thumbnail_id (attachment id) | _wp_page_template (template file) | _menu_item_url | _menu_item_target (\"_blank\" or \"\").\n" +
        "- acf.field: field key (field_…) / value. acf.value: meta name (e.g. sections_0_title) / value. acf.rows: repeater meta name / JSON {\"op\":\"add|remove|move|duplicate\",\"index\":n,\"to\":n|\"up\"|\"down\",\"layout\":\"…\"}.\n" +
        "- el.setting: <element id>:<control> (e.g. 3f2a1c:title, 3f2a1c:title_color, 3f2a1c:typography_font_size_mobile, 3f2a1c:_margin, 3f2a1c:_animation, 3f2a1c:hide_mobile) / value: text, #hex colour, \"32px\", \"10px 20px\", yes, " +
        "global:globals/colors?id=primary, or JSON for links/images ({\"id\":123}). Settings are checked against Elementor's own control definition.\n" +
        "- el.insert: <parent id|root>:<index|end> / ONE element as Elementor JSON {elType, widgetType, settings, elements}. el.remove|el.duplicate: <element id>. el.move: <element id> / up|down|{\"parent\":\"id\",\"index\":n}.\n" +
        "- block.text|block.link|block.image|block.class: block path (0, 2.1 …) / inline HTML | url | attachment id | class. block.replace: path / block markup. block.insert: <parent path>:<index|end> (\":end\" = end of page) / block markup. " +
        "block.remove: path / count. block.move: path / up|down|index. block.duplicate: path.\n" +
        "- divi.text|divi.link (a Divi page: its modules are shortcodes in the content): <module path>:<field> (e.g. 2.0.0.0:text, 2.0.0.1:button_text, 2.0.0.1:button_url) / text | url. " +
        "Field \"text\" is the module's own content (a Text module's rich text, so pass its whole HTML); any other field is one of the module's attributes. get_page_map lists every editable Divi field with its exact kind and target - take them from there, never guess a path.\n" +
        "- css.rule (site-wide styles, no target): JSON {\"selector\":\"…\",\"media\":\"\"|\"desktop\"|\"tablet\"|\"mobile\",\"declarations\":{\"color\":\"#0b3d91\"}} - values merge per selector+screen, \"\" removes one. " +
        "Never !important: make the selector more specific than the winning rule (inspect_element shows it). animation-name: lc-fade-in|lc-fade-up|lc-zoom-in|lc-slide-in-left|lc-slide-in-right.\n" +
        "- css.block: block name / raw CSS (for keyframes or several rules that belong together).\n" +
        "GENERAL KINDS - they reach any WordPress data, so use them whenever no kind above fits (any builder, any field plugin, custom post types, galleries):\n" +
        "- meta.set: <meta key> / the new value (text, number, or JSON object/list); JSON null deletes it. Any custom field, SEO field, builder setting stored as meta. read_meta shows what is there.\n" +
        "- meta.patch: <meta key holding JSON> / JSON Patch list, e.g. [{\"op\":\"test\",\"path\":\"/0/elements/1/settings/title\",\"value\":\"Old\"},{\"op\":\"replace\",\"path\":\"/0/elements/1/settings/title\",\"value\":\"New\"}]. " +
        "Ops: add (path ending /- appends to a list), remove, replace, move, copy, test. Changes one thing deep inside _elementor_data, Divi 5 / Bricks JSON, a gallery's image list - nothing else. Read the value with read_meta first and copy the path exactly; start with a test op on the old value.\n" +
        "- content.replace: target \"content\" / JSON {\"find\":\"exact old text\",\"replace\":\"new text\",\"all\":false} on the raw post content (read_post) - Divi 4 shortcodes, the classic editor, WPBakery, any shortcode attribute. find must appear exactly once (add surrounding text) unless all is true.",
      inputSchema: z.object({
        kind: z.enum(CHANGE_KINDS),
        url: z.string().optional().describe("Page the change is on (default: the page the person is on). Not needed for css.*"),
        post: z.number().int().optional().describe("Post id instead of url (e.g. a menu item id, an Elementor template id)"),
        target: z.string().max(300).default("").describe("See the kinds above (empty for css.rule)"),
        value: z.string().max(200_000).describe("The new value; objects and lists as JSON text"),
        label: z.string().max(80).optional().describe("Short name for a css.rule / css.block (shown in the CSS and the history)"),
        reason: reasonSchema,
      }),
      execute: async ({ kind, url, post, target, value, label }) => safe(async () => {
        const isCss = kind.startsWith("css.");
        const refused = handWrittenSection(kind, target, value);
        if (refused) return { ok: false, error: refused };
        const pageUrl = url || extras.pageUrl?.() || bridge.homeUrl;
        const postId = isCss ? undefined : await postIdOf(url, post);
        return checked(post && !url ? undefined : pageUrl, () => bridge.makeChange({ kind, post: postId, target, value: parseValue(value), label, ref: ref() }))
          .then((r: any) => r?.change ? { ...r, change: changeView(r.change), changeId: r.change.id } : r);
      }),
    }),
    ...(extras.houseStyles === null
      ? {}
      : {
          clone_reference_page: tool({
            description:
              "Load the clone skill for explicit replication requests. Rebuild one public reference URL as a responsive WordPress draft with local media and measured motion. Uses editable Elementor widgets when supported. Returns the preview, editor mode and coverage. Never publishes.",
            inputSchema: z.object({ url: z.string().url(), title: z.string().min(1).max(200).optional(), reason: reasonSchema }),
            execute: async ({ url, title }) =>
              safe(async () => {
                const origin = new URL(url).origin;
                const allowed = (address: string) => new URL(address).origin === origin;
                const progress = cloneProgress(url, extras.onProgress);
                const capture = await captureReference(url, allowed, extras.abortSignal, progress.step);
                const { content, report } = await buildClone(
                  capture,
                  async (src, alt) => {
                    const img = await downloadImage(src, fetchOpts);
                    if (img.mime === "image/svg+xml") {
                      const sharp = (await import("sharp")).default;
                      img.buf = await sharp(img.buf, { density: 144 }).png().toBuffer();
                      img.filename = img.filename.replace(/\.svg$/i, ".png");
                      img.mime = "image/png";
                    }
                    return (await bridge.uploadMedia(img.buf, img.filename, img.mime, undefined, alt)).url;
                  },
                  extras.abortSignal,
                  progress.step,
                );
                progress.step({ stage: "save" });
                const draft = { title: title || String(capture.title || new URL(url).hostname).slice(0, 200), content };
                const r = await checkedNew(await bridge.createPage({ ...draft, clone_reference: true, type: "page", ref: ref() }), draft);
                progress.finish({ images: report.imported, missing: report.missing.length, height: capture.height, sections: capture.nodes.length });
                return {
                  ...r,
                  change: changeView(r.change),
                  changeId: r.change?.id,
                  report,
                  note:
                    "Draft only. Check desktop and mobile previews, repair omissions and describe remaining differences. Elementor content fields use a measured layout. Verify the editor mode, linked videos, omitted embeds and interactions. Source scripts and submission endpoints are excluded." +
                    failedNote(r),
                };
              }),
          }),
        }),
    create_page: tool({
      description:
        "Create NEW content as a WordPress draft (visitors cannot see it; published when a person deploys). content = block markup (core blocks, responsive). Returns its id and preview link. " +
        "type = \"page\", \"post\", or a Custom Post Type's base from list_content_types (e.g. \"cc_case_study\"). " +
        "Call list_content_types first when the person asks for anything that is not a plain page or blog post - never create a page as a stand-in for a Custom Post Type, it lands outside that type's archive.",
      inputSchema: z.object({
        title: z.string().min(1).max(200), content: z.string().max(200_000).default(""), type: z.string().min(1).max(40).default("page").describe("\"page\", \"post\", or a Custom Post Type base from list_content_types"),
        slug: z.string().max(100).optional(), parent: z.number().int().optional(), template: z.string().max(200).optional(), excerpt: z.string().max(1000).optional(),
        terms: z.record(z.string().max(40), z.array(z.string().max(80)).max(20)).optional().describe("Taxonomy terms to set as it is created, by taxonomy slug from list_content_types: { \"case_study_category\": [\"Hackathon Products\"] }"),
        approvedNewTerms: z.array(z.string().max(80)).max(10).default([]).describe("New term names the PERSON agreed to add. Never fill this on your own."),
        reason: reasonSchema,
      }),
      execute: async (a) => safe(async () => {
        const r = await checkedNew(await bridge.createPage({ title: a.title, content: a.content, type: a.type, slug: a.slug, parent: a.parent, template: a.template, excerpt: a.excerpt, terms: a.terms, create_terms: a.approvedNewTerms, ref: ref() }), { title: a.title, content: a.content });
        return { ...r, change: changeView(r.change), changeId: r.change?.id, note: "Draft page. Preview it with the preview link; it goes live when a person deploys." + failedNote(r) };
      }),
    }),
    add_menu_item: tool({
      description:
        "Add a new link to an existing WordPress navigation menu via the REST API (no wp-admin browser needed). " +
        "Call get_menus first to find the menuId (and parent item id if adding a sub-item). Pass either url (custom link) or objectId (existing page/post id).",
      inputSchema: z.object({
        menuId: z.number().int().describe("The menu id from get_menus"),
        title: z.string().min(1).max(120).describe("The link label shown in the navbar"),
        url: z.string().max(500).optional().describe("Target URL for a custom link (e.g. /contact or https://...)"),
        objectId: z.number().int().optional().describe("Existing page or post id to link to"),
        object: z.string().max(40).default("page").describe("Post type when objectId is given (default: page)"),
        parent: z.number().int().optional().describe("Parent menu item id for dropdown sub-items"),
        order: z.number().int().optional().describe("Position in the menu (menu_order)"),
        target: z.enum(["", "_blank"]).optional().describe("Set _blank to open in a new tab"),
        reason: reasonSchema,
      }),
      execute: async (a) => safe(async () => {
        const body: Record<string, unknown> = a.objectId
          ? { title: a.title, menus: a.menuId, type: "post_type", object: a.object, object_id: a.objectId, status: "publish" }
          : { title: a.title, menus: a.menuId, type: "custom", url: a.url ?? "#", status: "publish" };
        if (a.parent !== undefined) body.parent = a.parent;
        if (a.order !== undefined) body.menu_order = a.order;
        if (a.target) body.target = a.target;
        const item = await bridge.request<any>("POST", "wp/v2/menu-items", { json: body });
        return { ok: true, menuId: a.menuId, itemId: item?.id, title: item?.title?.raw ?? item?.title?.rendered ?? a.title, url: item?.url ?? a.url };
      }),
    }),
    create_menu: tool({
      description: "Create a new WordPress navigation menu via the REST API (no wp-admin browser needed). Optionally assign it to a theme location from get_menus.",
      inputSchema: z.object({
        name: z.string().min(1).max(120),
        location: z.string().max(80).optional().describe("Theme menu location slug from get_menus"),
        reason: reasonSchema,
      }),
      execute: async (a) => safe(async () => {
        const m = await bridge.request<any>("POST", "wp/v2/menus", { json: { name: a.name, ...(a.location ? { locations: [a.location] } : {}) } });
        return { ok: true, menuId: m?.id, name: m?.name ?? a.name, locations: m?.locations ?? [] };
      }),
    }),
    create_blog_post: tool({
      description:
        "Create a NEW blog post as a draft in one step: title, the full article (block markup), excerpt, SEO meta description, categories, tags and the featured image. " +
        "Visitors cannot see it until a person deploys. Load the skill \"blog-post\" first. Returns the post id and preview link; refine it afterwards with make_change / block.* like any page.",
      inputSchema: z.object({
        title: z.string().min(1).max(200),
        content: z.string().min(1).max(200_000).describe("The article as core block markup: intro paragraph, wp:heading h2/h3 sections, lists, conclusion. No h1 (the title is the h1)."),
        excerpt: z.string().max(600).describe("1-2 sentences for blog listings"),
        metaDescription: z.string().max(320).describe("SEO meta description, about 140-155 characters, includes the main keyword"),
        categories: z.array(z.string().max(80)).max(3).default([]).describe("Category names: existing ones from list_terms. A name that does not exist yet is NOT created - it comes back as a suggestion to ask the person about"),
        tags: z.array(z.string().max(60)).max(10).default([]).describe("Tag names: existing ones; new names come back as suggestions"),
        approvedNewTerms: z.array(z.string().max(80)).max(10).default([]).describe("ONLY new category / tag names the PERSON explicitly agreed to add (they said yes, or their request allows new ones). Never fill this on your own"),
        featuredImageId: z.number().int().optional().describe("Media Library attachment id (from generate_image, upload_media_from_chat or find_media)"),
        slug: z.string().max(100).optional(),
        reason: reasonSchema,
      }),
      execute: async (a) => safe(async () => {
        if (/<!--\s*wp:heading[^>]*"level":1\b/.test(a.content) || /<h1[\s>]/i.test(a.content)) return { ok: false, error: "The article must not contain an h1: the post title is the page's h1. Use h2 for sections and h3 below them." };
        const own = brandOverrides(a.content);
        if (own.length) return { ok: false, error: `The article sets its own ${own.join(", ")}. Remove them: the theme / page builder gives the post the brand's fonts, colours and sizes. Use plain core blocks.` };
        const [cats, tags] = await Promise.all([bridge.terms("categories"), bridge.terms("tags")]);
        const t = chooseTerms({ categories: a.categories, tags: a.tags, approvedNew: a.approvedNewTerms, title: a.title, content: a.content }, { categories: cats, tags });
        const created = await bridge.createPage({
          type: "post", title: a.title, content: a.content, excerpt: a.excerpt, slug: a.slug, ref: ref(),
          meta_description: a.metaDescription, categories: t.categories, tags: t.tags, create_terms: t.create, featured_media: a.featuredImageId,
        });
        const r = await checkedNew(created, { title: a.title, content: a.content, imageUrl: created?.featured_media?.url });
        const ask = t.suggestedNew.categories.length + t.suggestedNew.tags.length > 0;
        const named = [...t.suggestedNew.categories.map((n) => "category " + n), ...t.suggestedNew.tags.map((n) => "tag " + n)].join(", ");
        // the WordPress editor for this post (plugin 0.19.1+ sends it; older ones: built from the site address)
        const edit = r?.edit ?? (r?.id ? `${String(extras.siteUrl || bridge.homeUrl).replace(/\/+$/, "")}/wp-admin/post.php?post=${r.id}&action=edit` : undefined);
        return {
          ...r, edit, change: changeView(r.change), changeId: r.change?.id, words: htmlWords(a.content),
          ...(ask ? { suggestedNewTerms: t.suggestedNew } : {}),
          ...(t.fallbackCategory ? { categoryUsed: `${t.fallbackCategory} (the most relevant existing category)` } : {}),
          note: "Draft blog post. Give the person the preview link; it is published when a person deploys." + failedNote(r) + (ask
            ? ` NOT created yet (they do not exist on the site): ${named}. ASK the person in your answer whether to add them. If they say yes, call set_post_terms with them in approvedNewTerms; if no, nothing more to do.`
            : ""),
        };
      }),
    }),
    set_post_terms: tool({
      description:
        "Set the terms of NEW content that was not deployed yet - a blog post's categories/tags, or ANY taxonomy of a Custom Post Type (e.g. a Case Study's case_study_category). " +
        "Use `terms` with the taxonomy's slug from list_content_types; `categories`/`tags` remain for blog posts. The lists REPLACE the current ones, so include the ones to keep. " +
        "A name that does not exist yet is only created when it is also in approvedNewTerms. Needs approval.",
      inputSchema: z.object({
        post: z.number().int().describe("The id from create_page / create_blog_post"),
        categories: z.array(z.string().max(80)).max(3).optional().describe("Blog categories (the built-in 'category' taxonomy)"),
        tags: z.array(z.string().max(60)).max(10).optional().describe("Blog tags (the built-in 'post_tag' taxonomy)"),
        terms: z.record(z.string().max(40), z.array(z.string().max(80)).max(20)).optional()
          .describe("Any taxonomy, by slug: { \"case_study_category\": [\"Hackathon Products\"] }. The taxonomy must belong to that item's post type."),
        approvedNewTerms: z.array(z.string().max(80)).max(10).default([]).describe("New names the PERSON agreed to add. Never fill this on your own."),
        reason: reasonSchema,
      }),
      execute: async ({ post, categories, tags, terms, approvedNewTerms }) => safe(() => bridge.postTerms({ post, categories, tags, terms, create_terms: approvedNewTerms })),
    }),
    revert_change: tool({
      description: "Revert ONE change by its id (from site_status / site_history). Only when the person asks to undo / revert / restore a specific change - NOT to \"add\" or \"create\" a section (that is place_component with a template). A draft change is dropped from the draft; a live change gets a new draft change that puts the old value back (live after deploy). Needs approval.",
      inputSchema: z.object({ changeId: z.number().int(), reason: reasonSchema }),
      execute: async ({ changeId }) => safe(async () => {
        const c = await bridge.change(changeId).then((r) => r.change, () => null);
        const url = c?.object?.type === "post" ? c.object.url : extras.pageUrl?.();
        return checked(url, () => bridge.revert(changeId, ref())).then((r: any) => r?.change ? { ...r, change: changeView(r.change), changeId: r.change.id } : r);
      }),
    }),
  };

  // ---------------------------------------------------------------- images: see them, import them
  const fetchOpts = { fetchImpl: extras.fetchImpl, skipHostCheck: !!extras.allowPrivateImageHosts };
  const makeImage = extras.generateImage ?? (async (prompt: string, shape: ImageShape) => {
    if (imagesAvailable() || !imageEditAvailable()) return generateImage(prompt, shape);
    return geminiImage(`${prompt}\nAspect ratio: ${shape}.`);
  });
  const media = {
    generate_image: tool({
      description:
        "Generate a NEW image with AI (e.g. a blog post's featured image) and add it to the Media Library with title and alt text. Costs money per image: generate ONE, " +
        "only when the person wants an AI image (not when they attached one or picked one from the Media Library). Returns the attachment id. Needs approval.",
      inputSchema: z.object({
        prompt: z.string().min(10).max(2000).describe("What the picture shows: subject, setting, style (e.g. editorial photo, flat illustration), mood, colours. No text or logos in the image."),
        alt: z.string().min(3).max(200).describe("Alt text describing the image for screen readers"),
        title: z.string().max(120).optional(),
        shape: z.enum(["landscape", "square", "portrait"]).default("landscape").describe("landscape for featured images"),
        reason: reasonSchema,
      }),
      execute: async ({ prompt, alt, title, shape }) => safe(async () => {
        const img = await makeImage(prompt + "\nNo text, letters, watermarks or logos in the image.", shape as ImageShape);
        const name = (title || alt).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "ai-image";
        const saved = files.save(img.buf, name + ".png", img.mime);
        const up = await bridge.uploadMedia(img.buf, name + ".png", img.mime, title ?? alt, alt);
        return { ok: true, ...up, fileId: saved.id, model: img.model, imageForModel: saved.id, imageCaption: "path" in up ? "The generated image (saved as a draft file)" : "The generated image (now in the Media Library)" };
      }),
    }),
    find_media: tool({
      description: "Search the site's Media Library images (newest first): id, url, alt text, size. Use it when the person wants an image that is already on the site.",
      inputSchema: z.object({ search: z.string().optional() }),
      execute: async ({ search }) => safe(async () => ({
        ok: true,
        images: (await bridge.mediaList(search)).map((m: any) => ({ id: m.id, url: m.source_url, alt: m.alt_text, title: m.title?.rendered, width: m.media_details?.width, height: m.media_details?.height })),
      })),
    }),
    edit_image: tool({
      description:
        "Change EXISTING pictures with AI and put the result in the Media Library: put a screenshot into a laptop or phone frame, change a background, combine two pictures, restyle one to match another. " +
        "Unlike generate_image this WORKS FROM THE REAL PICTURES, so a screenshot stays the real screen instead of being redrawn (redrawn UI text comes out garbled). " +
        "Sources: fileIds for pictures attached in the chat, mediaIds for pictures already in the Media Library - up to 4 in total, and the FIRST one is the picture being changed. " +
        "Needs a Google (Gemini) key and approval. Costs money per image: make ONE and let the person look at it.",
      inputSchema: z.object({
        prompt: z.string().min(10).max(2000).describe("What to do with the picture(s), e.g. \"Place this screenshot on the screen of a modern laptop standing on a clean desk, soft daylight, keep the screenshot sharp and unchanged\". Say explicitly what must NOT change."),
        fileIds: z.array(z.string()).max(4).default([]).describe("Pictures attached in the chat (file_...)"),
        mediaIds: z.array(z.number().int()).max(4).default([]).describe("Media Library attachment ids (from find_media / generate_image)"),
        alt: z.string().min(3).max(200).describe("Alt text for the result"),
        title: z.string().max(120).optional(),
        reason: reasonSchema,
      }),
      execute: async ({ prompt, fileIds, mediaIds, alt, title }) => safe(async () => {
        if (!imageEditAvailable()) return { ok: false, error: "Changing a picture needs a Google (Gemini) API key: Integrations → AI models → Google. generate_image (OpenAI) can only draw a NEW picture from words." };
        const inputs: InputImage[] = [];
        for (const id of fileIds) {
          const f = files.read(id);
          if (f.meta.kind !== "image") return { ok: false, error: `${f.meta.filename} is a document, not a picture.` };
          inputs.push({ buf: f.buf, mime: f.meta.mime });
        }
        for (const id of mediaIds) {
          const m = await bridge.mediaInfo(id);
          if (!m?.source_url) return { ok: false, error: `Media Library item ${id} was not found.` };
          const got = await downloadImage(m.source_url, { fetchImpl: extras.fetchImpl, skipHostCheck: extras.allowPrivateImageHosts });
          inputs.push({ buf: got.buf, mime: got.mime });
        }
        if (!inputs.length) return { ok: false, error: "Give at least one picture to work from: fileIds (attached in the chat) or mediaIds (Media Library)." };

        const img = await geminiImage(prompt, inputs, extras.fetchImpl);
        const name = (title || alt).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "edited-image";
        const ext = img.mime.includes("jpeg") ? ".jpg" : ".png";
        const saved = files.save(img.buf, name + ext, img.mime);
        const up = await bridge.uploadMedia(img.buf, name + ext, img.mime, title ?? alt, alt);
        return { ok: true, ...up, fileId: saved.id, model: img.model, note: img.text, imageForModel: saved.id, imageCaption: ("path" in up ? "The edited image (saved as a draft file)." : "The edited image (now in the Media Library).") + " Look at it before telling the person it is right." };
      }),
    }),
    upload_media_from_chat: tool({
      description: "Upload an image attached in chat (file_...) or a captured browser screenshot (shot_...) to the WordPress Media Library. Returns the attachment id. Needs approval.",
      inputSchema: z.object({ fileId: z.string().describe("The id of the attached file (file_...) or captured screenshot (shot_...)"), title: z.string().max(120).optional(), alt: z.string().max(200).optional() }),
      execute: async ({ fileId, title, alt }) => safe(async () => {
        if (/^shot_[a-f0-9]+$/i.test(fileId)) {
          const p = screenshotPath(fileId);
          if (!p) return { ok: false, error: `Screenshot "${fileId}" was not found or expired.` };
          const buf = fs.readFileSync(p);
          return { ok: true, ...(await bridge.uploadMedia(buf, `${fileId}.png`, "image/png", title, alt)) };
        }
        const { meta, buf } = files.read(fileId);
        return { ok: true, ...(await bridge.uploadMedia(buf, meta.filename, meta.mime, title, alt)) };
      }),
    }),
    upload_screenshot: tool({
      description: "Upload a captured Playwright browser screenshot (shot_...) directly to the WordPress Media Library and get its attachment id. Needs approval.",
      inputSchema: z.object({ screenshotId: z.string().regex(/^shot_[a-f0-9]+$/i), title: z.string().max(120).optional(), alt: z.string().max(200).optional(), reason: reasonSchema }),
      execute: async ({ screenshotId, title, alt }) => safe(async () => {
        const p = screenshotPath(screenshotId);
        if (!p) return { ok: false, error: `Screenshot "${screenshotId}" was not found or expired.` };
        const buf = fs.readFileSync(p);
        return { ok: true, ...(await bridge.uploadMedia(buf, `${screenshotId}.png`, "image/png", title, alt)) };
      }),
    }),
    create_mockup: tool({
      description:
        "Compose 1-6 captured screenshots (shot_... or file_...) or Media Library images (mediaIds) into a crisp studio device mockup or collage WebP " +
        "(presets: card=550x630, 3col-collage=845x700, diagonal-grid=845x700, angled-devices=845x700, front-devices=845x700, mobile-desk=845x700) with zero AI API keys. " +
        "Saves the .webp file and uploads it to the WordPress Media Library by default. Needs approval.",
      inputSchema: z.object({
        preset: z.enum(MOCKUP_PRESETS),
        screenshotIds: z.array(z.string()).max(6).default([]).describe("Browser screenshot ids (shot_...) or chat image ids (file_...)"),
        mediaIds: z.array(z.number().int().positive()).max(6).default([]).describe("WordPress Media Library attachment ids"),
        title: z.string().max(120).optional(),
        subtitle: z.string().max(160).optional(),
        brandName: z.string().max(60).optional(),
        accent: z.string().max(20).optional().describe("Hex accent colour, e.g. #2563eb"),
        alt: z.string().max(200).optional(),
        upload: z.boolean().default(true).describe("Upload the WebP mockup to WordPress Media Library"),
        reason: reasonSchema,
      }),
      execute: async ({ preset, screenshotIds, mediaIds, title, subtitle, brandName, accent, alt, upload }) => safe(async () => {
        const inputs: Array<{ buf: Uint8Array | Buffer; mime: string }> = [];
        for (const id of screenshotIds) {
          if (/^shot_[a-f0-9]+$/i.test(id)) {
            const p = screenshotPath(id);
            if (!p) return { ok: false, error: `Screenshot "${id}" was not found or expired.` };
            inputs.push({ buf: fs.readFileSync(p), mime: "image/png" });
          } else {
            const f = files.read(id);
            if (f.meta.kind !== "image") return { ok: false, error: `${f.meta.filename} is not an image.` };
            inputs.push({ buf: f.buf, mime: f.meta.mime });
          }
        }
        for (const id of mediaIds) {
          const m = await bridge.mediaInfo(id);
          if (!m?.source_url) return { ok: false, error: `Media Library item ${id} was not found.` };
          const got = await downloadImage(m.source_url, { fetchImpl: extras.fetchImpl, skipHostCheck: extras.allowPrivateImageHosts });
          inputs.push({ buf: got.buf, mime: got.mime });
        }
        if (!inputs.length) return { ok: false, error: "Provide at least one screenshotId (shot_.../file_...) or mediaId." };

        const rendered = await renderStudioMockup({ preset, inputs, title, subtitle, brandName, accent });
        const slug = (title || preset).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "mockup";
        const filename = `${slug}-${preset}${rendered.ext}`;
        const saved = files.save(rendered.buf, filename, rendered.mime);
        const up = upload !== false ? await bridge.uploadMedia(rendered.buf, filename, rendered.mime, title ?? `${preset} mockup`, alt ?? title ?? `${preset} showcase`) : null;
        return {
          ok: true,
          preset,
          width: rendered.width,
          height: rendered.height,
          mime: rendered.mime,
          bytes: rendered.buf.length,
          fileId: saved.id,
          ...(up ?? {}),
          imageForModel: saved.id,
          imageCaption: `Studio mockup (${preset}, ${rendered.width}x${rendered.height} WebP)`,
        };
      }),
    }),
    upload_media_from_url: tool({
      description: "Download an image from a public web address and add it to the Media Library (with title + alt text). Only real images up to 10 MB. Needs approval.",
      inputSchema: z.object({ url: z.string().url(), title: z.string().max(120).optional(), alt: z.string().max(200).describe("Alt text describing the image (accessibility)"), reason: reasonSchema }),
      execute: async ({ url, title, alt }) => safe(async () => {
        const img = await downloadImage(url, fetchOpts);
        const saved = files.save(img.buf, img.filename, img.mime);
        return { ok: true, source: img.finalUrl, fileId: saved.id, ...(await bridge.uploadMedia(img.buf, img.filename, img.mime, title, alt)) };
      }),
    }),
    optimize_image: tool({
      description: "Make an image smaller so pages load faster: shrink it to maxWidth (never enlarges) and convert it to WebP " +
        "(or AVIF / JPEG), then add the result to the Media Library as a NEW item - the original is never changed. Give mediaId " +
        "(from find_media) or url (an image on this site or the web). Returns the size before and after and the new media id + url; " +
        "then put the new image where the old one was with the usual edit tools (as a draft). Use this for any 'compress / resize / " +
        "convert to WebP' request - never a shell command. Hero / full-width images: maxWidth 1920; content images: 1200. Needs approval.",
      inputSchema: z.object({
        mediaId: z.number().int().positive().optional(),
        url: z.string().url().optional(),
        maxWidth: z.number().int().min(64).max(4000).default(1920),
        quality: z.number().int().min(30).max(95).default(80),
        format: z.enum(["webp", "avif", "jpeg"]).default("webp"),
        alt: z.string().max(200).optional().describe("Alt text for the new image (default: the original's)"),
        reason: reasonSchema,
      }),
      execute: async ({ mediaId, url, maxWidth, quality, format, alt }) => safe(async () => {
        let src = url, origAlt = "", title = "";
        if (mediaId) {
          const m = await bridge.mediaItem(mediaId);
          src = m.source_url; origAlt = m.alt_text || ""; title = m?.title?.rendered || "";
        }
        if (!src) throw new Error("Give mediaId (from find_media) or url.");
        const img = await downloadImage(src, fetchOpts);
        const r = await optimizeImage(img.buf, { maxWidth, quality, format });
        if (!r.smaller) {
          return { ok: true, changed: false, before: r.before, after: r.after,
            note: `Not uploaded: the ${format.toUpperCase()} version (${kb(r.after.bytes)}) is not smaller than the original (${kb(r.before.bytes)}). Try a smaller maxWidth or a lower quality.` };
        }
        const base = (img.filename || "image").replace(/\.[A-Za-z0-9]+$/, "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 60);
        const filename = `${base}-${r.after.width}w.${r.ext}`;
        const up = await bridge.uploadMedia(r.buf, filename, r.mime, title || undefined, alt ?? (origAlt || undefined));
        const saved = Math.round((1 - r.after.bytes / r.before.bytes) * 100);
        return {
          ok: true, changed: true, ...up, original: { mediaId, url: src },
          before: r.before, after: r.after,
          summary: `${r.before.width}x${r.before.height} ${r.before.format}, ${kb(r.before.bytes)} -> ${r.after.width}x${r.after.height} ${format}, ${kb(r.after.bytes)} (${saved}% smaller).`,
          next: "The original is unchanged. Swap the new image into the page (as a draft) where the old one is used.",
        };
      }),
    }),
    deploy_site: tool({
      description: "Put the site's draft changes live for visitors (deploy). Call with check=true first to see what would go live. " +
        "If the person gave the assistant a deploy pass (in the Deploy dialog: until tonight or for 7 days), this deploys by itself - " +
        "the deploy is marked as yours in the site's release history. Without a pass it returns needsPerson: the app shows the person a " +
        "Deploy button that opens the dialog where THEY type their password. Never ask for a password in chat. Only deploy when the person asked " +
        "for it (or agreed to it) in this chat. Needs approval.",
      inputSchema: z.object({
        check: z.boolean().default(false).describe("true = only list what would go live"),
        notes: z.string().max(500).default("").describe("One line for the release history: what this deploy contains"),
        reason: reasonSchema,
      }),
      execute: async ({ check, notes }) => safe(async () => {
        const site = bridge.site;
        const pass = passInfo(site.id);
        if (check) {
          const c = await bridge.deployCheck();
          return { ok: true, items: c.items, conflicts: c.conflicts?.length ?? 0, errors: c.errors?.length ?? 0, canDeployAlone: !!pass, passUntil: pass?.until ?? null };
        }
        if (!pass) {
          return { ok: false, needsPerson: true, openDeployDialog: true,
            note: "There is no deploy pass for this site. Tell the person their drafts are ready and to press Deploy (the button under this message): they type their password there, never in chat. They can also tick 'Let the assistant deploy' to give you a pass." };
        }
        const out = await deploySite(site, { notes, by: "the Livecrafts assistant" });
        return { ok: true, deployed: true, release: out?.release ?? out?.id ?? null, passUntil: pass.until, note: "Deployed: the changes are live. Tell the person, and that it is in the release history (they can roll it back there)." };
      }),
    }),
    view_image: tool({
      description: "LOOK at an image - you see it right after this call. Read-only. Either `url`: a public web address (a design reference, an image on the site), " +
        "or `id`: an image you saw earlier in this chat (file_... / shot_...; older pictures are not re-sent, only named, so ask for one again this way).",
      inputSchema: z.object({ url: z.string().url().optional(), id: z.string().regex(/^(file|shot)_[a-f0-9]+$/).optional() }),
      execute: async ({ url, id }) => safe(async () => {
        if (id) return { ok: true, imageForModel: id, imageCaption: `Image ${id} (looked at again)` };
        if (!url) throw new Error("Give url (an image on the web) or id (an image from earlier in this chat).");
        const img = await downloadImage(url, fetchOpts);
        const saved = files.save(img.buf, img.filename, img.mime);
        return { ok: true, fileId: saved.id, mime: img.mime, bytes: img.buf.length, imageForModel: saved.id, imageCaption: `Image from ${img.finalUrl}` };
      }),
    }),
  };

  const b = extras.browser;
  /**
   * The shared browser went away under a page read ("Target page, context or browser has been closed": Steel
   * restarted or its session ended): the next use reconnects, so try once more before telling the agent it failed.
   */
  const again = <T,>(f: () => Promise<T>): Promise<T> => f().catch((e) =>
    /has been closed|Target closed|browser has disconnected|Browser closed|WebSocket error/i.test(String((e as Error)?.message ?? e)) ? f() : Promise.reject(e));
  const browser = b ? {
    read_page: tool({
      description: "Read a page in a real browser like a person: title, headings, visible text, images (with alt and size), links. view draft (default) = with unpublished changes; live = what visitors see now.",
      inputSchema: z.object({ url: z.string().optional().describe("Page URL on this site (default: the page the person is on)"), device: deviceSchema, view: viewSchema }),
      execute: async (a) => safe(() => again(() => b.read!(a)) as Promise<any>),
    }),
    inspect_element: tool({
      description:
        "Inspect an element in a real browser: its computed look (colour, font, size, spacing) AND every CSS rule that sets those styles, with the stylesheet file and media query. " +
        "Use it BEFORE a style change to find the winning rule (then write a more specific selector) - never guess. Works at desktop/tablet/mobile size, draft or live view.",
      inputSchema: z.object({
        text: z.string().optional().describe("Visible text of the element"), selector: z.string().optional().describe("A CSS selector"),
        url: z.string().optional().describe("Page URL on this site (default: the page the person is on)"), device: deviceSchema, view: viewSchema,
      }),
      execute: async (a) => safe(() => again(() => b.inspect(a)) as Promise<any>),
    }),
    screenshot_page: tool({
      description: "Screenshot a page (or one element) at desktop, tablet or mobile size; you see the picture right after. Use it to compare with a reference image or check a new section/layout - routine changes are already checked automatically.",
      inputSchema: z.object({ url: z.string().optional(), text: z.string().optional().describe("Only the element with this text"), selector: z.string().optional(), device: deviceSchema, fullPage: z.boolean().optional(), view: viewSchema }),
      execute: async (a) => safe(async () => {
        const r: any = await again(() => b.screenshot(a));
        if (r?.screenshotId) {
          extras.onProgress?.("browser_frame", {
            screenshotId: r.screenshotId, url: r.url ?? bridge.homeUrl, target: r.target, device: r.device ?? a.device ?? "desktop", action: "screenshot",
          });
        }
        return r?.screenshotId ? { ...r, imageForModel: r.screenshotId, imageCaption: `Screenshot of ${r.target ?? "the page"} on ${r.device ?? "desktop"} (${r.url ?? ""})` } : r;
      }),
    }),
    ...(b.design ? {
      analyze_design: tool({
        description: "Measure the site's design language: fonts and sizes per heading level, colours, button style, container width, section spacing, CSS variables, breakpoints and the builder, plus `layout`: the width, height, padding and content width of the page's own sections (the rhythm a new section must follow), and the page background / text colour. Call it before designing anything new.",
        inputSchema: z.object({ url: z.string().optional(), device: deviceSchema }),
        execute: async (a) => safe(() => b.design!(a) as Promise<any>),
      }),
    } : {}),
  } : {};

  const sp = extras.speed;
  const speedTools = sp && extras.siteId ? {
    pagespeed_report: tool({
      description: "Run a Google PageSpeed report (Lighthouse) for a page of this site: the 4 scores (performance, accessibility, best practices, SEO), Core Web Vitals " +
        "(real visitors when Google has data, plus the lab test) and the top fixes with the affected elements. Takes 15-60 seconds. Use it when the person asks about speed, PageSpeed, " +
        "Core Web Vitals or a slow page, and again after fixing to compare. Sites on localhost are tested in this computer's browser (no real-visitor data).",
      inputSchema: z.object({ url: z.string().optional().describe("Page address (default: the page the person is on)"), device: z.enum(["mobile", "desktop", "both"]).default("mobile") }),
      execute: async ({ url, device }) => safe(async () => {
        const page = url || extras.pageUrl?.() || extras.siteUrl || bridge.homeUrl;
        if (!sameHost(extras.siteUrl || bridge.homeUrl, page)) return { ok: false, error: "Only pages of this site can be tested." };
        const devices: SpeedDevice[] = device === "both" ? ["mobile", "desktop"] : [device ?? "mobile"];
        const started = sp.start(extras.siteId!, page, devices);
        const run = await sp.wait(started.id);
        if (!run || run.status !== "done") return { ok: false, error: run?.error ?? "The report did not finish." };
        return { ok: true, url: page, reportId: run.id, reports: run.reports.map(summarize),
          note: "Shown to the person in the widget too (More, then PageSpeed report). Lead with the scores and the 2-3 fixes that matter most; fixes with assistantCanFix you can make as drafts (ask first), the others need plugin / hosting settings - explain where." };
      }),
    }),
    pagespeed_compare: tool({
      description: "Compare two PageSpeed runs (Before vs. After optimizations) using their reportId values. Shows score deltas, Core Web Vitals improvements, resolved fixes, and remaining issues.",
      inputSchema: z.object({ beforeReportId: z.string(), afterReportId: z.string() }),
      execute: async ({ beforeReportId, afterReportId }) => safe(async () => {
        const before = await sp.wait(beforeReportId);
        const after = await sp.wait(afterReportId);
        if (!before || before.status !== "done") return { ok: false, error: `Baseline report "${beforeReportId}" not found or did not finish.` };
        if (!after || after.status !== "done") return { ok: false, error: `After report "${afterReportId}" not found or did not finish.` };
        return { ok: true, comparison: compareRuns(before, after) };
      }),
    }),
  } : {};

  // ---- role-based access control: client accounts stay in safe draft-only mode; owner/developer get full access; owner+fullAccess gets hostinger/CLI writes
  const fullAccess = extras.role !== "client";
  const ownerFullAccess = (extras.role === undefined || extras.role === "owner") && (extras.fullAccess ?? config.fullAccess);
  const ownerCliAccess = (extras.role === undefined || extras.role === "owner") && (extras.allowCli ?? extras.fullAccess ?? config.allowCli);

  // ---- plugin lifecycle (Livecrafts plugin 0.19+ / 1.3+): list, install, activate, deactivate, update, rollback
  const pluginTools = {
    list_plugins: tool({
      description: "List the site's installed plugins: version, active, available update (and whether it is compatible), saved backups for rollback. " +
        "Use it when the person asks about plugin updates or before updating / rolling back. refresh=true asks WordPress.org again for updates.",
      inputSchema: z.object({ refresh: z.boolean().default(false) }),
      execute: async ({ refresh }) => safe(async () => {
        const r = await bridge.plugins(!!refresh);
        return { canModify: r.canModify, blocked: r.blocked || undefined, wp: r.wp, php: r.php,
          plugins: r.plugins.map((p) => ({ plugin: p.plugin, name: p.name, version: p.version, active: p.active, update: p.update, backups: p.backups.map((b) => b.version), self: p.self || undefined, dbHeavy: p.dbHeavy || undefined })),
          note: "Updates go LIVE at once (no draft). Each update keeps a backup, loads the homepage and wp-admin afterwards and restores the old version by itself if they break. Livecrafts itself is updated by uploading its zip. Update one plugin at a time." };
      }),
    }),
    ...(fullAccess ? {
      install_plugin: tool({
        description: "LIVE AT ONCE: install a plugin from WordPress.org by its slug (e.g. 'classic-editor', 'wp-super-cache'), optionally activating it with a homepage + wp-admin health check. Needs approval.",
        inputSchema: z.object({ slug: z.string().min(2).max(120), activate: z.boolean().default(false), reason: reasonSchema }),
        execute: async ({ slug, activate }) => safe(() => bridge.installPlugin(slug, !!activate)),
      }),
      activate_plugin: tool({
        description: "LIVE AT ONCE: activate an installed plugin (plugin file from list_plugins, e.g. 'akismet/akismet.php'). Runs a homepage + wp-admin health check and auto-deactivates if the site breaks. Needs approval.",
        inputSchema: z.object({ plugin: z.string().min(3).max(200), reason: reasonSchema }),
        execute: async ({ plugin }) => safe(() => bridge.activatePlugin(plugin)),
      }),
      deactivate_plugin: tool({
        description: "LIVE AT ONCE: deactivate an active plugin (plugin file from list_plugins). Cannot deactivate Livecrafts itself. Needs approval.",
        inputSchema: z.object({ plugin: z.string().min(3).max(200), reason: reasonSchema }),
        execute: async ({ plugin }) => safe(() => bridge.deactivatePlugin(plugin)),
      }),
      update_plugin: tool({
        description: "LIVE AT ONCE: update ONE plugin (its plugin file, e.g. 'wordpress-seo/wp-seo.php', from list_plugins). Saves a backup first; if the homepage or wp-admin break afterwards the old version is restored automatically. " +
          "For plugins that change the database (Elementor, WooCommerce, Yoast...) say that rollback restores files only and suggest a hosting backup first. Needs approval.",
        inputSchema: z.object({ plugin: z.string().min(3).max(200) }),
        execute: async ({ plugin }) => safe(async () => {
          const jobs = pluginJobs();
          const j = await jobs.wait(jobs.start(extras.siteId ?? "chat", bridge, plugin).id);
          if (!j || j.error) throw new Error(j?.error ?? "The update did not finish.");
          return j.result;
        }),
      }),
      rollback_plugin: tool({
        description: "LIVE AT ONCE: put a plugin back to an older version - by default the newest saved backup that differs from the installed version; or a given version " +
          "(from its backups, or an official WordPress.org version). Use when the person says a plugin update broke something or asks to go back. Needs approval.",
        inputSchema: z.object({ plugin: z.string().min(3).max(200), version: z.string().max(40).optional() }),
        execute: async ({ plugin, version }) => safe(() => bridge.rollbackPlugin(plugin, version ? { version } : {})),
      }),
    } : {}),
  };

  // ---- the Health tab's own data and steps: the dashboard and the assistant read and change the same things (the plugin
  // list, the speed runs of the home page), so whatever these tools do shows on the dashboard as soon as they finish.
  const home = extras.siteUrl || bridge.homeUrl;
  const scoreOf = (run: any, d: SpeedDevice) => run?.reports?.find((r: any) => r.device === d)?.scores?.performance ?? null;
  const speedNow = () => {
    if (!sp || !extras.siteId) return null;
    const done = sp.history(extras.siteId, home, 20).filter((r) => r.status === "done");
    return { latest: done[0] ?? null, before: done[1] ?? null, runs: done.length,
      history: done.slice(0, 8).map((r) => ({ reportId: r.id, at: r.finishedAt ?? r.startedAt, phone: scoreOf(r, "mobile"), desktop: scoreOf(r, "desktop") })) };
  };
  const pluginsNow = async (refresh: boolean) => {
    const r = await bridge.plugins(refresh);
    const outdated = r.plugins.filter((p) => p.update && !p.self);
    return { canModify: r.canModify, blocked: r.blocked || undefined, total: r.plugins.length, wp: r.wp, php: r.php,
      outdated: outdated.map((p) => ({ plugin: p.plugin, name: p.name, from: p.version, to: p.update!.version, compatible: p.update!.compatible, active: p.active, dbHeavy: p.dbHeavy || undefined })) };
  };
  // The SAME list as the Health tab (src/shared/healthFindings.ts): same items, same count, same marks.
  const findings = (plugins: Awaited<ReturnType<typeof pluginsNow>> | null, latest: any) => {
    const list = healthFindings(latest, plugins?.outdated?.map((p) => ({ name: p.name, version: p.from, update: { version: p.to, compatible: p.compatible } })) ?? null);
    return { count: list.length, items: list.map((f) => ({ key: f.key, impact: f.impact, status: f.status, title: f.title, detail: f.detail })) };
  };
  const healthTools = {
    site_health: tool({
      description: "The Health tab's data, exactly as the person sees it: phone and desktop speed now and at the check before, the speed history, plugins waiting for an update, and the findings ranked by impact. " +
        "Use it (not hosting tools) for any question about the site's health, speed or plugins. Free and instant: it runs nothing new.",
      inputSchema: z.object({ refresh: z.boolean().default(false).describe("Ask WordPress.org again for plugin updates") }),
      execute: async ({ refresh }) => safe(async () => {
        const [plugins, speed] = [await pluginsNow(!!refresh).catch((e) => ({ error: (e as Error).message }) as any), speedNow()];
        return { ok: true, plugins, speed: speed && { runs: speed.runs, now: speed.latest && { reportId: speed.latest.id, phone: scoreOf(speed.latest, "mobile"), desktop: scoreOf(speed.latest, "desktop") },
          before: speed.before && { reportId: speed.before.id, phone: scoreOf(speed.before, "mobile"), desktop: scoreOf(speed.before, "desktop") }, history: speed.history },
          findings: findings(plugins?.error ? null : plugins, speed?.latest),
          note: "The person sees exactly this list and count on the Health tab. When you fixed one, mark it with mark_finding so it leaves the list." };
      }),
    }),
    mark_finding: tool({
      description: "Mark a Health finding (key from site_health / health_cycle findings, e.g. 'speed:render-blocking-insight') after you dealt with it: " +
        "'fixed' (you changed something for it - the next speed test shows whether it is really gone), 'skipped' (the person decided not to fix it), " +
        "'progress' (you are working on it now) or 'open' (undo). The Health tab updates at once. Do not mark 'fixed' what you did not change.",
      inputSchema: z.object({ key: z.string().min(3).max(100), status: z.enum(["fixed", "skipped", "progress", "open"]) }),
      execute: async ({ key, status }) => safe(async () => {
        const speed = speedNow();
        if (!sp || !speed?.latest) return { ok: false, error: "There is no speed report to mark findings in." };
        const f = healthFindings(speed.latest, null).find((x) => x.key === key)
          ?? (status === "open" ? { markKeys: key === "a11y" ? ["mobile:a11y"] : ["mobile", "desktop"].map((d) => `${d}:${key.replace(/^speed:/, "")}`) } : undefined);
        if (!f?.markKeys?.length) return { ok: false, error: `No open finding "${key}". Plugin updates leave the list by themselves once updated.` };
        let n = 0;
        for (const k of f.markKeys) if (sp.markFix(speed.latest.id, k, status === "open" ? null : { status })) n++;
        const left = healthFindings(sp.get(speed.latest.id), null).length;
        return { ok: n > 0, key, status, speedFindingsLeft: left };
      }),
    }),
    ...(sp && extras.siteId ? {
      health_cycle: tool({
        description: "The Health tab's end-to-end cycle, in two calls. step 'check': test the home page's speed (phone + desktop) and read the plugins - the BEFORE, saved to the dashboard's history - and get the findings ranked by impact. " +
          "Then fix (update_plugins for outdated plugins; drafts for speed fixes the person approves). Then step 'recheck' with the beforeReportId: test again and get the before / after comparison. " +
          "Every step shows on the Health tab as it finishes. Use this for 'check my site', 'health check', 'fix and compare' - never hosting tools.",
        inputSchema: z.object({ step: z.enum(["check", "recheck"]), beforeReportId: z.string().optional().describe("For recheck: the reportId the check step returned") }),
        execute: async ({ step, beforeReportId }) => safe(async () => {
          const run = await sp.wait(sp.start(extras.siteId!, home, ["mobile", "desktop"]).id);
          if (!run || run.status !== "done") return { ok: false, error: run?.error ?? "The speed test did not finish." };
          const plugins = await pluginsNow(step === "check").catch(() => null);
          const scores = { phone: scoreOf(run, "mobile"), desktop: scoreOf(run, "desktop") };
          if (step === "check") {
            const f = findings(plugins, run);
            // Already good: phone and desktop 90+ and nothing of high impact - fixing small things costs more than it gives.
            const healthy = (scores.phone ?? 0) >= HEALTHY_SCORE && (scores.desktop ?? 0) >= HEALTHY_SCORE && !f.items.some((x) => x.impact === "high");
            return { ok: true, step, reportId: run.id, scores, plugins, findings: f, healthy,
              next: healthy
                ? `HEALTHY (phone and desktop ${HEALTHY_SCORE}+, nothing of high impact): do NOT work on the speed findings and do not run 'recheck'. Say the scores in one line${plugins?.outdated?.length ? "; plugin updates are still their own step" : ""}, then go on to the next task.`
                : "Tell the person the scores and the top findings in a few lines. Fix only high and medium impact findings, one at a time (mark_finding 'progress', fix, mark_finding 'fixed'), then call health_cycle step 'recheck' with beforeReportId." };
          }
          const before = beforeReportId ? await sp.wait(beforeReportId) : speedNow()?.before ?? undefined;
          if (!before || before.status !== "done") return { ok: true, step, reportId: run.id, scores, plugins, note: "No earlier check to compare with." };
          return { ok: true, step, reportId: run.id, beforeReportId: before.id, before: { phone: scoreOf(before, "mobile"), desktop: scoreOf(before, "desktop") }, after: scores, plugins,
            comparison: compareRuns(before, run), next: "Show the before / after (show_in_workspace, Health tab) and say in plain words what changed." };
        }),
      }),
    } : {}),
    ...(fullAccess ? {
      update_plugins: tool({
        description: "LIVE AT ONCE: update several plugins, one at a time - the same safe update the Health tab's Update button runs (backup first, homepage + wp-admin check after, automatic rollback). " +
          "Stops at the first that rolls back. Leave plugins empty to update every outdated one marked compatible. Needs approval.",
        inputSchema: z.object({ plugins: z.array(z.string().min(3).max(200)).max(30).default([]) }),
        execute: async ({ plugins }) => safe(async () => {
          let list = plugins ?? [];
          if (!list.length) list = (await pluginsNow(true)).outdated.filter((p) => p.compatible).map((p) => p.plugin);
          const jobs = pluginJobs();
          const results: any[] = [];
          for (const plugin of list) {
            const j = await jobs.wait(jobs.start(extras.siteId ?? "chat", bridge, plugin).id);
            const r: any = j?.result;
            results.push({ plugin, ok: !!r?.ok && !j?.error, from: r?.from, to: r?.to, rolledBack: r?.rolledBack || undefined, error: j?.error ?? (r?.ok ? undefined : r?.message) });
            if (r?.rolledBack || j?.error) break;
          }
          return { ok: results.every((x) => x.ok), updated: results.filter((x) => x.ok && !x.rolledBack).length, results, note: "The Health tab's plugin list shows this already." };
        }),
      }),
    } : {}),
  };

  const sf = extras.siteFiles;
  const fileTools = sf ? {
    list_files: tool({
      description: "List theme files (paths relative to the WordPress folder), e.g. wp-content/themes/<theme>.",
      inputSchema: z.object({ directory: z.string().default("wp-content/themes") }),
      execute: async ({ directory }) => safe(() => sf.list(directory ?? "wp-content/themes")),
    }),
    read_file: tool({
      description: "Read a theme file exactly (path relative to the WordPress folder). Long files in parts with fromLine/maxLines.",
      inputSchema: z.object({ path: z.string(), fromLine: z.number().int().min(1).optional(), maxLines: z.number().int().min(1).max(3000).optional() }),
      execute: async ({ path, fromLine, maxLines }) => safe(() => sf.read(path, fromLine, maxLines)),
    }),
    ...(extras.allowThemeWrites && fullAccess ? {
      edit_file: tool({
        description:
          "LIVE AT ONCE (theme files cannot be drafts, but the edit is recorded in the site history like every change: revert_change undoes it, Discard all and resets put the file back): edit a theme file by replacing ONE exact, unique snippet copied from read_file. Only when no draft change can do it (e.g. text hard-coded in a template). " +
          "Say clearly that it is live immediately. PHP is syntax-checked, a backup is kept, and a broken page is restored automatically. Needs approval.",
        inputSchema: z.object({ path: z.string(), find: z.string().min(1).max(30_000), replace: z.string().max(60_000), reason: reasonSchema, checkUrl: z.string().optional() }),
        execute: async ({ path, find, replace, checkUrl }) => safe(() => sf.edit(path, find, replace, [bridge.homeUrl, ...(checkUrl ? [checkUrl] : [])])),
      }),
      create_file: tool({
        description: "LIVE AT ONCE: create a new theme file (e.g. a template part). Needs approval.",
        inputSchema: z.object({ path: z.string(), content: z.string().min(1).max(100_000), reason: reasonSchema }),
        execute: async ({ path, content }) => safe(() => sf.create(path, content, [bridge.homeUrl])),
      }),
      restore_file: tool({
        description: "Put a theme file back from its backupId (from edit_file/create_file) - the same as revert_change on its change id. Live at once. Needs approval.",
        inputSchema: z.object({ backupId: z.string(), reason: reasonSchema }),
        execute: async ({ backupId }) => safe(() => sf.restore(backupId, [bridge.homeUrl])),
      }),
    } : {}),
  } : {};

  const hg = extras.hostinger;
  const apiTools = hg ? {
    hostinger_read: tool({
      description: "Ask the Hostinger API a READ-ONLY question (e.g. wordpress_plugins_list-installed, hosting_websites_list). Use hostinger_search first if you do not know the operation name.",
      inputSchema: z.object({ operation: z.string(), params: z.record(z.string(), z.any()).default({}) }),
      execute: async ({ operation, params }) => safe(async () => {
        if (!(await hg.isReadOnly(operation))) return { ok: false, error: `"${operation}" is not a read-only operation (or unknown), so it is not allowed from the chat.` };
        return { ok: true, result: await hg.execute(operation, params ?? {}) };
      }),
    }),
    hostinger_search: tool({
      description: "Search the Hostinger API catalogue for operation names and their parameters.",
      inputSchema: z.object({ query: z.string() }),
      execute: async ({ query }) => safe(async () => ({ ok: true, results: (await hg.search(query, 6)).slice(0, 12_000) })),
    }),
    ...(ownerFullAccess ? {
      hostinger_execute: tool({
        description: "LIVE AT ONCE (owner full-access): run a Hostinger API write or management operation found via hostinger_search (domains, DNS, SSL, websites, databases). Needs approval.",
        inputSchema: z.object({ operation: z.string().min(2).max(120), params: z.record(z.string(), z.any()).default({}), reason: reasonSchema }),
        execute: async ({ operation, params }) => safe(async () => ({ ok: true, result: await hg.execute(operation, params ?? {}) })),
      }),
    } : {}),
  } : {};

  // Rung 3: WordPress Abilities (WP 6.9+ core REST, or the MCP Adapter plugin). They run LIVE, outside the drafts.
  const abilities = extras.abilities === false ? null : new Abilities(bridge);
  const clip = (v: unknown, max = 30_000) => { const t = JSON.stringify(v ?? null); return t.length > max ? { truncated: true, text: t.slice(0, max) } : v; };
  const abilityTools = abilities ? {
    find_abilities: tool({
      description:
        "List the WordPress Abilities the site and its plugins offer (WordPress 6.9+: WooCommerce products/orders, ACF field groups, SEO plugins, " +
        "anything a plugin registered). Use it when no make_change kind or other tool reaches what the person wants. Filter with search (words in name/label/description).",
      inputSchema: z.object({ search: z.string().max(80).optional(), category: z.string().max(80).optional() }),
      execute: async ({ search, category }) => safe(async () => {
        const r = await abilities.list();
        const words = (search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
        const rows = r.abilities.filter((a) => (!category || a.category === category) && words.every((w) => `${a.name} ${a.label} ${a.description}`.toLowerCase().includes(w)));
        return { ok: true, total: r.abilities.length, sources: r.sources, note: r.note, abilities: rows.slice(0, 80),
          more: rows.length > 80 ? `${rows.length - 80} more - narrow the search` : undefined,
          howTo: "ability_info shows the input schema. readonly ones run with read_ability; anything else with run_ability (asks the person, runs LIVE)." };
      }),
    }),
    ability_info: tool({
      description: "The full description of one ability: its input schema (what to send), output schema and hints (readonly / destructive).",
      inputSchema: z.object({ name: z.string().max(200) }),
      execute: async ({ name }) => safe(async () => ({ ok: true, info: clip(await abilities.info(name)) })),
    }),
    read_ability: tool({
      description: "Run a READ-ONLY ability (marked readonly, or looksReadOnly: named get/list/search and not destructive) and get its answer. Refuses abilities that can change the site.",
      inputSchema: z.object({ name: z.string().max(200), input: z.any().optional().describe("Input matching the ability's input schema") }),
      execute: async ({ name, input }) => safe(async () => { const r = await abilities.run(name, input, true); return { ok: true, ability: r.ability.name, result: clip(r.result) }; }),
    }),
    ...(fullAccess ? {
      run_ability: tool({
        description:
          "Run an ability that CHANGES the site (create a product, update a field group, change a plugin setting ...). It goes LIVE at once: it is not a draft, " +
          "it is not in the Livecrafts history and cannot be reverted from here - say so in reason, and prefer make_change whenever a kind reaches the same thing. " +
          "Call ability_info first and send input exactly as its schema says. Needs approval.",
        inputSchema: z.object({ name: z.string().max(200), input: z.any().optional(), reason: reasonSchema }),
        execute: async ({ name, input }) => safe(async () => {
          const r = await abilities.run(name, input);
          return { ok: true, ability: r.ability.name, live: true, destructive: r.ability.destructive, result: clip(r.result),
            note: "This ran live on the site. Check the page (screenshot / read_page) before you say it worked." };
        }),
      }),
    } : {}),
  } : {};

  // ---- external reference ingestion: public URLs, Figma designs, and uploaded documents
  const externalTools = {
    fetch_url: tool({
      description: "Scrape an external public reference URL (e.g. a competitor or inspiration page) to extract its title, headings, sections, color palette, fonts, links, and body text.",
      inputSchema: z.object({ url: z.string().url() }),
      execute: async ({ url }) => safe(() => scrapeExternalUrl(url)),
    }),
    screenshot_url: tool({
      description: "Take a screenshot of an external public reference URL (desktop or mobile) so you can visually inspect its layout before recreating or designing a page.",
      inputSchema: z.object({ url: z.string().url(), device: deviceSchema }),
      execute: async ({ url, device }) => safe(async () => {
        const r = await screenshotExternalUrl(url, device ?? "desktop");
        return { ...r, imageForModel: r.screenshotId, imageCaption: `Reference URL ${r.url} (${r.device})` };
      }),
    }),
    read_figma: tool({
      description: "Read a Figma design URL (frame tree, text content, colors, typography, and rendered PNG image). Uses backend FIGMA_TOKEN (trial-limited) or user's saved Figma PAT.",
      inputSchema: z.object({ url: z.string().url() }),
      execute: async ({ url }) => safe(() => readFigma(url, { files, fetchImpl: extras.fetchImpl, trialActor: extras.accountId || extras.siteId })),
    }),
    read_document: tool({
      description: "List or read uploaded project documents (PDF/DOCX/TXT) or attached chat documents by id, with optional offset/limit or keyword search.",
      inputSchema: z.object({
        docId: z.string().optional().describe("Document id (doc_...) or attached file id (file_...). Omit to list project documents."),
        offset: z.number().int().min(0).default(0).describe("Character offset when paging a long document"),
        limit: z.number().int().min(500).max(30_000).default(12_000),
      }),
      execute: async ({ docId, offset, limit }) => safe(async () => {
        if (!docId) {
          if (!extras.projectId) return { ok: true, documents: [], note: "No projectId in this session; pass a specific doc_... or file_... id." };
          return { ok: true, documents: documents.forProject(extras.projectId).map((d) => ({ id: d.id, filename: d.filename, status: d.status, tasks: d.tasks?.length ?? 0 })) };
        }
        if (docId.startsWith("file_")) {
          const text = files.textOf(docId);
          return { ok: true, id: docId, totalChars: text.length, offset, text: text.slice(offset, offset + limit) };
        }
        const doc = documents.get(docId);
        if (!doc) return { ok: false, error: `Unknown document "${docId}".` };
        const text = documents.textOf(docId);
        return { ok: true, id: doc.id, filename: doc.filename, status: doc.status, tasks: doc.tasks, totalChars: text.length, offset, text: text.slice(offset, offset + limit) };
      }),
    }),
    web_search: tool({
      description: "Search the web for WordPress documentation, plugin docs, schema specs, or reference information.",
      inputSchema: z.object({ query: z.string().min(2).max(200), limit: z.number().int().min(1).max(15).default(6) }),
      execute: async ({ query, limit }) => safe(() => webSearch(query, limit, extras.fetchImpl)),
    }),
    ...(extras.houseStyles !== null ? referenceTools({ styles: extras.houseStyles ?? undefined, connectedUrls: extras.connectedUrls }) : {}),
  };

  // ---- universal WordPress admin & interactive Playwright control (owner / developer full-access mode)
  const browserKey = extras.browserKey || extras.siteId || "default";
  const emitBrowserFrame = (r: any, extra: Record<string, unknown> = {}) => {
    if (r?.screenshotId) {
      extras.onProgress?.("browser_frame", {
        screenshotId: r.screenshotId,
        url: r.url,
        title: r.title,
        viewport: r.viewport,
        scrollY: r.scrollY,
        scrollHeight: r.scrollHeight,
        ...(r.liveViewUrl ? { liveViewUrl: r.liveViewUrl } : {}),
        ...extra,
      });
    }
  };
  const browserActor: PolicyActor = { kind: extras.actorKind ?? "agent", role: extras.role };
  const act = (tool: string, action: BrowserAction, args: Record<string, any>) => runBrowserAction({
    actor: browserActor, site: { url: extras.siteUrl || bridge.homeUrl }, sessionKey: browserKey, approved: true, tool,
    previewToken: extras.previewToken, draftFiles: extras.draftFiles,
  }, action, args);
  const universalTools = fullAccess ? {
    wp_option_get: tool({
      description: "Read any WordPress wp_options entry (e.g. blogname, permalink_structure, elementor_disable_color_schemes, plugin settings).",
      inputSchema: z.object({ name: z.string().min(1).max(191) }),
      execute: async ({ name }) => safe(() => bridge.getOption(name)),
    }),
    wp_option_set: tool({
      description: "LIVE AT ONCE: update (or delete with null) a WordPress wp_options entry. Protected core options (siteurl, home, active_plugins) are blocked. Needs approval.",
      inputSchema: z.object({ name: z.string().min(1).max(191), value: z.any().describe("New option value (string, number, boolean, object/array, or null to delete)"), reason: reasonSchema }),
      execute: async ({ name, value }) => safe(() => bridge.setOption(name, value)),
    }),
    wp_rest_read: tool({
      description: "Call any WordPress REST API GET route (e.g. /wp/v2/settings, /wp/v2/menus, /wp/v2/menu-items, /wp/v2/navigation, /wp/v2/global-styles, /wc/v3/products, /elementor/v1/globals).",
      inputSchema: z.object({ route: z.string().min(2).max(300), query: z.record(z.string(), z.any()).optional() }),
      execute: async ({ route, query }) => safe(async () => {
        try { return await bridge.wpRest("GET", route, { query }); }
        catch (e) {
          if (e instanceof BridgeError && (e.status === 404 || e.code === "rest_no_route")) {
            return await bridge.request("GET", route.replace(/^\/?(wp-json\/)?/, ""), { query });
          }
          throw e;
        }
      }),
    }),
    wp_rest_write: tool({
      description: "LIVE AT ONCE: call any WordPress REST API POST/PUT/PATCH/DELETE route (WooCommerce, ACF, Yoast, Elementor, menus, FSE navigation, global styles, core settings). Needs approval.",
      inputSchema: z.object({
        method: z.enum(["POST", "PUT", "PATCH", "DELETE"]),
        route: z.string().min(2).max(300),
        query: z.record(z.string(), z.any()).optional(),
        body: z.record(z.string(), z.any()).optional(),
        reason: reasonSchema,
      }),
      execute: async ({ method, route, query, body }) => safe(async () => {
        try { return await bridge.wpRest(method, route, { query, body }); }
        catch (e) {
          if (e instanceof BridgeError && (e.status === 404 || e.code === "rest_no_route")) {
            return await bridge.request(method, route.replace(/^\/?(wp-json\/)?/, ""), { query, json: body });
          }
          throw e;
        }
      }),
    }),
    wp_cli: tool({
      description: "LIVE AT ONCE: run a WP-CLI command on the WordPress server (when `wp` CLI and proc_open are available), e.g. 'cache flush', 'rewrite flush', 'elementor flush_css'. Needs approval.",
      inputSchema: z.object({ command: z.string().min(2).max(400), reason: reasonSchema }),
      execute: async ({ command }) => safe(async () => {
        const res = await bridge.wpCli(command);
        extras.onProgress?.("terminal_output", { tool: "wp_cli", command: `wp ${command}`, exitCode: res?.exitCode ?? (res?.ok === false ? 1 : 0), stdout: String(res?.output ?? res?.stdout ?? "").slice(0, 4000), stderr: String(res?.error ?? "").slice(0, 2000) });
        return res;
      }),
    }),
    // Every browser tool goes through runBrowserAction → browserPolicy (src/browserPolicy.ts). The chat agent's approval
    // gate asks the same policy before execute runs, so `approved: true` here means "the gate already said yes";
    // a "deny" is refused here again regardless.
    browser_snapshot: tool({
      description: "Read the open interactive browser page as TEXT: title, address, headings, the clickable / typable elements with a selector for each, and the visible text. Read-only. Use it before acting and to check what an action did; ask for browser_screenshot only when you need to SEE the layout.",
      inputSchema: z.object({}),
      execute: async () => safe(async () => forModel(await act("browser_snapshot", "snapshot", {}), "")),
    }),
    browser_screenshot: tool({
      description: "A PICTURE of the open interactive browser page - you see it right after. Pass a selector to get just that element (a crop: cheaper and clearer than the whole screen). Read-only. Only for visual questions (layout, colours, spacing); browser_snapshot answers what is on the page.",
      inputSchema: z.object({ selector: z.string().min(1).max(300).optional() }),
      execute: async ({ selector }) => safe(async () => {
        const r = await act("browser_screenshot", "screenshot", { selector });
        emitBrowserFrame(r, { action: "screenshot", label: selector ?? r.url });
        return forModel(r, selector ? `Browser, element ${selector}: ${r.url}` : `Browser: ${r.url}`, true);
      }),
    }),
    browser_open: tool({
      description:
        "Open a URL in a stateful browser session, streamed live to the Browser workbench; you get a text snapshot of the page back. " +
        "view \"draft\" (the DEFAULT for a page of this site) shows the unpublished changes through the plugin's own view-only token - NO login, so never open wp-admin just to look at a draft. " +
        "view \"live\" shows what visitors see. Only open wp-admin for something that genuinely needs it, and never type anyone's password. " +
        "A wp-admin link that performs an action (nonce, trash, activate, logout) needs approval.",
      inputSchema: z.object({ url: z.string().url(), device: deviceSchema, view: viewSchema }),
      execute: async ({ url, device, view }) => safe(async () => {
        const r = await act("browser_open", "navigate", { url, device, view });
        emitBrowserFrame(r, { action: "open", label: url });
        return forModel(r, `Browser: ${r.url}`);
      }),
    }),
    browser_hover: tool({
      description: "Move the mouse smoothly to hover over an element (shows live cursor + hover highlight in the Browser workbench and triggers CSS/JS hover menus like wp-admin flyouts). Returns a text snapshot.",
      inputSchema: z.object({ selector: z.string().min(1).max(300) }),
      execute: async ({ selector }) => safe(async () => {
        const r = await act("browser_hover", "hover", { selector });
        emitBrowserFrame(r, { action: "hover", click: r.click, label: selector });
        return forModel(r, "");
      }),
    }),
    browser_click: tool({
      description: "Click an element by CSS/Playwright selector in the open interactive browser session and stream the live mouse move, hover ring, click ripple + updated view to the Browser workbench. Returns a text snapshot. Needs approval.",
      inputSchema: z.object({ selector: z.string().min(1).max(300), reason: reasonSchema }),
      execute: async ({ selector }) => safe(async () => {
        const r = await act("browser_click", "click", { selector });
        emitBrowserFrame(r, { action: "click", click: r.click, label: selector });
        return forModel(r, "");
      }),
    }),
    browser_fill: tool({
      description: "Fill an input/textarea by CSS/Playwright selector in the open interactive browser session (optionally press Enter) and stream the updated view. Never a password field. Returns a text snapshot. Needs approval.",
      inputSchema: z.object({ selector: z.string().min(1).max(300), value: z.string().max(5000), submit: z.boolean().default(false), reason: reasonSchema }),
      execute: async ({ selector, value, submit }) => safe(async () => {
        const r = await act("browser_fill", "fill", { selector, value, submit });
        emitBrowserFrame(r, { action: "fill", click: r.click, label: `${selector} = ${value.slice(0, 40)}` });
        return forModel(r, "");
      }),
    }),
    browser_select: tool({
      description: "Choose an option from a <select> dropdown in the interactive browser session. Input like a click: it can change a setting or submit a form (wp-admin acts LIVE AT ONCE). Returns a text snapshot. Needs approval.",
      inputSchema: z.object({ selector: z.string().min(1).max(300), value: z.string().max(300), reason: reasonSchema }),
      execute: async ({ selector, value }) => safe(async () => {
        const r = await act("browser_select", "select", { selector, value });
        emitBrowserFrame(r, { action: "click", click: r.click, label: `Select ${value}` });
        return forModel(r, "");
      }),
    }),
    browser_press: tool({
      description: "Press a keyboard key (Enter, Tab, Escape, ArrowDown, etc.) in the interactive browser session. Input like a click: Enter submits forms (wp-admin acts LIVE AT ONCE). Returns a text snapshot. Needs approval.",
      inputSchema: z.object({ key: z.string().min(1).max(40), reason: reasonSchema }),
      execute: async ({ key }) => safe(async () => {
        const r = await act("browser_press", "press", { key });
        emitBrowserFrame(r, { action: "fill", label: `Key: ${key}` });
        return forModel(r, "");
      }),
    }),
    browser_eval: tool({
      description: "Run JavaScript inside the open interactive browser session (e.g. to inspect computed styles, DOM state or JS globals). " +
        "It is NOT read-only: the script runs with the page's own rights, so it can change the page, submit forms and call the site's APIs as whoever is signed in (wp-admin acts LIVE AT ONCE). " +
        "Needs approval; scripts that read cookies or storage are refused. To look at a page use browser_snapshot / inspect_element / read_page, which need none.",
      inputSchema: z.object({ script: z.string().min(1).max(4000), reason: reasonSchema }),
      execute: async ({ script }) => safe(() => act("browser_eval", "eval", { script })),
    }),
    browser_scroll: tool({
      description: "Scroll the open interactive browser page (supports both window and inner SPA scroll containers like #/welcome). Returns a text snapshot of what is now in view.",
      inputSchema: z.object({
        selector: z.string().max(300).optional().describe("Optional CSS selector of an inner scroll container; omit to auto-detect"),
        to: z.enum(["top", "bottom", "next"]).optional().describe("Scroll jump target (next = +85% viewport height)"),
        y: z.number().int().min(0).optional(),
        deltaY: z.number().int().optional(),
      }),
      execute: async (a) => safe(async () => {
        const r = await act("browser_scroll", "scroll", a);
        emitBrowserFrame(r, { action: "scroll", scrolled: r.scrolled, label: `Scroll y=${r.scrolled?.y}` });
        return forModel(r, "");
      }),
    }),
    browser_viewport: tool({
      description: "Switch the open interactive browser session between desktop (1366x850), tablet (820x1180), and mobile (390x844). Returns a text snapshot; call browser_screenshot to see it.",
      inputSchema: z.object({ device: z.enum(["desktop", "tablet", "mobile"]) }),
      execute: async ({ device }) => safe(async () => {
        const r = await act("browser_viewport", "viewport", { device });
        emitBrowserFrame(r, { action: "viewport", device, label: `Viewport: ${device}` });
        return forModel(r, "");
      }),
    }),
    browser_close: tool({
      description: "Close the interactive Playwright browser session.",
      inputSchema: z.object({}),
      execute: async () => safe(() => act("browser_close", "close", {})),
    }),
    ...(ownerCliAccess ? {
      run_command: tool({
        description: "Run a shell command (bash, node, python3, curl, ssh/wp) inside the site's sandboxed scratch workspace. Owner-only full-access CLI tool. Timeout 60s. Needs approval.",
        inputSchema: z.object({ command: z.string().min(1).max(4000), timeoutSec: z.number().int().min(1).max(120).default(60), reason: reasonSchema }),
        execute: async ({ command, timeoutSec }) => safe(async () => {
          const siteFolder = (extras.siteId || "default").replace(/[^a-zA-Z0-9._-]/g, "_");
          if (!(await localShellWorks())) {
            return { ok: false, exitCode: 127, stdout: "", stderr: "",
              note: "No shell is available: this server cannot run commands. Do not retry. " +
                "Use a dedicated tool if one fits (optimize_image for images) and tell the person this server has no shell." };
          }
          const cwd = path.join(config.dataDir, "scratch", siteFolder);
          fs.mkdirSync(cwd, { recursive: true });
          const clipOut = (s: string) => s.length > 12_000 ? `${s.slice(0, 12_000)}\n...(truncated ${s.length - 12_000} chars)` : s;
          try {
            const { stdout, stderr } = await execFileAsync("/bin/bash", ["-lc", command], {
              cwd,
              timeout: Math.min(120, Math.max(1, timeoutSec ?? 60)) * 1000,
              maxBuffer: 2 * 1024 * 1024,
              signal: extras.abortSignal,
            });
            const res = { ok: true, exitCode: 0, cwd, stdout: clipOut(stdout), stderr: clipOut(stderr) };
            extras.onProgress?.("terminal_output", { tool: "run_command", command, exitCode: 0, cwd, stdout: stdout.slice(0, 4000), stderr: stderr.slice(0, 2000) });
            return res;
          } catch (e: any) {
            const outStr = String(e?.stdout ?? "");
            const errStr = String(e?.stderr ?? e?.message ?? e);
            const code = typeof e?.code === "number" ? e.code : 1;
            extras.onProgress?.("terminal_output", { tool: "run_command", command, exitCode: code, cwd, stdout: outStr.slice(0, 4000), stderr: errStr.slice(0, 2000) });
            return { ok: false, exitCode: code, cwd, stdout: clipOut(outStr), stderr: clipOut(errStr) };
          }
        }),
      }),
    } : {}),
  } : {};

  const sk = extras.skills;
  const skillsLoaded = new Set<string>();
  const filesLoaded = new Set<string>(); // "name/file", so a second read of the SAME skill+file this request is free
  const skillTools = sk && sk.list().length ? {
    load_skill: tool({
      description: "Load an official WordPress skill (expert instructions) before work in its area. Default file is SKILL.md; its references/*.md files can be loaded too. Load only the skills that actually apply to THIS request - most requests need just the 3-4 named in your instructions, never the whole catalogue. Loading the same skill+file twice in one request returns a short notice instead of the text again (you already have it)."
        + ` Skills: ${sk.list().filter((x) => !(extras.houseStyles?.settings().disabledSkills ?? []).includes(x.name)).map((x) => x.name).join(", ")}.`,
      inputSchema: z.object({
        // Several at once: the instructions name three or four skills for one request, and asking for them one at
        // a time cost three or four model round trips before any work started.
        name: z.union([z.string(), z.array(z.string()).max(6)]).describe("One skill name, or several to load in one go"),
        file: z.string().optional().describe("e.g. references/theme-json.md (only with a single name)"),
      }),
      execute: async (a: { name: string | string[]; file?: string }) => safe(async () => {
        /** One skill, remembered for this request so the same text is never paid for twice. */
        const loadOne = (name: string, file?: string) => {
          const key = name + "/" + (file || "SKILL.md");
          if (filesLoaded.has(key)) return { ok: true, name, file: file || "SKILL.md", alreadyLoaded: true, note: "Already loaded earlier in this request - use what you read then, do not load it again." };
          const r = sk!.load(name, file, extras.houseStyles?.settings().disabledSkills ?? []);
          skillsLoaded.add(name);
          filesLoaded.add(key);
          return r;
        };
        if (Array.isArray(a.name)) return { ok: true, skills: a.name.map((n) => loadOne(n)) };
        return loadOne(a.name, a.file);
      }),
    }),
    fetch_skill: tool({
      description: "Dynamically acquire a missing WordPress/plugin skill (e.g. 'wp-gravity-forms', 'wp-learndash', 'wp-bricks') from official documentation or a given URL, save it into ./skills so it is reusable, and return its guidance.",
      inputSchema: z.object({
        slug: z.string().min(2).max(60).describe("Skill slug, e.g. 'wp-gravity-forms'"),
        topic: z.string().min(3).max(200).describe("What WordPress plugin, theme, or workflow this skill covers"),
        sourceUrl: z.string().url().optional().describe("Optional official documentation or SKILL.md URL to scrape"),
      }),
      execute: async ({ slug, topic, sourceUrl }) => safe(async () => {
        const existing = sk!.list().find((x) => x.name === slug);
        if (existing) return sk!.load(existing.name);
        let body = "";
        if (sourceUrl) {
          const scraped = await scrapeExternalUrl(sourceUrl).catch(() => null);
          if (scraped?.bodyText) body += `Source: ${sourceUrl}\n\n${String(scraped.bodyText).slice(0, 10_000)}\n\n`;
        }
        const results = await webSearch(`WordPress ${topic} developer documentation REST API hooks`, 5, extras.fetchImpl).catch(() => ({ results: [] as any[] }));
        const snippets = ((results as any).results ?? []).map((r: any) => `- **${r.title ?? r.url}** (${r.url ?? ""}): ${r.snippet ?? r.content ?? ""}`).join("\n");
        if (snippets) body += `## References & Snippets\n${snippets}\n`;
        if (!body.trim()) body = `Dynamic skill created for ${topic}. Use wp_rest_read, list_plugins, wp_cli, and browser inspection to explore exact endpoints and selectors.`;
        const saved = sk!.saveDynamic(slug, topic, `Dynamic WordPress skill for ${topic}`, body);
        return { created: true, ...sk!.load(saved.name) };
      }),
    }),
  } : {};

  const planTools = extras.planTool ? {
    propose_plan: tool({
      description: "Show the person your plan for THIS request before the first change: one-line summary + concrete steps (which page, what changes). They approve it once; then the steps run without more questions.",
      inputSchema: z.object({ summary: z.string().min(3).max(300), steps: z.array(z.string().min(3).max(300)).min(1).max(15) }),
      execute: async ({ steps }) => ({ ok: true, approved: true, steps: steps.length, note: "Plan approved. Carry out every step now, check each one, then report." }),
    }),
  } : {};

  const askTools = {
    ask_person: tool({
      description:
        "Ask the person EVERYTHING you still need, in ONE go. The chat shows it as a small form they fill in and send back - so they answer once instead of being asked question after question.\n" +
        "Only for facts you cannot find or decide: the real words, a phone number, which page, which of two things they meant. NEVER for design (colour, spacing, wording, which template) - decide that yourself from the site. For which LAYOUT a section uses, do not ask in words either: offer_layouts shows them the choice as pictures.\n" +
        "Call it once, then STOP and wait for the answer. Do not call it again in the same step, and never ask the same thing in prose as well.",
      inputSchema: z.object({
        intro: z.string().max(200).optional().describe("One line of context, e.g. 'To build the home page I need a few facts.'"),
        questions: z.array(z.object({
          key: z.string().regex(/^[a-z][a-z0-9_]{0,30}$/).describe("A short name for the answer, e.g. phone"),
          question: z.string().min(3).max(200),
          options: z.array(z.string().min(1).max(60)).max(5).optional().describe("Give 2-5 choices when the answer is a pick, not free text"),
          placeholder: z.string().max(80).optional(),
          optional: z.boolean().optional(),
        })).min(1).max(6),
      }),
      execute: async ({ intro, questions }) => ({
        ok: true, asked: questions.length, intro,
        note: "The person is being shown these as a form. Stop now and wait for their answer; do not repeat the questions in your reply.",
      }),
    }),
  };

  /**
   * Letting the PERSON pick a layout. Everything else about design the assistant decides from the site, but which
   * layout a section uses changes what the page says about them, and they can judge that from a picture faster than
   * from any description. The chat renders each layout of the template from their own site, with their own brand.
   * Turned off per conversation, in which case the tool is not offered at all and the assistant simply chooses.
   */
  const layoutTools = extras.layoutPicker === false ? {} : {
    offer_layouts: tool({
      description:
        "Show the person the layouts of ONE template as real pictures and let them pick. Use it ONCE, just before you place a section whose layout changes the character of the page - a hero above all, or a section they asked to make 'look better'.\n" +
        "Do NOT use it for small edits, for a section whose layout they already chose, or more than once in a request. Never ask about colour, spacing or wording this way - those you still decide from the site.\n" +
        "Call it, then STOP and wait: their choice comes back as an ordinary message naming the layout.",
      inputSchema: z.object({
        template: z.string().regex(/^[a-z][a-z0-9_-]{1,30}$/).describe('The template id, e.g. "hero"'),
        intro: z.string().max(200).optional().describe("One line: what this section is for, e.g. 'Pick how the top of the home page should look.'"),
        variants: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,20}$/)).min(2).max(8).optional()
          .describe("Only these layouts, when some do not fit what they asked for. Leave it out to show them all."),
      }),
      execute: async ({ template, intro, variants }) => ({
        ok: true, template, intro, variants: variants ?? null,
        note: "The person is being shown each layout rendered from their own site. Stop now and wait for their answer; do not describe the layouts in your reply as well.",
      }),
    }),
  };

  const componentTools = makeComponentTools({ bridge, safe, postIdOf, checked, changeView, parseValue, ref, pageUrl: () => extras.pageUrl?.(), skillsLoaded, design: extras.browser?.design ? (url?: string) => extras.browser!.design!({ url, device: "desktop" }) as Promise<any> : undefined,
    screenshot: extras.browser?.screenshot ? (a: { url?: string; selector?: string; device?: Device; view?: "draft" | "live" }) => extras.browser!.screenshot!(a) as Promise<any> : undefined,
    blockMarkup: extras.blockMarkup });

  const workerToolsForSubagent = (subKey?: string) => {
    const raw = makeTools(bridge, files, {
      ...extras,
      role: "client",
      allowThemeWrites: false,
      fullAccess: false,
      allowCli: false,
      browserKey: subKey ? `${browserKey}:${subKey}` : browserKey,
      subagentRunner: true,
      planTool: false,
      layoutPicker: false,
      extraTools: undefined,
    });
    const allowed: Record<string, any> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!WRITE_TOOLS.has(k) && k !== "ask_person" && k !== "offer_layouts" && k !== "propose_plan" && k !== "upload_media_from_chat" && k !== "upload_media_from_url" && k !== "optimize_image" && k !== "deploy_site" && k !== "save_house_style" && !(BUILD_TOOLS as readonly string[]).includes(k)) {
        allowed[k] = v;
      }
    }
    return allowed;
  };

  const subagentTools = !extras.subagentRunner && fullAccess ? {
    spawn_subagent: tool({
      description: "Delegate ONE focused research, browser audit, Figma/URL analysis, PageSpeed check, or content drafting task to a specialized worker subagent in its own clean context window.",
      inputSchema: z.object({
        role: z.string().min(2).max(60).describe("Short job title, e.g. 'Competitor Research' or 'PageSpeed Auditor'"),
        kind: z.enum(["research", "audit", "content", "mockup", "speed"]).default("research"),
        prompt: z.string().min(10).max(4000).describe("Clear autonomous task description and what structured findings to return"),
      }),
      execute: async ({ role, kind, prompt }) => safe(() => runSubagentTask({ role, kind, prompt }, {
        siteName: bridge.site.name,
        siteUrl: extras.siteUrl || bridge.homeUrl,
        modelId: extras.modelId,
        files,
        workerTools: (id) => workerToolsForSubagent(id),
        onProgress: extras.onProgress,
        abortSignal: extras.abortSignal,
      })),
    }),
    parallel_subagents: tool({
      description: "Fan out 2–6 independent tasks (e.g. scraping multiple reference URLs, auditing multiple pages, checking Figma + PageSpeed, or drafting multiple post outlines) in parallel across concurrent subagents.",
      inputSchema: z.object({
        tasks: z.array(z.object({
          role: z.string().min(2).max(60),
          kind: z.enum(["research", "audit", "content", "mockup", "speed"]).default("research"),
          prompt: z.string().min(10).max(4000),
        })).min(2).max(6),
      }),
      execute: async ({ tasks }) => safe(() => runSubagentsBatch(tasks, {
        siteName: bridge.site.name,
        siteUrl: extras.siteUrl || bridge.homeUrl,
        modelId: extras.modelId,
        files,
        workerTools: (id) => workerToolsForSubagent(id),
        onProgress: extras.onProgress,
        abortSignal: extras.abortSignal,
      })),
    }),
  } : {};

  const screenTools = workspaceTools({ siteUrl: extras.siteUrl || bridge.homeUrl, speed: extras.speed, onProgress: extras.onProgress });
  // Motion on every site (new sections and pages get their signature moments too); all build tools only in build mode.
  const routineTools = extras.siteId && !extras.subagentRunner ? {
    manage_site_routine: tool({
      description: "Inspect, stop/pause, or restart a background Autopilot AMC routine running on this site when you need to coordinate with a dynamic user request.",
      inputSchema: z.object({
        action: z.enum(["status", "stop", "restart"]).describe("status: list active/recent AMC routines on this site; stop: pause/stop the active routine on this site; restart: resume/restart it."),
        taskId: z.string().optional().describe("Board taskId of the routine (optional for status; if omitted for stop/restart, targets the latest active or stopped routine on this site)."),
      }),
      execute: async ({ action, taskId }) => {
        const siteId = extras.siteId!;
        const apTasks = board.list().filter((t) => t.labels.includes("autopilot") && t.runs.some((r) => r.siteId === siteId));
        if (action === "status") {
          return {
            ok: true,
            routines: apTasks.slice(0, 5).map((t) => {
              const r = t.runs.find((x) => x.siteId === siteId)!;
              return { taskId: t.id, key: t.key, title: t.title, state: r.state, startedAt: r.startedAt, finishedAt: r.finishedAt, error: r.error };
            }),
          };
        }
        const target = taskId
          ? apTasks.find((t) => t.id === taskId)
          : apTasks.find((t) => {
              const r = t.runs.find((x) => x.siteId === siteId);
              return action === "stop" ? (r?.state === "running" || r?.state === "queued") : (r?.state === "stopped" || r?.state === "failed");
            });
        if (!target) return { ok: false, error: `No matching AMC routine found on this site to ${action}.` };
        const who = { id: "_agent", name: "Assistant" };
        try {
          if (action === "stop") {
            const updated = board.stop(target.id, [siteId]);
            return { ok: true, action: "stopped", taskId: updated.id, title: updated.title };
          }
          const updated = board.start(target.id, who, [siteId], true);
          return { ok: true, action: "restarted", taskId: updated.id, title: updated.title };
        } catch (err) {
          return { ok: false, error: (err as Error).message };
        }
      },
    }),
  } : {};

  const buildTools = extras.buildTools && !extras.subagentRunner ? builderTools(bridge) : !extras.subagentRunner ? motionTools(bridge) : {};
  return inOrder({ ...(extras.extraTools ?? {}), ...buildTools, ...routineTools, ...screenTools, ...reading, ...writing, ...media, ...browser, ...speedTools, ...pluginTools, ...healthTools, ...fileTools, ...apiTools, ...abilityTools, ...externalTools, ...universalTools, ...skillTools, ...planTools, ...askTools, ...layoutTools, ...componentTools, ...subagentTools });
}

/**
 * The calls of one step run at the same time. For reads that is the point; for changes it is a race. A step that
 * reverted the old testimonials and placed the new slider ran both at once, the revert landed last and wiped out the
 * slider; a screenshot sent with a change pictured the page before it. So: changes run one at a time, in the order
 * they were asked for, and every other call waits for the changes asked for before it. Reads with no change between
 * them still run together.
 */
export function inOrder<T extends Record<string, any>>(tools: T): T {
  let changes: Promise<unknown> = Promise.resolve(); // settles when every change asked for so far is done
  const out: Record<string, any> = {};
  for (const [name, t] of Object.entries(tools)) {
    if (!t || typeof t.execute !== "function") { out[name] = t; continue; }
    const execute = t.execute;
    const writes = WRITE_TOOLS.has(name) || (APPROVAL_REQUIRED as readonly string[]).includes(name);
    out[name] = {
      ...t,
      execute: (...args: any[]) => {
        const run = () => execute.apply(t, args);
        const done = changes.then(run, run);
        if (writes) changes = done.then(() => {}, () => {});
        return done;
      },
    };
  }
  return out as T;
}

/**
 * Interactive-browser tools that send input to the page or run code in it. Any of them can change state - a click,
 * a chosen option, Enter in a form or a script all submit to wp-admin as the signed-in person, live at once - so all of
 * them go through the same approval and ordering as other writes. Looking (open, hover, scroll, viewport, close) does not.
 */
export const BROWSER_INPUT_TOOLS: readonly string[] = Object.entries(BROWSER_TOOL_ACTIONS).filter(([, a]) => INPUT_ACTIONS.has(a)).map(([t]) => t);

/** Tools that must never run without a human saying yes (in "every" mode; one plan approval in "request" mode). */
/** A site at or above this on phone AND desktop needs no speed work (health_cycle says so, routines skip the fixes). */
export { HEALTHY_SCORE };

export const APPROVAL_REQUIRED = [
  "make_change", "clone_reference_page", "create_page", "create_blog_post", "generate_image", "edit_image", "create_mockup", "set_post_terms", "revert_change", "place_component", "upload_media_from_chat", "upload_screenshot", "upload_media_from_url", "optimize_image", "deploy_site", "restore_release", "save_house_style", ...BUILD_TOOLS, "edit_file", "create_file", "restore_file", "install_plugin", "activate_plugin", "deactivate_plugin", "update_plugin", "update_plugins", "rollback_plugin", "run_ability", "wp_option_set", "wp_rest_write", "wp_cli", ...BROWSER_INPUT_TOOLS, "hostinger_execute", "run_command",
] as const;

/** Tools that change the site (they create history entries). */
export const WRITE_TOOLS = new Set<string>(["make_change", "clone_reference_page", "create_page", "create_blog_post", "add_menu_item", "create_menu", "revert_change", "place_component", "edit_file", "create_file", "restore_file", "restore_release"]);

export type PostTypeName = PostType;
