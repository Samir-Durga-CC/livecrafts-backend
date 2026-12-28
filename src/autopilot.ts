/**
 * Autopilot: routines that look after sites on their own (health check + fix, plugin updates, speed, vulnerability
 * scan, broken links, blog drafts). A routine runs on a schedule as an ordinary board task (board.ts), one run per site,
 * so the board, the chats, approvals and Jira all work as they do for tasks people make.
 *
 * Autonomy per routine:
 *   standard   no AI and no change: checks every site and prepares the safe updates; a person presses Deploy at the
 *              end (a deploy run applies them with backup and rollback) or asks DORA to fix a failure (the default)
 *   report     look and report; change nothing
 *   ask        prepare fixes as drafts; a person approves before anything goes live (the default)
 *   auto-safe  safe fixes go live by themselves after checks pass (image optimisation, cache, minor plugin updates);
 *              everything else still asks. Content, layout and settings are never "safe".
 *   drafts     custom routines: the owner's instructions, written once (e.g. "a post on the newest AI trend"); the AI
 *              makes drafts only and the person publishes them from the run's review page
 * A run that fails is a failure record (what, where, what was tried) shown on Automation, where the person chooses
 * Ask DORA or Re-run. Nothing goes to Support by itself: a person hands it over.
 */
import { DEFAULT_WORKSPACE, wsContext } from "./workspaceContext.js";
import fs from "node:fs";
import path from "node:path";
import { board, statusOf, type BoardTask } from "./board.js";
import { config } from "./config.js";
import { runPreflight, type PreflightDeps, type PreflightResult } from "./preflight.js";
import { secrets } from "./secrets.js";
import { JsonStore, newId } from "./store.js";
import type { ApprovalMode, Job } from "./types.js";

export type Autonomy = "standard" | "report" | "ask" | "auto-safe" | "drafts";
export type Every = "daily" | "weekly" | "monthly";
export type RoutineKind = "health-fix" | "plugin-updates" | "speed" | "vuln-scan" | "broken-links" | "blog-draft" | "custom";

export interface Routine {
  id: string;
  /** The tenant workspace it was made in (workspaces.ts): its runs use that workspace's keys. */
  workspaceId?: string;
  name: string;
  /** Primary task kind (kept for backward compatibility; equals kinds[0]). */
  kind: RoutineKind;
  /** One or more AMC tasks to run as a unified checklist per site. */
  kinds?: RoutineKind[];
  siteIds: string[];
  every: Every;
  /** weekly: 0 (Sun) – 6; monthly: 1 – 28. */
  day: number;
  /** "09:00", in tzOffset (or server local time if omitted). */
  time: string;
  /** Browser Date.getTimezoneOffset() in minutes (e.g. -330 for IST); undefined = server local. */
  tzOffset?: number;
  autonomy: Autonomy;
  /** A custom routine: the owner's standing instructions, used for every run (never a prompt per run). */
  instructions?: string;
  /** The template it was made from ("blog": the daily blog post). */
  template?: "blog";
  escalate: boolean;
  active: boolean;
  lastRunAt?: string;
  lastTaskId?: string;
  /** The last run's preflight: "failed" means it was skipped (see the checks for why). */
  lastPreflight?: PreflightResult;
  nextRunAt: string;
  createdAt: string; updatedAt: string;
}

export const routineKindsOf = (r: Pick<Routine, "kind" | "kinds">): RoutineKind[] =>
  r.kinds?.length ? r.kinds : [r.kind];

/**
 * A fix must not make the site slower. After the recheck, a lower score is examined and undone, not just reported.
 */
export const SPEED_GUARD = "SPEED GUARD: if the recheck's phone or desktop score is more than 3 points LOWER than the before, do not leave it: " +
  "examine why with pagespeed_compare (which metric got worse, which of your changes it points to), roll back the change that caused it " +
  "(revert_change, or the plugin rollback), run health_cycle 'recheck' again, and report 'rolled back <change>: score fell from <before> to <after>'. " +
  "If you cannot tell which change caused it, roll back this run's changes one at a time, newest first, rechecking after each.";

