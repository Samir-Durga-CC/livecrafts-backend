import { useState } from "react";
import { api } from "../api";
import { Icon } from "../icons";
import type { SpeedRunSummary } from "../speed";
import type { JobSummary } from "../types";
import { doingLabel } from "./Messages";
import { TaskCard, elapsed, useTick } from "./TaskCard";
import { ago } from "../util";
import { Badge, EmptyState, MiniMeter, SidePanel, toast, usePoll } from "./ui";
import { useShell } from "./shell/ShellContext";

const ENDED: Record<string, { label: string; tone: "success" | "danger" | "warning" | "default" }> = {
  completed: { label: "Done", tone: "success" }, failed: { label: "Failed", tone: "danger" },
  interrupted: { label: "Interrupted", tone: "danger" }, paused: { label: "Paused", tone: "warning" },
};

/**
 * Everything running in the background, inspected: each busy chat with its task list, the step it is on, how long it
 * has been going, and Open / Stop. Refreshes every 2 seconds while open (the list is cheap: unchanged chats are not
 * re-read on the server).
 */
export function BackgroundPanel({ initial, titles, currentJobId, onOpen, onClose, recent }: {
  initial: { jobs: JobSummary[]; speedRuns: SpeedRunSummary[] };
  titles: Record<string, string>;
  /** Every chat: the ones that ended in the last two hours are listed under "Finished recently". */
  recent?: JobSummary[];
  currentJobId?: string;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const [data, setData] = useState(initial);
  const [stopping, setStopping] = useState<Record<string, boolean>>({});
  usePoll(() => { api.backgroundTasks().then(setData).catch(() => {}); }, 2000);
  useTick(true);
  const shell = useShell();
  const siteName = (id: string) => shell.sites.find((x) => x.id === id)?.name ?? "";
  // an Automation run is named by its website first (every site of a routine shares the routine's name)
  const name = (j: JobSummary) => j.origin
    ? `${siteName(j.siteId) || "Website"} · ${j.origin.title}`
    : titles[j.id] || (j.prompt.length > 60 ? j.prompt.slice(0, 59) + "…" : j.prompt);
  const stop = async (id: string) => {
    setStopping((s) => ({ ...s, [id]: true }));
    try { await api.stop(id); toast("Stopping after the current step"); }
    catch (e) { toast.error((e as Error).message); setStopping((s) => ({ ...s, [id]: false })); }
  };
  const jobs = data.jobs;
  const running = new Set(jobs.map((j) => j.id));
  const finished = (recent ?? [])
    .filter((j) => !running.has(j.id) && ENDED[j.status] && Date.now() - Date.parse(j.updatedAt) < 2 * 3600_000)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8);
  return (
    <SidePanel onClose={onClose} title="Background work"
      description={jobs.length ? `${jobs.length} chat${jobs.length === 1 ? "" : "s"} working${data.speedRuns.length ? `, ${data.speedRuns.length} speed test${data.speedRuns.length === 1 ? "" : "s"}` : ""}. Each runs on its own; you can keep chatting.` : "Nothing is running right now."}>
      {!jobs.length && !data.speedRuns.length ? (
        <EmptyState compact icon={<Icon.Check size={22} />} title="All quiet" description="Chats you start keep working here while you do something else." />
      ) : (
        <div className="bgp-list">
          {jobs.map((j) => {
            const waiting = j.status === "waiting_approval";
            const plan = j.plan;
            const done = plan ? plan.items.filter((i) => i.status === "completed").length : 0;
            return (
              <article key={j.id} className="bgp-job" data-state={j.status} aria-label={name(j)}>
                <div className="bgp-head">
                  <span className="bgp-title" title={j.origin ? j.origin.title : j.prompt}>{j.origin && <Badge tone="outline">Automation</Badge>}{name(j)}</span>
                  {j.id === currentJobId && <Badge tone="outline">This chat</Badge>}
                  {waiting ? <Badge tone="warning">Needs you</Badge> : j.status === "queued" ? <Badge tone="outline">Starting</Badge> : <Badge tone="info" dot>Working</Badge>}
                </div>
                <div className="bgp-meta">
                  {j.runStartedAt && <span><Icon.Clock size={12} /> <span className="num">{elapsed(j.runStartedAt)}</span></span>}
                  {j.usage && j.usage.input + j.usage.output >= 1000 && <span className="num">{Math.round((j.usage.input + j.usage.output) / 1000)}k tokens</span>}
                  {j.model && <span className="mono">{j.model}</span>}
                </div>
                {!waiting && (
                  <div className="bgp-now">
                    <span className="spin" aria-hidden="true" />
                    {j.activity ? <>{doingLabel(j.activity.tool)} <span className="num">· {elapsed(j.activity.since)}</span></> : "Thinking"}
                  </div>
                )}
                {plan && plan.items.length > 0 && <MiniMeter value={done} total={plan.items.length} caption={`Step ${Math.min(done + 1, plan.items.length)} of ${plan.items.length}`} color={waiting ? "var(--warning)" : "var(--info)"} />}
                {plan && plan.items.length > 0 && <TaskCard plan={plan} live={!waiting} startedAt={plan.updatedAt} compact />}
                <div className="bgp-actions">
                  <button type="button" className="btn sm" onClick={() => onOpen(j.id)}>{waiting ? "Review" : "Open"}</button>
                  {!waiting && <button type="button" className="btn sm ghost" onClick={() => void stop(j.id)} disabled={!!stopping[j.id]}><Icon.Stop size={13} />{stopping[j.id] ? "Stopping…" : "Stop"}</button>}
                </div>
              </article>
            );
          })}
          {data.speedRuns.length > 0 && (
            <article className="bgp-job">
              <div className="bgp-head"><span className="bgp-title">Speed test{data.speedRuns.length > 1 ? `s (${data.speedRuns.length})` : ""}</span><Badge tone="info" dot>Running</Badge></div>
              <div className="bgp-now"><span className="spin" aria-hidden="true" />Measuring on phone and desktop</div>
            </article>
          )}
        </div>
      )}
      {finished.length > 0 && (
        <section className="bgp-done" aria-label="Finished recently">
          <h3 className="bgp-sub">Finished recently</h3>
          {finished.map((j) => (
            <button key={j.id} type="button" className="bgp-row" onClick={() => onOpen(j.id)} title="Open this chat">
              <span className="bgp-row-title">{name(j)}</span>
              <Badge tone={ENDED[j.status].tone}>{ENDED[j.status].label}</Badge>
              <span className="bgp-row-when num">{ago(j.updatedAt)}</span>
            </button>
          ))}
        </section>
      )}
    </SidePanel>
  );
}
