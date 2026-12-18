import { useEffect, useState } from "react";
import { Icon } from "../icons";
import { cx } from "./ui";
import type { JobPlanView, PlanItemStatus } from "../types";

/** "27s", "2m 05s", "1h 04m": how long the work has been going. */
export function elapsed(fromIso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(fromIso)) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** Re-renders once a second while `on`, for a live clock. */
export function useTick(on: boolean) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = window.setInterval(() => set((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [on]);
}

const LABEL: Record<PlanItemStatus, string> = { pending: "Not started", in_progress: "In progress", completed: "Done", cancelled: "Dropped" };

/** Why a request that is no longer being worked on stopped: shown on its card instead of a live spinner and clock. */
export type PlanHalt = "paused" | "stopped" | "failed";
const HALT_LABEL: Record<PlanHalt, string> = { paused: "Paused", stopped: "Stopped", failed: "Failed" };

/** "2m 05s" between two moments (a finished request's length). */
function span(fromIso: string, toIso: string): string {
  return elapsed(fromIso, Date.parse(toIso));
}

function Mark({ status, live, halt }: { status: PlanItemStatus; live: boolean; halt: PlanHalt }) {
  if (status === "completed") return <span className="tc-mark done" aria-hidden="true"><Icon.Check size={11} /></span>;
  // Only a request that is still running animates its current step; once it stops, the step it was on is drawn still.
  if (status === "in_progress") return live
    ? <span className="tc-mark doing" aria-hidden="true" />
    : <span className={cx("tc-mark halted", halt === "failed" && "failed")} aria-hidden="true">{halt === "paused" ? <Icon.Pause size={9} /> : halt === "failed" ? <Icon.Close size={9} /> : <Icon.Stop size={8} />}</span>;
  if (status === "cancelled") return <span className="tc-mark dropped" aria-hidden="true"><Icon.Close size={10} /></span>;
  return <span className="tc-mark todo" aria-hidden="true" />;
}

/**
 * The assistant's task list for one request: a short intro, the steps with their state, and - while it works - what
 * it is on now and for how long. Updated in place as the assistant ticks steps off (update_plan, or OpenCode's todos).
 */
export function TaskCard({ plan, live, startedAt, endedAt, halt = "stopped", activity, compact, collapsible = true }: {
  plan: Omit<JobPlanView, "items"> & { items: Array<JobPlanView["items"][number] & { queued?: boolean }> };
  /** The request is still being worked on: animate the current step and show the clock. */
  live: boolean;
  startedAt: string;
  /** When the list last changed: a finished request shows how long it took instead of a clock that keeps counting. */
  endedAt?: string;
  /** Why an unfinished list is no longer live (the chat was paused, stopped, or failed). */
  halt?: PlanHalt;
  /** What the assistant is doing this moment (a tool label), shown in the footer. */
  activity?: string;
  compact?: boolean;
  collapsible?: boolean;
}) {
  useTick(live);
  const [collapsed, setCollapsed] = useState(false);
  const items = plan.items;
  const done = items.filter((i) => i.status === "completed").length;
  const current = items.find((i) => i.status === "in_progress");
  const complete = items.every((i) => i.status === "completed" || i.status === "cancelled");
  const finished = !live || (!current && complete);
  // Where an unfinished request stopped: the step it was on, else the first one it had not started.
  const stopAt = items.findIndex((i) => i.status === "in_progress") >= 0 ? items.findIndex((i) => i.status === "in_progress") : items.findIndex((i) => i.status === "pending");
  return (
    <section className={cx("tc", compact && "tc-compact", live && "tc-live", collapsed && "tc-collapsed")} aria-label="Task list">
      {!collapsed && plan.intro && (
        <div className="tc-head">
          <p className="tc-intro">{plan.intro}</p>
          {collapsible && (
            <button type="button" className="ghost-icon sm tc-toggle" aria-label="Minimize task list" title="Minimize task list" onClick={() => setCollapsed(true)}>
              <Icon.ChevronDown size={14} />
            </button>
          )}
        </div>
      )}
      {!collapsed && (
        <ol className="tc-list">
          {items.map((it, i) => (
            <li key={i} className={cx("tc-item", `is-${it.status}`, !live && it.status === "in_progress" && "is-halted")}>
              <Mark status={it.status} live={live} halt={halt} />
              <span className="tc-text">{it.content}</span>
              {it.queued && <span className="tc-queued">Queued</span>}
              <span className="sr-only">{!live && it.status === "in_progress" ? `${HALT_LABEL[halt]} here` : LABEL[it.status]}</span>
            </li>
          ))}
        </ol>
      )}
      <footer className="tc-foot">
        {live && !finished
          ? <><span className="tc-pulse" aria-hidden="true" /><span className="tc-now">{activity || current?.content || "Working"}</span></>
          : complete
            ? <span className="tc-now">{done === items.length ? "All done" : `${done} of ${items.length} done`}</span>
            : <span className="tc-now"><span className={cx("tc-halt", halt === "failed" && "failed")}>{HALT_LABEL[halt]}</span>{stopAt >= 0 ? ` at step ${stopAt + 1}` : ""} · {done} of {items.length} done</span>}
        <span className="grow" />
        {live
          ? <span className="num tc-time" title="Time since the list was made">{elapsed(startedAt)}</span>
          : complete && endedAt && <span className="num tc-time" title="How long it took">{span(startedAt, endedAt)}</span>}
        <span className="num tc-count">{done}/{items.length}</span>
        {collapsible && (collapsed || !plan.intro) && (
          <button type="button" className="ghost-icon sm tc-toggle" aria-label={collapsed ? "Expand task list" : "Minimize task list"} title={collapsed ? "Expand task list" : "Minimize task list"} onClick={() => setCollapsed((v) => !v)}>
            {collapsed ? <Icon.ChevronUp size={14} /> : <Icon.ChevronDown size={14} />}
          </button>
        )}
      </footer>
    </section>
  );
}
