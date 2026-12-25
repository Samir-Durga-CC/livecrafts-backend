import { useCallback, useEffect, useMemo, useState } from "react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { api } from "./api";
import { AppShell } from "./components/shell/AppShell";
import { Mark } from "./components/shell/DoraMark";
import { SiteGlyph } from "./components/shell/Shell";
import { useShell } from "./components/shell/ShellContext";
import { Approval, doingLabel, doneLabel } from "./components/Messages";
import { Markdown } from "./components/Markdown";
import { ErrorNote } from "./components/ErrorNote";
import { DeployDialog } from "./components/DeployDialog";
import { useModelChoice } from "./components/ModelPicker";
import { RunFindings } from "./components/RunFindings";
import { EmptyState, PageHeader, Skeleton, confirmAction, cx, toast, usePoll } from "./components/ui";
import { Icon, Lu } from "./icons";
import { formatRunLog, openLogChat } from "./runLogs";
import { navigate, replaceUrl, useRoute } from "./router";
import type { RunLogLine, RunSite, RunStep, RunView } from "./types";
import type { SpeedRunSummary } from "./speed";
import { LOOK_WORD, LookIcon, isBad, isMoving, runNumber, sharedFailure, siteLook, siteState, span, type Look } from "./automation/status";

export { span };

/**
 * /runs/<taskId>?site=<siteId>[&step=<n>][&job=deploy] - one Automation run.
 *
 *   All websites  the run's progress per website, what it left for you (updates ready to deploy, failures), and per
 *                 website its steps as chips; Deploy all ready, Re-run failed, Ask DORA
 *   A website     its steps with their timed logs (all, or one step), what it prepared, the report; Deploy, Ask DORA
 *                 (that website's chat opens beside the page), Re-run
 *   Its deploy    the deploy job of a website: its own steps and log
 *
 * A standard run never asks for approval while it runs: the person decides at the end. AI runs keep their review panel.
 */

