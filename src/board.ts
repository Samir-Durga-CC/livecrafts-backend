import { DEFAULT_WORKSPACE, wsContext } from "./workspaceContext.js";
import path from "node:path";
import { accounts, overLimit } from "./accounts.js";
import { config } from "./config.js";
import { JiraClient } from "./jira.js";
import type { JobRunner } from "./jobs.js";
import { secrets } from "./secrets.js";
import { JsonStore, newId } from "./store.js";
import type { ApprovalMode, DeployItem, Job, JobOrigin, RunOutcome, RunPost, Site } from "./types.js";
import { log } from "./usage.js";
import type { PreflightResult } from "./preflight.js";

/**
 * The task board: work for several sites at once, like a Jira board that does the work itself.
 *
 * A task is one piece of work ("Update the footer year", "Add the new privacy text") aimed at one or more sites.
 * Each site gets its own run, and a run becomes an ordinary assistant session (a job) when its turn comes, so its
 * progress, approvals and changes are the same as in any chat. The board only decides WHEN a run starts:
 *
 *   - at most LC_BOARD_PARALLEL sessions work at once across all sites (default 3), so forty sites do not start
 *     forty browsers and model streams in the same second;
 *   - one site works on one board task at a time: two sessions editing the same site could undo each other. A
 *     session waiting for an approval keeps its site (approving it may write more) but not a parallel slot.
 *
 * A task can be linked to a Jira issue (imported from Jira, or filed from here). The board then tells Jira what
 * happened, with the Jira of the person who started it: a comment and "In Progress" when the work starts, a line
 * per site and "Done" once every site is done. Jira failing never stops the work; the error shows on the task.
 */

/** "skipped": never started, because the preflight found something missing (the error says what). */
export type RunState = "todo" | "queued" | "running" | "review" | "done" | "failed" | "stopped" | "skipped";
export type Priority = "highest" | "high" | "medium" | "low" | "lowest";
export const PRIORITIES: Priority[] = ["highest", "high", "medium", "low", "lowest"];
const MODES: ApprovalMode[] = ["every", "request", "auto", "safe", "report", "drafts"];
const MODE_TEXT: Record<ApprovalMode, string> = { every: "every change approved", request: "one approval per site", auto: "changes run without asking", safe: "safe changes run, the rest is listed for you", report: "nothing is changed, findings are reported", drafts: "drafts only, you publish" };
/** Whose Jira (and spend) the root key's work goes to: the same owner id adminRoutes.jiraOwner() gives it. */
export const ROOT_OWNER = "_root";

export interface TaskRun {
  siteId: string;
  state: RunState;
  jobId?: string;
  /** The session's own status as last seen: "review" is either an approval ("waiting_approval") or a pause. */
  jobStatus?: string;
  /** Approvals the session is waiting for. */
  pending?: number;
  /** Changes the session made that are still in place. */
  changes?: number;
  /** The end of the session's final answer. */
  result?: string;
  error?: string;
  /** Stopped from the board: its paused session shows as stopped, not as waiting for someone. */
  stopped?: boolean;
  /** When its turn comes, continue the session it has (stopped or failed) instead of starting a new one. */
  resume?: boolean;
  attempts: number;
  queuedAt?: string; startedAt?: string; finishedAt?: string;
  /** What a finished standard routine found on this site: updates ready to deploy, speed, warnings. */
  outcome?: RunOutcome;
  /** The deploy a person started on what this run prepared: code only, a session of its own (src/pipeline.ts runDeploy). */
  deploy?: RunDeploy;
  /** The site chat a person opened from this run with "Ask DORA" (the same failure opens the same chat again). */
  fix?: { jobId: string; attempt: number; at: string };
  /** The blog post this run wrote (a draft), for its review page. */
  post?: RunPost;
  /** What the person did with that post: published it (deployed) or discarded it (the draft was undone). */
  review?: { state: "published" | "discarded"; by: string; at: string };
}

