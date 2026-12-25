import { useState } from "react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { api } from "../api";
import { useModelChoice } from "../components/ModelPicker";
import { Mark } from "../components/shell/DoraMark";
import { SiteGlyph } from "../components/shell/Shell";
import { useShell } from "../components/shell/ShellContext";
import { elapsed, useTick } from "../components/TaskCard";
import { confirmAction, cx, toast } from "../components/ui";
import { Icon, Lu } from "../icons";
import { navigate, runHref } from "../router";
import type { AutopilotState, BoardTask, Routine, Site, TaskRun } from "../types";
import { ago } from "../util";
import { LOOK_WORD, LookIcon, countdown, isBad, isMoving, runLook, runNumber, type Look } from "./status";

/**
 * Automation › Routines: every routine with its next run (a live countdown), its last runs as a strip, and Run now;
 * under it the run history, one group per website, each run with its state. What a run left for the person shows on
 * top ("Needs you now"): updates ready to deploy (Deploy) and websites that failed (Ask DORA, Re-run).
 */

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const schedule = (r: Routine) => r.every === "daily" ? `Daily · ${r.time}` : r.every === "weekly" ? `Weekly · ${DAYS[r.day] ?? "Mon"} ${r.time}` : `Monthly · Day ${r.day} ${r.time}`;
const exactly = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const since = (iso: string) => { const a = ago(iso); return a === "now" ? "just now" : `${a} ago`; };
const glyphs: Record<string, typeof Lu.Activity> = {
  "health-fix": Lu.Activity, "plugin-updates": Lu.Puzzle, speed: Lu.Gauge, "vuln-scan": Lu.ShieldCheck, "broken-links": Lu.Link, "blog-draft": Lu.Pencil,
};
const routineOf = (t: BoardTask, routines: Routine[]) => routines.find((r) => t.labels.includes("routine:" + r.id) || r.lastTaskId === t.id);
/** A whole run's look for the history strip: anything moving, then a failure, then what waits for the person. */
function taskLook(t: BoardTask): Look {
  const looks = t.runs.map(runLook);
  if (t.preflight?.status === "checking" || looks.some(isMoving)) return "running";
  if (looks.some(isBad)) return "failed";
  if (looks.includes("review")) return "review";
  if (looks.includes("ready")) return "ready";
  if (looks.every((l) => l === "skipped")) return "skipped";
  if (looks.every((l) => l === "done" || l === "deployed")) return looks.every((l) => l === "deployed") ? "deployed" : "done";
  return looks.includes("todo") ? "todo" : "done";
}
const FILTERS: Look[] = ["running", "ready", "deploying", "deployed", "done", "failed", "deployfail", "skipped", "review", "stopped", "queued", "todo"];

