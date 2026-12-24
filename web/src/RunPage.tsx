import { DeployDialog } from "./components/DeployDialog";
import { formatRunLog, openLogChat } from "./runLogs";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { AppShell } from "./components/shell/AppShell";
import { Mark } from "./components/shell/DoraMark";
import { useShell } from "./components/shell/ShellContext";
import { Approval, doingLabel, doneLabel } from "./components/Messages";
import { Markdown } from "./components/Markdown";
import { ErrorNote } from "./components/ErrorNote";
import { EmptyState, PageHeader, Skeleton, confirmAction, cx, toast, usePoll } from "./components/ui";
import { RunIcon } from "./AutopilotPage";
import { RunFindings } from "./components/RunFindings";
import { Lu } from "./icons";
import { navigate, replaceUrl, useRoute } from "./router";
import type { RunLogLine, RunSite, RunStep, RunView } from "./types";
import type { SpeedRunSummary } from "./speed";

/**
 * /runs/<taskId>?site=<siteId> - one Automation run, read like a CI run: its websites on the left (one job each), and
 * for the chosen one what waits for your review, the steps with their times, each step's log, and the report.
 * Runs work in the background; nothing here is a chat. "Open as chat" is there for when you want to talk to the agent.
 */

const STATE: Record<string, string> = { early: "Finished early", todo: "Not started", queued: "Queued", running: "Running", review: "Waiting for review", done: "Done", failed: "Failed", stopped: "Paused", skipped: "Skipped" };
const host = (url?: string) => (url ?? "").replace(/^https?:\/\//, "").replace(/\/$/, "");
const clock = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "");
const day = (iso?: string) => (iso ? new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
export function span(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
const took = (from?: string, to?: string) => (from ? span((to ? Date.parse(to) : Date.now()) - Date.parse(from)) : "");
/** The state a person cares about, from the session itself when it is newer than the board's last look. */
const stateOf = (s: RunSite): RunSite["state"] =>
  // paused by a person: it keeps any change waiting for review until it is resumed
  s.state === "stopped" || (s.jobStatus === "paused" && s.state !== "done" && s.state !== "failed") ? "stopped"
    : s.approvals.length ? "review"
    : (s.jobStatus === "running" || s.jobStatus === "queued") && (s.state === "review" || s.state === "running") ? "running"
    : s.jobStatus === "completed" && (s.state === "review" || s.state === "running") ? "done"
    : s.jobStatus === "failed" && (s.state === "review" || s.state === "running") ? "failed"
    : s.state;
const isLive = (s: RunSite) => { const st = stateOf(s); return st === "running" || st === "queued"; };

/** How far a website's run is: its steps ticked off (a finished run is 100% whatever its list says). */
/**
 * The board calls a website "done" when the agent stops, even if it stopped at step 2 of 4. That is not done: it
 * finished early, and the page says so (amber, the real share of steps, the steps left "Not done").
 */
const early = (s: RunSite) => stateOf(s) === "done" && s.steps.length > 0 && s.steps.some((x) => x.status !== "completed" && x.status !== "cancelled");
/** The state to draw: the board's, or "early". */
const look = (s: RunSite): string => (early(s) ? "early" : stateOf(s));

/** How far a website's run is: the share of its steps ticked off (100% only when every step is). */
function progressOf(s: RunSite) {
  const total = s.steps.length;
  const done = s.steps.filter((x) => x.status === "completed" || x.status === "cancelled").length;
  const pct = total ? Math.round((done / total) * 100) : stateOf(s) === "done" ? 100 : 0;
  return { done, total, pct };
}

function SiteIcon({ s }: { s: RunSite }) {
  return early(s) ? <Lu.TriangleAlert size={13} /> : <RunIcon state={stateOf(s)} />;
}

/** A thin bar in the colour of the state: blue working, amber waiting for you, green done, red failed. */
function RunBar({ pct, state, label }: { pct: number; state: string; label: string }) {
  return (
    <span className={cx("run-bar", state)} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <span style={{ width: `${pct}%` }} />
    </span>
  );
}

export default function RunPage() {
  const shell = useShell();
  const route = useRoute();
  const taskId = route.path.split("/")[2] ?? "";
  const [deploy, setDeploy] = useState<RunSite | null>(null);
  const [view, setView] = useState<RunView | null>(null);
  const [error, setError] = useState("");
  const params = new URLSearchParams(route.search);
  const picked = params.get("site") ?? "";
  const stepIndex = Number(params.get("step") ?? -1);
  const pick = (siteId = "", step = -1) => replaceUrl("/runs/" + encodeURIComponent(taskId) +
    (siteId ? "?site=" + encodeURIComponent(siteId) + (step >= 0 ? "&step=" + step : "") : ""));

  const load = useCallback(async () => {
    try { setView(await api.autopilotRun(taskId)); setError(""); }
    catch (e) { setError((e as Error).message); }
  }, [taskId]);
  useEffect(() => { setView(null); void load(); }, [load]);
  const live = !!view?.sites.some(isLive);
  usePoll(() => { void load(); }, live ? 3_000 : 15_000, [live, load]);

  // the site in the address, else the first that needs you, else the first
  const site = useMemo(() => {
    if (!view) return undefined;
    return view.sites.find((s) => s.siteId === picked)
      ?? view.sites.find((s) => s.approvals.length) ?? view.sites.find((s) => s.state === "failed") ?? view.sites.find(isLive) ?? view.sites[0];
  }, [view, picked]);
  const after = async (p: Promise<unknown>, ok: string) => {
    try { await p; toast.success(ok); } catch (e) { toast.error((e as Error).message); }
    void load(); shell.refreshJobs();
  };
  const waiting = view?.sites.reduce((n, s) => n + (stateOf(s) === "stopped" ? 0 : s.approvals.length), 0) ?? 0; // a paused site keeps its review for later
  const running = view?.sites.filter(isLive).length ?? 0;

  if (error && !view) return (
    <AppShell active="autopilot"><div className="page route-enter">
      <EmptyState icon={<Lu.CircleAlert size={22} />} title="This run could not be opened" description={error}
        action={<a className="btn" href="/autopilot"><Lu.ArrowRight size={15} />Back to Automation</a>} />
    </div></AppShell>
  );

  // The schedule can change after a run. Read the saved checklist, never
  // the current schedule, when there was no timestamped agent plan.
  const checklist = view?.task.detail?.startsWith("AMC ROUTINE CHECKLIST")
    ? Array.from(view.task.detail.split("\n\n")[0].matchAll(/^\d+\. ([^:\n]+):/gm), m => m[1]) : [];
  const actions = (s: RunSite) => s.steps.length ? s.steps : checklist.map(content => ({content, status:"shared log"}));
  const deployable = view?.sites.length && view.sites.every(s => look(s) === "done" && !s.approvals.length)
    ? view.sites.filter(s => s.changes > 0) : [];
  const counts = view ? {
    done: view.sites.filter((s) => s.state === "done" && !early(s)).length,
    early: view.sites.filter(early).length,
    failed: view.sites.filter((s) => s.state === "failed").length,
    review: view.sites.filter((s) => s.approvals.length).length,
  } : null;
  const started = view?.sites.map((s) => s.startedAt).filter(Boolean).sort()[0] ?? view?.task.createdAt;
  // the whole run: every website's share of its steps, averaged
  const overall = view?.sites.length ? Math.round(view.sites.reduce((n, x) => n + progressOf(x).pct, 0) / view.sites.length) : 0;
  const overallState = !view ? "running" : counts?.failed ? "failed" : counts?.review ? "review" : running ? "running" : counts?.early ? "early" : overall === 100 ? "done" : "todo";
  const ended = view && !running ? view.sites.map((s) => s.finishedAt).filter(Boolean).sort().at(-1) : undefined;

  return (
    <AppShell active="autopilot">
      <div className="page wide route-enter run-page">
        <a className="run-back" href="/autopilot"><Lu.ArrowRight size={14} className="flip" />Automation</a>
        <PageHeader title={view ? view.task.title.replace(/\s*\(([^)]+)\)\s*$/, " · $1") : "Run"}
          description={view && counts ? (
            <span className="run-sum">
              <span className="num">{view.sites.length} website{view.sites.length === 1 ? "" : "s"}</span>
              <span>Started {day(started)}</span>
              {running ? <span className="num">{running} running · {took(started)}</span> : ended ? <span className="num">Took {took(started, ended)}</span> : null}
              {counts.done > 0 && <span className="run-sum-ok num">{counts.done} done</span>}
              {counts.review > 0 && <span className="run-sum-warn num">{counts.review} waiting for review</span>}
              {counts.early > 0 && <span className="run-sum-warn num">{counts.early} finished early</span>}
              {counts.failed > 0 && <span className="run-sum-bad num">{counts.failed} failed</span>}
            </span>
          ) : "Loading"}
          actions={view && <>
            {waiting > 0 && <button type="button" className="btn primary" onClick={async () => {
              if (!(await confirmAction({ title: `Approve all ${waiting} change${waiting === 1 ? "" : "s"}?`, description: "Every change waiting in this run goes ahead on its website. Each one is kept in the site's history and can be reverted.", confirmLabel: "Approve all" }))) return;
              void after(api.autopilotApproveRun(taskId), "Approved; the run continues");
            }}><Lu.CircleCheck size={15} />Approve all <span className="num">{waiting}</span></button>}
            <RunControls view={view} taskId={taskId} after={after} />
          </>} />

        {view && (
          <div className="run-overall">
            <div className="run-overall-head"><span>Overall run progress</span><b className="num">{overall}%</b></div>
            <RunBar pct={overall} state={overallState} label="Progress of the whole run" />
          </div>
        )}
        {deployable.length > 0 && <div className="run-release">
          <div><b>AI changes ready for review</b><small>Deployment includes all pending drafts on the selected website.</small></div>
          {deployable.map(s => <button className="btn primary sm" key={s.siteId} onClick={()=>setDeploy(s)}>Deploy · {s.siteName}</button>)}
        </div>}
        {deploy && deployable.some(s=>s.siteId === deploy.siteId) && <DeployDialog key={deploy.siteId}
          siteId={deploy.siteId} siteName={deploy.siteName} onClose={()=>setDeploy(null)} onDeployed={()=>void load()}/>}
        {!view ? <div className="run-grid"><Skeleton className="run-jobs-skel" /><Skeleton className="run-detail-skel" /></div> : (
          <div className={cx("run-grid", picked && site && "show-logs")}>
            {picked && site && <nav className="action-stack" aria-label="Run actions">
              <button onClick={()=>pick()}><Lu.ArrowRight className="flip" size={14}/>All websites</button>
              {view.sites.map(s => <div key={s.siteId}>
                <button className="stack-site" aria-pressed={s.siteId===picked && stepIndex<0} onClick={()=>pick(s.siteId)}>
                  <SiteIcon s={s}/>{s.siteName}
                </button>
                {s.siteId === picked && <>
                  <button aria-pressed={stepIndex<0} onClick={()=>pick(s.siteId)}><Lu.ScrollText size={14}/>All logs</button>
                  {actions(s).map((step,i)=><button key={i} aria-pressed={stepIndex===i} onClick={()=>pick(s.siteId,i)}>
                    <span className={"step-marker "+step.status}/>{step.content}
                  </button>)}
                </>}
              </div>)}
            </nav>}
            {!picked || !site ? <section className="flow-overview">
              {view.task.preflight && <details className="flow-checks">
                <summary>Preflight · {view.task.preflight.status}</summary>
                {view.task.preflight.checks.map(check => <p key={check.id}><b>{check.label}</b> · {check.detail} {check.fix}</p>)}
              </details>}
              <div className="flow-map">
                <header className="lane-head"><b>Website</b><b>Actions &amp; logs</b></header>
                {view.sites.map(s => <div className="flow-lane" key={s.siteId}>
                  <button onClick={() => pick(s.siteId)}><span className={cx("run-chip",look(s))}><SiteIcon s={s}/>{STATE[look(s)]}</span><b>{s.siteName}</b></button>
                  <div className="lane-actions">
                  {!actions(s).length && <button onClick={() => pick(s.siteId,0)}>
                    <small>{s.log.length} log {s.log.length === 1 ? "entry" : "entries"}</small>
                    <b>Run log <Lu.ArrowRight size={13}/></b>
                  </button>}
                  {actions(s).map((step,i) => <button key={i} onClick={() => pick(s.siteId,i)}>
                    <small className={"flow-state "+step.status}>Step {i+1} · {step.status.replaceAll("_"," ")}</small>
                    <span>{step.content}</span>
                  </button>)}
                  {actions(s).length>0 && <button className="lane-log" onClick={()=>pick(s.siteId)}><Lu.ScrollText size={15}/>All logs</button>}
                  </div>
                </div>)}
                {!view.sites.length && <p>No website runs yet.</p>}
              </div>
            </section> : <SiteRun shared={site.steps.length ? undefined : checklist[stepIndex]} initialStep={stepIndex} key={site.siteId} taskId={taskId} s={site} onChanged={load} after={after} />}
          </div>
        )}
      </div>
    </AppShell>
  );
}

function SiteRun({ taskId, s, onChanged, after, initialStep, shared }: { shared?: string; initialStep: number; taskId: string; s: RunSite; onChanged: () => void; after: (p: Promise<unknown>, ok: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const st = stateOf(s);
  const [search,setSearch] = useState("");
  const term = search.trim().toLowerCase();
  useEffect(() => { setSearch(""); }, [initialStep]);
  const steps: RunStep[] = s.steps.length ? s.steps
    : [{ content: "Run log", status: isLive(s) ? "in_progress" : st === "done" ? "completed" : st === "failed" ? "failed" : st === "skipped" ? "skipped" : "pending", startedAt: s.startedAt, endedAt: isLive(s) ? undefined : s.finishedAt }];
  const answer = async (approvalId: string, approved: boolean, reason?: string) => {
    if (!s.jobId) return;
    setBusy(true);
    try { await api.approve(s.jobId, approvalId, approved, reason); toast.success(approved ? "Approved; the run continues" : "Rejected; the agent moves on"); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); onChanged(); }
  };
  const selected = shared ? undefined : steps[initialStep];
  const scoped = selected ? logFor(s.log, steps, initialStep) : s.log;
  const title = s.siteName + " · " + (shared ? shared+" (shared log)" : selected?.content ?? "All logs");
  const output = [
    selected?.error || (!selected && s.error),
    selected?.failedAction,
    ...scoped.map(formatRunLog)
  ].filter(Boolean).join("\n");
  const copy = async () => {
    try { await navigator.clipboard.writeText(output); toast.success("Logs copied"); }
    catch { toast.error("Clipboard unavailable. Select the log text to copy it."); }
  };
  return (
    <section className="run-detail" aria-label={s.siteName}>
      <header className="run-site run-card">
        <div className="run-site-name">
          <div className="run-site-line"><h2>{s.siteName}</h2><small className="mono">{host(s.siteUrl)}</small><span className={cx("run-chip", look(s))}><SiteIcon s={s} />{STATE[look(s)] ?? st}</span></div>
          {s.startedAt && <span className="run-site-time mono num">{clock(s.startedAt)}{s.finishedAt && !isLive(s) ? <> – {clock(s.finishedAt)}</> : null} · {took(s.startedAt, isLive(s) ? undefined : s.finishedAt)}</span>}
        </div>
        <span className="grow" />
        <button className="btn ghost sm" disabled={!output} onClick={()=>void copy()}><Lu.Copy size={14}/>Copy logs</button>
        <button className="btn sm" onClick={()=>openLogChat({site:s.siteId,job:s.jobId ?? "",title,text:output})}>
          <Lu.MessageCircle size={14}/>Open in chat
        </button>
        <SiteControls s={s} taskId={taskId} after={after} />
      </header>

      {(() => {
        const p = progressOf(s);
        const now = s.steps.findIndex((x) => x.status === "in_progress");
        return (
          early(s) ? (
            <div className="run-notice warn" role="status"><span className="run-notice-dot" aria-hidden="true" />
              <p>Stopped after <b className="num">{p.done} of {p.total}</b> steps — {firstError(s.log) ?? "the agent ended without finishing them. Its last words are in the report."}</p></div>
          ) : <div className="run-site-prog">
            <span className="num">
              {early(s) ? null
                : st === "done" ? (p.total ? `All ${p.total} steps done` : "Done")
                : p.total ? <>Step {now >= 0 ? now + 1 : Math.min(p.done + 1, p.total)} of {p.total}{now >= 0 ? `: ${s.steps[now].content}` : ""}</>
                : st === "todo" || st === "queued" ? "Not started" : "Starting"}
            </span>
            <b className="num">{p.pct}%</b>
          </div>
        );
      })()}

      {st === "stopped" && <p className="run-paused"><Lu.Pause size={14} />Paused{s.approvals.length ? <> with <span className="num">{s.approvals.length}</span> change{s.approvals.length === 1 ? "" : "s"} waiting for review</> : null}. Press Resume to carry on from here.</p>}

      {s.approvals.length > 0 && st !== "stopped" && (
        <div className="run-review" role="region" aria-label="Waiting for your review">
          <div className="run-review-head">
            <Lu.TriangleAlert size={16} />
            <div><b>Waiting for your review</b><p>The run is paused here. Approve to let each change go ahead, or reject it and the agent moves on to the next task. Nothing goes live until you decide.</p></div>
            {s.approvals.length > 1 && <button type="button" className="btn primary sm" disabled={busy}
              onClick={() => void after(api.autopilotApproveRun(taskId, s.siteId), `Approved ${s.approvals.length} changes`)}>Approve all <span className="num">{s.approvals.length}</span></button>}
          </div>
          <div className="run-review-list">
            {s.approvals.map((a) => (
              <Approval key={a.approvalId} busy={busy} onAnswer={(ok, reason) => void answer(a.approvalId, ok, reason)}
                item={{ kind: "approval", seq: a.seq ?? 0, approvalId: a.approvalId, tool: a.toolName, input: a.input, current: a.current }} />
            ))}
          </div>
        </div>
      )}

      {s.state === "failed" && s.error && <ErrorNote text={s.error} />}

      <section className="run-card run-steps-card" aria-label="Execution steps">
      {shared && <p className="flow-log-note">This run recorded one shared log for the website.</p>}
      <div className="flow-log-head"><h3>{shared ?? selected?.content ?? "All logs"} · {scoped.length}</h3>
        <label className="flow-search"><Lu.ScrollText size={15}/><input type="search" aria-label="Search logs" placeholder="Search logs" value={search} onChange={e => setSearch(e.target.value)}/></label>
      </div>
      <ol className="run-steps">
        {steps.map((step,i) => {
          if (selected && initialStep !== i) return null;
          const log = logFor(s.log, steps, i);
          const matchesStep = [shared,step.content,step.error,step.failedAction,step.status].join(" ").toLowerCase().includes(term);
          const lines = matchesStep ? log : log.filter(l => [l.tool,l.detail,l.text,l.kind].join(" ").toLowerCase().includes(term));
          if (!matchesStep && !lines.length) return null;
          return <Step key={initialStep+"-"+i+"-"+step.content} step={step} n={i+1} log={lines} ended={!isLive(s) && st !== "review" && st !== "stopped" ? s.finishedAt ?? "" : undefined}
            open={true} />;
        })}
      </ol>
      <p className="flow-none">No matching steps or logs.</p>
      </section>

      {(st !== "todo" && st !== "skipped") && <RunFindings s={s} live={isLive(s)} />}

      <div className="run-bottom">
        <SpeedCard s={s} />
        {!isLive(s) && s.result && (
          <section className="run-card run-report">
            <h3 className="run-card-title">Report</h3>
            <Markdown text={s.result} />
          </section>
        )}
      </div>
      {s.state === "todo" && <p className="cell-muted">This website has not started yet.</p>}
    </section>
  );
}

/** The log lines of step i: from its start to the next step's start (the first step also gets what came before). */
function logFor(log: RunLogLine[], steps: RunStep[], i: number): RunLogLine[] {
  if (steps.length === 1) return log;
  const from = i === 0 ? -Infinity : Date.parse(steps[i].startedAt ?? "") || Infinity;
  const nextStart = steps.slice(i + 1).map((s) => Date.parse(s.startedAt ?? "")).find((t) => Number.isFinite(t));
  const to = i === steps.length - 1 ? Infinity : (nextStart ?? Infinity);
  return log.filter((l) => { const t = Date.parse(l.ts); return t >= from && t < to; });
}

function Step({ step, n, log, open: openFirst, ended }: { step: RunStep; n: number; log: RunLogLine[]; open: boolean; /** set when the run is over: when it ended */ ended?: string }) {
  const [open, setOpen] = useState(openFirst);
  useEffect(() => { if (openFirst) setOpen(true); }, [openFirst]);
  // a step still "in progress" or "pending" in a run that is over was never finished
  const notDone = step.status === "notdone" || step.status === "skipped" || (ended !== undefined && (step.status === "in_progress" || step.status === "pending"));
  const st = step.status === "failed" ? "failed" : notDone ? "notdone" : step.status;
  const errors = log.filter((l) => l.kind === "error" || (l.kind === "tool" && l.ok === false)).length;
  const failed = errors > 0 || st === "failed";
  return (
    <li id={"flow-step-" + (n-1)} className={cx("run-step", st, open && "open")}>
      <button type="button" className="run-step-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="run-step-ico" aria-hidden="true">
          {failed && st !== "in_progress" ? <Lu.CircleAlert size={16} className="run-step-bad" /> : st === "completed" ? <Lu.CircleCheck size={16} /> : st === "in_progress" ? <span className="spin xs" /> : st === "cancelled" || st === "notdone" ? <Lu.Square size={13} /> : <Lu.CircleDashed size={16} />}
        </span>
        <span className="run-step-n num">{n}</span>
        <span className="run-step-text">{step.content}</span>
        {st === "failed" ? <span className="badge badge-danger">Failed here</span> : failed && <span className="badge badge-danger num">{errors} error{errors === 1 ? "" : "s"}</span>}
        <span className="run-step-time num">{notDone ? <span className="run-step-notdone">{step.status === "skipped" ? "Not reached" : "Not done"}</span> : step.startedAt ? <span title={`Started ${clock(step.startedAt)}`}>{took(step.startedAt, st === "in_progress" ? undefined : step.endedAt)}</span> : st === "pending" ? "Waiting" : ""}</span>
        <Lu.ChevronDown size={15} className="run-step-caret" />
      </button>
      {st === "failed" && (step.error || step.failedAction) && (
        <div className="run-step-fail" role="alert">
          {step.failedAction && <p><b>Action that failed:</b> <span className="mono">{step.failedAction}</span></p>}
          {step.error && <p><b>Why the run stopped:</b> {step.error}</p>}
        </div>
      )}
      {open && (
        <div className="run-log" role="log" aria-label={`Log of step ${n}`}>
          {log.length === 0 ? <p className="run-log-empty">{st === "pending" ? "Starts after the steps above." : "No activity recorded for this step."}</p>
            : log.map((l) => <LogLine key={l.seq} l={l} />)}
        </div>
      )}
    </li>
  );
}

function LogLine({ l }: { l: RunLogLine }) {
  const [more, setMore] = useState(true);
  const t = <time className="run-log-t num">{clock(l.ts)}</time>;
  if (l.kind === "tool") return (
    <div className={cx("run-log-line", l.running ? "is-running" : l.ok === false ? "is-bad" : "is-ok")}>
      {t}
      <span className="run-log-mark" aria-hidden="true">{l.running ? <span className="spin xs" /> : l.ok === false ? <Lu.CircleAlert size={13} /> : <Lu.CircleCheck size={13} />}</span>
      <span className="run-log-what">
        {l.running ? doingLabel(l.tool ?? "") : doneLabel(l.tool ?? "")}{l.detail && <span className="mono run-log-detail"> {l.detail}</span>}
        {l.text && (more || l.ok === false) && <span className="run-log-out">{l.text}</span>}
        {!l.text && l.ok === false && <span className="run-log-out muted">No reason was recorded for this run (runs from now on keep it).</span>}
      </span>
      {l.text && l.ok !== false && <button type="button" className="run-log-more" onClick={() => setMore((m) => !m)}>{more ? "Less" : "Output"}</button>}
      {l.ms != null && <span className="run-log-ms num">{span(l.ms) || "<1s"}</span>}
    </div>
  );
  if (l.kind === "text") return <div className="run-log-line is-say">{t}<span className="run-log-mark" aria-hidden="true"><Mark size={13} mono /></span><span className="run-log-what">{(l.text ?? "").replace(/\*\*|__|`/g, "")}</span></div>;
  if (l.kind === "approval") return <div className="run-log-line is-ask">{t}<span className="run-log-mark" aria-hidden="true"><Lu.TriangleAlert size={13} /></span><span className="run-log-what">Asked for approval: {doingLabel(l.tool ?? "")}{l.detail && <span className="mono run-log-detail"> {l.detail}</span>}</span></div>;
  if (l.kind === "answer") return <div className={cx("run-log-line", l.ok ? "is-ok" : "is-bad")}>{t}<span className="run-log-mark" aria-hidden="true">{l.ok ? <Lu.CircleCheck size={13} /> : <Lu.CircleAlert size={13} />}</span><span className="run-log-what">{l.ok ? "Approved" : "Rejected"}{l.text ? ` · ${l.text}` : ""}</span></div>;
  if (l.kind === "error") return <div className="run-log-line is-bad">{t}<span className="run-log-mark" aria-hidden="true"><Lu.CircleAlert size={13} /></span><span className="run-log-what">{l.text}</span></div>;
  const words: Record<string, string> = { completed: "Finished", failed: "Stopped with an error", paused: "Paused", waiting_approval: "Waiting for review", stopped: "Stopped" };
  return <div className="run-log-line is-status">{t}<span className="run-log-mark" aria-hidden="true"><Lu.Activity size={13} /></span><span className="run-log-what">{words[l.text ?? ""] ?? l.text}{l.detail ? ` · ${l.detail}` : ""}</span></div>;
}

type After = (p: Promise<unknown>, ok: string) => Promise<void>;

/**
 * What can be done to one website's run. Pause keeps its session where it is (nothing is undone); Resume and Retry
 * continue from that point; Run again starts a finished website from the beginning.
 */
function SiteControls({ s, taskId, after }: { s: RunSite; taskId: string; after: After }) {
  const st = stateOf(s);
  const one = { siteIds: [s.siteId] };
  if (st === "running" || st === "queued" || (st === "review" && s.approvals.length))
    return <button type="button" className="btn sm" onClick={() => void after(api.stopTask(taskId, one), `Pausing ${s.siteName}`)}><Lu.Pause size={13} />Pause</button>;
  if (st === "stopped")
    return <button type="button" className="btn primary sm" onClick={() => void after(api.startTask(taskId, one), `Resuming ${s.siteName}`)}><Lu.CirclePlay size={14} />Resume</button>;
  if (st === "failed")
    return <button type="button" className="btn primary sm" onClick={() => void after(api.startTask(taskId, one), `Retrying ${s.siteName}`)}><Lu.RefreshCw size={14} />Retry</button>;
  if (st === "done")
    return <button type="button" className="btn sm" onClick={() => void after(api.startTask(taskId, { ...one, again: true }), `Running ${s.siteName} again`)}><Lu.RefreshCw size={14} />Run again</button>;
  if (st === "todo" || st === "skipped")
    return <button type="button" className="btn primary sm" onClick={() => void after(api.startTask(taskId, one), `Starting ${s.siteName}`)}><Lu.CirclePlay size={14} />Start</button>;
  return null;
}

/** The whole run: pause what is going, resume what was paused, retry what failed, or start the routine again. */
function RunControls({ view, taskId, after }: { view: RunView; taskId: string; after: After }) {
  const ids = (f: (s: RunSite) => boolean) => view.sites.filter(f).map((s) => s.siteId);
  const live = ids((s) => { const st = stateOf(s); return st === "running" || st === "queued" || st === "review"; });
  const paused = ids((s) => stateOf(s) === "stopped");
  const failed = ids((s) => stateOf(s) === "failed");
  const todo = ids((s) => stateOf(s) === "todo" || stateOf(s) === "skipped");
  const finished = !live.length && !paused.length && !todo.length;
  return <>
    {live.length > 0 && <button type="button" className="btn" onClick={async () => {
      if (!(await confirmAction({ title: "Pause this run?", description: "Every website stops after its current step and keeps its place. Nothing done is undone; press Resume to carry on, or leave it paused to stop here.", confirmLabel: "Pause" }))) return;
      void after(api.stopTask(taskId, { siteIds: live }), "Pausing the run");
    }}><Lu.Pause size={14} />Pause run</button>}
    {paused.length > 0 && <button type="button" className="btn primary" onClick={() => void after(api.startTask(taskId, { siteIds: paused }), "Resuming")}><Lu.CirclePlay size={15} />Resume <span className="num">{paused.length}</span></button>}
    {todo.length > 0 && <button type="button" className="btn primary" onClick={() => void after(api.startTask(taskId, { siteIds: todo }), "Starting")}><Lu.CirclePlay size={15} />Start <span className="num">{todo.length}</span></button>}
    {failed.length > 0 && <button type="button" className="btn" onClick={() => void after(api.startTask(taskId, { siteIds: failed }), "Retrying the failed websites")}><Lu.RefreshCw size={14} />Retry failed <span className="num">{failed.length}</span></button>}
    {finished && view.task.routineId && <button type="button" className="btn" onClick={async () => {
      try { const t = await api.runRoutine(view.task.routineId!); toast.success("New run started"); navigate(`/runs/${encodeURIComponent(t.id)}`); }
      catch (e) { toast.error((e as Error).message); }
    }}><Lu.CirclePlay size={15} />Run routine again</button>}
  </>;
}

/** The first thing that went wrong in a website's run, in words: the reason the run stopped early. */
function firstError(log: RunLogLine[]): string | undefined {
  const l = log.find((x) => (x.kind === "tool" && x.ok === false && x.text) || x.kind === "error");
  if (!l) return undefined;
  return l.kind === "tool" ? `${doneLabel(l.tool ?? "").replace(/^Updated/, "Updating")}${l.detail ? ` ${l.detail.split("/")[0]}` : ""} failed: ${l.text}` : l.text;
}

/**
 * The website's speed during this run, from its own speed history: the first test at or after the run started and
 * the last one before it ended (or the last test before the run, when it only tested once).
 */
function SpeedCard({ s }: { s: RunSite }) {
  const [runs, setRuns] = useState<SpeedRunSummary[] | null>(null);
  useEffect(() => { api.speedHistory(s.siteId).then((r) => setRuns(r.runs ?? []), () => setRuns([])); }, [s.siteId, s.finishedAt, s.steps.length]);
  if (!runs || !s.startedAt) return null;
  const from = Date.parse(s.startedAt), to = s.finishedAt && !isLive(s) ? Date.parse(s.finishedAt) + 60_000 : Date.now();
  const done = runs.filter((r) => r.status === "done").sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const inRun = done.filter((r) => { const t = Date.parse(r.startedAt); return t >= from - 60_000 && t <= to; });
  if (!inRun.length) return null;
  const after = inRun.at(-1)!;
  const before = inRun.length > 1 ? inRun[0] : [...done].reverse().find((r) => Date.parse(r.startedAt) < from - 60_000);
  const score = (r: SpeedRunSummary | undefined, d: "mobile" | "desktop") => r?.scores.find((x) => x.device === d)?.performance ?? null;
  const row = (label: string, d: "mobile" | "desktop") => {
    const a = score(before, d), b = score(after, d);
    if (b === null) return null;
    const delta = a === null ? 0 : b - a;
    return (
      <div className="run-speed-row">
        <div className="run-speed-head"><span>{label}</span><span className="mono num">{a !== null && <>{a} → </>}<b className={cx(delta > 0 && "up", delta < 0 && "down")}>{b}</b></span></div>
        {a !== null && <span className="run-speed-bar before"><span style={{ width: `${a}%` }} /></span>}
        <span className={cx("run-speed-bar", delta < -3 ? "down" : "after")}><span style={{ width: `${b}%` }} /></span>
      </div>
    );
  };
  return (
    <section className="run-card run-speed">
      <div className="run-card-title-row"><h3 className="run-card-title">Speed</h3><span className="mono">measured {clock(after.finishedAt ?? after.startedAt)}</span></div>
      {row("Phone", "mobile")}
      {row("Desktop", "desktop")}
      {!before && <p className="cell-muted">One test in this run, so nothing to compare with yet.</p>}
    </section>
  );
}