/** The last blog post a session wrote and still has (not undone), from its tool calls. */
export function postOf(job: Job): RunPost | undefined {
  let input: any;
  let post: RunPost | undefined;
  for (const e of job.events ?? []) {
    if (e.data.tool !== "create_blog_post") continue;
    if (e.type === "tool_start") input = e.data.input;
    else if (e.type === "tool_end" && e.data.ok !== false && input) {
      const ui = (e.data.ui ?? {}) as Record<string, any>;
      post = {
        title: String(input.title ?? ""), content: String(input.content ?? ""), excerpt: input.excerpt, metaDescription: input.metaDescription,
        categories: Array.isArray(ui.categories) ? ui.categories : Array.isArray(input.categories) ? input.categories : [],
        tags: Array.isArray(ui.tags) ? ui.tags : Array.isArray(input.tags) ? input.tags : [],
        ...(typeof ui.id === "number" ? { postId: ui.id } : {}), ...(ui.changeId ? { changeId: String(ui.changeId) } : {}),
        ...(ui.image ? { image: String(ui.image) } : {}), ...(ui.preview ? { preview: String(ui.preview) } : {}), ...(ui.edit ? { edit: String(ui.edit) } : {}),
        ...(typeof ui.words === "number" ? { words: ui.words } : {}), at: e.ts,
      };
    }
  }
  if (!post?.title) return undefined;
  const undone = post.changeId && (job.changes ?? []).find((c) => c.id === post!.changeId || c.id === "lc_" + post!.changeId)?.revertedAt;
  return undone ? undefined : post;
}

export type DeployState = "running" | "deployed" | "failed" | "skipped" | "stopped";
export interface RunDeploy { jobId?: string; state: DeployState; updates: DeployItem[]; by?: string; startedAt: string; finishedAt?: string; error?: string; result?: string }

export interface TaskJira { key: string; url: string; summary?: string; status?: string; syncedAt?: string; error?: string }
interface Who { id: string; name: string }

export interface BoardTask {
  id: string;
  /** Short and human: LC-12. */
  key: string;
  title: string;
  /** What the assistant is asked to do (the title is used when this is empty). */
  detail: string;
  priority: Priority;
  labels: string[];
  approvalMode: ApprovalMode;
  model?: string;
  runs: TaskRun[];
  jira?: TaskJira;
  createdBy: Who;
  /** Who pressed Start last: their Jira gets the updates, their limits apply. */
  startedBy?: Who;
  /** One press of Start until every site it started has finished: what the Jira updates are about. */
  round?: { startedAt: string; notedStart?: boolean; notedEnd?: boolean };
  archived?: boolean;
  /** Autopilot: the checks made before the sites started (agent, browser). */
  preflight?: PreflightResult;
  /** An Automation run of fixed steps (src/pipeline.ts): each site's session runs these in code, the AI only for fixes. */
  pipeline?: Job["pipeline"];
  /** The tenant workspace it was made in (workspaces.ts), for a task with no website yet. */
  workspaceId?: string;
  createdAt: string; updatedAt: string;
}

/** The column a task sits in. */
export type TaskStatus = "todo" | "active" | "review" | "done";

export function statusOf(t: Pick<BoardTask, "runs">): TaskStatus {
  const s = t.runs.map((r) => r.state);
  if (s.some((x) => x === "queued" || x === "running")) return "active";
  if (s.some((x) => x === "review" || x === "failed" || x === "stopped" || x === "skipped")) return "review";
  if (s.length && s.every((x) => x === "done")) return "done";
  return "todo";
}

export class BoardError extends Error { constructor(public status: number, message: string) { super(message); } }

const iso = () => new Date().toISOString();
const FINAL: RunState[] = ["done", "failed", "stopped", "skipped"];
const excerpt = (s: unknown, n = 400) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t || undefined; };

function stateFrom(job: Job, stopped?: boolean): RunState {
  switch (job.status) {
    case "queued": case "running": return "running";
    case "waiting_approval": return "review";
    case "paused": return stopped ? "stopped" : "review";
    case "completed": return job.skipReason ? "skipped" : "done"; // a pipeline that left the site alone
    default: return "failed"; // failed, interrupted
  }
}

function cleanLabels(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map((x) => String(x).trim().replace(/\s+/g, "-").slice(0, 40)).filter(Boolean))].slice(0, 10);
}

export interface TaskInput {
  title?: unknown; detail?: unknown; priority?: unknown; labels?: unknown; approvalMode?: unknown; model?: unknown; siteIds?: unknown;
}

export class Board {
  private store: JsonStore<BoardTask>;
  private runner?: JobRunner;
  private sites?: Pick<JsonStore<Site>, "get" | "list">;
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(dir = path.join(config.dataDir, "board")) { this.store = new JsonStore<BoardTask>(dir); }

  /** Connects the board to the sessions and starts following them (once; later calls do nothing). */
  attach(runner: JobRunner, sites: Pick<JsonStore<Site>, "get" | "list">) {
    if (this.runner) return;
    this.runner = runner; this.sites = sites;
    // Runs that were queued when the server stopped are still queued: the first tick starts them.
    this.timer = setInterval(() => this.tick(), 2000);
    this.timer.unref();
    setImmediate(() => this.tick());
  }

