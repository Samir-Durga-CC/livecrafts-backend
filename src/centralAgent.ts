/**
 * The central agent ("DORA · All websites"): one conversation over every website the team manages.
 *
 * It never edits a website and has no tool that could. It reads (websites, their connection and speed, the sessions on
 * them, Automation routines and their runs, tickets from Jira, Support and escalations) and hands work to websites:
 * start_site_threads opens one session per website (a "thread") with an instruction that stands on its own, in the
 * site's project, with the person's approval mode and model. Every change therefore still goes through that site's
 * own tools, drafts, approvals and checks. Starting or messaging a thread asks the person first unless the approval
 * mode is Auto-approve (agent.ts, CENTRAL_DELEGATE_TOOLS).
 *
 * One writer per site: a thread for a website that already has a busy session waits behind it (JobRunner.create `after`).
 * A website that does not answer is skipped, unless the work is to look into the outage (`even_if_down`).
 *
 * Wired by server.ts as JobRunner.central: the runner asks for the tools and instructions at the start of every run of a
 * central session (Job.scope "workspace").
 */
import { DEFAULT_WORKSPACE, wsContext } from "./workspaceContext.js";
import { tool } from "ai";
import { z } from "zod";
import { autopilot, routineKindsOf, type Routine, type RoutineKind } from "./autopilot.js";
import { board, statusOf, type BoardTask } from "./board.js";
import type { JobRunner } from "./jobs.js";
import type { SpeedRuns } from "./pagespeed.js";
import { projects } from "./projects.js";
import type { JsonStore } from "./store.js";
import type { Job, Site } from "./types.js";
import { bridgeFor } from "./webBridge.js";
import { checkWebSite, everySite, type WebCheckDeps } from "./webSites.js";

export interface Connection { ok: boolean; ms: number; error?: string; plugin?: string | null; checkedAt: string }

export interface CentralDeps {
  runner: JobRunner;
  sites: JsonStore<Site>;
  speed: SpeedRuns;
  web?: WebCheckDeps;
  /** Does the website answer? Default: the plugin's ping (WordPress) or a plain request (HTML). Tests pass a fake. */
  check?: (site: Site) => Promise<Connection>;
  now?: () => number;
}

/** At most this many threads per call: a fan-out to every site of a big agency is several calls, each one approved. */
export const MAX_THREADS_PER_CALL = 12;
const CHECK_TTL_MS = 60_000;
const CHECK_TIMEOUT_MS = 8_000;

// ------------------------------------------------------------------------------------------------ small helpers

const host = (url: string) => url.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
const clip = (s: string | undefined, n: number) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const busy = (j: Job) => j.status === "running" || j.status === "queued";
const unanswered = (j: Job) => j.pending.filter((p) => p.approved === undefined);
/** A session a person started (not the central agent itself, not an Automation run or a board task). */
const isThread = (j: Job) => j.scope !== "workspace" && !j.origin && !!j.siteId;
const DAY = 86_400_000;

export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "never";
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return "unknown";
  const future = ms < 0;
  const m = Math.round(Math.abs(ms) / 60_000);
  const span = m < 1 ? "" : m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
  if (!span) return future ? "in a moment" : "just now";
  return future ? `in ${span}` : `${span} ago`;
}

