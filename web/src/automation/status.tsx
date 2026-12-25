import { Icon, Lu } from "../icons";
import type { RunSite, RunState, TaskRun } from "../types";

/**
 * The states of an Automation run on one website, shared by the Automation page and a run's page (/runs/<id>).
 * The board's states, plus what a standard run adds at the end: its updates are ready to deploy, being deployed,
 * deployed, or the deploy failed. "early": the board said done, but steps were left (an AI run that stopped short).
 * A custom run that wrote a post ends "topublish" until the person publishes it ("published") or discards it.
 */
export type Look = RunState | "early" | "ready" | "deploying" | "deployed" | "deployfail" | "topublish" | "published" | "discarded";

export const LOOK_WORD: Record<Look, string> = {
  todo: "Not started", queued: "Queued", running: "Running", review: "Waiting for review", done: "Done", failed: "Failed",
  stopped: "Paused", skipped: "Skipped", early: "Finished early",
  ready: "Ready to deploy", deploying: "Deploying", deployed: "Deployed", deployfail: "Deploy failed",
  topublish: "Ready to publish", published: "Published", discarded: "Discarded",
};

/** A finished website's look once its deploy is counted: a deploy running wins over everything. */
export function withDeploy(base: Look, r: Pick<TaskRun, "outcome" | "deploy" | "post" | "review">): Look {
  if (r.deploy?.state === "running") return "deploying";
  if (base !== "done") return base;
  if (r.post) return r.review?.state === "published" ? "published" : r.review?.state === "discarded" ? "discarded" : "topublish";
  if (r.deploy?.state === "deployed") return "deployed";
  if (r.deploy?.state === "failed") return "deployfail";
  if (r.outcome?.ready?.length) return "ready";
  return "done";
}

/** One website's look from the board's run (the Automation page). */
export const runLook = (r: TaskRun): Look => withDeploy(r.state, r);

/** The session's own state when it is newer than the board's last look (the run page polls the session). */
export function siteState(s: RunSite): RunState {
  return s.state === "stopped" || (s.jobStatus === "paused" && s.state !== "done" && s.state !== "failed") ? "stopped"
    : s.approvals.length ? "review"
    : (s.jobStatus === "running" || s.jobStatus === "queued") && (s.state === "review" || s.state === "running") ? "running"
    : s.jobStatus === "completed" && (s.state === "review" || s.state === "running") ? "done"
    : s.jobStatus === "failed" && (s.state === "review" || s.state === "running") ? "failed"
    : s.state;
}
const early = (s: RunSite) => siteState(s) === "done" && s.steps.length > 0 && s.steps.some((x) => x.status !== "completed" && x.status !== "cancelled");
/** One website's look on the run page. */
export const siteLook = (s: RunSite): Look => withDeploy(early(s) ? "early" : siteState(s), s);

export const isMoving = (l: Look) => l === "running" || l === "queued" || l === "deploying";
export const isBad = (l: Look) => l === "failed" || l === "skipped" || l === "deployfail";

/** The mark beside a state: a spinner while it moves, else one icon per outcome. */
export function LookIcon({ look, size = 13 }: { look: Look; size?: number }) {
  if (look === "running" || look === "deploying") return <span className="spin xs" aria-hidden="true" />;
  if (look === "done" || look === "deployed" || look === "published") return <Lu.CircleCheck size={size} />;
  if (look === "topublish") return <Lu.FileText size={size} />;
  if (look === "discarded") return <Lu.CircleDashed size={size} />;
  if (look === "ready") return <Icon.ArrowUp size={size} />;
  if (look === "failed" || look === "skipped" || look === "deployfail") return <Lu.CircleAlert size={size} />;
  if (look === "review") return <Lu.ListChecks size={size} />;
  if (look === "early") return <Lu.TriangleAlert size={size} />;
  if (look === "queued") return <Lu.Clock size={size} />;
  if (look === "stopped") return <Lu.Square size={size - 1} />;
  return <Lu.CircleDashed size={size} />;
}

/** "2m 10s" / "45s" / "1h 4m". */
export function span(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** "#41": the run's board number (LC-41). */
export const runNumber = (key: string) => `#${key.replace(/^\D+/, "")}`;

/** "2d 21h 20m 36s" until a time, "" once it is due. */
export function countdown(iso: string, now = Date.now()) {
  const left = Math.max(0, Math.ceil((Date.parse(iso) - now) / 1000));
  if (!left) return "";
  return [left >= 86400 && Math.floor(left / 86400) + "d", left >= 3600 && (Math.floor(left / 3600) % 24) + "h",
    (Math.floor(left / 60) % 60) + "m", String(left % 60).padStart(2, "0") + "s"].filter(Boolean).join(" ");
}

/** Every website failed the same way: the network or the server, not the websites (a run-level Re-run, not Ask DORA). */
export function sharedFailure(sites: Array<Pick<RunSite, "state" | "error">>): string | undefined {
  if (sites.length < 2 || !sites.every((s) => s.state === "failed")) return undefined;
  const words = (e?: string) => (e ?? "").toLowerCase().replace(/https?:\/\/\S+/g, "").replace(/[\d.]+/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
  const first = words(sites[0].error);
  return sites.every((s) => words(s.error) === first) ? sites[0].error ?? "The same error on every website." : undefined;
}