const host = (url?: string) => (url ?? "").replace(/^https?:\/\//, "").replace(/\/$/, "");
const clock = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "");
const day = (iso?: string) => (iso ? new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const took = (from?: string, to?: string) => (from ? span((to ? Date.parse(to) : Date.now()) - Date.parse(from)) : "");
/** The website's own checks still running (not its deploy). */
const checking = (s: RunSite) => { const st = siteState(s); return st === "running" || st === "queued"; };
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** How far a website is: the share of its steps ticked off; a website that finished, however it ended, is 100%. */
function progressOf(s: RunSite) {
  const total = s.steps.length;
  const done = s.steps.filter((x) => x.status === "completed" || x.status === "cancelled").length;
  const over = !checking(s) && s.state !== "todo";
  const pct = over ? 100 : total ? Math.round((done / total) * 100) : 0;
  return { done, total, pct };
}

type After = (p: Promise<unknown>, ok: string) => Promise<void>;
type Actions = { taskId: string; latest: boolean; after: After; askDora: (s: RunSite) => void; openFix: (s: RunSite) => void; deployOne: (s: RunSite) => void };

export default function RunPage() {
  const shell = useShell();
  const route = useRoute();
  const [model] = useModelChoice();
  const taskId = route.path.split("/")[2] ?? "";
  const [view, setView] = useState<RunView | null>(null);
  const [error, setError] = useState("");
  const params = new URLSearchParams(route.search);
  const picked = params.get("site") ?? "";
  const stepIndex = Number(params.get("step") ?? -1);
  const onDeploy = params.get("job") === "deploy";
  const pick = (siteId = "", step = -1, job = "") => replaceUrl("/runs/" + encodeURIComponent(taskId) +
    (siteId ? "?site=" + encodeURIComponent(siteId) + (step >= 0 ? "&step=" + step : "") + (job ? "&job=" + job : "") : ""));

  const load = useCallback(async () => {
    try { setView(await api.autopilotRun(taskId)); setError(""); }
    catch (e) { setError((e as Error).message); }
  }, [taskId]);
  useEffect(() => { setView(null); void load(); }, [load]);
  const moving = !!view && (view.sites.some((s) => isMoving(siteLook(s))) || view.task.preflight?.status === "checking");
  usePoll(() => { void load(); }, moving ? 3_000 : 15_000, [moving, load]);

  const after: After = async (p, ok) => {
    try { await p; toast.success(ok); } catch (e) { toast.error((e as Error).message); }
    void load(); shell.refreshJobs();
  };
  const askDora = async (s: RunSite) => {
    try {
      const r = await api.autopilotAskDora(taskId, s.siteId, model ?? undefined);
      shell.openSitePanel({ siteId: s.siteId, jobId: r.jobId });
      shell.refreshJobs();
      if (!r.reused) toast.success(`DORA is looking at ${s.siteName}`);
      void load();
    } catch (e) { toast.error((e as Error).message); }
  };
  const openFix = (s: RunSite) => s.fix && shell.openSitePanel({ siteId: s.siteId, jobId: s.fix.jobId });
  const deployOne = async (s: RunSite) => {
    const n = s.outcome?.ready?.length ?? 0;
    if (!(await confirmAction({ title: `Deploy ${plural(n, "update")} on ${s.siteName}?`, description: "One at a time with a backup. An update that breaks the site is rolled back at once, then the site is checked again.", confirmLabel: "Deploy" }))) return;
    await after(api.autopilotDeploy(taskId, s.siteId), `Deploying on ${s.siteName}`);
  };

  const site = useMemo(() => view?.sites.find((s) => s.siteId === picked), [view, picked]);

  if (error && !view) return (
    <AppShell active="autopilot"><div className="page route-enter">
      <EmptyState icon={<Lu.CircleAlert size={22} />} title="This run could not be opened" description={error}
        action={<a className="btn" href="/autopilot"><Lu.ArrowRight size={15} />Back to Automation</a>} />
    </div></AppShell>
  );

  const looks = view?.sites.map((s) => ({ s, l: siteLook(s) })) ?? [];
  const of = (...ls: Look[]) => looks.filter((x) => ls.includes(x.l)).map((x) => x.s);
  const ready = of("ready"), failed = looks.filter((x) => isBad(x.l)).map((x) => x.s);
  const updates = ready.reduce((n, s) => n + (s.outcome?.ready?.length ?? 0), 0);
  const running = of("running", "queued", "deploying").length;
  const latest = view?.task.latest !== false;
  const standard = !!view?.task.standard;
  const shared = view ? sharedFailure(view.sites) : undefined;
  const waiting = view?.sites.reduce((n, s) => n + (siteState(s) === "stopped" ? 0 : s.approvals.length), 0) ?? 0;
  const started = view?.sites.map((s) => s.startedAt).filter(Boolean).sort()[0] ?? view?.task.createdAt;
  const ended = view && !running ? view.sites.flatMap((s) => [s.finishedAt, s.deploy?.finishedAt]).filter(Boolean).sort().at(-1) : undefined;
  const overall = view?.sites.length ? Math.round(view.sites.reduce((n, x) => n + progressOf(x).pct, 0) / view.sites.length) : 0;
  const name = view ? view.task.title.replace(/\s*\(([^)]+)\)\s*$/, " · $1") : "Run";
  const actions: Actions = { taskId, latest, after, askDora, openFix, deployOne };

  const deployAll = async () => {
    if (!(await confirmAction({ title: `Deploy ${plural(updates, "update")} on ${plural(ready.length, "website")}?`,
      description: "Each website gets a deploy job: the updates go on one at a time with a backup, one that breaks the site is rolled back at once, then the site is checked again.", confirmLabel: "Deploy all" }))) return;
    await after(api.autopilotDeploy(taskId), `Deploying on ${plural(ready.length, "website")}`);
  };
  const askAll = () => shell.openCentral({ fresh: true, prompt: [
    `The routine run "${name}" ${view ? runNumber(view.task.key) : ""} failed on ${failed.length} websites:`,
    ...failed.map((s) => `- ${s.siteName}: ${(s.error ?? "failed").replace(/\s+/g, " ").slice(0, 200)}`),
    "Start a thread on each of these websites to find out why and fix it. When a fix is in, re-run only that website with rerun_routine.",
  ].join("\n") });

  return (
    <AppShell active="autopilot">
      <div className="page wide route-enter run-page">
        <a className="run-back" href={view?.task.routineId ? `/autopilot?routine=${encodeURIComponent(view.task.routineId)}` : "/autopilot"}><Lu.ArrowRight size={14} className="flip" />Automation</a>
        <PageHeader title={<>{name} {view && <span className="run-n num">{runNumber(view.task.key)}</span>}</>}
          description={view ? (
            <span className="run-sum">
              <span className={cx("run-mode", standard ? "std" : "ai")}>{standard ? "Standard · no AI" : view.task.approvalMode === "drafts" ? "Custom · drafts" : "AI"}</span>
              <span>{view.task.trigger?.kind === "schedule" ? "Scheduled" : `Run by ${view.task.trigger?.by ?? "someone"}`}</span>
              <span className="num">{plural(view.sites.length, "website")}</span>
              <span>Started {day(started)}</span>
              {running ? <span className="num">{running} running · {took(started)}</span> : ended ? <span className="num">Took {took(started, ended)}</span> : null}
              {of("done").length > 0 && <span className="run-sum-ok num">{of("done").length} passed</span>}
              {ready.length > 0 && <span className="run-sum-ready num">{ready.length} ready to deploy</span>}
              {of("deployed").length > 0 && <span className="run-sum-ok num">{of("deployed").length} deployed</span>}
              {of("topublish").length > 0 && <span className="run-sum-ready num">Post ready to publish</span>}
              {of("published").length > 0 && <span className="run-sum-ok num">Post published</span>}
              {of("discarded").length > 0 && <span className="run-sum num">Post discarded</span>}
              {of("review").length > 0 && <span className="run-sum-warn num">{of("review").length} waiting for review</span>}
              {of("early").length > 0 && <span className="run-sum-warn num">{of("early").length} finished early</span>}
              {failed.length > 0 && <span className="run-sum-bad num">{failed.length} failed</span>}
            </span>
          ) : "Loading"}
          actions={view && <RunControls view={view} taskId={taskId} after={after} ready={latest ? ready.length : 0} onDeployAll={deployAll} waiting={waiting} />} />

        {view && (
          <div className="run-overall run-overall-segs">
            <div className="run-overall-head"><span>{moving ? "Run progress" : "Overall run progress"}</span><b className="num">{overall}%</b></div>
            <div className="run-segs" role="group" aria-label="Progress per website">
              {looks.map(({ s, l }) => {
                const p = progressOf(s);
                return <button key={s.siteId} type="button" className={cx("run-seg", l)} onClick={() => pick(s.siteId)}
                  title={`${s.siteName} · ${LOOK_WORD[l]}${p.total ? ` · ${p.done}/${p.total} steps` : ""}`} aria-label={`${s.siteName}: ${LOOK_WORD[l]}`}>
                  <span className="run-seg-fill" style={{ width: `${p.pct}%` }} />
                </button>;
              })}
            </div>
          </div>
        )}

        {view?.task.preflight?.status === "checking" && <div className="run-notice info" role="status"><span className="spin xs" aria-hidden="true" /><p><b>Checking before the websites start.</b> The browser{standard ? "" : " and the AI agent"} must answer first.</p></div>}
        {view?.task.preflight?.status === "failed" && <div className="run-notice bad" role="alert"><Lu.CircleAlert size={16} /><p><b>The run did not start.</b> {view.task.preflight.checks.filter((c) => !c.ok).map((c) => `${c.label}: ${c.detail}`).join(" · ")}</p></div>}
        {view && !latest && (ready.length > 0) && <div className="run-notice" role="note"><Lu.Clock size={15} /><p>A newer run of this routine prepared its own updates. Deploy from that run.</p></div>}

        {view && !picked && (shared || failed.length > 1 || (ready.length > 0 && latest)) && <div className="run-callouts">
          {ready.length > 0 && latest && <section className="run-callout ready" aria-label="Ready to deploy">
            <span className="run-callout-ico" aria-hidden="true"><Icon.ArrowUp size={18} /></span>
            <div className="run-callout-text">
              <b className="num">{plural(ready.length, "website")} passed every check · {plural(updates, "update")} ready</b>
              <ul className="run-callout-list">
                {ready.map((s) => <li key={s.siteId}><button type="button" onClick={() => pick(s.siteId)}><SiteGlyph name={s.siteName} />{s.siteName}</button>
                  <span className="num">{(s.outcome?.ready ?? []).map((u) => `${u.name} ${u.to}`).join(" · ")}</span></li>)}
              </ul>
            </div>
            <button type="button" className="btn primary" onClick={() => void deployAll()}><Lu.ArrowUpRight size={15} />{ready.length > 1 ? "Deploy all ready" : "Deploy"}</button>
          </section>}
          {shared ? <section className="run-callout bad" aria-label="Every website failed the same way">
            <span className="run-callout-ico" aria-hidden="true"><Lu.CircleAlert size={18} /></span>
            <div className="run-callout-text"><b>Every website failed the same way</b><small>{shared.replace(/\s+/g, " ").slice(0, 220)}. That points at the network or the server, not the websites: run them all again.</small></div>
            <button type="button" className="btn" onClick={() => void after(api.autopilotRerun(taskId, { failed: true }), "Running every website again")}><Lu.RefreshCw size={14} />Re-run all</button>
          </section> : failed.length > 1 && <section className="run-callout bad" aria-label="Several websites failed">
            <span className="run-callout-ico" aria-hidden="true"><Lu.CircleAlert size={18} /></span>
            <div className="run-callout-text"><b className="num">{plural(failed.length, "website")} failed</b><small>Each for its own reason. DORA can open a chat on each website, fix it there, and re-run only that website.</small></div>
            <button type="button" className="btn" onClick={askAll}><Mark size={14} mono />Ask DORA about all</button>
          </section>}
        </div>}

        {!view ? <div className="run-grid"><Skeleton className="run-jobs-skel" /><Skeleton className="run-detail-skel" /></div> : (
          <div className={cx("run-grid", picked && site && "show-logs")}>
            {picked && site && <nav className="action-stack" aria-label="Websites and steps">
              <button onClick={() => pick()}><Lu.ArrowRight className="flip" size={14} />All websites</button>
              {looks.map(({ s, l }) => <div key={s.siteId}>
                <button className="stack-site" aria-pressed={s.siteId === picked && stepIndex < 0 && !onDeploy} onClick={() => pick(s.siteId)}>
                  <span className={cx("stack-ico", l)}><LookIcon look={l} /></span>{s.siteName}
                </button>
                {s.siteId === picked && <>
                  <button aria-pressed={stepIndex < 0 && !onDeploy} onClick={() => pick(s.siteId)}><Lu.ScrollText size={14} />All logs</button>
                  {s.steps.map((step, i) => <button key={i} aria-pressed={!onDeploy && stepIndex === i} onClick={() => pick(s.siteId, i)}>
                    <span className={"step-marker " + step.status} />{step.content}
                  </button>)}
                </>}
                {s.deploy && <button className={cx("stack-deploy", s.deploy.state)} aria-pressed={s.siteId === picked && onDeploy} onClick={() => pick(s.siteId, -1, "deploy")}>
                  <Lu.ArrowUpRight size={14} />Deploy<small>{s.deploy.state === "running" ? "running" : s.deploy.state}</small>
                </button>}
              </div>)}
            </nav>}
            {!picked || !site ? <Overview view={view} pick={pick} a={actions} />
              : onDeploy && site.deploy ? <DeployRun key={site.siteId + "-deploy"} s={site} a={actions} />
              : <SiteRun key={site.siteId} s={site} a={actions} standard={standard} initialStep={stepIndex} onChanged={load} onDeployJob={() => pick(site.siteId, -1, "deploy")} />}
          </div>
        )}
      </div>
    </AppShell>
  );
}

