import type { BoardTask, RunDeploy, TaskRun } from "./board.js";
import type { Job, JobEvent, PendingApproval, RunOutcome } from "./types.js";

/**
 * One board task's run as the Automation run page shows it (like a CI run): per site its steps with start and end
 * times, a log of what the agent did, and the changes waiting for a person. Built from the session's saved events,
 * so a page opened later shows the same as one that watched it live.
 */

/**
 * status: the plan's own (pending | in_progress | completed | cancelled), and once the run is over
 * "failed" (the step it died in), "notdone" (it was working on it when it stopped or ended) or "skipped" (never reached).
 */
export interface RunStep { content: string; status: string; startedAt?: string; endedAt?: string; error?: string; failedAction?: string }
export interface RunLogLine {
  ts: string; seq: number;
  kind: "tool" | "text" | "approval" | "answer" | "status" | "error";
  tool?: string; detail?: string; ok?: boolean; running?: boolean; ms?: number; text?: string;
}
export interface RunSite {
  siteId: string; siteName: string; siteUrl?: string;
  state: TaskRun["state"]; jobId?: string; jobStatus?: string;
  startedAt?: string; finishedAt?: string; attempts: number;
  changes: number; error?: string; result?: string;
  steps: RunStep[]; log: RunLogLine[];
  /** Changes waiting for a person, with what is there now (for a before/after). */
  approvals: Array<PendingApproval & { current?: unknown; seq?: number }>;
  /** The tool running this moment. */
  activity?: { tool: string; detail?: string; since: string } | null;
  /** The run is over but some of its steps never finished: it must not read as plainly "done". */
  unfinished?: number;
  /** A standard routine: updates ready to deploy, speed, warnings. */
  outcome?: RunOutcome;
  /** The deploy a person started on this site, with its own steps and log. */
  deploy?: RunDeploy & { steps: RunStep[]; log: RunLogLine[] };
  /** The site chat "Ask DORA" opened for this run (same attempt = same chat). */
  fix?: { jobId: string; attempt: number; at: string; status?: string; title?: string };
  /** The blog post this run wrote (a draft) and what the person did with it. */
  post?: TaskRun["post"];
  review?: TaskRun["review"];
}
export interface RunView {
  task: {
    id: string; key: string; title: string; createdAt: string; updatedAt: string; approvalMode?: string; routineId?: string; detail?: string; preflight?: BoardTask["preflight"];
    /** No AI in the run: it checks and prepares, a person deploys (src/pipeline.ts "standard"). */
    standard?: boolean;
    /** Started by a person ("Run now") or by the schedule. */
    trigger?: { kind: "manual" | "schedule"; by?: string };
    /** false once a newer run of the same routine exists: its prepared updates replace this run's. */
    latest?: boolean;
  };
  sites: RunSite[];
}

const FIELDS = ["plugin", "slug", "url", "path", "page", "title", "name", "selector", "kind", "summary", "query", "key"];
/** A short "what" for a tool call: its most telling input field. */
export function inputDetail(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const o = input as Record<string, unknown>;
  for (const f of FIELDS) {
    const v = o[f];
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 120);
    if (typeof v === "number") return String(v);
  }
  return undefined;
}

/** Each plan item's first "in progress" and its "completed"/"cancelled", from the plan events of the latest request. */
export function stepTimes(events: JobEvent[], items: { content: string; status: string }[]): RunStep[] {
  const started = new Map<string, string>();
  const ended = new Map<string, string>();
  for (const e of events) {
    if (e.type !== "plan") continue;
    for (const it of (e.data.items as { content: string; status: string }[] | undefined) ?? []) {
      if (it.status === "in_progress" && !started.has(it.content)) started.set(it.content, e.ts);
      if ((it.status === "completed" || it.status === "cancelled") && !ended.has(it.content)) ended.set(it.content, e.ts);
    }
  }
  let prevEnd: string | undefined = events.find((e) => e.type === "status" && e.data.status === "running")?.ts;
  return items.map((it) => {
    const endedAt = ended.get(it.content);
    // an item ticked off without ever being "in progress" ran from the end of the one before
    const startedAt = started.get(it.content) ?? (endedAt ? prevEnd : undefined);
    if (endedAt) prevEnd = endedAt;
    return { content: it.content, status: it.status, startedAt, endedAt };
  });
}

