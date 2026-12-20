import type { ApprovalMode, BoardTask, Priority, RunState, TaskRun, TaskStatus } from "../types";

export type Tone = "default" | "outline" | "info" | "warning" | "success" | "danger";

/** How a site's run reads. "review" splits by what the session waits for. */
export function runMeta(r: Pick<TaskRun, "state" | "jobStatus" | "pending">): { label: string; tone: Tone; color: string } {
  switch (r.state) {
    case "todo": return { label: "Not started", tone: "outline", color: "var(--line-strong)" };
    case "queued": return { label: "Queued", tone: "default", color: "var(--fg-4)" };
    case "running": return { label: "Working", tone: "info", color: "var(--info)" };
    case "review": return r.jobStatus === "paused"
      ? { label: "Paused", tone: "warning", color: "var(--warning)" }
      : { label: r.pending ? `Approve ${r.pending === 1 ? "change" : `${r.pending} changes`}` : "Needs you", tone: "warning", color: "var(--warning)" };
    case "done": return { label: "Done", tone: "success", color: "var(--success)" };
    case "failed": return { label: "Failed", tone: "danger", color: "var(--danger)" };
    case "stopped": return { label: "Stopped", tone: "default", color: "var(--fg-4)" };
    case "skipped": return { label: "Skipped", tone: "danger", color: "var(--danger)" };
  }
}

export const COLUMNS: Array<{ status: TaskStatus; label: string; hint: string }> = [
  { status: "todo", label: "To do", hint: "Not started yet" },
  { status: "active", label: "In progress", hint: "Queued or working on at least one site" },
  { status: "review", label: "Needs review", hint: "A site waits for an approval, was stopped, failed, or was skipped" },
  { status: "done", label: "Done", hint: "Done on every site" },
];

export const PRIORITIES: Array<{ value: Priority; label: string }> = [
  { value: "highest", label: "Highest" }, { value: "high", label: "High" }, { value: "medium", label: "Medium" }, { value: "low", label: "Low" }, { value: "lowest", label: "Lowest" },
];
export const priorityLabel = (p: Priority) => PRIORITIES.find((x) => x.value === p)?.label ?? p;

export const MODES: Array<{ value: ApprovalMode; label: string; hint: string }> = [
  { value: "request", label: "Approve each site", hint: "Each site shows its plan once and waits for one approval." },
  { value: "every", label: "Every change", hint: "Every single change waits for an approval." },
  { value: "auto", label: "Don't ask", hint: "Changes go ahead without asking. Every change is still recorded and can be reverted." },
];
export const modeLabel = (m: ApprovalMode) => MODES.find((x) => x.value === m)?.label ?? m;

/** How many of the task's sites are in each state. */
export function progressOf(t: Pick<BoardTask, "runs">) {
  const c: Record<RunState, number> = { todo: 0, queued: 0, running: 0, review: 0, done: 0, failed: 0, stopped: 0, skipped: 0 };
  for (const r of t.runs) c[r.state]++;
  return { ...c, total: t.runs.length };
}

/** The chat session of a run, opened in the app. */
export const sessionUrl = (r: Pick<TaskRun, "siteId" | "jobId">) => (r.jobId ? `/?site=${encodeURIComponent(r.siteId)}&job=${encodeURIComponent(r.jobId)}` : "");

const rtf = typeof Intl !== "undefined" ? new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" }) : null;
/** "3 min ago", "yesterday". */
export function ago(iso?: string) {
  if (!iso) return "";
  const s = (Date.parse(iso) - Date.now()) / 1000;
  const a = Math.abs(s);
  if (!rtf) return new Date(iso).toLocaleString();
  if (a < 45) return "just now";
  if (a < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (a < 86400) return rtf.format(Math.round(s / 3600), "hour");
  if (a < 86400 * 30) return rtf.format(Math.round(s / 86400), "day");
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** Whether the task can be started (some site not started, stopped, failed or paused). */
export const canStart = (t: BoardTask) => !t.archived && t.runs.some((r) => r.state === "todo" || r.state === "stopped" || r.state === "failed" || (r.state === "review" && r.jobStatus === "paused"));
export const canStop = (t: BoardTask) => t.runs.some((r) => r.state === "queued" || r.state === "running" || (r.state === "review" && r.jobStatus === "waiting_approval"));