/** Every website as a lane: its state and what to do about it, then its steps as chips (and its deploy). */
function Overview({ view, pick, a }: { view: RunView; pick: (site?: string, step?: number, job?: string) => void; a: Actions }) {
  return (
    <section className="flow-overview">
      {view.sites.filter((s) => s.post).map((s) => <PostReview key={s.siteId} s={s} a={a} />)}
      {view.task.preflight && view.task.preflight.status !== "checking" && <details className="flow-checks">
        <summary><LookIcon look={view.task.preflight.status === "failed" ? "failed" : "done"} />Checks before start · {view.task.preflight.status}</summary>
        {view.task.preflight.checks.map((check) => <p key={check.id}><b>{check.label}</b> · {check.detail} {check.fix}</p>)}
      </details>}
      <div className="flow-map">
        <header className="lane-head"><b>Website</b><b>Steps &amp; logs</b></header>
        {view.sites.map((s) => {
          const l = siteLook(s);
          const p = progressOf(s);
          return <div className={cx("flow-lane", l)} key={s.siteId}>
            <div className="lane-site">
              <button type="button" className="lane-name" onClick={() => pick(s.siteId)}><SiteGlyph name={s.siteName} /><b>{s.siteName}</b></button>
              <span className={cx("run-chip", l)}><LookIcon look={l} />{LOOK_WORD[l]}</span>
              <small className="num">{p.total ? `${p.done}/${p.total} steps` : s.state === "todo" ? "Not started" : ""}{s.startedAt ? ` · ${took(s.startedAt, checking(s) ? undefined : s.finishedAt)}` : ""}{s.attempts > 1 ? ` · attempt ${s.attempts}` : ""}</small>
              <SiteActions s={s} l={l} a={a} compact />
            </div>
            <div className="lane-actions">
              {!s.steps.length && <button onClick={() => pick(s.siteId)}>
                <small>{plural(s.log.length, "log entry").replace("entrys", "entries")}</small>
                <b>{s.state === "todo" ? "Not started" : "Run log"} <Lu.ArrowRight size={13} /></b>
              </button>}
              {s.steps.map((step, i) => <button key={i} className={cx("lane-step", step.status)} onClick={() => pick(s.siteId, i)}>
                <small className={"flow-state " + step.status}>Step {i + 1} · {step.status === "cancelled" ? "not reached" : step.status.replaceAll("_", " ")}</small>
                <span>{step.content}</span>
              </button>)}
              {view.task.standard && s.steps.length > 0 && <button className={cx("lane-step lane-deploy", s.deploy?.state ?? (l === "ready" ? "ready" : "none"))}
                onClick={() => (s.deploy ? pick(s.siteId, -1, "deploy") : pick(s.siteId))}>
                <small className="flow-state">{s.deploy ? `Deploy · ${s.deploy.state === "running" ? "running" : s.deploy.state}` : l === "ready" ? "Deploy · waiting for you" : "Deploy · nothing to deploy"}</small>
                <span>{s.deploy ? plural(s.deploy.updates.length, "update") : l === "ready" ? plural(s.outcome?.ready?.length ?? 0, "update") : "—"}</span>
              </button>}
              {s.steps.length > 0 && <button className="lane-log" onClick={() => pick(s.siteId)}><Lu.ScrollText size={15} />All logs</button>}
            </div>
          </div>;
        })}
        {!view.sites.length && <p className="flow-empty">No website runs yet.</p>}
      </div>
    </section>
  );
}