  list(archived = false) {
    return this.store.list().filter((t) => archived || !t.archived).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  get(id: string) { return this.store.get(id); }

  private origins?: { at: number; map: Map<string, JobOrigin> };
  /** Which task (or Automation routine run) started a session; for sessions made before Job.origin existed. */
  originForJob(jobId: string): JobOrigin | undefined {
    if (!this.origins || Date.now() - this.origins.at > 5_000) {
      const map = new Map<string, JobOrigin>();
      for (const t of this.list(true)) for (const r of t.runs) if (r.jobId) map.set(r.jobId, originOf(t));
      this.origins = { at: Date.now(), map };
    }
    return this.origins.map.get(jobId);
  }
  /** Every task linked to this Jira issue. */
  linked(jiraKey: string) { return this.store.list().find((t) => t.jira?.key === jiraKey && !t.archived); }

  private mustGet(id: string) {
    const t = this.store.get(id);
    if (!t) throw new BoardError(404, "Unknown task.");
    return t;
  }
  private siteIdsOf(v: unknown): string[] {
    const ids = [...new Set((Array.isArray(v) ? v : []).map(String))];
    if (!ids.length) throw new BoardError(400, "Pick at least one site.");
    const unknown = ids.filter((id) => !this.sites?.get(id));
    if (unknown.length) throw new BoardError(400, `Unknown site: ${unknown.join(", ")}.`);
    return ids;
  }
  private nextKey() {
    const n = this.store.list().reduce((m, t) => Math.max(m, Number(t.key.split("-")[1]) || 0), 0);
    return `LC-${n + 1}`;
  }

  create(b: TaskInput, who: Who, jira?: TaskJira): BoardTask {
    const title = String(b.title ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    if (!title) throw new BoardError(400, "Give the task a title.");
    const now = iso();
    const t: BoardTask = {
      id: newId("tsk"), key: this.nextKey(), title, detail: String(b.detail ?? "").trim().slice(0, 20_000),
      priority: PRIORITIES.includes(b.priority as Priority) ? (b.priority as Priority) : "medium",
      labels: cleanLabels(b.labels),
      approvalMode: MODES.includes(b.approvalMode as ApprovalMode) ? (b.approvalMode as ApprovalMode) : "request",
      model: typeof b.model === "string" && b.model.trim() ? b.model.trim() : undefined,
      runs: this.siteIdsOf(b.siteIds).map((siteId) => ({ siteId, state: "todo" as RunState, attempts: 0 })),
      jira, createdBy: who, createdAt: now, updatedAt: now, workspaceId: wsContext.current() ?? DEFAULT_WORKSPACE,
    };
    this.store.put(t);
    log("info", "board task created", { task: t.key, sites: t.runs.length, jira: jira?.key, by: who.name });
    return t;
  }

  update(id: string, b: TaskInput & { archived?: unknown }): BoardTask {
    const t = this.mustGet(id);
    if (b.title !== undefined) {
      const title = String(b.title).replace(/\s+/g, " ").trim().slice(0, 200);
      if (!title) throw new BoardError(400, "Give the task a title.");
      t.title = title;
    }
    if (b.detail !== undefined) t.detail = String(b.detail).trim().slice(0, 20_000);
    if (b.priority !== undefined && PRIORITIES.includes(b.priority as Priority)) t.priority = b.priority as Priority;
    if (b.labels !== undefined) t.labels = cleanLabels(b.labels);
    if (b.approvalMode !== undefined && MODES.includes(b.approvalMode as ApprovalMode)) t.approvalMode = b.approvalMode as ApprovalMode;
    if (b.model !== undefined) t.model = typeof b.model === "string" && b.model.trim() ? b.model.trim() : undefined;
    if (b.siteIds !== undefined) {
      const want = this.siteIdsOf(b.siteIds);
      const busy = t.runs.filter((r) => !want.includes(r.siteId) && (r.state === "running" || (r.state === "review" && r.jobStatus === "waiting_approval")));
      if (busy.length) throw new BoardError(409, `Stop the work on ${busy.map((r) => this.siteName(r.siteId)).join(", ")} before taking ${busy.length === 1 ? "it" : "them"} off this task.`);
      t.runs = [...t.runs.filter((r) => want.includes(r.siteId)), ...want.filter((s) => !t.runs.some((r) => r.siteId === s)).map((siteId) => ({ siteId, state: "todo" as RunState, attempts: 0 }))];
    }
    if (b.archived !== undefined) {
      if (b.archived && statusOf(t) === "active") throw new BoardError(409, "Stop the task before archiving it.");
      t.archived = !!b.archived || undefined;
    }
    t.updatedAt = iso();
    return this.store.put(t);
  }

  remove(id: string) {
    const t = this.mustGet(id);
    if (t.runs.some((r) => r.state === "running" || (r.state === "review" && r.jobStatus === "waiting_approval"))) throw new BoardError(409, "Stop the task before deleting it. Its sessions stay in the chat history.");
    this.store.delete(id);
  }

  /**
   * Queue the task's runs: the ones not started, stopped or failed (a stopped or failed session is continued, not
   * started over). `again` also re-runs sites that are done, in a new session.
   */
  start(id: string, who: Who, siteIds?: string[], again = false): BoardTask {
    const t = this.mustGet(id);
    if (t.archived) throw new BoardError(409, "This task is archived. Restore it first.");
    const targets = t.runs.filter((r) => !siteIds?.length || siteIds.includes(r.siteId));
    const now = iso();
    const wasActive = statusOf(t) === "active";
    let queued = 0;
    for (const r of targets) {
      const job = r.jobId ? this.runner?.get(r.jobId) : undefined;
      if (r.state === "todo" || r.state === "skipped" || (again && r.state === "done")) { r.jobId = again && r.state === "done" ? undefined : r.jobId; r.resume = undefined; }
      else if (r.state === "stopped" || r.state === "failed" || (r.state === "review" && r.jobStatus === "paused")) {
        r.resume = !!job && (job.status === "paused" || job.status === "failed" || job.status === "interrupted");
        if (!r.resume) r.jobId = undefined;
      } else continue;
      // a fixed-step routine starts over in a new session (a new attempt with its own log), never continues the old one
      if (t.pipeline) { r.resume = undefined; r.jobId = undefined; r.outcome = undefined; r.deploy = undefined; }
      // a new attempt writes its own post: the old one stays on the site as a draft, it is no longer this run's
      if (!r.resume) { r.post = undefined; r.review = undefined; }
      r.state = "queued"; r.queuedAt = now; r.error = undefined; r.stopped = undefined; r.finishedAt = undefined;
      queued++;
    }
    if (!queued) throw new BoardError(409, again ? "Every site is already working on this task." : "Nothing to start: every site is working, waiting for you, or done.");
    t.startedBy = who;
    if (!wasActive || !t.round) t.round = { startedAt: now };
    t.updatedAt = now;
    this.store.put(t);
    log("info", "board task queued", { task: t.key, sites: queued, by: who.name });
    setImmediate(() => this.tick());
    return t;
  }

  /** Save the preflight's result on the task (shown while it checks, and after). */
  setPipeline(id: string, p: NonNullable<Job["pipeline"]>): BoardTask | undefined {
    const t = this.store.get(id);
    if (!t) return undefined;
    t.pipeline = p; t.updatedAt = iso();
    return this.store.put(t);
  }

  setPreflight(id: string, pf: PreflightResult): BoardTask | undefined {
    const t = this.store.get(id);
    if (!t) return undefined;
    t.preflight = pf; t.updatedAt = iso();
    return this.store.put(t);
  }

  /**
   * Mark the runs that have not started as skipped, with the reason: the routine could not run (agent or browser
   * missing). Nothing is queued, no session is made, and the run reads "Skipped", never "done".
   */
  skip(id: string, reason: string, siteIds?: string[]): BoardTask | undefined {
    const t = this.store.get(id);
    if (!t) return undefined;
    const now = iso();
    let n = 0;
    for (const r of t.runs) {
      if (siteIds?.length && !siteIds.includes(r.siteId)) continue;
      if (r.state !== "todo" && r.state !== "skipped") continue;
      r.state = "skipped"; r.error = reason; r.finishedAt = now; r.jobId = undefined; r.result = undefined; n++;
    }
    t.updatedAt = now;
    this.store.put(t);
    log("warn", "board task skipped", { task: t.key, sites: n, reason });
    return t;
  }

  /** Stop the task's work: queued runs leave the queue, working sessions are stopped (paused, as Stop in the chat). */
  stop(id: string, siteIds?: string[]): BoardTask {
    const t = this.mustGet(id);
    let n = 0;
    for (const r of t.runs) {
      if (siteIds?.length && !siteIds.includes(r.siteId)) continue;
      if (r.state === "queued") { r.state = "stopped"; r.stopped = true; r.finishedAt = iso(); n++; continue; }
      if ((r.state === "running" || r.state === "review") && r.jobId) {
        try { this.runner?.stop(r.jobId); } catch { /* it just finished: the next look shows how */ }
        r.stopped = true; n++;
      }
      if (r.deploy?.state === "running" && r.deploy.jobId) {
        try { this.runner?.stop(r.deploy.jobId); } catch { /* it just finished */ }
        n++;
      }
    }
    if (!n) throw new BoardError(409, "Nothing is running on this task.");
    t.updatedAt = iso();
    this.store.put(t);
    setTimeout(() => this.tick(), 300).unref();
    return t;
  }

  /**
   * Deploy what a standard routine prepared, on one site or every site that is ready: a session of its own per site
   * that applies the updates one at a time (backup, check, rollback of a broken one) and checks the site again. Code
   * only, never AI. A site another run or deploy is working on is refused, not queued.
   */
  deploy(id: string, who: Who, siteIds?: string[]): BoardTask {
    const t = this.mustGet(id);
    if (t.pipeline?.autonomy !== "standard") throw new BoardError(409, "Only standard routine runs prepare updates to deploy.");
    if (!this.runner || !this.sites) throw new BoardError(503, "The board is not ready yet.");
    const ready = t.runs.filter((r) => (!siteIds?.length || siteIds.includes(r.siteId)) && readyToDeploy(r));
    if (!ready.length) throw new BoardError(409, siteIds?.length === 1 ? "This website has nothing ready to deploy." : "Nothing is ready to deploy.");
    const busy = new Set(this.store.list().flatMap((x) => x.runs.filter((r) => r.state === "running" || r.deploy?.state === "running").map((r) => r.siteId)));
    const now = iso();
    const problems: string[] = [];
    for (const r of ready) {
      const site = this.sites.get(r.siteId);
      if (!site) { problems.push(`${r.siteId}: no longer connected`); continue; }
      if (busy.has(r.siteId)) { problems.push(`${site.name}: another run is working on it`); continue; }
      const updates = r.outcome!.ready!;
      try {
        const job = this.runner.create(site.id, `Deploy ${updates.length} update${updates.length === 1 ? "" : "s"}: ${updates.map((u) => `${u.name} ${u.to}`).join(", ")}`.slice(0, 400),
          `[Deploy run of ${t.key} "${t.title}", started by ${who.name}. Code only: no AI.]`, [], {
            approvalMode: "safe", model: t.model, layoutPicker: false,
            origin: { ...originOf(t), title: `${t.title} · Deploy` },
            pipeline: { kinds: t.pipeline.kinds, autonomy: "standard", deploy: { updates, ...(r.outcome!.speed ? { before: r.outcome!.speed } : {}) } },
          });
        r.deploy = { jobId: job.id, state: "running", updates, by: who.name, startedAt: now };
        log("info", "board deploy started", { task: t.key, site: site.id, job: job.id, updates: updates.length, by: who.name });
      } catch (e) {
        problems.push(`${site.name}: ${(e as Error).message}`);
      }
    }
    if (!ready.some((r) => r.deploy?.state === "running" && r.deploy.startedAt === now)) throw new BoardError(409, `Nothing was deployed. ${problems.join("; ")}`);
    t.updatedAt = now;
    this.store.put(t);
    return t;
  }

  /** "Ask DORA" from a run: remember the site chat it opened, so the same failure opens the same chat again. */
  setFix(id: string, siteId: string, jobId: string): BoardTask {
    const t = this.mustGet(id);
    const r = t.runs.find((x) => x.siteId === siteId);
    if (!r) throw new BoardError(404, "This website is not in this run.");
    r.fix = { jobId, attempt: r.attempts ?? 0, at: iso() };
    t.updatedAt = iso();
    return this.store.put(t);
  }

  /** The person published or discarded the post this run wrote. */
  setReview(id: string, siteId: string, state: "published" | "discarded", by: string): BoardTask {
    const t = this.mustGet(id);
    const r = t.runs.find((x) => x.siteId === siteId);
    if (!r?.post) throw new BoardError(404, "This website wrote no post in this run.");
    r.review = { state, by, at: iso() };
    t.updatedAt = iso();
    return this.store.put(t);
  }

  setJira(id: string, jira: TaskJira | undefined) {
    const t = this.mustGet(id);
    t.jira = jira; t.updatedAt = iso();
    return this.store.put(t);
  }

  /** Bring every working run up to date with its session (what GET /board does before answering). */
  refresh() {
    if (!this.runner) return;
    for (const t of this.store.list()) {
      if (t.archived) continue;
      let changed = false;
      for (const r of t.runs) changed = this.follow(r) || changed;
      for (const r of t.runs) changed = this.followDeploy(r) || changed;
      if (changed) { t.updatedAt = iso(); this.store.put(t); }
    }
  }

  /** Follow the sessions, start what may start now, and tell Jira about rounds that started or finished. */
  tick() {
    if (!this.runner || !this.sites || this.busy) return;
    this.busy = true;
    try {
      const tasks = this.store.list().filter((t) => !t.archived);
      for (const t of tasks) {
        let changed = false;
        for (const r of t.runs) changed = this.follow(r) || changed;
        for (const r of t.runs) changed = this.followDeploy(r) || changed;
        if (changed) { t.updatedAt = iso(); this.store.put(t); }
      }
      let working = 0;
      const held = new Set<string>();
      for (const t of tasks) for (const r of t.runs) {
        if (r.deploy?.state === "running") { working++; held.add(r.siteId); }
        if (r.state === "running") { working++; held.add(r.siteId); }
        else if (r.state === "review" && r.jobStatus === "waiting_approval") held.add(r.siteId);
      }
      const queue = tasks.flatMap((t) => t.runs.filter((r) => r.state === "queued").map((r) => ({ t, r })))
        .sort((a, b) => PRIORITIES.indexOf(a.t.priority) - PRIORITIES.indexOf(b.t.priority) || (a.r.queuedAt ?? "").localeCompare(b.r.queuedAt ?? ""));
      const launched = new Set<BoardTask>();
      for (const { t, r } of queue) {
        if (working >= config.boardParallel) break;
        if (held.has(r.siteId)) continue;
        this.launch(t, r);
        launched.add(t);
        if (r.state === "running") { working++; held.add(r.siteId); }
      }
      for (const t of launched) { t.updatedAt = iso(); this.store.put(t); }
      for (const t of tasks) this.jiraRound(t);
    } catch (e) {
      log("error", "board tick failed", { error: (e as Error).message });
    } finally { this.busy = false; }
  }

  private siteName(id: string) { return this.sites?.get(id)?.name ?? id; }

  /** Read the run's session; true when anything shown about the run changed. */
  private follow(r: TaskRun): boolean {
    if (!r.jobId || !this.runner || r.state === "queued" || r.state === "todo") return false;
    const before = JSON.stringify(r);
    const job = this.runner.get(r.jobId);
    if (!job) {
      if (r.state !== "done") { r.state = "failed"; r.error = "Its session was deleted."; r.jobStatus = undefined; r.pending = 0; }
    } else {
      const prev = r.state;
      r.jobStatus = job.status;
      r.pending = job.pending.filter((p) => p.approved === undefined).length;
      r.changes = (job.changes ?? []).filter((c: any) => !c.revertedAt).length;
      // "stopped" only colours a pause (a session continued from the chat runs again whatever the flag says); it is
      // kept until the session ends, because a stopping session still reads "running" for a moment.
      r.state = stateFrom(job, r.stopped);
      if (r.state === "done" || r.state === "failed") r.stopped = undefined;
      if (r.state === "done") r.result = excerpt(job.result);
      if (r.state === "done" || r.state === "failed") r.outcome = job.outcome;
      if (r.state === "done" && !r.review) { const p = postOf(job); if (p) r.post = p; else delete r.post; }
      if (r.state === "skipped") r.result = undefined;
      r.error = r.state === "skipped" ? job.skipReason : r.state === "failed" ? (job.error || (job.status === "interrupted" ? "The server restarted while it worked. Start it again to continue." : "The session failed.")) : undefined;
      if (FINAL.includes(r.state) && !FINAL.includes(prev)) r.finishedAt = iso();
      if (!FINAL.includes(r.state)) r.finishedAt = undefined;
    }
    return JSON.stringify(r) !== before;
  }

  /** Read a run's deploy session; true when anything shown about the deploy changed. */
  private followDeploy(r: TaskRun): boolean {
    const d = r.deploy;
    if (!d || d.state !== "running" || !d.jobId || !this.runner) return false;
    const job = this.runner.get(d.jobId);
    const next: DeployState = !job ? "failed"
      : job.status === "completed" ? (job.skipReason ? "skipped" : "deployed")
      : job.status === "paused" ? "stopped"
      : job.status === "failed" || job.status === "interrupted" ? "failed"
      : "running";
    if (next === "running") return false;
    d.state = next; d.finishedAt = iso();
    d.error = !job ? "Its session was deleted." : next === "skipped" ? job.skipReason : next === "failed" ? (job.error || "The deploy failed.") : undefined;
    d.result = job?.result ? excerpt(job.result, 600) : undefined;
    log(next === "deployed" ? "info" : "warn", "board deploy finished", { site: r.siteId, job: d.jobId, state: next });
    return true;
  }

  private launch(t: BoardTask, r: TaskRun) {
    const now = iso();
    const site = this.sites!.get(r.siteId);
    if (!site) { r.state = "failed"; r.error = "This site is no longer connected."; r.finishedAt = now; return; }
    const who = t.startedBy ?? t.createdBy;
    const acc = who.id !== ROOT_OWNER ? accounts.get(who.id) : undefined;
    const limit = acc ? overLimit(acc) : null;
    if (limit) { r.state = "failed"; r.error = limit; r.finishedAt = now; return; }
    try {
      if (r.resume && r.jobId && this.runner!.get(r.jobId)) this.runner!.resume(r.jobId);
      else {
        const job = this.runner!.create(site.id, promptOf(t), contextOf(t, site, t.runs.length), [], {
          approvalMode: t.approvalMode, model: t.model, layoutPicker: false,
          account: acc ? { id: acc.id, name: acc.name } : undefined,
          origin: originOf(t),
          // the busy-site rule: an AI-session run waits its turn behind a chat busy on the site; a fixed-step routine
          // (pipeline) checks for itself and skips the site instead
          ...(t.pipeline ? { pipeline: t.pipeline } : { waitIfBusy: true }),
        });
        r.jobId = job.id;
      }
      r.state = "running"; r.jobStatus = "queued"; r.pending = 0; r.resume = undefined; r.stopped = undefined; r.error = undefined; r.result = undefined;
      r.startedAt = now; r.finishedAt = undefined; r.attempts = (r.attempts ?? 0) + 1;
      log("info", "board run started", { task: t.key, site: site.id, job: r.jobId, attempt: r.attempts });
    } catch (e) {
      r.state = "failed"; r.error = (e as Error).message; r.finishedAt = now; r.resume = undefined;
    }
  }

  /* ---------------------------------------------------------------- Jira */

  private jiraFor(t: BoardTask) {
    const conn = secrets.jira((t.startedBy ?? t.createdBy).id);
    return conn ? new JiraClient(conn) : null;
  }
  private saveJira(id: string, patch: Partial<TaskJira>) {
    const t = this.store.get(id);
    if (!t?.jira) return;
    t.jira = { ...t.jira, ...patch };
    this.store.put(t);
  }

  private jiraRound(t: BoardTask) {
    if (!t.round) return;
    const round = t.round;
    const inRound = t.runs.filter((r) => r.state !== "todo");
    // a failed Automation run no longer opens a Jira issue by itself: the person chooses Ask DORA, Re-run or support
    if (!t.jira) return;
    if (!round.notedStart && inRound.some((r) => r.startedAt && r.startedAt >= round.startedAt)) {
      round.notedStart = true; this.store.put(t);
      void this.jiraStart(t.id);
    }
    if (round.notedStart && !round.notedEnd && inRound.length && inRound.every((r) => FINAL.includes(r.state))) {
      round.notedEnd = true; this.store.put(t);
      void this.jiraEnd(t.id);
    }
  }

  private async jiraEscalate(id: string) {
    const t = this.store.get(id);
    if (!t || t.jira) return;
    const client = this.jiraFor(t);
    if (!client) return;
    try {
      const projects = await client.projects();
      const projectKey = projects[0]?.key;
      if (!projectKey) return;
      const failedRuns = t.runs.filter((r) => r.state === "failed");
      const summary = `${t.title} — ${failedRuns.map((r) => this.siteName(r.siteId)).join(", ")}`.slice(0, 240);
      const description = formatJiraWorklog(t, (sid) => this.siteName(sid));
      const hasP1 = failedRuns.some((r) => /checkout|payment|500|down|security|vulnerab/i.test(`${t.title} ${r.error ?? ""}`));
      const created = await client.create(projectKey, {
        summary, description, issueType: "Task", priority: hasP1 ? "Highest" : "High", labels: ["livecrafts", "autopilot", "escalation"],
      });
      this.setJira(id, { key: created.key, url: created.url, summary, status: "To Do", syncedAt: iso() });
      log("info", "autopilot escalated to Jira", { task: t.key, issue: created.key });
    } catch (e) {
      log("warn", "autopilot Jira escalation failed", { task: t.key, error: (e as Error).message });
    }
  }

  private async jiraStart(id: string) {
    const t = this.store.get(id);
    if (!t?.jira) return;
    const client = this.jiraFor(t);
    if (!client) return this.saveJira(id, { error: `${(t.startedBy ?? t.createdBy).name} has no Jira connected, so the ticket was not updated.` });
    const sites = t.runs.filter((r) => r.state !== "todo").map((r) => this.siteName(r.siteId));
    try {
      await client.comment(t.jira.key, `Livecrafts started ${t.key} on ${sites.length} site${sites.length === 1 ? "" : "s"}: ${sites.join(", ")}.\nApproval: ${MODE_TEXT[t.approvalMode]}.`);
      let status: string | undefined;
      try { status = (await client.move(t.jira.key, "In Progress")).to; } catch { /* the workflow has no such step from here: fine */ }
      this.saveJira(id, { ...(status ? { status } : {}), error: undefined, syncedAt: iso() });
    } catch (e) { this.saveJira(id, { error: (e as Error).message }); }
  }

  private async jiraEnd(id: string) {
    const t = this.store.get(id);
    if (!t?.jira) return;
    const client = this.jiraFor(t);
    if (!client) return;
    const inRound = t.runs.filter((r) => r.state !== "todo");
    const done = inRound.filter((r) => r.state === "done").length;
    try {
      await client.comment(t.jira.key, formatJiraWorklog(t, (sid) => this.siteName(sid)));
      let status: string | undefined;
      if (done === inRound.length) { try { status = (await client.move(t.jira.key, "Done")).to; } catch { /* no "Done" step from here */ } }
      this.saveJira(id, { ...(status ? { status } : {}), error: undefined, syncedAt: iso() });
    } catch (e) { this.saveJira(id, { error: (e as Error).message }); }
  }
}

/** Concise, employee-style Jira worklog for a finished round: high-signal summary + chat id for deep debugging. */
/** A site whose routine passed with updates to deploy, not deployed yet (or its deploy can be tried again). */
export function readyToDeploy(r: TaskRun): boolean {
  return r.state === "done" && !!r.outcome?.ready?.length && (!r.deploy || r.deploy.state === "failed" || r.deploy.state === "skipped" || r.deploy.state === "stopped");
}

export function formatJiraWorklog(t: BoardTask, siteName: (id: string) => string): string {
  const inRound = t.runs.filter((r) => r.state !== "todo");
  const done = inRound.filter((r) => r.state === "done").length;
  const failed = inRound.filter((r) => r.state === "failed").length;
  const clip = (s: string, n = 180) => {
    const clean = s.replace(/\s+/g, " ").trim();
    return clean.length > n ? `${clean.slice(0, n - 1)}…` : clean;
  };
  const header = `Livecrafts finished ${t.key}: ${done} of ${inRound.length} site${inRound.length === 1 ? "" : "s"} done` +
    (failed ? ` (${failed} failed)` : "") + ".";
  const lines = inRound.map((r) => {
    const name = siteName(r.siteId);
    const chat = r.jobId ? ` (chat: ${r.jobId})` : "";
    if (r.state === "done") {
      const ch = r.changes ? `${r.changes} change${r.changes === 1 ? "" : "s"}` : "no changes";
      const note = r.result ? ` — ${clip(r.result)}` : "";
      return `• ${name}: done (${ch})${note}${chat}`;
    }
    if (r.state === "failed") {
      const sev = /checkout|payment|500|down|security|vulnerab/i.test(`${t.title} ${r.error ?? ""}`) ? "P1" : t.priority === "high" || t.priority === "highest" ? "P2" : "P3";
      const tried = r.result ? clip(r.result, 120) : `${r.attempts ?? 1} attempt(s)`;
      return `• ${name}: failed (${sev}) — ${clip(r.error ?? "unknown error", 140)} | Tried: ${tried}${chat}`;
    }
    if (r.state === "review") {
      return `• ${name}: waiting approval (${r.pending ?? 1} pending)${chat}`;
    }
    return `• ${name}: ${r.state}${chat}`;
  });
  return `${header}\n\n${lines.join("\n")}`;
}

/** What a run's session belongs to: an Automation routine run (label `routine:<id>`), else a board task. */
function originOf(t: BoardTask): JobOrigin {
  const routineId = t.labels.find((l) => l.startsWith("routine:"))?.slice(8);
  return { kind: t.labels.includes("autopilot") ? "automation" : "board", taskId: t.id, taskKey: t.key, title: t.title, ...(routineId ? { routineId } : {}) };
}

function promptOf(t: BoardTask) {
  return t.detail ? `${t.title}\n\n${t.detail}` : t.title;
}

function contextOf(t: BoardTask, site: Site, sites: number) {
  return [
    `This request comes from the Livecrafts task board: ${t.key}${t.jira ? ` (Jira ${t.jira.key})` : ""}${sites > 1 ? `, which runs on ${sites} sites, each in its own session` : ""}.`,
    `This session is for ${site.name} (${site.url}) only.`,
    "Nobody may be watching this session live: do the work without questions unless something is genuinely unclear, and end with a short summary of what you changed (or why nothing needed changing).",
  ].join(" ");
}

export const board = new Board();
