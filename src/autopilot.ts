/**
 * Autopilot: routines that look after sites on their own (health check + fix, plugin updates, speed, vulnerability
 * scan, broken links, blog drafts). A routine runs on a schedule as an ordinary board task (board.ts), one run per site,
 * so the board, the chats, approvals and Jira all work as they do for tasks people make.
 *
 * Autonomy per routine:
 *   report     look and report; change nothing
 *   ask        prepare fixes as drafts; a person approves before anything goes live (the default)
 *   auto-safe  safe fixes go live by themselves after checks pass (image optimisation, cache, minor plugin updates);
 *              everything else still asks. Content, layout and settings are never "safe".
 * A run that fails or cannot fix becomes an escalation record (what, where, evidence, what was tried, next step).
 */
import path from "node:path";
import { board, statusOf, type BoardTask } from "./board.js";
import { config } from "./config.js";
import { JsonStore, newId } from "./store.js";
import type { ApprovalMode } from "./types.js";

export type Autonomy = "report" | "ask" | "auto-safe";
export type Every = "daily" | "weekly" | "monthly";
export type RoutineKind = "health-fix" | "plugin-updates" | "speed" | "vuln-scan" | "broken-links" | "blog-draft";

export interface Routine {
  id: string;
  name: string;
  kind: RoutineKind;
  siteIds: string[];
  every: Every;
  /** weekly: 0 (Sun) – 6; monthly: 1 – 28. */
  day: number;
  /** "09:00", in tzOffset (or server local time if omitted). */
  time: string;
  /** Browser Date.getTimezoneOffset() in minutes (e.g. -330 for IST); undefined = server local. */
  tzOffset?: number;
  autonomy: Autonomy;
  escalate: boolean;
  active: boolean;
  lastRunAt?: string;
  lastTaskId?: string;
  nextRunAt: string;
  createdAt: string; updatedAt: string;
}

export const KINDS: Record<RoutineKind, { label: string; brief: string; safe: string[] }> = {
  "health-fix": { label: "Health check + fix", safe: ["image optimisation", "page cache", "lazy loading"],
    brief: "1) Run a health check of the site (errors, speed, broken links, forms, SSL, outdated plugins) and list all fix suggestions. 2) Fix every issue within your capability and verify each fix. 3) Re-run the health check afterwards to confirm the site is clean before finishing. 4) If anything is beyond your capability or unsafe, stop on that item and state what failed, what you tried, and what needs support." },
  "plugin-updates": { label: "Plugin updates", safe: ["minor and patch plugin updates"],
    brief: "Update plugins one at a time, smallest updates first. After each update check the pages and forms; if anything breaks, roll that update back and note the plugin and version." },
  speed: { label: "Speed check", safe: ["image optimisation", "page cache", "deferring scripts"],
    brief: "Measure mobile PageSpeed (median of 3), fix the biggest causes, measure again and report before → after." },
  "vuln-scan": { label: "Security scan", safe: ["updating a plugin with a published security fix (minor/patch)"],
    brief: "Compare the installed WordPress core, plugins and theme with known vulnerabilities. Update where a fixed version exists; report what has no fix yet." },
  "broken-links": { label: "Broken links", safe: [],
    brief: "Find broken links and missing images on the site's pages and suggest the right target for each." },
  "blog-draft": { label: "Blog draft", safe: [],
    brief: "Write one blog post draft for the site in its voice, on a topic its customers search for. Save it as a draft; never publish." },
};

export const autonomyBrief = (a: Autonomy, kind: RoutineKind): string =>
  a === "report" ? "AUTONOMY: report only. Do not change anything on the site; list what you found and what you would do."
    : a === "ask" ? "AUTONOMY: prepare every fix as a draft and ask before anything goes live."
      : `AUTONOMY: safe fixes may go live after your checks pass: ${KINDS[kind].safe.join(", ") || "none for this routine"}. Everything else (content, layout, settings, major updates) must ask first. If a live check fails, roll back at once.`;