/** What can be done to one website: Deploy (ready), Ask DORA and Re-run (failed), DORA's chat (asked), Re-run, Pause / Resume (AI runs). */
function SiteActions({ s, l, a, compact }: { s: RunSite; l: Look; a: Actions; compact?: boolean }) {
  const st = siteState(s);
  const bad = isBad(l);
  // DORA's chat is about this attempt; after a re-run failed again, Ask DORA sends the new failure into the same chat
  const fixNow = !!s.fix && s.fix.attempt === s.attempts;
  const rerun = () => void a.after(api.autopilotRerun(a.taskId, { siteIds: [s.siteId] }), `Running ${s.siteName} again`);
  const one = { siteIds: [s.siteId] };
  return (
    <span className={cx("run-acts", compact && "compact")}>
      {l === "ready" && a.latest && <button type="button" className="btn primary sm" onClick={() => a.deployOne(s)}><Lu.ArrowUpRight size={13} />Deploy</button>}
      {s.fix && (fixNow || !bad) && <button type="button" className="btn sm" onClick={() => a.openFix(s)} title="DORA's chat about this run">
        <Mark size={13} mono />{s.fix.status === "running" || s.fix.status === "queued" ? "Being fixed" : "DORA's chat"}</button>}
      {bad && !fixNow && <button type="button" className="btn sm" onClick={() => a.askDora(s)}><Mark size={13} mono />Ask DORA</button>}
      {(bad || (!compact && (l === "done" || l === "deployed" || l === "early" || l === "discarded" || (l === "ready" && !a.latest)))) &&
        <button type="button" className={cx("btn sm", compact && "ghost")} onClick={rerun}><Lu.RefreshCw size={13} />Re-run</button>}
      {!compact && (st === "running" || st === "queued" || (st === "review" && s.approvals.length > 0)) &&
        <button type="button" className="btn sm" onClick={() => void a.after(api.stopTask(a.taskId, one), `Pausing ${s.siteName}`)}><Lu.Pause size={13} />Pause</button>}
      {!compact && st === "stopped" && <button type="button" className="btn primary sm" onClick={() => void a.after(api.startTask(a.taskId, one), `Resuming ${s.siteName}`)}><Lu.CirclePlay size={14} />Resume</button>}
      {!compact && (st === "todo") && <button type="button" className="btn primary sm" onClick={() => void a.after(api.startTask(a.taskId, one), `Starting ${s.siteName}`)}><Lu.CirclePlay size={14} />Start</button>}
    </span>
  );
}