/** What a session is doing, in words the person uses. */
export function statusWord(j: Job): string {
  if (j.status === "queued") return j.waitingFor ? "queued behind another session on this website" : "starting";
  if (j.status === "running") return "working";
  if (j.status === "waiting_approval" || unanswered(j).length) return "waiting for your approval";
  if (j.status === "completed") return "done";
  return j.status; // failed, paused, interrupted
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export function scheduleText(r: Pick<Routine, "every" | "day" | "time">): string {
  if (r.every === "daily") return `every day at ${r.time}`;
  if (r.every === "weekly") return `every ${DAYS[r.day] ?? "week"} at ${r.time}`;
  return `monthly on day ${r.day} at ${r.time}`;
}

// ------------------------------------------------------------------------------------------------ the kit

export function centralKit(deps: CentralDeps) {
  const now = () => (deps.now ? deps.now() : Date.now());
  const checks = new Map<string, Promise<Connection>>();
  const checkedAt = new Map<string, number>();

  // Only the websites of the workspace this DORA chat runs in (workspaces.ts).
  const allSites = () => { const ws = wsContext.current() ?? DEFAULT_WORKSPACE; return everySite(deps.sites).filter((s) => wsContext.siteWorkspace(s.id) === ws); };
  const siteName = (id: string) => allSites().find((s) => s.id === id)?.name ?? id;

  const defaultCheck = async (site: Site): Promise<Connection> => {
    const t = Date.now();
    const at = () => new Date().toISOString();
    if (site.kind === "web") {
      const w = await checkWebSite(site.url, deps.web);
      return { ok: w.ok, ms: w.ms, error: w.error, checkedAt: w.checkedAt };
    }
    try {
      const info: any = await Promise.race([
        bridgeFor(site).ping(),
        new Promise((_, no) => setTimeout(() => no(new Error(`No answer within ${CHECK_TIMEOUT_MS / 1000} s`)), CHECK_TIMEOUT_MS)),
      ]);
      return { ok: true, ms: Date.now() - t, plugin: info?.version ?? null, checkedAt: at() };
    } catch (e) {
      return { ok: false, ms: Date.now() - t, error: clip((e as Error).message, 200), checkedAt: at() };
    }
  };
  /** The connection check, shared for a minute (a fan-out to 6 sites right after list_websites asks once each). */
  const connection = (site: Site): Promise<Connection> => {
    const fresh = (checkedAt.get(site.id) ?? 0) > now() - CHECK_TTL_MS;
    if (!fresh || !checks.has(site.id)) {
      checks.set(site.id, (deps.check ?? defaultCheck)(site).catch((e) => ({ ok: false, ms: 0, error: String((e as Error).message), checkedAt: new Date().toISOString() })));
      checkedAt.set(site.id, now());
    }
    return checks.get(site.id)!;
  };

  const lastSpeed = (siteId: string) => {
    const run = deps.speed.history(siteId, undefined, 6).find((r) => r.status === "done" && r.reports.length);
    if (!run) return null;
    const score = (d: string) => run.reports.find((x) => x.device === d)?.scores.performance ?? null;
    return { phone: score("mobile"), desktop: score("desktop"), tested: ago(run.finishedAt ?? run.startedAt, now()) };
  };

  /** Find a website by id, name or address; says which ones were meant when it is not clear. */
  const findSite = (query: string): { site: Site } | { error: string } => {
    const q = String(query ?? "").trim();
    const list = allSites();
    const low = q.toLowerCase();
    const exact = list.find((s) => s.id === q) ?? list.find((s) => s.name.toLowerCase() === low) ?? list.find((s) => host(s.url).toLowerCase() === host(low));
    if (exact) return { site: exact };
    const near = list.filter((s) => s.name.toLowerCase().includes(low) || host(s.url).toLowerCase().includes(host(low)));
    if (near.length === 1) return { site: near[0] };
    if (near.length > 1) return { error: `"${q}" matches ${near.map((s) => s.name).join(", ")}: say which one.` };
    return { error: `No website called "${q}". The websites are: ${list.map((s) => s.name).join(", ") || "none yet"}.` };
  };

  const threadsOn = (siteId?: string) => deps.runner.list().filter((j) => isThread(j) && (!siteId || j.siteId === siteId));

  const threadLine = (j: Job, centralId?: string) => {
    const items = j.plan?.items ?? [];
    const doing = items.find((x) => x.status === "in_progress")?.content;
    const done = items.filter((x) => x.status === "completed").length;
    const waiting = unanswered(j);
    return {
      thread_id: j.id,
      website: siteName(j.siteId),
      title: j.title || clip(j.prompt, 80),
      status: statusWord(j),
      ...(items.length ? { progress: `${done} of ${items.length} steps${doing ? `, now: ${clip(doing, 90)}` : ""}` } : {}),
      ...(waiting.length ? { waiting_for_approval: waiting.map((p) => clip((p.input as any)?.reason || (p.input as any)?.summary || p.toolName, 120)) } : {}),
      ...(j.status === "completed" && j.result ? { result: clip(j.result, 280) } : {}),
      ...(j.status === "failed" && j.error ? { error: clip(j.error, 200) } : {}),
      ...(j.changes?.length ? { changes: j.changes.length } : {}),
      ...(centralId && j.parentJobId === centralId ? { started_here: true } : {}),
      updated: ago(j.updatedAt, now()),
    };
  };

  const routinesFor = (siteId?: string) => autopilot.list().filter((r) => !siteId || r.siteIds.includes(siteId));
  /** Active routines that already do this kind of work on these websites (a blog post, plugin updates, speed fixes ...). */
  const similarRoutines = (instructions: string[], siteIds: string[]) => {
    const kinds = new Set(instructions.flatMap(kindsIn));
    if (!kinds.size) return [];
    return autopilot.list().filter((r) => r.active && routineKindsOf(r).some((k) => kinds.has(k)) && r.siteIds.some((id) => siteIds.includes(id)))
      .map((r) => ({ routine: r.name, does: routineKindsOf(r).filter((k) => kinds.has(k)).map((k) => KIND_WORDS[k]).join(", "),
        websites: r.siteIds.filter((id) => siteIds.includes(id)).map(siteName), next_run: ago(r.nextRunAt, now()) }));
  };
  const routineLine = (r: Routine, siteId?: string) => {
    const task = r.lastTaskId ? board.get(r.lastTaskId) : undefined;
    const runs = (task?.runs ?? []).filter((x) => !siteId || x.siteId === siteId);
    return {
      routine: r.name,
      active: r.active,
      does: routineKindsOf(r).join(", "),
      websites: r.siteIds.map(siteName),
      schedule: scheduleText(r),
      autonomy: r.autonomy === "standard" ? "checks with no AI and prepares updates; the person deploys" : r.autonomy === "drafts" ? `custom: follows its instructions and makes drafts only; the person publishes${r.instructions ? `. Instructions: ${clip(r.instructions, 300)}` : ""}` : r.autonomy === "auto-safe" ? "fixes safe things by itself" : r.autonomy === "ask" ? "asks before changes" : "reports only",
      next_run: r.active ? ago(r.nextRunAt, now()) : "paused",
      last_run: r.lastRunAt ? {
        when: ago(r.lastRunAt, now()),
        ...(r.lastPreflight?.status === "failed" ? { skipped: clip(r.lastPreflight.summary ?? r.lastPreflight.checks.find((c) => !c.ok)?.detail ?? "the checks before the run failed", 160) } : {}),
        sites: runs.map((x) => ({ website: siteName(x.siteId), state: x.state, ...(x.pending ? { waiting_for_approval: x.pending } : {}),
          ...(x.error ? { error: clip(x.error, 160) } : x.result ? { result: clip(x.result, 200) } : {}) })),
      } : null,
    };
  };

  type TicketKind = "all" | "support" | "jira" | "escalated" | "automation";
  const ticketsFor = (siteId: string | undefined, kind: TicketKind, openOnly: boolean): BoardTask[] =>
    board.list().filter((t) => {
      if (siteId && !t.runs.some((r) => r.siteId === siteId)) return false;
      if (openOnly && statusOf(t) === "done") return false;
      const auto = t.labels.includes("autopilot");
      if (kind === "automation") return auto;
      if (auto) return false;
      if (kind === "support") return t.labels.includes("support");
      if (kind === "escalated") return t.labels.includes("escalate") || t.labels.includes("escalation");
      if (kind === "jira") return !!t.jira;
      return true;
    }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const ticketLine = (t: BoardTask) => ({
    key: t.key,
    title: clip(t.title, 120),
    status: statusOf(t),
    labels: t.labels,
    priority: t.priority,
    ...(t.jira ? { jira: { key: t.jira.key, status: t.jira.status ?? "unknown", url: t.jira.url, ...(t.jira.error ? { sync_error: clip(t.jira.error, 120) } : {}) } } : {}),
    websites: t.runs.map((r) => ({ website: siteName(r.siteId), state: r.state, ...(r.jobId ? { thread_id: r.jobId } : {}), ...(r.error ? { error: clip(r.error, 140) } : {}) })),
    updated: ago(t.updatedAt, now()),
  });

  /** The workspace in a few lines, at the top of every run (the model looks the rest up with its tools). */
  const brief = (): string => {
    const sites = allSites();
    const threads = threadsOn();
    const lines: string[] = [];
    lines.push(`Websites (${sites.length}):`);
    for (const s of sites.slice(0, 40)) {
      const on = threads.filter((j) => j.siteId === s.id);
      const working = on.filter(busy).length;
      const waiting = on.filter((j) => unanswered(j).length).length;
      const last = on[0]?.updatedAt;
      lines.push(`- ${s.name} (${host(s.url)}, ${s.kind === "web" ? "HTML" : "WordPress"})${working ? ` · working ${working}` : ""}${waiting ? ` · waiting for approval ${waiting}` : ""}${last ? ` · last session ${ago(last, now())}` : ""}`);
    }
    if (sites.length > 40) lines.push(`- and ${sites.length - 40} more (list_websites)`);
    const failedToday = threads.filter((j) => j.status === "failed" && now() - Date.parse(j.updatedAt) < DAY).length;
    lines.push(`Sessions: working ${threads.filter(busy).length}, waiting for approval ${threads.filter((j) => unanswered(j).length).length}, failed in the last 24 h ${failedToday}.`);
    const routines = autopilot.list();
    const next = routines.filter((r) => r.active).sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt))[0];
    lines.push(`Automation: ${routines.length} routine${routines.length === 1 ? "" : "s"} (${routines.filter((r) => r.active).length} active)${next ? `; next: "${next.name}" ${ago(next.nextRunAt, now())}` : ""}.`);
    for (const r of routines.filter((x) => x.active).slice(0, 12))
      lines.push(`- "${r.name}": ${routineKindsOf(r).map((k) => KIND_WORDS[k]).join(", ")} · ${r.siteIds.length > 3 ? `${r.siteIds.length} websites` : r.siteIds.map(siteName).join(", ")} · ${scheduleText(r)}, next ${ago(r.nextRunAt, now())}`);
    const open = ticketsFor(undefined, "all", true);
    lines.push(`Open tickets: ${open.length} (support ${open.filter((t) => t.labels.includes("support")).length}, escalated ${open.filter((t) => t.labels.includes("escalate")).length}, from Jira ${open.filter((t) => t.jira).length}).`);
    return lines.join("\n");
  };

  // ---------------------------------------------------------------------------------------------- tools

  const toolsFor = (central: Job) => ({
    list_websites: tool({
      description: "Every website: address, kind, sessions working or waiting for approval, last activity, last speed test, Automation routines on it. include_connection also checks that each one answers (a few seconds).",
      inputSchema: z.object({ include_connection: z.boolean().optional().describe("Also check that each website answers right now.") }),
      execute: async ({ include_connection }) => {
        const sites = allSites();
        const threads = threadsOn();
        const conns = include_connection ? await Promise.all(sites.map(connection)) : [];
        return {
          ok: true, count: sites.length,
          websites: sites.map((s, i) => {
            const on = threads.filter((j) => j.siteId === s.id);
            return {
              id: s.id, name: s.name, address: host(s.url), kind: s.kind === "web" ? "HTML" : "WordPress",
              sessions: { working: on.filter(busy).length, waiting_for_approval: on.filter((j) => unanswered(j).length).length, total: on.length },
              last_activity: on[0] ? ago(on[0].updatedAt, now()) : "none",
              speed: lastSpeed(s.id),
              automation: routinesFor(s.id).map((r) => r.name),
              ...(include_connection ? { connection: conns[i].ok ? `answers (${conns[i].ms} ms)` : `does not answer: ${conns[i].error ?? "no reply"}` } : {}),
            };
          }),
        };
      },
    }),

    website_status: tool({
      description: "Everything about one website: does it answer now, plugin version, last speed test, its projects, its latest sessions, Automation on it and open tickets.",
      inputSchema: z.object({ website: z.string().describe("The website's name, address or id.") }),
      execute: async ({ website }) => {
        const f = findSite(website);
        if ("error" in f) return { ok: false, error: f.error };
        const s = f.site;
        const conn = await connection(s);
        return {
          ok: true,
          website: { id: s.id, name: s.name, address: host(s.url), kind: s.kind === "web" ? "HTML" : "WordPress" },
          connection: conn.ok ? { answers: true, ms: conn.ms, ...(conn.plugin ? { livecrafts_plugin: conn.plugin } : {}) } : { answers: false, error: conn.error ?? "no reply" },
          speed: lastSpeed(s.id),
          projects: s.kind === "web" ? [] : projects.forSites([s]).filter((p) => !p.archived).map((p) => ({ project_id: p.id, name: p.name, ...(p.isDefault ? { default: true } : {}) })),
          sessions: threadsOn(s.id).slice(0, 8).map((j) => threadLine(j, central.id)),
          automation: routinesFor(s.id).map((r) => routineLine(r, s.id)),
          tickets: ticketsFor(s.id, "all", true).slice(0, 10).map(ticketLine),
        };
      },
    }),

    list_threads: tool({
      description: "Sessions (threads) on the websites, newest first: what each is doing, its progress, what waits for approval, its result or error.",
      inputSchema: z.object({
        website: z.string().optional().describe("Only this website (name, address or id)."),
        status: z.enum(["all", "working", "waiting_for_approval", "failed", "done", "paused"]).optional(),
        started_here: z.boolean().optional().describe("Only threads this conversation started."),
        limit: z.number().int().min(1).max(30).optional(),
      }),
      execute: async ({ website, status = "all", started_here, limit = 12 }) => {
        let siteId: string | undefined;
        if (website) { const f = findSite(website); if ("error" in f) return { ok: false, error: f.error }; siteId = f.site.id; }
        const pick = (j: Job) => status === "all" ? true : status === "working" ? busy(j) : status === "waiting_for_approval" ? unanswered(j).length > 0
          : status === "failed" ? j.status === "failed" : status === "done" ? j.status === "completed" : j.status === "paused" || j.status === "interrupted";
        const list = threadsOn(siteId).filter((j) => pick(j) && (!started_here || j.parentJobId === central.id));
        return { ok: true, total: list.length, threads: list.slice(0, limit).map((j) => threadLine(j, central.id)) };
      },
    }),

    thread_status: tool({
      description: "One thread in detail: its steps, what waits for approval, the changes it made, its last answer or error.",
      inputSchema: z.object({ thread_id: z.string() }),
      execute: async ({ thread_id }) => {
        const j = deps.runner.get(thread_id);
        if (!j || j.scope === "workspace") return { ok: false, error: "No such thread." };
        const waitingBehind = j.waitingFor ? deps.runner.get(j.waitingFor) : undefined;
        return {
          ok: true, ...threadLine(j, central.id),
          request: clip(j.prompt, 400),
          steps: (j.plan?.items ?? []).map((x) => ({ step: clip(x.content, 120), status: x.status })),
          ...(waitingBehind ? { waiting_behind: { thread_id: waitingBehind.id, title: waitingBehind.title, status: statusWord(waitingBehind) } } : {}),
          changes: (j.changes ?? []).slice(-10).map((c) => ({ change: clip(c.title || c.key, 120), ...(c.status ? { status: c.status } : {}), ...(c.revertedAt ? { reverted: true } : {}) })),
          ...(j.result ? { last_answer: clip(j.result, 900) } : {}),
          started: ago(j.createdAt, now()),
        };
      },
    }),

    automation_status: tool({
      description: "Automation routines (scheduled maintenance, health and speed fixes, blog drafts): schedule, next run, and how the last run went on each website.",
      inputSchema: z.object({ website: z.string().optional().describe("Only routines on this website.") }),
      execute: async ({ website }) => {
        let siteId: string | undefined;
        if (website) { const f = findSite(website); if ("error" in f) return { ok: false, error: f.error }; siteId = f.site.id; }
        const list = routinesFor(siteId);
        return { ok: true, count: list.length, routines: list.map((r) => routineLine(r, siteId)) };
      },
    }),

    rerun_routine: tool({
      description: "Run a routine's latest run again on some websites only (a new attempt each): after a fix, to confirm it, or after an outage that failed every website. " +
        "Default: only the websites that failed. Never more than the person asked for.",
      inputSchema: z.object({
        routine: z.string().describe("The routine's name (automation_status lists them)."),
        websites: z.array(z.string()).optional().describe("Only these websites; default = the ones that failed in its latest run."),
      }),
      execute: async ({ routine, websites }) => {
        const q = routine.trim().toLowerCase();
        const r = autopilot.list().find((x) => x.name.toLowerCase() === q) ?? autopilot.list().find((x) => x.name.toLowerCase().includes(q));
        if (!r) return { ok: false, error: `No routine called "${routine}".` };
        const task = r.lastTaskId ? board.get(r.lastTaskId) : undefined;
        if (!task) return { ok: false, error: "This routine has not run yet: it runs on its schedule or with Run now." };
        let siteIds: string[];
        if (websites?.length) {
          siteIds = [];
          for (const w of websites) { const f = findSite(w); if ("error" in f) return { ok: false, error: f.error }; siteIds.push(f.site.id); }
        } else siteIds = task.runs.filter((x) => x.state === "failed" || x.state === "skipped" || x.state === "stopped").map((x) => x.siteId);
        if (!siteIds.length) return { ok: false, error: "No website failed in its latest run." };
        try {
          board.start(task.id, { id: central.accountId ?? "_root", name: central.accountName ?? "DORA" }, siteIds, true);
          return { ok: true, routine: r.name, run: task.key, rerunning: siteIds.map(siteName), run_page: `/runs/${task.id}` };
        } catch (e) {
          return { ok: false, error: clip((e as Error).message, 200) };
        }
      },
    }),

    tickets: tool({
      description: "Tickets and tasks: Support requests, escalations (what an agent could not finish), Jira issues linked to tasks, and Automation runs. Status per website and the Jira status.",
      inputSchema: z.object({
        website: z.string().optional(),
        kind: z.enum(["all", "support", "jira", "escalated", "automation"]).optional().describe("all = every task except Automation runs."),
        open_only: z.boolean().optional().describe("Default true: leave out finished ones."),
        limit: z.number().int().min(1).max(30).optional(),
      }),
      execute: async ({ website, kind = "all", open_only = true, limit = 15 }) => {
        let siteId: string | undefined;
        if (website) { const f = findSite(website); if ("error" in f) return { ok: false, error: f.error }; siteId = f.site.id; }
        const list = ticketsFor(siteId, kind, open_only);
        return { ok: true, total: list.length, tickets: list.slice(0, limit).map(ticketLine) };
      },
    }),

    start_site_threads: tool({
      description: "Hand work to websites: start one new session (thread) per website with its own instruction. Put every website of one request in ONE call. " +
        "Each instruction must stand on its own (the thread does not see this conversation). A website that does not answer is skipped unless even_if_down. " +
        "A website already busy gets its thread queued behind the running one.",
      inputSchema: z.object({
        reason: z.string().optional().describe("One line for the person: what these threads are for."),
        threads: z.array(z.object({
          website: z.string().describe("The website's name, address or id."),
          instruction: z.string().min(3).describe("The complete request for this website: the change, where, and what must stay as it is."),
          project_id: z.string().optional().describe("Only when the person named a project (website_status lists them)."),
        })).min(1).max(MAX_THREADS_PER_CALL),
        even_if_down: z.boolean().optional().describe("Start even on websites that do not answer (only to investigate the outage)."),
      }),
      execute: async ({ threads, even_if_down }) => {
        const parent = deps.runner.get(central.id) ?? central;
        const seen = new Set<string>();
        const plan = threads.map((t) => {
          const f = findSite(t.website);
          if ("error" in f) return { t, error: f.error };
          if (seen.has(f.site.id)) return { t, site: f.site, error: "Same website twice in one request: put both asks in one instruction." };
          seen.add(f.site.id);
          return { t, site: f.site };
        });
        const conns = await Promise.all(plan.map((p) => (p.site && !p.error && !even_if_down ? connection(p.site) : Promise.resolve(null))));
        const out = plan.map((p, i) => {
          const name = p.site?.name ?? p.t.website;
          if (p.error) return { website: name, state: "skipped" as const, reason: p.error };
          const site = p.site!;
          const conn = conns[i];
          if (conn && !conn.ok) return { website: name, site_id: site.id, state: "skipped" as const, reason: `The website does not answer (${clip(conn.error ?? "no reply", 120)}).` };
          if (p.t.project_id) {
            const pr = projects.get(p.t.project_id);
            if (!pr || pr.siteId !== site.id) return { website: name, site_id: site.id, state: "skipped" as const, reason: "That project is not on this website." };
            if (pr.archived) return { website: name, site_id: site.id, state: "skipped" as const, reason: "That project is archived." };
          }
          // The busy-site rule: wait behind a session (or Automation run) busy on it (JobRunner.busyOn).
          try {
            const child = deps.runner.create(site.id, p.t.instruction.trim(),
              `[Handed to you by DORA's central agent${parent.accountName ? ` for ${parent.accountName}` : ""}. Work on this website only. The person follows this session from the Websites page and answers its approvals here.]`,
              [], {
                approvalMode: parent.approvalMode, model: parent.model, projectId: p.t.project_id, parentJobId: parent.id, waitIfBusy: true,
                account: parent.accountId ? { id: parent.accountId, name: parent.accountName ?? "" } : undefined,
                actor: parent.actorToken && parent.actor ? { token: parent.actorToken, name: parent.actor.name, login: parent.actor.login } : undefined,
                wpAdmin: parent.wpAdmin,
              });
            const blocker = child.waitingFor ? deps.runner.get(child.waitingFor) : undefined;
            return {
              website: name, site_id: site.id, thread_id: child.id, title: child.title ?? clip(p.t.instruction, 80),
              state: child.waitingFor ? "queued" as const : "started" as const,
              ...(child.waitingFor && blocker ? { waiting_for: { thread_id: blocker.id, title: blocker.title ?? "another session" } } : {}),
            };
          } catch (e) {
            return { website: name, site_id: site.id, state: "skipped" as const, reason: clip((e as Error).message, 160) };
          }
        });
        const started = out.filter((x) => x.state !== "skipped").length;
        const similar = similarRoutines(threads.map((t) => t.instruction), out.filter((x) => x.state !== "skipped" && x.site_id).map((x) => x.site_id!));
        return {
          ...(similar.length ? { similar_automation: similar } : {}),
          ok: started > 0 || out.length === 0,
          ...(started ? {} : { error: "No thread started: " + out.map((x) => `${x.website}: ${"reason" in x ? x.reason : x.state}`).join("; ") }),
          approval_mode: parent.approvalMode ?? "every",
          threads: out,
        };
      },
    }),

    message_thread: tool({
      description: "Add to or correct work in an existing thread (a follow-up instruction). Sent at once when the thread is idle, otherwise queued after its current request.",
      inputSchema: z.object({ thread_id: z.string(), message: z.string().min(2) }),
      execute: async ({ thread_id, message }) => {
        const j = deps.runner.get(thread_id);
        if (!j || !isThread(j)) return { ok: false, error: "No such thread (Automation runs and tasks are changed from their own page)." };
        const account = central.accountId ? { id: central.accountId, name: central.accountName ?? "" } : undefined;
        try {
          const r = deps.runner.enqueue(j.id, message.trim(), "[From DORA's central agent, for the person:]", [], { account });
          return { ok: true, thread_id: j.id, website: siteName(j.siteId), title: j.title, state: r.queued ? "queued after its current request" : "sent" };
        } catch (e) {
          return { ok: false, error: clip((e as Error).message, 200) };
        }
      },
    }),
  });

  return {
    brief,
    toolsFor,
    /** For JobRunner.central: this run's tools and instructions. */
    forRun: async (job: Job) => ({ tools: toolsFor(job), brief: centralInstructions(job, brief(), new Date(now())) }),
  };
}