export function RunExplorer({ data, sites, routineId, onRoutine, manage, refresh, running }: {
  data: AutopilotState; sites: Site[]; routineId: string; onRoutine: (id: string) => void; manage: (id: string) => void; refresh: () => void; running: boolean;
}) {
  const shell = useShell();
  const [model] = useModelChoice();
  const [site, selectSite] = useState("");
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const routine = data.routines.find((r) => r.id === routineId);
  useTick(running || data.routines.some((r) => r.active));
  const name = (id: string) => sites.find((s) => s.id === id)?.name ?? id;
  const siteIds = [...new Set([...sites.map((s) => s.id), ...data.recent.flatMap((t) => t.runs.map((r) => r.siteId))])];

  const execute = async (action: () => Promise<unknown>, ok?: string) => {
    if (pending) return;
    setPending(true);
    try { await action(); if (ok) toast.success(ok); refresh(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setPending(false); }
  };
  const askDora = (t: BoardTask, r: TaskRun) => void execute(async () => {
    const a = await api.autopilotAskDora(t.id, r.siteId, model ?? undefined);
    shell.openSitePanel({ siteId: r.siteId, jobId: a.jobId });
    shell.refreshJobs();
  });
  const deploy = async (t: BoardTask, runs: TaskRun[]) => {
    const n = runs.reduce((k, r) => k + (r.outcome?.ready?.length ?? 0), 0);
    const where = runs.length === 1 ? name(runs[0].siteId) : `${runs.length} websites`;
    if (!(await confirmAction({ title: `Deploy ${n} update${n === 1 ? "" : "s"} on ${where}?`,
      description: "The updates go on one at a time with a backup. One that breaks a site is rolled back at once, then the site is checked again.", confirmLabel: "Deploy" }))) return;
    void execute(() => api.autopilotDeploy(t.id, runs.length === 1 ? runs[0].siteId : undefined), `Deploying on ${where}`);
  };
  const rerun = (t: BoardTask, siteIds: string[]) => void execute(() => api.autopilotRerun(t.id, { siteIds }), siteIds.length === 1 ? `Running ${name(siteIds[0])} again` : `Running ${siteIds.length} websites again`);

  // what the latest run of each routine left for the person
  const latest = data.routines.map((r) => ({ r, t: data.recent.find((t) => t.id === r.lastTaskId) })).filter((x): x is { r: Routine; t: BoardTask } => !!x.t);
  const now = latest.flatMap(({ r, t }) => {
    const ready = t.runs.filter((x) => runLook(x) === "ready");
    const bad = t.runs.filter((x) => isBad(runLook(x)));
    return [
      ...(ready.length ? [{ kind: "ready" as const, r, t, runs: ready }] : []),
      ...(bad.length ? [{ kind: "failed" as const, r, t, runs: bad }] : []),
    ];
  });

  const rows = data.recent.flatMap((task) => {
    const owner = routineOf(task, data.routines);
    if (routine && owner?.id !== routine.id) return [];
    return task.runs.filter((r) => (!site || site === r.siteId) && (!status || runLook(r) === status) &&
      [name(r.siteId), task.title, task.key, owner?.name, task.jira?.key].join(" ").toLowerCase().includes(query.trim().toLowerCase()))
      .map((run) => ({ task, run, owner }));
  });
  const reset = () => { onRoutine(""); selectSite(""); setStatus(""); setQuery(""); setCollapsed([]); };
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    if (!groups.has(row.run.siteId)) groups.set(row.run.siteId, []);
    groups.get(row.run.siteId)!.push(row);
  }

  return <div className="flow-grid">
    {now.length > 0 && <section className="ap-now" aria-label="Needs you now">
      {now.slice(0, 4).map(({ kind, r, t, runs }) => {
        const n = runs.reduce((k, x) => k + (x.outcome?.ready?.length ?? 0), 0);
        const first = runs[0];
        return <article key={kind + t.id} className={cx("ap-now-card", kind)}>
          <span className="ap-now-ico" aria-hidden="true">{kind === "ready" ? <Icon.ArrowUp size={16} /> : <Lu.CircleAlert size={16} />}</span>
          <div className="ap-now-text">
            <b className="num">{kind === "ready" ? `${n} update${n === 1 ? "" : "s"} ready to deploy` : runs.length === 1 ? `${name(first.siteId)} failed` : `${runs.length} websites failed`}</b>
            <small>{r.name} {runNumber(t.key)} · {kind === "ready" ? runs.map((x) => name(x.siteId)).join(", ") : (first.error ?? "See the run for why").replace(/\s+/g, " ").slice(0, 90)}</small>
          </div>
          <div className="ap-now-acts">
            {kind === "ready" ? <>
              <a className="btn ghost sm" href={runHref(t.id, runs.length === 1 ? first.siteId : undefined)}>Review</a>
              <button type="button" className="btn primary sm" disabled={pending} onClick={() => void deploy(t, runs)}><Lu.ArrowUpRight size={13} />{runs.length > 1 ? "Deploy all" : "Deploy"}</button>
            </> : <>
              {runs.length === 1 && <button type="button" className="btn sm" disabled={pending} onClick={() => askDora(t, first)}><Mark size={13} mono />{first.fix ? "DORA's chat" : "Ask DORA"}</button>}
              {runs.length > 1 && <a className="btn sm" href={runHref(t.id)}>Open run</a>}
              <button type="button" className="btn ghost sm" disabled={pending} onClick={() => rerun(t, runs.map((x) => x.siteId))}><Lu.RefreshCw size={13} />Re-run</button>
            </>}
          </div>
        </article>;
      })}
    </section>}

    <section className="routine-index" aria-label="All routines">
      <header><button aria-pressed={!routine} onClick={reset}>All routines</button><span>Last runs · next execution, local time</span></header>
      {data.routines.map((r) => {
        const Glyph = glyphs[r.kind] ?? Lu.Activity;
        const tasks = data.recent.filter((t) => routineOf(t, data.routines)?.id === r.id);
        const active = tasks.find((t) => t.runs.some((x) => x.state === "running" || x.state === "queued" || x.state === "review"));
        const checking = tasks.some((t) => t.preflight?.status === "checking");
        const left = countdown(r.nextRunAt);
        const kinds = r.kinds?.length ? r.kinds : [r.kind];
        const std = r.autonomy === "standard";
        return <div key={r.id} className={cx("routine-line", routine === r && "selected")}>
          <button className="routine-choose" onClick={() => onRoutine(routine === r ? "" : r.id)} aria-pressed={routine === r}>
            <span className="routine-glyph"><Glyph size={17} /></span>
            <span className="routine-name"><b>{r.name}<span className={cx("routine-mode", std ? "std" : "ai")}>{std ? "Standard · no AI" : "AI"}</span></b>
              <small>{r.siteIds.length} {r.siteIds.length === 1 ? "website" : "websites"} · {kinds.map((k) => data.kinds[k]?.label ?? k).join(" · ")}</small></span>
            <span className="routine-strip" aria-label="Last runs, oldest first">
              {tasks.slice(0, 10).reverse().map((t) => { const l = taskLook(t); return <i key={t.id} className={l} title={`${runNumber(t.key)} · ${LOOK_WORD[l]} · ${since(t.createdAt)}`} />; })}
              {!tasks.length && <small>No runs yet</small>}
            </span>
            <span className="routine-next">
              {checking ? <><b><span className="spin xs" />Checking</b><small>before the websites start</small></>
                : active ? <><b className="going"><span className="spin xs" />Running now</b><small>{since(active.createdAt)}</small></>
                : r.active ? <><b><Icon.Clock size={14} />{left ? `In ${left}` : "Due now"}</b><small>{exactly(r.nextRunAt)}</small></>
                : <><b><Lu.Pause size={13} />Paused</b><small>{schedule(r)}</small></>}
            </span>
          </button>
          {active ? <a className="btn sm" href={runHref(active.id)}><Lu.ScrollText size={14} />Watch</a>
            : <button type="button" className="btn sm" disabled={pending || checking} onClick={() => void execute(async () => { const t = await api.runRoutine(r.id); navigate(runHref(t.id)); })}><Icon.Play size={13} />Run now</button>}
          <Menu>
            <MenuTrigger className="icon-btn" aria-label={"Routine options for " + r.name}><Icon.More size={17} /></MenuTrigger>
            <MenuContent align="end">
              {r.lastTaskId && <MenuItem onSelect={() => navigate(runHref(r.lastTaskId!))}><Lu.ScrollText size={15} />Open the last run</MenuItem>}
              <MenuItem disabled={pending} onSelect={() => void execute(() => api.updateRoutine(r.id, { active: !r.active }))}>
                {r.active ? <Lu.Pause size={14} /> : <Icon.Calendar size={14} />}{r.active ? "Pause schedule" : "Resume schedule"}
              </MenuItem>
              <MenuItem disabled={pending || !active} onSelect={async () => {
                if (active && await confirmAction({ title: "Stop " + active.key + "?", description: "Websites stop after their current step. Nothing done is undone. The schedule stays unchanged.", confirmLabel: "Stop run" }))
                  void execute(() => api.stopTask(active.id, { siteIds: active.runs.filter((x) => x.state === "running" || x.state === "queued" || x.state === "review").map((x) => x.siteId) }));
              }}><Icon.Stop size={16} />Stop current run</MenuItem>
              <MenuItem onSelect={() => manage(r.id)}><Icon.Settings size={15} />Manage routine</MenuItem>
            </MenuContent>
          </Menu>
        </div>;
      })}
      {!data.routines.length && <p className="flow-empty">Create a routine to schedule work across your websites.</p>}
    </section>

    <section className="flow-main">
      <div className="flow-head"><div><h2>{routine ? `${routine.name} · run history` : "Run history"}</h2>
        <small className="num">{rows.length} website run{rows.length === 1 ? "" : "s"} · refreshes every {running ? 4 : 15}s</small></div>
        {routine && <><button className="btn sm" onClick={() => manage(routine.id)}>Manage</button><button className="btn sm ghost" onClick={reset}>Show all</button></>}
      </div>
      <div className="flow-tools">
        <label className="flow-search"><Icon.Search size={16} /><input type="search" placeholder="Find a routine, website or run…" aria-label="Search runs" value={query} onChange={(e) => { setQuery(e.target.value); setCollapsed([]); }} /></label>
        <select aria-label="Filter by website" value={site} onChange={(e) => { selectSite(e.target.value); setCollapsed([]); }}><option value="">All websites</option>{siteIds.map((id) => <option key={id} value={id}>{name(id)}</option>)}</select>
        <select aria-label="Filter by status" value={status} onChange={(e) => { setStatus(e.target.value); setCollapsed([]); }}><option value="">All statuses</option>{FILTERS.map((l) => <option key={l} value={l}>{LOOK_WORD[l]}</option>)}</select>
        <button aria-label="Refresh runs" onClick={refresh} title="Refresh now"><Lu.RefreshCw size={15} /></button>
      </div>
      {Array.from(groups, ([id, group]) => {
        const closed = collapsed.includes(id);
        const ok = group.filter((x) => { const l = runLook(x.run); return l === "done" || l === "ready" || l === "deployed"; }).length;
        return <section key={id} className="flow-list">
          <header>
            <button className="flow-fold" aria-expanded={!closed} onClick={() => setCollapsed(closed ? collapsed.filter((x) => x !== id) : [...collapsed, id])}>
              <SiteGlyph name={name(id)} /><b>{name(id)}</b>
              <small className="num">{ok}/{group.length} passed</small>
              <Icon.ChevronDown size={15} />
            </button>
            <div className="flow-history" aria-label="Recent runs, latest first">
              {group.slice(0, 16).map(({ task, run }) => { const l = runLook(run); return <a key={task.id} className={l}
                title={`${task.title} · ${LOOK_WORD[l]}`} aria-label={`${task.key} ${LOOK_WORD[l]} on ${name(id)}`} href={runHref(task.id, id)} />; })}
            </div>
          </header>
          {!closed && group.map(({ task, run: r, owner }) => {
            const Glyph = owner ? glyphs[owner.kind] ?? Lu.Activity : Lu.Activity;
            const l = runLook(r);
            const isLatest = owner?.lastTaskId === task.id;
            const moving = isMoving(l) || l === "review";
            const n = r.outcome?.ready?.length ?? 0;
            return <div className="flow-row" key={task.id + r.siteId}>
              <Glyph size={16} />
              <div className="flow-title"><a href={runHref(task.id, r.siteId)}>{owner?.name ?? task.title.replace(/\s*\([^)]*\)\s*$/, "")} <span className="flow-n num">{runNumber(task.key)}</span></a>
                <small>{since(r.startedAt ?? task.createdAt)}{task.createdBy?.name === "Autopilot" ? " · scheduled" : task.createdBy?.name ? ` · by ${task.createdBy.name}` : ""}
                  {l === "ready" && <> · <span className="num">{n} update{n === 1 ? "" : "s"}</span></>}
                  {task.jira && <> · <a href={task.jira.url}>{task.jira.key}</a></>}</small>
              </div>
              <span className={cx("flow-state", l)}><LookIcon look={l} />{LOOK_WORD[l]}</span>
              <small className="flow-when num" title={exactly(r.startedAt ?? task.createdAt)}>{r.startedAt && (r.finishedAt || moving) ? elapsed(r.startedAt, r.finishedAt && !moving ? Date.parse(r.finishedAt) : Date.now()) : "—"}</small>
              <span className="flow-act">
                {l === "ready" && isLatest ? <button type="button" className="btn primary sm" disabled={pending} onClick={() => void deploy(task, [r])}><Lu.ArrowUpRight size={13} />Deploy</button>
                  : isBad(l) && isLatest ? <button type="button" className="btn sm" disabled={pending} onClick={() => askDora(task, r)}><Mark size={13} mono />{r.fix ? "Chat" : "Ask DORA"}</button>
                  : <a className="flow-site" href={runHref(task.id, r.siteId)} aria-label={"Steps for " + task.key + " on " + name(id)}>Logs <Lu.ArrowRight size={14} /></a>}
              </span>
              <Menu><MenuTrigger className="icon-btn" aria-label={"Actions for " + task.key + " on " + name(r.siteId)}><Icon.More size={16} /></MenuTrigger>
                <MenuContent align="end">
                  <MenuItem onSelect={() => navigate(runHref(task.id, r.siteId))}><Lu.ScrollText size={15} />View steps and logs</MenuItem>
                  {moving ? <MenuItem disabled={pending} onSelect={async () => {
                    if (!(await confirmAction({ title: "Stop work on " + name(r.siteId) + "?", description: "This website stops after its current step. Other websites and schedules go on.", confirmLabel: "Stop" }))) return;
                    void execute(() => api.stopTask(task.id, { siteIds: [r.siteId] }));
                  }}><Icon.Stop size={16} />Stop on this website</MenuItem>
                    : <MenuItem disabled={pending || task.preflight?.status === "checking"} onSelect={() => rerun(task, [r.siteId])}><Lu.RefreshCw size={14} />Re-run this website</MenuItem>}
                  {isBad(l) && <MenuItem disabled={pending} onSelect={() => askDora(task, r)}><Lu.MessageCircle size={15} />Ask DORA about it</MenuItem>}
                  {owner && <MenuItem onSelect={() => manage(owner.id)}><Icon.Settings size={15} />Manage routine</MenuItem>}
                </MenuContent>
              </Menu>
            </div>;
          })}
        </section>;
      })}
      {!rows.length && <div className="flow-empty">{data.recent.length ? <>No matching website runs. <button className="btn sm" onClick={reset}>Clear filters</button></> : "No runs yet. Create a routine, or press Run now on one."}</div>}
    </section>
  </div>;
}
