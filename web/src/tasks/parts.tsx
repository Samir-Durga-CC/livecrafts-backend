import { useMemo, useState } from "react";
import { Icon } from "../icons";
import type { BoardSite, BoardTask, Priority, TaskRun } from "../types";
import { Badge, Checkbox, Tip, cx } from "../components/ui";
import { priorityLabel, progressOf, runMeta } from "./meta";

/** Priority as Jira draws it: arrows up for high, a bar for medium, arrows down for low. Always labelled. */
export function PriorityIcon({ p, withLabel }: { p: Priority; withLabel?: boolean }) {
  const icon = p === "highest" || p === "high" ? <Icon.ArrowUp size={14} /> : p === "medium" ? <Icon.Equal size={14} /> : <Icon.ArrowDown size={14} />;
  return (
    <span className={cx("prio", `prio-${p}`)} aria-label={withLabel ? undefined : `${priorityLabel(p)} priority`} title={withLabel ? undefined : `${priorityLabel(p)} priority`}>
      {icon}{withLabel && <span>{priorityLabel(p)}</span>}
    </span>
  );
}

export function RunBadge({ r }: { r: Pick<TaskRun, "state" | "jobStatus" | "pending"> }) {
  const m = runMeta(r);
  return <Badge tone={m.tone} dot={r.state !== "todo"}>{r.state === "running" && <span className="spin xs" />}{m.label}</Badge>;
}

/** The task's sites as one bar: a segment per state, done first. */
export function ProgressBar({ t, size = "md" }: { t: Pick<BoardTask, "runs">; size?: "sm" | "md" }) {
  const p = progressOf(t);
  const parts = [
    { n: p.done, c: "var(--success)", label: "done" },
    { n: p.running, c: "var(--info)", label: "working" },
    { n: p.review, c: "var(--warning)", label: "need you" },
    { n: p.failed, c: "var(--danger)", label: "failed" },
    { n: p.queued, c: "var(--fg-4)", label: "queued" },
  ].filter((x) => x.n > 0);
  const text = `${p.done} of ${p.total} site${p.total === 1 ? "" : "s"} done` + parts.filter((x) => x.label !== "done").map((x) => `, ${x.n} ${x.label}`).join("");
  return (
    <div className={cx("pbar", `pbar-${size}`)} role="img" aria-label={text}>
      {parts.map((x, i) => <span key={x.label} className="pbar-seg grow-x" style={{ flexGrow: x.n, background: x.c, ["--i" as string]: i }} />)}
      {p.total - parts.reduce((s, x) => s + x.n, 0) > 0 && <span className="pbar-rest" style={{ flexGrow: p.total - parts.reduce((s, x) => s + x.n, 0) }} />}
    </div>
  );
}

/** One dot per site, coloured by its state, with the site and state on hover. */
export function SiteDots({ t, sites, max = 8 }: { t: BoardTask; sites: Map<string, BoardSite>; max?: number }) {
  const shown = t.runs.slice(0, max);
  return (
    <div className="site-dots">
      {shown.map((r) => {
        const m = runMeta(r);
        const name = sites.get(r.siteId)?.name ?? r.siteId;
        return (
          <Tip key={r.siteId} content={`${name}: ${m.label}`}>
            <span className={cx("site-dot-v", r.state === "running" && "live")} style={{ ["--c" as string]: m.color }} tabIndex={0} aria-label={`${name}: ${m.label}`} />
          </Tip>
        );
      })}
      {t.runs.length > max && <span className="site-more num">+{t.runs.length - max}</span>}
    </div>
  );
}

/** Pick sites: "All sites" checks or clears every one (mixed in between); a filter when there are many. */
export function SitePicker({ sites, value, onChange, locked = [] }: { sites: BoardSite[]; value: string[]; onChange: (ids: string[]) => void; locked?: string[] }) {
  const [q, setQ] = useState("");
  const shown = useMemo(() => sites.filter((s) => !q || `${s.name} ${s.url}`.toLowerCase().includes(q.toLowerCase())), [sites, q]);
  const all = value.length === sites.length && sites.length > 0;
  const some = value.length > 0 && !all;
  const toggle = (id: string, on: boolean) => onChange(on ? [...new Set([...value, id])] : value.filter((x) => x !== id || locked.includes(x)));
  return (
    <div className="site-picker">
      <div className="site-picker-head">
        <label className="check-row">
          <Checkbox checked={some ? "indeterminate" : all} onCheckedChange={(c) => onChange(c ? sites.map((s) => s.id) : [...locked])} disabled={!sites.length} />
          All sites
        </label>
        <span className="muted num" style={{ fontSize: 12 }}>{value.length} of {sites.length}</span>
        {sites.length > 6 && <input className="input sm site-filter" placeholder="Filter sites…" aria-label="Filter sites" value={q} onChange={(e) => setQ(e.target.value)} />}
      </div>
      <div className="site-picker-list thin-scroll">
        {shown.map((s) => (
          <label key={s.id} className={cx("site-option", value.includes(s.id) && "on")} title={locked.includes(s.id) ? "Working on this task now: stop it before taking the site off" : undefined}>
            <Checkbox checked={value.includes(s.id)} disabled={locked.includes(s.id)} onCheckedChange={(c) => toggle(s.id, c)} />
            <span className="site-option-text"><span>{s.name}</span><small>{s.url.replace(/^https?:\/\//, "")}</small></span>
          </label>
        ))}
        {!shown.length && <div className="muted" style={{ padding: 10, fontSize: 13 }}>{sites.length ? "No site matches." : "No sites connected yet."}</div>}
      </div>
    </div>
  );
}

/** Labels as small outlined tags. */
export function Labels({ labels }: { labels: string[] }) {
  if (!labels.length) return null;
  return <div className="labels">{labels.map((l) => <Badge key={l} tone="outline">{l}</Badge>)}</div>;
}

/** The Jira issue a task is linked to. */
export function JiraKey({ jira, link = true }: { jira: NonNullable<BoardTask["jira"]>; link?: boolean }) {
  const body = <><Icon.Ticket size={12} />{jira.key}</>;
  return link
    ? <a className="jira-key" href={jira.url} target="_blank" rel="noreferrer" title={`${jira.key}${jira.status ? ` · ${jira.status}` : ""} - open in Jira`} onClick={(e) => e.stopPropagation()}>{body}</a>
    : <span className="jira-key">{body}</span>;
}