const MODE_WORDS: Record<string, string> = {
  auto: "Auto-approve: threads you start begin at once.",
  request: "Ask once per request: the person confirms the threads before they start; each thread then asks once for its own plan.",
  every: "Ask before every change: the person confirms the threads before they start; each thread asks before each change.",
};

const KIND_WORDS: Record<RoutineKind, string> = {
  "health-fix": "health fixes", "plugin-updates": "plugin updates", speed: "speed fixes", "vuln-scan": "security scan",
  "broken-links": "broken links", "blog-draft": "blog post drafts", custom: "custom work",
};
const KIND_TEXT: [RoutineKind, RegExp][] = [
  ["blog-draft", /\b(blog|article)s?\b|\bposts?\b/i],
  ["plugin-updates", /\bplugins?\b[^.]*\bupdat|\bupdat\w*\b[^.]*\bplugins?\b/i],
  ["speed", /\b(speed|faster|slow|performance|pagespeed|page speed|core web vitals|lcp)\b/i],
  ["vuln-scan", /\b(security|vulnerab\w*|malware|hack\w*)\b/i],
  ["broken-links", /\b(broken|dead)\s+links?\b|\b404s?\b/i],
  ["health-fix", /\bhealth\b/i],
];
/** The routine kinds an instruction is about, from its words ("write a blog post" = blog-draft). */
export const kindsIn = (text: string): RoutineKind[] => KIND_TEXT.filter(([, re]) => re.test(text)).map(([k]) => k);