function SiteRun({ s, a, standard, initialStep, onChanged, onDeployJob }: { s: RunSite; a: Actions; standard: boolean; initialStep: number; onChanged: () => void; onDeployJob: () => void }) {
  const [busy, setBusy] = useState(false);
  const st = siteState(s);
  const l = siteLook(s);
  const run = checking(s);
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  useEffect(() => { setSearch(""); }, [initialStep]);
  const steps: RunStep[] = s.steps.length ? s.steps
    : [{ content: "Run log", status: run ? "in_progress" : st === "done" ? "completed" : st === "failed" ? "failed" : st === "skipped" ? "skipped" : "pending", startedAt: s.startedAt, endedAt: run ? undefined : s.finishedAt }];
  const answer = async (approvalId: string, approved: boolean, reason?: string) => {
    if (!s.jobId) return;
    setBusy(true);
    try { await api.approve(s.jobId, approvalId, approved, reason); toast.success(approved ? "Approved; the run continues" : "Rejected; the agent moves on"); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); onChanged(); }
  };
  const selected = steps[initialStep];
  const scoped = selected ? logFor(s.log, steps, initialStep) : s.log;
  const title = s.siteName + " · " + (selected?.content ?? "All logs");
  const output = [selected?.error || (!selected && s.error), selected?.failedAction, ...scoped.map(formatRunLog)].filter(Boolean).join("\n");
  const copy = async () => {
    try { await navigator.clipboard.writeText(output); toast.success("Logs copied"); }
    catch { toast.error("Clipboard unavailable. Select the log text to copy it."); }
  };
  const ready = s.outcome?.ready ?? [];
  const held = s.outcome?.held ?? [];
  const warnings = s.outcome?.warnings ?? [];
  const p = progressOf(s);
  const now = s.steps.findIndex((x) => x.status === "in_progress");
  const firstBad = steps.findIndex((x) => x.status === "failed");
  return (
    <section className="run-detail" aria-label={s.siteName}>
      <header className="run-site run-card">
        <div className="run-site-name">
          <div className="run-site-line"><h2>{s.siteName}</h2><a className="mono" href={s.siteUrl} target="_blank" rel="noreferrer">{host(s.siteUrl)}</a><span className={cx("run-chip", l)}><LookIcon look={l} />{LOOK_WORD[l]}</span></div>
          {s.startedAt && <span className="run-site-time mono num">{clock(s.startedAt)}{s.finishedAt && !run ? <> – {clock(s.finishedAt)}</> : null} · {took(s.startedAt, run ? undefined : s.finishedAt)}{s.attempts > 1 ? ` · attempt ${s.attempts}` : ""}</span>}
        </div>
        <span className="grow" />
        <SiteActions s={s} l={l} a={a} />
        <button className="btn ghost sm" disabled={!output} onClick={() => void copy()}><Lu.Copy size={14} />Copy logs</button>
        <Menu>
          <MenuTrigger className="icon-btn" aria-label={`More for ${s.siteName}`}><Icon.More size={17} /></MenuTrigger>
          <MenuContent align="end">
            <MenuItem onSelect={() => openLogChat({ site: s.siteId, job: s.jobId ?? "", title, text: output })}><Lu.MessageCircle size={15} />Send these logs to a chat</MenuItem>
            {s.jobId && <MenuItem onSelect={() => navigate(`/?site=${encodeURIComponent(s.siteId)}&job=${encodeURIComponent(s.jobId!)}`)}><Lu.ExternalLink size={15} />Open the session as a chat</MenuItem>}
            {s.deploy && <><MenuSeparator /><MenuItem onSelect={onDeployJob}><Lu.ArrowUpRight size={15} />Open the deploy job</MenuItem></>}
          </MenuContent>
        </Menu>
      </header>

      {l === "early" ? <div className="run-notice warn" role="status"><span className="run-notice-dot" aria-hidden="true" />
        <p>Stopped after <b className="num">{p.done} of {p.total}</b> steps: {firstError(s.log) ?? "the agent ended without finishing them. Its last words are in the report."}</p></div>
        : <div className="run-site-prog">
          <span className="num">
            {st === "done" ? (p.total ? `All ${p.total} steps done` : "Done")
              : st === "failed" ? (p.total ? `Stopped at step ${Math.max(1, firstBad + 1)} of ${p.total}` : "Failed")
              : st === "skipped" ? "Skipped: nothing ran"
              : p.total ? <>Step {now >= 0 ? now + 1 : Math.min(p.done + 1, p.total)} of {p.total}{now >= 0 ? `: ${s.steps[now].content}` : ""}</>
              : st === "todo" || st === "queued" ? "Not started" : "Starting"}
          </span>
          <b className="num">{p.pct}%</b>
        </div>}

      {st === "stopped" && <p className="run-paused"><Lu.Pause size={14} />Paused{s.approvals.length ? <> with <span className="num">{s.approvals.length}</span> change{s.approvals.length === 1 ? "" : "s"} waiting for review</> : null}. Press Resume to carry on from here.</p>}

      {(st === "failed" || st === "skipped") && (s.error || st === "skipped") && <div className="run-fix">
        {s.error && <ErrorNote text={s.error} />}
        <div className="run-fix-bar">
          <span className="run-fix-mark" aria-hidden="true"><Mark size={18} /></span>
          <p>{s.fix && s.fix.attempt === s.attempts
            ? <><b>DORA is on it</b> in {s.siteName}'s chat. When it says the fix is in, re-run this website.</>
            : <><b>DORA can fix this on {s.siteName}.</b> It opens that website's chat with this failure and its log, fixes it there as drafts where it can, and tells you when to re-run.</>}</p>
          <SiteActions s={s} l={l} a={a} compact />
        </div>
      </div>}

      {s.deploy?.state === "running" && <div className="run-notice info" role="status"><span className="spin xs" aria-hidden="true" /><p><b>Deploying {plural(s.deploy.updates.length, "update")}</b>, one at a time with a backup.</p><button type="button" className="btn sm" onClick={onDeployJob}>Follow the deploy</button></div>}
      {s.deploy?.state === "failed" && <div className="run-notice bad" role="alert"><Lu.CircleAlert size={16} /><p><b>The deploy failed.</b> {s.deploy.error}</p><button type="button" className="btn sm" onClick={onDeployJob}>Open the deploy job</button></div>}
      {s.deploy?.state === "deployed" && <div className="run-notice ok" role="status"><Lu.CircleCheck size={16} /><p><b>Deployed</b> {day(s.deploy.finishedAt)}{s.deploy.by ? ` by ${s.deploy.by}` : ""}: {s.deploy.updates.map((u) => `${u.name} ${u.to}`).join(", ")}.</p><button type="button" className="btn ghost sm" onClick={onDeployJob}>Deploy log</button></div>}

      {s.post && <PostReview s={s} a={a} />}

      {(ready.length > 0 || held.length > 0) && s.deploy?.state !== "deployed" && s.deploy?.state !== "running" && (
        <section className={cx("run-card run-ready", ready.length > 0 && a.latest && "go")} aria-label="Prepared updates">
          <div className="run-ready-head">
            <div><h3 className="run-card-title">{ready.length ? "Ready to deploy" : "Updates"}</h3>
              <small>{ready.length && a.latest ? "Every check passed. Nothing changed on the site yet: it changes when you deploy." : !a.latest && ready.length ? "A newer run replaced these updates." : "Nothing here can be deployed from Automation."}</small></div>
            {ready.length > 0 && a.latest && <button type="button" className="btn primary" onClick={() => a.deployOne(s)}><Lu.ArrowUpRight size={15} />Deploy {plural(ready.length, "update")}</button>}
          </div>
          <ul className="run-updates">
            {ready.map((u) => <li key={u.plugin}><span className="run-upd-ico"><Lu.Puzzle size={15} /></span><b>{u.name}</b>{u.self && <span className="run-tag">DORA plugin</span>}
              <span className="run-ver mono num"><s>{u.from}</s><Lu.ArrowRight size={12} /><b>{u.to}</b></span></li>)}
            {held.map((u) => <li key={u.plugin} className="held"><span className="run-upd-ico"><Lu.Pause size={14} /></span><b>{u.name}</b><span className="run-tag warn">Held back</span>
              <span className="run-ver mono num"><s>{u.from}</s><Lu.ArrowRight size={12} /><b>{u.to}</b></span><small>{u.why}. Update it yourself after a backup, or ask DORA.</small></li>)}
          </ul>
        </section>
      )}

      {warnings.length > 0 && <section className="run-card run-warnings" aria-label="Worth knowing">
        <h3 className="run-card-title">Worth knowing <small className="num">{warnings.length}</small></h3>
        <ul>{warnings.map((w, i) => <li key={i}><Lu.TriangleAlert size={14} /><span>{w}</span></li>)}</ul>
      </section>}

      {s.approvals.length > 0 && st !== "stopped" && (
        <div className="run-review" role="region" aria-label="Waiting for your review">
          <div className="run-review-head">
            <Lu.TriangleAlert size={16} />
            <div><b>Waiting for your review</b><p>The run is paused here. Approve to let each change go ahead, or reject it and the agent moves on to the next task. Nothing goes live until you decide.</p></div>
            {s.approvals.length > 1 && <button type="button" className="btn primary sm" disabled={busy}
              onClick={() => void a.after(api.autopilotApproveRun(a.taskId, s.siteId), `Approved ${s.approvals.length} changes`)}>Approve all <span className="num">{s.approvals.length}</span></button>}
          </div>
          <div className="run-review-list">
            {s.approvals.map((x) => (
              <Approval key={x.approvalId} busy={busy} onAnswer={(ok, reason) => void answer(x.approvalId, ok, reason)}
                item={{ kind: "approval", seq: x.seq ?? 0, approvalId: x.approvalId, tool: x.toolName, input: x.input, current: x.current }} />
            ))}
          </div>
        </div>
      )}

      <Steps steps={steps} log={s.log} only={selected ? initialStep : -1} heading={selected?.content ?? "All logs"} count={scoped.length}
        search={search} setSearch={setSearch} term={term} ended={!run && st !== "review" && st !== "stopped" ? s.finishedAt ?? "" : undefined}
        empty={st === "todo" ? "This website has not started yet." : undefined} />

      {!standard && st !== "todo" && st !== "skipped" && <RunFindings s={s} live={run} />}

      <div className="run-bottom">
        <SpeedCard s={s} />
        {!run && s.result && (
          <section className="run-card run-report">
            <h3 className="run-card-title">Report</h3>
            <Markdown text={s.result} />
          </section>
        )}
      </div>
    </section>
  );
}