export const KINDS: Record<RoutineKind, { label: string; brief: string; safe: string[] }> = {
  "health-fix": { label: "Health check + fix", safe: ["image optimisation", "page cache", "lazy loading"],
    brief: "Work through the Health tab, so the person sees every step there: 1) health_cycle step 'check' - speed (phone + desktop), plugins and the findings; keep its reportId as the BEFORE. " +
      "It takes a minute or two: wait for its result and change nothing before it comes back. " +
      "If it says healthy (phone and desktop 90+, nothing of high impact), skip steps 2 and 3: say the scores and move on. " +
      "2) Otherwise, for each high or medium impact finding you can fix safely, in order of impact: mark_finding 'progress' first, then fix it (as the autonomy below says), verify it, then mark_finding 'fixed'. " +
      "Leave low impact findings and anything you cannot fix untouched and say why. 3) health_cycle step 'recheck' with the beforeReportId. " +
      "A finding you fixed that still shows in the recheck was not fixed: revert that change and say so. " +
      SPEED_GUARD + " 4) If anything is beyond your capability or unsafe, stop on that item and state what failed, what you tried, and what needs support." },
  "plugin-updates": { label: "Plugin updates", safe: ["minor and patch plugin updates"],
    brief: "Update plugins one at a time, smallest updates first. After each update check the pages and forms; if anything breaks, roll that update back and note the plugin and version." },
  speed: { label: "Speed check", safe: ["image optimisation", "page cache", "deferring scripts"],
    brief: "health_cycle step 'check' (the BEFORE, shown on the Health tab), fix the biggest speed findings one at a time with mark_finding 'progress' then 'fixed', then health_cycle step 'recheck' and report before → after. " + SPEED_GUARD },
  "vuln-scan": { label: "Security scan", safe: ["updating a plugin with a published security fix (minor/patch)"],
    brief: "Compare the installed WordPress core, plugins and theme with known vulnerabilities. Update where a fixed version exists; report what has no fix yet." },
  "broken-links": { label: "Broken links", safe: [],
    brief: "Find broken links and missing images on the site's pages and suggest the right target for each." },
  "blog-draft": { label: "Blog draft", safe: [],
    brief: "Write one blog post draft for the site in its voice, on a topic its customers search for. Save it as a draft; never publish." },
  custom: { label: "Custom", safe: [], brief: "Follow the routine's own instructions." },
};

export const autonomyBrief = (a: Autonomy, kindOrKinds: RoutineKind | RoutineKind[]): string => {
  const list = Array.isArray(kindOrKinds) ? kindOrKinds : [kindOrKinds];
  const safe = [...new Set(list.flatMap((k) => KINDS[k]?.safe ?? []))];
  return a === "standard" ? "AUTONOMY: standard. Code runs the checks; nothing is changed until a person deploys."
    : a === "drafts" ? "AUTONOMY: drafts only. Make drafts (a blog post, a page, a change); nothing goes live until a person publishes it."
    : a === "report" ? "AUTONOMY: report only. Do not change anything on the site; list what you found and what you would do."
    : a === "ask" ? "AUTONOMY: prepare every fix as a draft and ask before anything goes live."
      : `AUTONOMY: safe fixes may go live after your checks pass: ${safe.join(", ") || "none for this routine"}. Everything else (content, layout, settings, major updates) must ask first. If a live check fails, roll back at once.`;
};

/** The board approval mode for a routine's runs. */
/**
 * The board approval mode for a routine's runs. Auto-safe never waits: safe changes run, the rest is refused and
 * listed (src/autoSafe.ts). Report-only refuses every change the same way (nothing to wait for either).
 */
/** The routine as fixed steps (standard, auto-safe and report-only); undefined = one AI session ("ask"). */
export function pipelineOf(r: Pick<Routine, "kind" | "kinds" | "autonomy">): Job["pipeline"] | undefined {
  if (r.autonomy !== "auto-safe" && r.autonomy !== "report" && r.autonomy !== "standard") return undefined;
  const kinds = routineKindsOf(r);
  // standard: code only, so the AI-by-nature kinds (blog draft, security review) are left out of the run
  if (r.autonomy === "standard") return { kinds, autonomy: "standard" };
  const aiTasks = kinds.filter((k) => k === "vuln-scan" || k === "blog-draft")
    .map((k) => ({ label: KINDS[k].label, brief: `${KINDS[k].brief}\n\n${autonomyBrief(r.autonomy, k)}` }));
  return { kinds, autonomy: r.autonomy, ...(aiTasks.length ? { aiTasks } : {}) };
}