export function centralInstructions(job: Job, workspace: string, now: Date): string {
  return `You are DORA's central agent: one conversation over every website this team manages. It is ${now.toUTCString()}.

WHAT YOU DO
- Answer questions about any website, the sessions (threads) on it, Automation routines and their runs, and tickets (Support requests, escalations, Jira issues), from your tools. Never guess a status, a number or a name: look it up. Say plainly when something is not known.
- Hand work to websites. You never change a website yourself and have no tool for it. Every change happens in a thread on that website, which has the site's own tools, drafts, approvals and checks.

HANDING WORK OVER
- start_site_threads: one thread per website, every website of one request in ONE call. Write each instruction so it stands alone (the thread does not see this conversation): the exact change, the pages when known, and what must stay as it is. Leave out the websites the person excludes.
- A website that does not answer is skipped by the tool. Set even_if_down only when the work is to look into the outage.
- A website that already has a busy session gets the new thread queued behind it. Say so.
- To add to or correct work that is already running, use message_thread on that thread; do not start a second one.
- Use a project only when the person names one (website_status lists each website's projects).
- Automation already does some work on a schedule (the routines below). Before handing over work of the same kind on the same websites (blog posts, plugin updates, speed fixes, health fixes, security scans, broken links), say so in one sentence, with the routine's name and when it runs next, and ask "Start now anyway?". Wait for the answer unless the person already said to go ahead. Never refuse. If start_site_threads returns similar_automation you did not mention, mention it.
- One-off work goes to threads; work the person wants again every week or month belongs in a routine. When a request you hand to several websites sounds like it repeats, offer in one line to make it a routine on the Automation page (you cannot create routines yourself).
- After starting threads, say in one or two sentences what started, what is queued and what was skipped, and that each website's changes are reviewed in its own thread. The person sees a live card with every thread: do not repeat its list.
- Questions and status checks never start threads. A vague request ("make the sites better"): ask what they want first, or suggest concrete work with the reason.
- Approval mode: ${MODE_WORDS[job.approvalMode ?? "every"] ?? MODE_WORDS.every}

HOW YOU ANSWER
Short and plain, no jargon. Website names, never ids. Relative times ("12 min ago"). A list only when there are several items. Lead with what needs the person.

THE WORKSPACE RIGHT NOW (look up the details with your tools)
${workspace}`;
}
