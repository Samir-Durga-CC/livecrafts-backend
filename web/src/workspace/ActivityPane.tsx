import { useState } from "react";
import { Icon } from "../icons";
import { Badge, cx } from "../components/ui";
import type { SpeedRunSummary } from "../speed";
import type { BackgroundLogEntry, JobSummary, SubagentRun, TerminalEntry } from "../types";

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour12: false });

/** What runs behind the chat: commands and their output, subagents, other sessions and speed tests, and the log. */
export function ActivityPane({ jobId, terminal, subagents, backgroundJobs, speedRuns, bgLogs, onSelectJob, onStopJob }: {
  jobId: string; terminal: TerminalEntry[]; subagents: SubagentRun[]; backgroundJobs: JobSummary[]; speedRuns: SpeedRunSummary[];
  bgLogs: BackgroundLogEntry[]; onSelectJob: (id: string) => void; onStopJob: (id: string) => void;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const empty = !terminal.length && !subagents.length && !backgroundJobs.length && !speedRuns.length && !bgLogs.length;
  if (empty) {
    return (
      <div className="pv2-empty">
        <span className="viewfinder"><Icon.Logs size={22} /></span>
        <b>Nothing running</b>
        <p>Commands, helper agents and background tasks show here while they work.</p>
      </div>
    );
  }
  return (
    <div className="act thin-scroll">
      {(backgroundJobs.length > 0 || speedRuns.length > 0) && (
        <section className="hp-sec" aria-labelledby="act-bg">
          <div className="hp-sec-head"><h3 id="act-bg">Running now</h3></div>
          <ul className="act-list">
            {backgroundJobs.map((j) => (
              <li key={j.id} className={cx("act-item", j.id === jobId && "current")}>
                {j.status === "running" || j.status === "queued" ? <span className="spin" /> : <Icon.Clock size={14} />}
                <button type="button" className="act-main" onClick={() => onSelectJob(j.id)}><b>{j.prompt.slice(0, 70) || "Session"}</b><small>{j.status.replace("_", " ")}</small></button>
                {(j.status === "running" || j.status === "queued") && <button type="button" className="btn ghost sm" onClick={() => onStopJob(j.id)}>Stop</button>}
              </li>
            ))}
            {speedRuns.map((r) => (
              <li key={r.id} className="act-item"><span className="spin" /><span className="act-main"><b>Speed test, {r.url.replace(/^https?:\/\//, "").slice(0, 40)}</b><small>{r.devices.join(" and ")}</small></span></li>
            ))}
          </ul>
        </section>
      )}
      {subagents.length > 0 && (
        <section className="hp-sec" aria-labelledby="act-sub">
          <div className="hp-sec-head"><h3 id="act-sub">Helpers</h3><span className="hp-sub">agents working in parallel</span></div>
          <ul className="act-list">
            {subagents.map((s) => {
              const isOpen = open[s.subagentId] ?? s.status === "running";
              return (
                <li key={s.subagentId} className="act-block">
                  <button type="button" className="act-item act-toggle" aria-expanded={isOpen} onClick={() => setOpen((o) => ({ ...o, [s.subagentId]: !isOpen }))}>
                    {s.status === "running" ? <span className="spin" /> : s.status === "completed" ? <Icon.CircleCheck size={14} /> : <Icon.CircleX size={14} />}
                    <span className="act-main"><b>{s.role}</b><small>{s.status === "running" ? (s.logs?.at(-1)?.message || s.prompt || s.kind) : s.ms ? `${(s.ms / 1000).toFixed(1)} s, ${s.toolsUsed?.length ?? 0} tools` : s.kind}</small></span>
                    <Badge tone={s.status === "running" ? "info" : s.status === "completed" ? "success" : "danger"}>{s.status === "running" ? "Working" : s.status === "completed" ? "Done" : "Failed"}</Badge>
                  </button>
                  {isOpen && (s.logs?.length || s.summary) && (
                    <div className="act-log mono">
                      {s.logs?.map((l, i) => <div key={i} className={cx("act-line", l.level)}><span>{time(l.ts)}</span>{l.message}</div>)}
                      {s.summary && s.status !== "running" && <p className="act-sum">{s.summary.slice(0, 400)}</p>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {terminal.length > 0 && (
        <section className="hp-sec" aria-labelledby="act-term">
          <div className="hp-sec-head"><h3 id="act-term">Commands</h3></div>
          {terminal.map((t) => (
            <div key={t.seq} className="act-term">
              <div className="act-term-head"><code>$ {t.command}</code><Badge tone={t.exitCode === 0 ? "success" : "danger"}>{t.exitCode === 0 ? "OK" : `Exit ${t.exitCode}`}</Badge></div>
              {(t.stdout || t.stderr) && <pre className="act-out thin-scroll">{t.stdout}{t.stderr ? `${t.stdout ? "\n" : ""}${t.stderr}` : ""}</pre>}
            </div>
          ))}
        </section>
      )}
      {bgLogs.length > 0 && (
        <section className="hp-sec" aria-labelledby="act-logs">
          <div className="hp-sec-head"><h3 id="act-logs">Log</h3></div>
          <div className="act-log mono">{bgLogs.slice(-60).map((l) => <div key={l.seq} className={cx("act-line", l.level)}><span>{time(l.ts)}</span>{l.message}</div>)}</div>
        </section>
      )}
    </div>
  );
}