const QUIET = /(^|_)(update_plan|todowrite|show_in_workspace)$/i;

/** The log a person reads: tool calls (paired start/end, with duration), the agent's words, approvals, status turns. */
export function runLog(events: JobEvent[]): RunLogLine[] {
  const out: RunLogLine[] = [];
  const open: RunLogLine[] = [];
  for (const e of events) {
    const d = e.data;
    switch (e.type) {
      case "tool_start": {
        if (QUIET.test(String(d.tool))) break; // the step list itself: the steps show it
        const line: RunLogLine = { ts: e.ts, seq: e.seq, kind: "tool", tool: String(d.tool), detail: inputDetail(d.input), running: true };
        out.push(line); open.push(line); break;
      }
      case "tool_end": {
        if (QUIET.test(String(d.tool))) break;
        const i = open.findIndex((l) => l.tool === d.tool);
        const line = i >= 0 ? open.splice(i, 1)[0] : (out.push({ ts: e.ts, seq: e.seq, kind: "tool", tool: String(d.tool) }), out[out.length - 1]);
        line.running = false; line.ok = d.ok !== false; line.ms = Date.parse(e.ts) - Date.parse(line.ts);
        if (d.error) line.text = String(d.error).slice(0, 400);
        else if (d.ui && typeof (d.ui as any).summary === "string") line.text = String((d.ui as any).summary).slice(0, 400);
        break;
      }
      case "text": out.push({ ts: e.ts, seq: e.seq, kind: "text", text: String(d.text ?? "").slice(0, 1200) }); break;
      case "approval_request": out.push({ ts: e.ts, seq: e.seq, kind: "approval", tool: String(d.tool), detail: inputDetail(d.input) }); break;
      case "approval_response": out.push({ ts: e.ts, seq: e.seq, kind: "answer", ok: !!d.approved, text: typeof d.reason === "string" ? d.reason : undefined }); break;
      case "error": out.push({ ts: e.ts, seq: e.seq, kind: "error", text: String(d.message ?? d.error ?? d.text ?? "Error").slice(0, 600) }); break;
      case "status": {
        const s = String(d.status);
        if (s === "completed" || s === "failed" || s === "paused" || s === "waiting_approval" || s === "stopped")
          out.push({ ts: e.ts, seq: e.seq, kind: "status", text: s, detail: typeof d.note === "string" ? d.note : undefined });
        break;
      }
    }
  }
  return out.slice(-400);
}

const OVER = new Set(["completed", "failed", "paused", "interrupted"]);

/**
 * A run that is over has nothing in progress: the step it died in is "failed" (with the error and the action that
 * failed), a step it was on when it stopped or ended is "notdone", the steps after are "skipped", and tool calls still
 * open in the log are closed as not finished. Nothing keeps spinning under a run that has ended.
 */
export function closeOut(steps: RunStep[], log: RunLogLine[], job: { status: string; error?: string } | undefined, endedAt?: string): { steps: RunStep[]; log: RunLogLine[] } {
  if (!job || !OVER.has(job.status)) return { steps, log };
  const failed = job.status === "failed" || job.status === "interrupted";
  const closedLog = log.map((l) => l.kind === "tool" && l.running
    ? { ...l, running: false, ok: false, text: l.text ?? (failed ? "Not finished: the run failed while this was running." : "Not finished: the run ended while this was running.") }
    : l);
  const lastBad = [...closedLog].reverse().find((l) => l.kind === "tool" && l.ok === false);
  let blamed = false;
  const closed = steps.map((s) => {
    if (s.status === "in_progress") {
      const st: RunStep = { ...s, status: failed && !blamed ? "failed" : "notdone", endedAt: s.endedAt ?? endedAt };
      if (st.status === "failed") {
        blamed = true;
        st.error = job.error || "The run failed.";
        if (lastBad) st.failedAction = `${lastBad.tool}${lastBad.detail ? ` ${lastBad.detail}` : ""}${lastBad.text ? `: ${lastBad.text.split("\n")[0].slice(0, 200)}` : ""}`;
      }
      return st;
    }
    return s.status === "pending" ? { ...s, status: "skipped" } : s;
  });
  // failed before any step was in progress: the first step not done carries the error
  if (failed && !blamed) {
    const i = closed.findIndex((s) => s.status === "skipped");
    if (i >= 0) closed[i] = { ...closed[i], status: "failed", error: job.error || "The run failed.", ...(lastBad ? { failedAction: `${lastBad.tool}${lastBad.detail ? ` ${lastBad.detail}` : ""}` } : {}) };
  }
  return { steps: closed, log: closedLog };
}