export const approvalModeOf = (a: Autonomy): ApprovalMode => (a === "auto-safe" || a === "standard" ? "safe" : a === "report" ? "report" : a === "drafts" ? "drafts" : "every");

export const isCustom = (r: Pick<Routine, "kind" | "kinds">) => routineKindsOf(r).includes("custom");

/** A custom run waits for its posts to be reviewed: past this many unreviewed posts the schedule skips it (Run now still runs). */
export const MAX_WAITING_POSTS = 3;

/** What a custom routine's run is told: the owner's instructions, the rules of a run nobody watches, the topics already written. */
export function customBrief(r: Pick<Routine, "name" | "instructions">, topics: Array<{ title: string; at: string }>, today = new Date()): string {
  const day = (d: Date) => d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return [
    `CUSTOM ROUTINE "${r.name}". The owner's standing instructions, written once for every run:`,
    '"""', (r.instructions ?? "").trim(), '"""',
    "",
    `Today is ${day(today)}.`,
    "",
    "RULES:",
    "- Nobody is watching this run: never ask questions. Decide by yourself within the instructions and mention any doubt in your final summary.",
    "- Make drafts only. Nothing goes live: the person reviews the result on the run page and publishes it.",
    "- First register your plan (one step per part of the work) with your plan tool, so progress shows live.",
    ...(topics.length ? ["- Already written by this routine. Never write about these topics again; pick something new:", ...topics.map((t) => `  - ${t.title} (${t.at.slice(0, 10)})`)] : []),
    "",
    "BLOG POSTS (when the instructions ask for one):",
    "- Research first with web_search. When the instructions ask for news or trends, use only what was reported in the last 2 days, and confirm it in more than one source where you can.",
    "- Write in your own words. Never copy sentences from a source; quote at most one short sentence, in quotation marks, naming its source.",
    "- Pictures: make them with generate_image (one featured image and at most one more inside the post, unless the instructions say otherwise). Never reuse a picture from another website.",
    "- End the post with a 'Sources' heading (h2) and a list of links to the pages you used.",
    "- Use list_terms and the site's existing categories and tags, then create ONE post with create_blog_post (it is a draft).",
    "",
    "End with a short summary in plain English: what you made, the topic and why you picked it, and the sources.",
  ].join("\n");
}

/* ------------------------------------------------------------------ schedule */
export function nextRun(r: Pick<Routine, "every" | "day" | "time" | "tzOffset">, from = new Date()): Date {
  const [hh, mm] = /^(\d{1,2}):(\d{2})$/.test(r.time) ? r.time.split(":").map(Number) : [9, 0];
  if (typeof r.tzOffset === "number" && Number.isFinite(r.tzOffset)) {
    const shiftMs = r.tzOffset * 60_000;
    const localFrom = new Date(from.getTime() - shiftMs);
    const d = new Date(localFrom); d.setUTCHours(hh, mm, 0, 0);
    if (r.every === "daily") { if (d <= localFrom) d.setUTCDate(d.getUTCDate() + 1); return new Date(d.getTime() + shiftMs); }
    if (r.every === "weekly") { const add = (r.day - d.getUTCDay() + 7) % 7; d.setUTCDate(d.getUTCDate() + add); if (d <= localFrom) d.setUTCDate(d.getUTCDate() + 7); return new Date(d.getTime() + shiftMs); }
    d.setUTCDate(Math.min(28, Math.max(1, r.day)));
    if (d <= localFrom) { d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(Math.min(28, Math.max(1, r.day))); }
    return new Date(d.getTime() + shiftMs);
  }
  const d = new Date(from); d.setSeconds(0, 0); d.setHours(hh, mm);
  if (r.every === "daily") { if (d <= from) d.setDate(d.getDate() + 1); return d; }
  if (r.every === "weekly") { const add = (r.day - d.getDay() + 7) % 7; d.setDate(d.getDate() + add); if (d <= from) d.setDate(d.getDate() + 7); return d; }
  d.setDate(Math.min(28, Math.max(1, r.day)));
  if (d <= from) { d.setMonth(d.getMonth() + 1); d.setDate(Math.min(28, Math.max(1, r.day))); }
  return d;
}