/** The deploy job of a website: what it deploys, its own steps and log, its report. */
/** The post as written, safe to show here: no comments of the block editor, no scripts, frames or event handlers, links open apart. */
function articleHtml(content: string): string {
  const doc = new DOMParser().parseFromString(content.replace(/<!--[\s\S]*?-->/g, ""), "text/html");
  doc.querySelectorAll("script, style, iframe, object, embed, form, input, button, link, meta, h1").forEach((n) => n.remove());
  doc.querySelectorAll("*").forEach((el) => {
    for (const at of [...el.attributes]) {
      if (/^on/i.test(at.name) || ((at.name === "href" || at.name === "src") && /^\s*javascript:/i.test(at.value))) el.removeAttribute(at.name);
    }
    if (el.tagName === "A") { el.setAttribute("target", "_blank"); el.setAttribute("rel", "noreferrer"); }
  });
  return doc.body.innerHTML;
}
/** The links under the post's "Sources" heading (every outside link when it has none). */
function sourcesOf(content: string): number {
  const at = content.search(/<h[23][^>]*>\s*Sources\b/i);
  const links = (at >= 0 ? content.slice(at) : content).match(/href="https?:\/\/[^"]+"/gi) ?? [];
  return new Set(links).size;
}

/**
 * A custom run's post, for the person to decide: the post as visitors will read it (title, picture, article,
 * sources), then Publish (the site's Deploy dialog: their password, or the assistant's pass), Ask for changes (that
 * website's chat with this draft) or Discard (the draft is undone on the site). Afterwards it says who did what.
 */