/** The board approval mode for a routine's runs. */
export const approvalModeOf = (a: Autonomy): ApprovalMode => (a === "auto-safe" ? "request" : "every");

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

export class Autopilot {
  store: JsonStore<Routine>;
  private timer?: NodeJS.Timeout;
  constructor(dir = path.join(config.dataDir, "autopilot")) { this.store = new JsonStore<Routine>(dir); }

  list() { return this.store.list().sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
  get(id: string) { return this.store.get(id); }

  private clean(b: any, base?: Routine): Omit<Routine, "id" | "createdAt" | "updatedAt" | "nextRunAt"> {
    const kind = (b.kind ?? base?.kind) as RoutineKind;
    if (!KINDS[kind]) throw new AutopilotError(400, `Unknown routine kind; use one of ${Object.keys(KINDS).join(", ")}.`);
    const every = (["daily", "weekly", "monthly"].includes(b.every) ? b.every : base?.every ?? "weekly") as Every;
    const autonomy = (["report", "ask", "auto-safe"].includes(b.autonomy) ? b.autonomy : base?.autonomy ?? "ask") as Autonomy;
    const siteIds = Array.isArray(b.siteIds) ? [...new Set(b.siteIds.map(String))] as string[] : base?.siteIds ?? [];
    if (!siteIds.length) throw new AutopilotError(400, "Pick at least one site.");
    const time = typeof b.time === "string" && /^\d{1,2}:\d{2}$/.test(b.time) ? b.time : base?.time ?? "09:00";
    const tzOffset = typeof b.tzOffset === "number" && Number.isFinite(b.tzOffset) ? Math.round(b.tzOffset) : base?.tzOffset;
    const day = Number.isInteger(b.day) ? Number(b.day) : base?.day ?? (every === "monthly" ? 1 : 1);
    return {
      name: String(b.name ?? base?.name ?? KINDS[kind].label).trim().slice(0, 80) || KINDS[kind].label,
      kind, siteIds, every, day, time, ...(tzOffset !== undefined ? { tzOffset } : {}), autonomy,
      escalate: typeof b.escalate === "boolean" ? b.escalate : base?.escalate ?? true,
      active: typeof b.active === "boolean" ? b.active : base?.active ?? true,
      lastRunAt: base?.lastRunAt, lastTaskId: base?.lastTaskId,
    };
  }

  create(b: unknown): Routine {
    const c = this.clean(b ?? {});
    const now = iso();
    return this.store.put({ id: newId("rtn"), ...c, nextRunAt: nextRun(c).toISOString(), createdAt: now, updatedAt: now });
  }
  update(id: string, b: unknown): Routine {
    const r = this.get(id);
    if (!r) throw new AutopilotError(404, "No such routine.");
    const c = this.clean(b ?? {}, r);
    return this.store.put({ ...r, ...c, nextRunAt: nextRun(c).toISOString(), updatedAt: iso() });
  }
  remove(id: string) { this.store.delete(id); }

  /** Run one routine now: a board task for its sites, started at once. */
  run(id: string, who = { id: "_root", name: "Autopilot" }): BoardTask {
    const r = this.get(id);
    if (!r) throw new AutopilotError(404, "No such routine.");
    const k = KINDS[r.kind];
    const t = board.create({
      title: `${r.name} (${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short" })})`,
      detail: `${k.brief}\n\n${autonomyBrief(r.autonomy, r.kind)}\n\nEnd with a short report: what you checked, what you fixed (verified or not), what needs a person.`,
      priority: "medium", labels: ["autopilot", r.kind, ...(r.escalate ? ["escalate"] : [])], approvalMode: approvalModeOf(r.autonomy), siteIds: r.siteIds,
    }, who);
    const started = board.start(t.id, who);
    this.store.put({ ...r, lastRunAt: iso(), lastTaskId: t.id, nextRunAt: nextRun(r).toISOString(), updatedAt: iso() });
    return started;
  }

  /** Start every active routine that is due. Called every minute once attached. */
  tick(now = new Date()): string[] {
    const ran: string[] = [];
    for (const r of this.list()) {
      if (!r.active || new Date(r.nextRunAt) > now) continue;
      try { this.run(r.id); ran.push(r.id); } catch { this.store.put({ ...r, nextRunAt: nextRun(r, now).toISOString() }); }
    }
    return ran;
  }
  attach() { if (!this.timer) { this.timer = setInterval(() => { try { this.tick(); } catch { /* next minute */ } }, 60_000); this.timer.unref?.(); } }
}
export const autopilot = new Autopilot();

/* ------------------------------------------------------------------ escalations and the digest */
export interface Escalation {
  taskId: string; taskKey: string; title: string; siteId: string;
  severity: "P1" | "P2" | "P3";
  what: string; tried: string; nextStep: string; jobId?: string; jira?: string; since: string;
}

const isAutopilot = (t: BoardTask) => t.labels.includes("autopilot");

/** Runs that need a person: failed ones become escalations, waiting ones are approvals. */
export function needsYou(tasks: BoardTask[]) {
  const approvals: { taskId: string; taskKey: string; title: string; siteId: string; pending: number; jobId?: string }[] = [];
  const escalations: Escalation[] = [];
  for (const t of tasks) {
    for (const r of t.runs) {
      if (r.state === "review") approvals.push({ taskId: t.id, taskKey: t.key, title: t.title, siteId: r.siteId, pending: r.pending ?? 1, jobId: r.jobId });
      if (r.state === "failed") escalations.push({
        taskId: t.id, taskKey: t.key, title: t.title, siteId: r.siteId,
        severity: /checkout|payment|500|down|security|vulnerab/i.test(`${t.title} ${r.error ?? ""}`) ? "P1" : t.priority === "high" || t.priority === "highest" ? "P2" : "P3",
        what: r.error || "The run stopped without finishing.",
        tried: r.result || `${r.attempts ?? 1} attempt(s)`,
        nextStep: "Open the chat to see each step, then fix by hand or send the agent a hint and continue.",
        jobId: r.jobId, jira: t.jira?.key, since: t.updatedAt,
      });
    }
  }
  return { approvals, escalations };
}

export interface Digest { subject: string; text: string; html: string; counts: { done: number; review: number; failed: number; running: number } }
/** The daily email: what Autopilot did in the last day, what waits for the person, what went to support. */
export function buildDigest(tasks: BoardTask[], siteName: (id: string) => string, since = new Date(Date.now() - 86_400_000)): Digest {
  const recent = tasks.filter((t) => isAutopilot(t) && new Date(t.updatedAt) >= since);
  const counts = { done: 0, review: 0, failed: 0, running: 0 };
  const lines: string[] = [];
  for (const t of recent) for (const r of t.runs) {
    const s = r.state === "done" ? "done" : r.state === "review" ? "review" : r.state === "failed" ? "failed" : r.state === "running" || r.state === "queued" ? "running" : null;
    if (s) counts[s]++;
    lines.push(`${s === "done" ? "✓" : s === "failed" ? "✗" : s === "review" ? "•" : "…"} ${siteName(r.siteId)} — ${t.title}${r.result ? `: ${r.result.slice(0, 140)}` : ""}`);
  }
  const subject = counts.failed || counts.review
    ? `Autopilot: ${counts.review} need${counts.review === 1 ? "s" : ""} you, ${counts.failed} sent to support`
    : `Autopilot: all good — ${counts.done} task${counts.done === 1 ? "" : "s"} done`;
  const text = [subject, "", ...(lines.length ? lines : ["Nothing ran in the last day."])].join("\n");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const html = `<div style="font:15px/1.6 Inter,system-ui,sans-serif;color:#1c1c1a;max-width:560px"><h2 style="font-size:20px;margin:0 0 16px">${esc(subject)}</h2>` +
    `<ul style="padding-left:18px;margin:0">${(lines.length ? lines : ["Nothing ran in the last day."]).map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`;
  return { subject, text, html, counts };
}
void statusOf;