export class AutopilotError extends Error { constructor(public status: number, message: string) { super(message); } }
const iso = () => new Date().toISOString();

/**
 * The agents a routine may run on, in order: its own model, then Claude Code and Codex through their CLIs (on this
 * server or the connected computer: no API key needed). A model that is already a CLI is not tried twice.
 */
export const agentsToTry = (model: string): string[] => [...new Set([model, "claudecli:sonnet", "codexcli:default"])]
  .filter((m, i, all) => !(i > 0 && all[0].startsWith(m.split(":")[0] + ":")));

/** The real checks: a tiny model request and opening the shared browser (loaded on use: both pull in heavy modules). */
const realChecks: PreflightDeps = {
  testModel: async (spec) => (await import("./models.js")).testModel(spec),
  openBrowser: async () => (await import("./browser.js")).getBrowser(),
};

export class Autopilot {
  store: JsonStore<Routine>;
  private timer?: NodeJS.Timeout;
  /** Preflights still running, by task id (tests wait on these). */
  readonly checking = new Map<string, Promise<PreflightResult | undefined>>();
  private claims: string;
  constructor(dir = path.join(config.dataDir, "autopilot"), private checks: PreflightDeps = realChecks) {
    this.store = new JsonStore<Routine>(dir);
    this.claims = path.join(dir, ".claims");
  }

  /**
   * One scheduled run per routine and due time, even when two server processes share the data folder (staging runs
   * two): the process that creates the claim file first runs it, the other skips. Old claims are tidied away.
   */
  private claim(r: Routine): boolean {
    try {
      fs.mkdirSync(this.claims, { recursive: true });
      fs.closeSync(fs.openSync(path.join(this.claims, `${r.id}-${Date.parse(r.nextRunAt)}`), "wx"));
    } catch { return false; }
    try {
      const old = Date.now() - 7 * 24 * 3_600_000;
      for (const f of fs.readdirSync(this.claims)) if (Number(f.split("-").pop()) < old) fs.rmSync(path.join(this.claims, f), { force: true });
    } catch { /* tidy next time */ }
    return true;
  }