function PostReview({ s, a }: { s: RunSite; a: Actions }) {
  const post = s.post!;
  const [publishing, setPublishing] = useState(false);
  const html = useMemo(() => articleHtml(post.content), [post.content]);
  const sources = useMemo(() => sourcesOf(post.content), [post.content]);
  const images = (post.image ? 1 : 0) + (post.content.match(/<img\b/gi)?.length ?? 0);
  const done = s.review;
  const changed = !done && !!s.fix;
  const discard = async () => {
    if (!(await confirmAction({ title: "Discard this post?", destructive: true, confirmLabel: "Discard",
      description: "The draft is removed from the website. Its pictures stay in the Media Library. The routine remembers the topic, so it won't write about it again." }))) return;
    await a.after(api.autopilotReviewPost(a.taskId, s.siteId, "discarded"), "Post discarded");
  };
  return (
    <section className={cx("run-card post-review", !done && "waiting")} aria-label="Post to review">
      <header className="post-review-head">
        <div className="post-review-title">
          <span className={cx("post-review-state", done?.state)}>
            {done ? <><LookIcon look={done.state} />{done.state === "published" ? "Published" : "Discarded"} by {done.by} · {day(done.at)}</>
              : <><Lu.FileText size={13} />Draft · waiting for you</>}
          </span>
          <h3>{post.title}</h3>
          <small className="num">{[post.words ? `${post.words} words` : "", images ? plural(images, "picture") : "", sources ? plural(sources, "source") : "", post.categories.join(", ")].filter(Boolean).join(" · ")}</small>
        </div>
        <div className="post-review-acts">
          {post.preview && done?.state !== "discarded" && <a className="btn ghost sm" href={post.preview} target="_blank" rel="noreferrer"><Lu.ExternalLink size={13} />{done ? "View on site" : "Preview on site"}</a>}
          {!done && <>
            <button type="button" className="btn ghost sm" onClick={() => void discard()}><Icon.Trash size={14} />Discard</button>
            <button type="button" className="btn sm" onClick={() => (s.fix ? a.openFix(s) : a.askDora(s))}><Mark size={13} mono />{s.fix ? "DORA's chat" : "Ask for changes"}</button>
            <button type="button" className="btn primary sm" onClick={() => setPublishing(true)}><Lu.ArrowUpRight size={14} />Publish</button>
          </>}
        </div>
      </header>
      {changed && <p className="post-review-note"><Mark size={14} mono />You asked DORA for changes in its chat. This is the post as the routine wrote it: Preview on site shows the draft as it is now.</p>}
      {post.image && <img className="post-review-img" src={post.image} alt="" loading="lazy" />}
      {post.excerpt && <p className="post-review-excerpt">{post.excerpt}</p>}
      <article className="post-review-body" dangerouslySetInnerHTML={{ __html: html }} />
      {post.tags.length > 0 && <p className="post-review-tags">{post.tags.map((t) => <span key={t}>#{t}</span>)}</p>}
      {publishing && <DeployDialog siteId={s.siteId} siteName={s.siteName} onClose={() => setPublishing(false)}
        onDeployed={() => { setPublishing(false); void a.after(api.autopilotReviewPost(a.taskId, s.siteId, "published"), "Post published"); }} />}
    </section>
  );
}

function DeployRun({ s, a }: { s: RunSite; a: Actions }) {
  const d = s.deploy!;
  const l: Look = d.state === "running" ? "deploying" : d.state === "deployed" ? "deployed" : d.state === "failed" ? "deployfail" : "stopped";
  const [search, setSearch] = useState("");
  const steps: RunStep[] = d.steps.length ? d.steps : [{ content: "Deploy log", status: d.state === "running" ? "in_progress" : "completed", startedAt: d.startedAt, endedAt: d.finishedAt }];
  const done = steps.filter((x) => x.status === "completed").length;
  return (
    <section className="run-detail" aria-label={`Deploy on ${s.siteName}`}>
      <header className="run-site run-card">
        <div className="run-site-name">
          <div className="run-site-line"><h2>Deploy · {s.siteName}</h2><span className={cx("run-chip", l)}><LookIcon look={l} />{LOOK_WORD[l]}</span></div>
          <span className="run-site-time mono num">{clock(d.startedAt)}{d.finishedAt ? <> – {clock(d.finishedAt)}</> : null} · {took(d.startedAt, d.state === "running" ? undefined : d.finishedAt)}{d.by ? ` · by ${d.by}` : ""}</span>
        </div>
        <span className="grow" />
        {(d.state === "failed" || d.state === "skipped" || d.state === "stopped") && <>
          <button type="button" className="btn sm" onClick={() => a.askDora(s)}><Mark size={13} mono />Ask DORA</button>
          {a.latest && <button type="button" className="btn sm" onClick={() => void a.after(api.autopilotDeploy(a.taskId, s.siteId), `Deploying on ${s.siteName}`)}><Lu.RefreshCw size={13} />Deploy again</button>}
        </>}
      </header>
      <div className="run-site-prog"><span className="num">{d.state === "running" ? `Step ${Math.min(done + 1, steps.length)} of ${steps.length}` : d.state === "deployed" ? `All ${steps.length} steps done` : `${done} of ${steps.length} steps done`}</span><b className="num">{d.state === "running" ? Math.round((done / steps.length) * 100) : 100}%</b></div>
      {d.error && <div className={cx("run-notice", d.state === "failed" ? "bad" : "warn")} role="alert"><Lu.CircleAlert size={16} /><p>{d.error}</p></div>}
      <section className="run-card run-ready" aria-label="Updates in this deploy">
        <div className="run-ready-head"><div><h3 className="run-card-title">Updates</h3><small>Livecrafts first, then one at a time, each with a backup.</small></div></div>
        <ul className="run-updates">{d.updates.map((u) => <li key={u.plugin}><span className={cx("run-upd-ico", l)}><LookIcon look={l === "deployed" ? "deployed" : l === "deploying" ? "running" : "ready"} size={14} /></span><b>{u.name}</b>{u.self && <span className="run-tag">DORA plugin</span>}
          <span className="run-ver mono num"><s>{u.from}</s><Lu.ArrowRight size={12} /><b>{u.to}</b></span></li>)}</ul>
      </section>
      <Steps steps={steps} log={d.log} only={-1} heading="Deploy log" count={d.log.length} search={search} setSearch={setSearch} term={search.trim().toLowerCase()}
        ended={d.state === "running" ? undefined : d.finishedAt ?? ""} />
      {d.state !== "running" && d.result && <section className="run-card run-report"><h3 className="run-card-title">Report</h3><Markdown text={d.result} /></section>}
    </section>
  );
}

/** The steps as a timeline, each opening its timed log; one step alone when `only` is set; searchable. */
function Steps({ steps, log, only, heading, count, search, setSearch, term, ended, empty }: {
  steps: RunStep[]; log: RunLogLine[]; only: number; heading: string; count: number; search: string; setSearch: (v: string) => void; term: string; ended?: string; empty?: string;
}) {
  return (
    <section className="run-card run-steps-card" aria-label="Execution steps">
      <div className="flow-log-head"><h3>{heading} · <span className="num">{count}</span></h3>
        <label className="flow-search"><Lu.ScrollText size={15} /><input type="search" aria-label="Search logs" placeholder="Search logs" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
      </div>
      {empty ? <p className="run-log-empty">{empty}</p> : <>
        <ol className="run-steps">
          {steps.map((step, i) => {
            if (only >= 0 && only !== i) return null;
            const lines = logFor(log, steps, i);
            const matchesStep = [step.content, step.error, step.failedAction, step.status].join(" ").toLowerCase().includes(term);
            const shown = matchesStep ? lines : lines.filter((x) => [x.tool, x.detail, x.text, x.kind].join(" ").toLowerCase().includes(term));
            if (!matchesStep && !shown.length) return null;
            return <Step key={only + "-" + i + "-" + step.content} step={step} n={i + 1} log={shown} ended={ended} open={true} />;
          })}
        </ol>
        <p className="flow-none">No matching steps or logs.</p>
      </>}
    </section>
  );
}

/** The log lines of step i: from its start to the next step that ran (a step that never ran has none). */
function logFor(log: RunLogLine[], steps: RunStep[], i: number): RunLogLine[] {
  if (steps.length === 1) return log;
  const ran = (x: RunStep) => !!x.startedAt && (x.status === "completed" || x.status === "in_progress" || x.status === "failed" || x.status === "notdone");
  if (!ran(steps[i])) return [];
  const starts = steps.map((x) => (ran(x) ? Date.parse(x.startedAt!) : NaN));
  const first = starts.findIndex((t) => Number.isFinite(t));
  const from = i === first ? -Infinity : starts[i];
  const next = starts.slice(i + 1).find((t) => Number.isFinite(t));
  return log.filter((x) => { const t = Date.parse(x.ts); return t >= from && t < (next ?? Infinity); });
}

function Step({ step, n, log, open: openFirst, ended }: { step: RunStep; n: number; log: RunLogLine[]; open: boolean; /** set when the run is over: when it ended */ ended?: string }) {
  const [open, setOpen] = useState(openFirst);
  useEffect(() => { if (openFirst) setOpen(true); }, [openFirst]);
  // a step still "in progress" or "pending" in a run that is over was never finished
  const notDone = step.status === "notdone" || step.status === "skipped" || step.status === "cancelled" || (ended !== undefined && (step.status === "in_progress" || step.status === "pending"));
  const st = step.status === "failed" ? "failed" : notDone ? "notdone" : step.status;
  // an action that failed in a step that went on is a warning; the run's own error line belongs to the failed step
  const warns = log.filter((x) => x.kind === "tool" && x.ok === false).length;
  return (
    <li id={"flow-step-" + (n - 1)} className={cx("run-step", st, open && "open")}>
      <button type="button" className="run-step-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="run-step-ico" aria-hidden="true">
          {st === "failed" ? <Lu.CircleAlert size={16} className="run-step-bad" /> : st === "completed" ? (warns ? <Lu.TriangleAlert size={15} className="run-step-warn" /> : <Lu.CircleCheck size={16} />) : st === "in_progress" ? <span className="spin xs" /> : st === "notdone" ? <Lu.Square size={13} /> : <Lu.CircleDashed size={16} />}
        </span>
        <span className="run-step-n num">{n}</span>
        <span className="run-step-text">{step.content}</span>
        {st === "failed" ? <span className="badge badge-danger">Failed here</span> : warns > 0 && <span className="badge badge-warning num">{warns} warning{warns === 1 ? "" : "s"}</span>}
        <span className="run-step-time num">{notDone ? <span className="run-step-notdone">{step.status === "skipped" || step.status === "cancelled" ? "Not reached" : "Not done"}</span> : step.startedAt ? <span title={`Started ${clock(step.startedAt)}`}>{took(step.startedAt, st === "in_progress" ? undefined : step.endedAt)}</span> : st === "pending" ? "Waiting" : ""}</span>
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
          {log.length === 0 ? <p className="run-log-empty">{st === "pending" ? "Starts after the steps above." : notDone ? "This step did not run." : "No activity recorded for this step."}</p>
            : log.map((x) => <LogLine key={x.seq} l={x} />)}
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

/** The whole run: Deploy all ready, approve all (AI runs), pause / resume / start, re-run failed, run the routine again. */
function RunControls({ view, taskId, after, ready, onDeployAll, waiting }: { view: RunView; taskId: string; after: After; ready: number; onDeployAll: () => void; waiting: number }) {
  const ids = (f: (s: RunSite) => boolean) => view.sites.filter(f).map((s) => s.siteId);
  const live = ids((s) => { const st = siteState(s); return st === "running" || st === "queued" || st === "review"; });
  const paused = ids((s) => siteState(s) === "stopped");
  const failed = ids((s) => isBad(siteLook(s)));
  const todo = ids((s) => siteState(s) === "todo");
  const finished = !live.length && !paused.length && !todo.length;
  return <>
    {ready > 0 && <button type="button" className="btn primary" onClick={onDeployAll}><Lu.ArrowUpRight size={15} />Deploy all ready <span className="num">{ready}</span></button>}
    {waiting > 0 && <button type="button" className="btn primary" onClick={async () => {
      if (!(await confirmAction({ title: `Approve all ${waiting} change${waiting === 1 ? "" : "s"}?`, description: "Every change waiting in this run goes ahead on its website. Each one is kept in the site's history and can be reverted.", confirmLabel: "Approve all" }))) return;
      void after(api.autopilotApproveRun(taskId), "Approved; the run continues");
    }}><Lu.CircleCheck size={15} />Approve all <span className="num">{waiting}</span></button>}
    {live.length > 0 && <button type="button" className="btn" onClick={async () => {
      if (!(await confirmAction({ title: "Pause this run?", description: "Every website stops after its current step and keeps its place. Nothing done is undone; press Resume to carry on.", confirmLabel: "Pause" }))) return;
      void after(api.stopTask(taskId, { siteIds: live }), "Pausing the run");
    }}><Lu.Pause size={14} />Pause run</button>}
    {paused.length > 0 && <button type="button" className="btn primary" onClick={() => void after(api.startTask(taskId, { siteIds: paused }), "Resuming")}><Lu.CirclePlay size={15} />Resume <span className="num">{paused.length}</span></button>}
    {todo.length > 0 && <button type="button" className="btn primary" onClick={() => void after(api.startTask(taskId, { siteIds: todo }), "Starting")}><Lu.CirclePlay size={15} />Start <span className="num">{todo.length}</span></button>}
    {failed.length > 0 && !live.length && <button type="button" className="btn" onClick={() => void after(api.autopilotRerun(taskId, { failed: true }), `Running ${plural(failed.length, "website")} again`)}><Lu.RefreshCw size={14} />Re-run failed <span className="num">{failed.length}</span></button>}
    {finished && view.task.routineId && <Menu>
      <MenuTrigger className="icon-btn" aria-label="More for this run"><Icon.More size={17} /></MenuTrigger>
      <MenuContent align="end">
        <MenuItem onSelect={() => void after(api.autopilotRerun(taskId, { siteIds: view.sites.map((s) => s.siteId) }), "Running every website again")}><Lu.RefreshCw size={15} />Re-run every website</MenuItem>
        <MenuItem onSelect={async () => {
          try { const t = await api.runRoutine(view.task.routineId!); toast.success("New run started"); navigate(`/runs/${encodeURIComponent(t.id)}`); }
          catch (e) { toast.error((e as Error).message); }
        }}><Lu.CirclePlay size={15} />Start a new run of the routine</MenuItem>
        <MenuItem onSelect={() => { void navigator.clipboard.writeText(location.href).then(() => toast.success("Link copied")); }}><Lu.Copy size={15} />Copy link</MenuItem>
      </MenuContent>
    </Menu>}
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
  const from = Date.parse(s.startedAt), to = s.finishedAt && !checking(s) ? Date.parse(s.finishedAt) + 60_000 : Date.now();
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