/** A session's steps (with times) and log, from its latest request. */
function stepsAndLog(job: Job | undefined, finishedAt?: string) {
  const events = job?.events ?? [];
  // the latest request only: a session continued after a stop or retry starts its steps again
  const req = job?.requestSeq ?? 1;
  const reqStart = [...events].reverse().find((e) => e.type === "user" && Number(e.data.requestId ?? 1) === req)?.seq ?? 0;
  const mine = events.filter((e) => e.seq >= reqStart);
  const plan = job?.plan && job.plan.requestId === req ? job.plan.items : [];
  return closeOut(stepTimes(mine, plan), runLog(mine), job, finishedAt);
}

export function buildRunView(t: BoardTask, getJob: (id: string) => Job | undefined, site: (id: string) => { name: string; url?: string } | undefined): RunView {
  const routineId = t.labels.find((l) => l.startsWith("routine:"))?.slice(8);
  // the schedule starts routines as "Autopilot" (Autopilot.tick → run(id)); a person's Run now carries their name
  const scheduled = t.createdBy?.name === "Autopilot";
  return {
    task: {
      id: t.id, key: t.key, title: t.title, createdAt: t.createdAt, updatedAt: t.updatedAt, approvalMode: t.approvalMode, ...(routineId ? { routineId } : {}), detail: t.detail, ...(t.preflight ? { preflight: t.preflight } : {}),
      ...(t.pipeline?.autonomy === "standard" ? { standard: true } : {}),
      trigger: scheduled ? { kind: "schedule" } : { kind: "manual", by: t.createdBy?.name },
    },
    sites: t.runs.map((r) => {
      const job = r.jobId ? getJob(r.jobId) : undefined;
      const events = job?.events ?? [];
      const closed = stepsAndLog(job, r.finishedAt);
      const log = closed.log;
      const running = [...log].reverse().find((l) => l.kind === "tool" && l.running);
      const unfinished = closed.steps.filter((x) => x.status !== "completed" && x.status !== "cancelled").length;
      const s = site(r.siteId);
      const asked = new Map(events.filter((e) => e.type === "approval_request").map((e) => [String(e.data.approvalId), e]));
      return {
        siteId: r.siteId, siteName: s?.name ?? r.siteId, siteUrl: s?.url,
        state: r.state, jobId: r.jobId, jobStatus: job?.status ?? r.jobStatus,
        startedAt: r.startedAt, finishedAt: r.finishedAt, attempts: r.attempts ?? 0,
        changes: r.changes ?? (job?.changes ?? []).filter((c) => !c.revertedAt).length,
        error: r.error ?? job?.error, result: job?.result ?? r.result, // the full answer, not the board's clipped line
        steps: closed.steps,
        log,
        ...(job && OVER.has(job.status) && unfinished ? { unfinished } : {}),
        approvals: (job?.pending ?? []).filter((p) => p.approved === undefined).map((p) => {
          const e = asked.get(p.approvalId);
          return { ...p, current: (p as { current?: unknown }).current ?? e?.data.current, seq: e?.seq };
        }),
        activity: running && job?.status === "running" ? { tool: running.tool!, detail: running.detail, since: running.ts } : null,
        ...(r.outcome ? { outcome: r.outcome } : job?.outcome && OVER.has(job.status) ? { outcome: job.outcome } : {}),
        ...(r.deploy ? { deploy: { ...r.deploy, ...(() => { const d = r.deploy!.jobId ? getJob(r.deploy!.jobId) : undefined; const x = stepsAndLog(d, r.deploy!.finishedAt); return { steps: x.steps, log: x.log, result: d?.result ?? r.deploy!.result }; })() } } : {}),
        ...(r.post ? { post: r.post } : {}), ...(r.review ? { review: r.review } : {}),
        ...(r.fix ? { fix: { ...r.fix, ...(() => { const f = getJob(r.fix!.jobId); return f ? { status: f.status, title: f.title } : {}; })() } } : {}),
      };
    }),
  };
}
