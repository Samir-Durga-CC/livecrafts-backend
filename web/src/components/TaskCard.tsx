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

function Mark({ status }: { status: PlanItemStatus }) {
  if (status === "completed") return <span className="tc-mark done" aria-hidden="true"><Icon.Check size={11} /></span>;
  if (status === "in_progress") return <span className="tc-mark doing" aria-hidden="true" />;
  if (status === "cancelled") return <span className="tc-mark dropped" aria-hidden="true"><Icon.Close size={10} /></span>;
  return <span className="tc-mark todo" aria-hidden="true" />;
}

/**
 * The assistant's task list for one request: a short intro, the steps with their state, and - while it works - what
 * it is on now and for how long. Updated in place as the assistant ticks steps off (update_plan, or OpenCode's todos).
 */
export function TaskCard({ plan, live, startedAt, activity, compact, collapsible = true }: {
  plan: JobPlanView;
  /** The request is still being worked on: animate the current step and show the clock. */
  live: boolean;
  startedAt: string;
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
  const finished = !live || (!current && items.every((i) => i.status === "completed" || i.status === "cancelled"));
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
            <li key={i} className={cx("tc-item", `is-${it.status}`)}>
              <Mark status={it.status} />
              <span className="tc-text">{it.content}</span>
              <span className="sr-only">{LABEL[it.status]}</span>
            </li>
          ))}
        </ol>
      )}
      <footer className="tc-foot">
        {live && !finished
          ? <><span className="tc-pulse" aria-hidden="true" /><span className="tc-now">{activity || current?.content || "Working"}</span></>
          : <span className="tc-now">{done === items.length ? "All done" : `${done} of ${items.length} done`}</span>}
        <span className="grow" />
        <span className="num tc-time" title="Time since the list was made">{elapsed(startedAt)}</span>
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