  list() { return this.store.list().sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
  get(id: string) { return this.store.get(id); }

  private clean(b: any, base?: Routine): Omit<Routine, "id" | "createdAt" | "updatedAt" | "nextRunAt"> {
    const rawKinds = Array.isArray(b.kinds) ? b.kinds : b.kind !== undefined ? [b.kind] : base ? routineKindsOf(base) : [];
    const kinds = [...new Set(rawKinds.map(String))] as RoutineKind[];
    if (!kinds.length) throw new AutopilotError(400, "Pick at least one task.");
    for (const k of kinds) {
      if (!KINDS[k]) throw new AutopilotError(400, `Unknown routine kind "${k}"; use one of ${Object.keys(KINDS).join(", ")}.`);
    }
    const custom = kinds.includes("custom");
    if (custom && kinds.length > 1) throw new AutopilotError(400, "A custom routine follows its own instructions: it can't be combined with other tasks.");
    const kind = kinds[0];
    const every = (["daily", "weekly", "monthly"].includes(b.every) ? b.every : base?.every ?? "weekly") as Every;
    const asked = (["standard", "report", "ask", "auto-safe"].includes(b.autonomy) ? b.autonomy : base && base.autonomy !== "drafts" ? base.autonomy : "standard") as Autonomy;
    const autonomy: Autonomy = custom ? "drafts" : asked;
    const siteIds = Array.isArray(b.siteIds) ? [...new Set(b.siteIds.map(String))] as string[] : base?.siteIds ?? [];
    if (!siteIds.length) throw new AutopilotError(400, "Pick at least one site.");
    // one website each: the same post on several websites hurts their search ranking, and each site has its own voice
    if (custom && siteIds.length > 1) throw new AutopilotError(400, "A custom routine runs on one website. Make one routine per website.");
    const instructions = custom ? String(b.instructions ?? base?.instructions ?? "").trim().slice(0, 4000) : undefined;
    if (custom && (instructions ?? "").length < 20) throw new AutopilotError(400, "Write the instructions: what DORA should make on every run (at least a sentence).");
    const template = custom ? (b.template === "blog" || (b.template === undefined && base?.template === "blog") ? "blog" as const : undefined) : undefined;
    const time = typeof b.time === "string" && /^\d{1,2}:\d{2}$/.test(b.time) ? b.time : base?.time ?? "09:00";
    const tzOffset = typeof b.tzOffset === "number" && Number.isFinite(b.tzOffset) ? Math.round(b.tzOffset) : base?.tzOffset;
    const day = Number.isInteger(b.day) ? Number(b.day) : base?.day ?? (every === "monthly" ? 1 : 1);
    const defaultName = custom ? (template === "blog" ? "Daily blog post" : "Custom routine") : kinds.length === 1 ? KINDS[kind].label : `${KINDS[kind].label} + ${kinds.length - 1} more`;
    return {
      name: String(b.name ?? base?.name ?? defaultName).trim().slice(0, 80) || defaultName,
      kind, kinds, siteIds, every, day, time, ...(tzOffset !== undefined ? { tzOffset } : {}), autonomy, instructions, template,
      escalate: typeof b.escalate === "boolean" ? b.escalate : base?.escalate ?? true,
      active: typeof b.active === "boolean" ? b.active : base?.active ?? true,
      lastRunAt: base?.lastRunAt, lastTaskId: base?.lastTaskId, lastPreflight: base?.lastPreflight,
    };
  }

  create(b: unknown): Routine {
    const c = this.clean(b ?? {});
    const now = iso();
    return this.store.put({ id: newId("rtn"), ...c, workspaceId: wsContext.current() ?? DEFAULT_WORKSPACE, nextRunAt: nextRun(c).toISOString(), createdAt: now, updatedAt: now });
  }
  update(id: string, b: unknown): Routine {
    const r = this.get(id);
    if (!r) throw new AutopilotError(404, "No such routine.");
    const c = this.clean(b ?? {}, r);
    return this.store.put({ ...r, ...c, nextRunAt: nextRun(c).toISOString(), updatedAt: iso() });
  }
  remove(id: string) { this.store.delete(id); }

  /**
   * Run one routine now: a board task for its sites. It does not start at once: first the preflight checks the AI
   * agent and the browser (in the background; the task shows "checking"). All there: the sites are queued. Something
   * missing: every site is marked skipped with the reason, and no session starts.
   */
  /** A routine's run (and its preflight, which reads keys) happens in the routine's own workspace. */
  run(id: string, who = { id: "_root", name: "Autopilot" }): BoardTask {
    const r = this.get(id);
    const ws = r?.workspaceId ?? (r?.siteIds[0] ? wsContext.siteWorkspace(r.siteIds[0]) : DEFAULT_WORKSPACE);
    return wsContext.run(ws, () => this.runHere(id, who));
  }
  private runHere(id: string, who = { id: "_root", name: "Autopilot" }): BoardTask {
    const r = this.get(id);
    if (!r) throw new AutopilotError(404, "No such routine.");
    const kinds = routineKindsOf(r);
    const custom = isCustom(r);
    const checklist = kinds.map((k, i) => `${i + 1}. ${KINDS[k].label}: ${KINDS[k].brief}`).join("\n");
    const detail = custom ? customBrief(r, this.pastTopics(r.id)) : [
      `AMC ROUTINE CHECKLIST (${kinds.length} task${kinds.length === 1 ? "" : "s"}):`,
      checklist,
      "",
      "EXECUTION RULES:",
      "- Start by registering your checklist steps with your plan tool (one step per task above, plus a final verification/summary step) so progress is visible live.",
      "- Work through EVERY task in order. If an item needs human approval or cannot be completed safely, record it clearly and continue with the remaining tasks.",
      "- Before and after any update or change, verify the site loads cleanly (HTTP 200, no 404/500/fatal error). If anything breaks, roll back immediately; if the site remains broken, prefix your finding with `P1 CRITICAL:` so an urgent ticket is raised right away.",
      "",
      autonomyBrief(r.autonomy, kinds),
      "",
      "End with a short, plain-English business summary (no jargon): what was checked, what was fixed (verified or not), and what needs approval or attention.",
    ].join("\n");
    const t = board.create({
      title: `${r.name} (${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short" })})`,
      detail,
      priority: "medium",
      labels: ["autopilot", `routine:${r.id}`, ...kinds.slice(0, 5)],
      approvalMode: approvalModeOf(r.autonomy),
      siteIds: r.siteIds,
    }, who);
    // Auto-safe and report-only routines run as fixed steps in code; the AI only fixes findings (src/pipeline.ts).
    // "Ask" routines still run as one AI session: they need a person's yes in the middle, which steps cannot wait for.
    const pipeline = pipelineOf(r);
    if (pipeline) board.setPipeline(t.id, pipeline);
    const checking: PreflightResult = { status: "checking", checks: [], startedAt: iso() };
    const shown = board.setPreflight(t.id, checking) ?? t;
    this.store.put({ ...r, lastRunAt: iso(), lastTaskId: t.id, lastPreflight: checking, nextRunAt: nextRun(r).toISOString(), updatedAt: iso() });
    // a custom run writes (search, text, images): it needs the agent, not the browser
    const p = this.preflight(r.id, t.id, agentsToTry(t.model || secrets.defaultModel()), who, !pipeline && !custom, r.autonomy !== "standard").finally(() => this.checking.delete(t.id));
    this.checking.set(t.id, p);
    return shown;
  }

  /** Check the agent and the browser, then start the task's sites or skip them with the reason. */
  private async preflight(routineId: string, taskId: string, models: string[], who: { id: string; name: string }, browserRequired = true, agentRequired = true): Promise<PreflightResult | undefined> {
    let pf: PreflightResult;
    try { pf = await runPreflight(this.checks, { models, browserRequired, agentRequired }); }
    catch (e) {
      const at = iso();
      pf = { status: "failed", checks: [], startedAt: at, finishedAt: at, summary: `Skipped: the preflight itself failed (${(e as Error).message})` };
    }
    const r = this.get(routineId);
    if (r && r.lastTaskId === taskId) this.store.put({ ...r, lastPreflight: pf, updatedAt: iso() });
    const t = board.get(taskId);
    if (!t || t.archived) return pf; // deleted or archived while it checked
    board.setPreflight(taskId, pf);
    if (pf.status === "passed") {
      // a CLI answered where the routine's model did not: the sites run on the CLI
      if (pf.model && pf.model !== (t.model || secrets.defaultModel())) board.update(taskId, { model: pf.model });
      try { board.start(taskId, who); } catch (e) { board.skip(taskId, `Skipped: ${(e as Error).message}`); }
    } else board.skip(taskId, pf.summary ?? "Skipped: preflight failed.");
    return pf;
  }

  /** Start every active routine that is due. Called every minute once attached. */
  tick(now = new Date()): string[] {
    const ran: string[] = [];
    for (const r of this.list()) {
      if (!r.active || new Date(r.nextRunAt) > now) continue;
      if (!this.claim(r)) continue; // the other server process has it
      // posts nobody has reviewed yet: don't pay for another one (Run now still runs)
      if (isCustom(r) && this.waitingPosts(r.id) >= MAX_WAITING_POSTS) {
        const at = iso();
        this.store.put({ ...r, lastPreflight: { status: "failed", checks: [], startedAt: at, finishedAt: at,
          summary: `Skipped: ${MAX_WAITING_POSTS} posts are waiting for your review. Publish or discard them and it carries on.` }, nextRunAt: nextRun(r, now).toISOString(), updatedAt: at });
        continue;
      }
      try { this.run(r.id); ran.push(r.id); } catch { this.store.put({ ...r, nextRunAt: nextRun(r, now).toISOString() }); }
    }
    return ran;
  }
  /** The posts this routine wrote, newest first (its runs keep them): what not to write about again. */
  pastTopics(routineId: string, limit = 40): Array<{ title: string; at: string }> {
    return board.list().filter((t) => t.labels.includes(`routine:${routineId}`))
      .flatMap((t) => t.runs.flatMap((x) => x.post ? [{ title: x.post.title, at: x.post.at }] : []))
      .sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
  }
  /** Posts this routine wrote that nobody has published or discarded yet. */
  waitingPosts(routineId: string): number {
    return board.list().filter((t) => t.labels.includes(`routine:${routineId}`) && !t.archived)
      .reduce((n, t) => n + t.runs.filter((x) => x.post && !x.review).length, 0);
  }
  /** Checks every 5 s (reading a few small files), so a routine starts within seconds of its time, not up to a minute late. */
  attach(everyMs = 5_000) { if (!this.timer) { this.timer = setInterval(() => { try { this.tick(); } catch { /* next check */ } }, everyMs); this.timer.unref?.(); } }
}
export const autopilot = new Autopilot();

/* ------------------------------------------------------------------ escalations and the digest */
export interface Failure {
  taskId: string; taskKey: string; title: string; siteId: string;
  severity: "P1" | "P2" | "P3";
  what: string; tried: string; nextStep: string; jobId?: string; jira?: string; since: string;
}

const isAutopilot = (t: BoardTask) => t.labels.includes("autopilot");

/** Runs that need a person: failed ones (Ask DORA, Re-run), waiting ones (approvals). Nothing here goes to Support. */
export function needsYou(tasks: BoardTask[]) {
  const approvals: { taskId: string; taskKey: string; title: string; siteId: string; pending: number; jobId?: string }[] = [];
  const failures: Failure[] = [];
  /** Routines that did not start: the preflight found the agent or the browser missing. */
  const skipped: { taskId: string; taskKey: string; title: string; siteIds: string[]; reason: string; since: string }[] = [];
  /** Posts a custom routine wrote that wait for the person: Publish or Discard on the run page. Every one counts, not only the newest run's. */
  const posts: { taskId: string; taskKey: string; title: string; siteId: string; postTitle: string; image?: string; at: string }[] = [];
  // a routine's newest run replaces its older ones: only the newest one's failures still need someone
  const routineKey = (t: BoardTask) => t.labels.find((l) => l.startsWith("routine:"));
  const newest = new Map<string, BoardTask>();
  for (const t of tasks) { const k = routineKey(t); if (k && (!newest.has(k) || (newest.get(k)!.createdAt ?? "") < (t.createdAt ?? ""))) newest.set(k, t); }
  const current = (t: BoardTask) => { const k = routineKey(t); return !k || newest.get(k) === t; };
  for (const t of tasks) {
    const sk = t.runs.filter((r) => r.state === "skipped");
    if (sk.length) skipped.push({ taskId: t.id, taskKey: t.key, title: t.title, siteIds: sk.map((r) => r.siteId), reason: sk[0].error ?? "Skipped.", since: sk[0].finishedAt ?? t.updatedAt });
    for (const r of t.runs) {
      if (r.post && !r.review && !t.archived) posts.push({ taskId: t.id, taskKey: t.key, title: t.title, siteId: r.siteId, postTitle: r.post.title, ...(r.post.image ? { image: r.post.image } : {}), at: r.post.at });
      if (r.state === "review" && (r.pending ?? 1) > 0) approvals.push({ taskId: t.id, taskKey: t.key, title: t.title, siteId: r.siteId, pending: r.pending ?? 1, jobId: r.jobId });
      if (r.state === "failed" && current(t)) failures.push({
        taskId: t.id, taskKey: t.key, title: t.title, siteId: r.siteId,
        severity: /p1 critical|checkout|payment|500|404|down|security|vulnerab/i.test(`${t.title} ${r.error ?? ""} ${r.result ?? ""}`) ? "P1" : t.priority === "high" || t.priority === "highest" ? "P2" : "P3",
        what: r.error || "The run stopped without finishing.",
        tried: r.result || `${r.attempts ?? 1} attempt(s)`,
        nextStep: "Open the chat to see each step, then fix by hand or send the agent a hint and continue.",
        jobId: r.jobId, jira: t.jira?.key, since: t.updatedAt,
      });
    }
  }
  return { approvals, failures, skipped, posts };
}

export interface Digest { subject: string; text: string; html: string; counts: { done: number; review: number; failed: number; running: number; skipped: number } }
/** The daily email: what Automation did in the last day, what waits for the person, what failed. */
export function buildDigest(tasks: BoardTask[], siteName: (id: string) => string, since = new Date(Date.now() - 86_400_000)): Digest {
  const recent = tasks.filter((t) => isAutopilot(t) && new Date(t.updatedAt) >= since);
  const counts = { done: 0, review: 0, failed: 0, running: 0, skipped: 0 };
  const lines: string[] = [];
  for (const t of recent) for (const r of t.runs) {
    const s = r.state === "done" ? "done" : r.state === "review" ? "review" : r.state === "failed" ? "failed" : r.state === "skipped" ? "skipped" : r.state === "running" || r.state === "queued" ? "running" : null;
    if (s) counts[s]++;
    const note = s === "skipped" ? r.error : r.result;
    lines.push(`${s === "done" ? "✓" : s === "failed" ? "✗" : s === "skipped" ? "⊘" : s === "review" ? "•" : "…"} ${siteName(r.siteId)} — ${t.title}${note ? `: ${note.slice(0, 140)}` : ""}`);
  }
  const subject = counts.failed || counts.review || counts.skipped
    ? `Automation: ${counts.review} need${counts.review === 1 ? "s" : ""} your review, ${counts.failed} failed${counts.skipped ? `, ${counts.skipped} skipped` : ""}`
    : `Autopilot: all good — ${counts.done} task${counts.done === 1 ? "" : "s"} done`;
  const text = [subject, "", ...(lines.length ? lines : ["Nothing ran in the last day."])].join("\n");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const html = `<div style="font:15px/1.6 Inter,system-ui,sans-serif;color:#1c1c1a;max-width:560px"><h2 style="font-size:20px;margin:0 0 16px">${esc(subject)}</h2>` +
    `<ul style="padding-left:18px;margin:0">${(lines.length ? lines : ["Nothing ran in the last day."]).map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`;
  return { subject, text, html, counts };
}
export interface RoutineReportRow {
  taskId: string;
  taskKey: string;
  routineTitle: string;
  siteId: string;
  siteName: string;
  state: string;
  changes: number;
  pending: number;
  summary: string;
  issue?: string;
  jobId?: string;
  finishedAt?: string;
}

export interface RoutineReport {
  title: string;
  counts: { healthy: number; needsReview: number; issues: number; running: number; stopped: number; skipped: number; total: number; changes: number; approvals: number };
  rows: RoutineReportRow[];
}

/** Business-friendly report for one routine's latest task or all autopilot activity in the last 24 hours. */
export function buildRoutineReport(tasks: BoardTask[], siteName: (id: string) => string, routine?: Routine): RoutineReport {
  const since = new Date(Date.now() - 86_400_000);
  const picked = routine
    ? tasks.filter((t) => t.id === routine.lastTaskId || t.labels.includes(`routine:${routine.id}`)).slice(0, 1)
    : tasks.filter((t) => isAutopilot(t) && new Date(t.updatedAt) >= since);

  const counts = { healthy: 0, needsReview: 0, issues: 0, running: 0, stopped: 0, skipped: 0, total: 0, changes: 0, approvals: 0 };
  const rows: RoutineReportRow[] = [];
  for (const t of picked) {
    for (const r of t.runs) {
      counts.total++;
      counts.changes += r.changes ?? 0;
      if (r.state === "done") counts.healthy++;
      else if (r.state === "review") { counts.needsReview++; counts.approvals += r.pending ?? 1; }
      else if (r.state === "failed") counts.issues++;
      else if (r.state === "running" || r.state === "queued") counts.running++;
      else if (r.state === "stopped") counts.stopped++;
      else if (r.state === "skipped") counts.skipped++;

      rows.push({
        taskId: t.id,
        taskKey: t.key,
        routineTitle: t.title,
        siteId: r.siteId,
        siteName: siteName(r.siteId),
        state: r.state,
        changes: r.changes ?? 0,
        pending: r.pending ?? 0,
        summary: r.result || (r.state === "done" ? "All selected checks passed cleanly." : r.state === "review" ? `${r.pending ?? 1} fix(es) waiting for your approval.` : r.state === "running" ? "Checks in progress." : r.state === "queued" ? "Queued to run." : r.state === "stopped" ? "Stopped before finishing." : r.state === "skipped" ? "Skipped: the routine could not start." : "Stopped with an issue."),
        ...(r.error ? { issue: r.error } : {}),
        ...(r.jobId ? { jobId: r.jobId } : {}),
        ...(r.finishedAt ? { finishedAt: r.finishedAt } : {}),
      });
    }
  }
  const title = routine ? `${routine.name} — Report` : "Today's Automation Report";
  return { title, counts, rows };
}

void statusOf;
