import { useEffect, useState } from "react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { api } from "../api";
import { useModelChoice } from "../components/ModelPicker";
import { Mark } from "../components/shell/DoraMark";
import { useShell } from "../components/shell/ShellContext";
import { elapsed, useTick } from "../components/TaskCard";
import { confirmAction, cx, toast } from "../components/ui";
import { Icon, Lu } from "../icons";
import { navigate, runHref } from "../router";
import type { AutopilotState, BoardTask, Routine, Site, TaskRun } from "../types";
import { ago } from "../util";
import { LOOK_WORD, LookIcon, countdown, isBad, isMoving, runLook, runNumber, type Look } from "./status";

/**
 * The Automation page, one screen with three parts:
 *   Needs you  what the newest run of each routine left for a person: updates ready to deploy (Deploy), changes to
 *              approve (Review), websites that failed (Ask DORA, Re-run), and every post a custom routine wrote that
 *              waits to be published (Review post). Each decision shows here once.
 *   Routines   each routine with its last runs, its next run (a live countdown), Run now, Edit (the routine's popup)
 *              and a menu (pause, stop, report, delete). Picking one shows only its runs.
 *   Runs       one row per run of a routine, newest first, ten to a page, like a CI's workflow runs; a run opens its
 *              page, where each website has its steps and logs.
 */

const PAGE = 10;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const schedule = (r: Routine) => r.every === "daily" ? `Daily · ${r.time}` : r.every === "weekly" ? `Weekly · ${DAYS[r.day] ?? "Mon"} ${r.time}` : `Monthly · Day ${r.day} ${r.time}`;
const exactly = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const since = (iso: string) => { const a = ago(iso); return a === "now" ? "just now" : `${a} ago`; };
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const glyphs: Record<string, typeof Lu.Activity> = {
  "health-fix": Lu.Activity, "plugin-updates": Lu.Puzzle, speed: Lu.Gauge, "vuln-scan": Lu.ShieldCheck, "broken-links": Lu.Link, "blog-draft": Lu.Pencil, custom: Lu.FileText,
};
const routineOf = (t: BoardTask, routines: Routine[]) => routines.find((r) => t.labels.includes("routine:" + r.id) || r.lastTaskId === t.id);
const titleOf = (t: BoardTask, owner?: Routine) => owner?.name ?? t.title.replace(/\s*\([^)]*\)\s*$/, "");
const triggerOf = (t: BoardTask) => t.createdBy?.name === "Autopilot" ? "Scheduled" : t.createdBy?.name ? `Run by ${t.createdBy.name}` : "Run";

/** A whole run's look: anything moving, then a failure, then what waits for the person. */
export function taskLook(t: BoardTask): Look {
  const looks = t.runs.map(runLook);
  if (t.preflight?.status === "checking" || looks.some(isMoving)) return "running";
  if (looks.some(isBad)) return "failed";
  if (looks.includes("review")) return "review";
  if (looks.includes("topublish")) return "topublish";
  if (looks.includes("ready")) return "ready";
  if (!looks.length || looks.every((l) => l === "todo")) return "todo";
  if (looks.every((l) => l === "skipped")) return "skipped";
  if (looks.every((l) => l === "deployed")) return "deployed";
  if (looks.every((l) => l === "published")) return "published";
  if (looks.every((l) => l === "discarded")) return "discarded";
  return "done";
}
const RUN_FILTERS: Look[] = ["running", "ready", "topublish", "review", "failed", "done", "deployed", "published", "skipped", "todo"];

/** "2 ready · 1 failed" / "3 passed": how the websites of a run ended. */
function siteSummary(t: BoardTask) {
  const words: Array<[string, string]> = [["running", "running"], ["deploying", "deploying"], ["review", "to review"], ["topublish", "post to publish"], ["ready", "ready"], ["failed", "failed"],
    ["deployed", "deployed"], ["published", "published"], ["discarded", "discarded"], ["passed", "passed"], ["early", "finished early"], ["stopped", "paused"], ["todo", "not started"]];
  const count = new Map<string, number>();
  for (const r of t.runs) {
    const l = runLook(r);
    const k = isBad(l) ? "failed" : l === "done" ? "passed" : l === "queued" ? "running" : l;
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  return words.filter(([k]) => count.get(k)).map(([k, w]) => `${count.get(k)} ${w}`).join(" · ");
}

/** From the first website's start to the last one's end (or now, while it moves). */
function duration(t: BoardTask, moving: boolean) {
  const starts = t.runs.map((r) => r.startedAt).filter((x): x is string => !!x).sort();
  if (!starts.length) return "—";
  const ends = t.runs.flatMap((r) => [r.finishedAt, r.deploy?.finishedAt]).filter((x): x is string => !!x).sort();
  return elapsed(starts[0], moving || !ends.length ? Date.now() : Date.parse(ends.at(-1)!));
}

type Need = { kind: "ready" | "review" | "failed" | "topublish"; r?: Routine; t: BoardTask; runs: TaskRun[] };
/**
 * What the newest run of each routine (and each run started from a Jira ticket) left for a person, then every post a
 * custom routine wrote that nobody has published or discarded yet (each post is its own piece of work, not replaced).
 */
export function needsOf(data: AutopilotState): Need[] {
  const posts = data.recent.flatMap((t) => t.runs.filter((x) => runLook(x) === "topublish").map((x) => ({ kind: "topublish" as const, r: routineOf(t, data.routines), t, runs: [x] })));
  const tasks = [
    ...data.routines.map((r) => data.recent.find((t) => t.id === r.lastTaskId)).filter((t): t is BoardTask => !!t),
    ...data.recent.filter((t) => !routineOf(t, data.routines)).slice(0, 5),
  ];
  return [...posts, ...tasks.flatMap((t) => {
    const r = routineOf(t, data.routines);
    const of = (f: (l: Look) => boolean) => t.runs.filter((x) => f(runLook(x)));
    const ready = of((l) => l === "ready"), review = of((l) => l === "review"), bad = of(isBad);
    return [
      ...(ready.length ? [{ kind: "ready" as const, r, t, runs: ready }] : []),
      ...(review.length ? [{ kind: "review" as const, r, t, runs: review }] : []),
      ...(bad.length ? [{ kind: "failed" as const, r, t, runs: bad }] : []),
    ];
  })];
}

export function RunExplorer({ data, sites, routineId, onRoutine, onEdit, onDelete, onReport, refresh, running }: {
  data: AutopilotState; sites: Site[]; routineId: string; onRoutine: (id: string) => void;
  onEdit: (r: Routine) => void; onDelete: (r: Routine) => void; onReport: (routineId: string) => void; refresh: () => void; running: boolean;
}) {
  const shell = useShell();
  const [model] = useModelChoice();
  const [site, selectSite] = useState("");
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [pending, setPending] = useState(false);
  const routine = data.routines.find((r) => r.id === routineId);
  useTick(running || data.routines.some((r) => r.active));
  useEffect(() => { setPage(0); }, [routineId, site, status, query]);
  const name = (id: string) => sites.find((s) => s.id === id)?.name ?? id;
  const siteIds = [...new Set([...sites.map((s) => s.id), ...data.recent.flatMap((t) => t.runs.map((r) => r.siteId))])];
  const isLatest = (t: BoardTask) => { const o = routineOf(t, data.routines); return !o || o.lastTaskId === t.id; };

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
    if (!(await confirmAction({ title: `Deploy ${plural(n, "update")} on ${where}?`,
      description: "The updates go on one at a time with a backup. One that breaks a site is rolled back at once, then the site is checked again.", confirmLabel: "Deploy" }))) return;
    void execute(() => api.autopilotDeploy(t.id, runs.length === 1 ? runs[0].siteId : undefined), `Deploying on ${where}`);
  };
  const rerun = (t: BoardTask, ids: string[]) => void execute(() => api.autopilotRerun(t.id, { siteIds: ids }), ids.length === 1 ? `Running ${name(ids[0])} again` : `Running ${ids.length} websites again`);
  const stop = async (t: BoardTask) => {
    const ids = t.runs.filter((x) => x.state === "running" || x.state === "queued" || x.state === "review").map((x) => x.siteId);
    if (ids.length && await confirmAction({ title: `Stop ${runNumber(t.key)}?`, description: "Websites stop after their current step. Nothing done is undone. The schedule stays unchanged.", confirmLabel: "Stop run" }))
      void execute(() => api.stopTask(t.id, { siteIds: ids }), "Stopping the run");
  };

  const needs = needsOf(data);
  const q = query.trim().toLowerCase();
  const runs = [...data.recent].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).filter((t) => {
    const owner = routineOf(t, data.routines);
    if (routine && owner?.id !== routine.id) return false;
    if (site && !t.runs.some((r) => r.siteId === site)) return false;
    if (status && taskLook(t) !== status) return false;
    return [t.title, t.key, runNumber(t.key), owner?.name, t.jira?.key, ...t.runs.map((r) => name(r.siteId))].join(" ").toLowerCase().includes(q);
  });
  const pages = Math.max(1, Math.ceil(runs.length / PAGE));
  const at = Math.min(page, pages - 1);
  const shown = runs.slice(at * PAGE, at * PAGE + PAGE);
  const filtered = !!(routine || site || status || q);
  const reset = () => { onRoutine(""); selectSite(""); setStatus(""); setQuery(""); };

  return <div className="flow-grid ap-board">
    <section className="ap-decide" aria-labelledby="ap-needs-title">
      <header className="ap-sec-head"><h2 id="ap-needs-title">Needs you</h2>{needs.length > 0 && <span className="count num">{needs.length}</span>}</header>
      {needs.length ? <div className="ap-now">
        {needs.map(({ kind, r, t, runs: rs }) => {
          const n = rs.reduce((k, x) => k + (x.outcome?.ready?.length ?? 0), 0);
          const pend = rs.reduce((k, x) => k + (x.pending ?? 1), 0);
          const first = rs[0];
          const run = `${titleOf(t, r)} ${runNumber(t.key)}`;
          return <article key={kind + t.id} className={cx("ap-now-card", kind)}>
            <span className="ap-now-ico" aria-hidden="true">{kind === "ready" ? <Icon.ArrowUp size={16} /> : kind === "topublish" ? <Lu.FileText size={16} /> : kind === "review" ? <Lu.ListChecks size={16} /> : <Lu.CircleAlert size={16} />}</span>
            <div className="ap-now-text">
              <b className="num">{kind === "ready" ? `${plural(n, "update")} ready to deploy`
                : kind === "topublish" ? `New post: “${first.post?.title ?? "Untitled"}”`
                : kind === "review" ? `${plural(pend, "change")} to approve`
                : rs.length === 1 ? `${name(first.siteId)} failed` : `${rs.length} websites failed`}</b>
              <small>{run} · {kind === "failed" ? (first.error ?? "See the run for why").replace(/\s+/g, " ").slice(0, 90)
                : kind === "topublish" ? `${name(first.siteId)}${first.post?.words ? ` · ${first.post.words} words` : ""} · ready to publish`
                : rs.map((x) => name(x.siteId)).join(", ")}</small>
            </div>
            <div className="ap-now-acts">
              {kind === "ready" ? <>
                <a className="btn ghost sm" href={runHref(t.id, rs.length === 1 ? first.siteId : undefined)}>Review</a>
                <button type="button" className="btn primary sm" disabled={pending} onClick={() => void deploy(t, rs)}><Lu.ArrowUpRight size={13} />{rs.length > 1 ? "Deploy all" : "Deploy"}</button>
              </> : kind === "topublish" ? <a className="btn primary sm" href={runHref(t.id, first.siteId)}><Lu.FileText size={13} />Review post</a>
              : kind === "review" ? <a className="btn sm" href={runHref(t.id, rs.length === 1 ? first.siteId : undefined)}><Lu.ListChecks size={13} />Review</a>
              : <>
                {rs.length === 1 && <button type="button" className="btn sm" disabled={pending} onClick={() => askDora(t, first)}><Mark size={13} mono />{first.fix ? "DORA's chat" : "Ask DORA"}</button>}
                {rs.length > 1 && <a className="btn sm" href={runHref(t.id)}>Open run</a>}
                <button type="button" className="btn ghost sm" disabled={pending} onClick={() => rerun(t, rs.map((x) => x.siteId))}><Lu.RefreshCw size={13} />Re-run</button>
              </>}
            </div>
          </article>;
        })}
      </div> : <p className="ap-none"><Lu.CircleCheck size={16} />Nothing needs you. Updates ready to deploy, posts to publish, changes to approve and failed websites show up here.</p>}
    </section>

    <section className="routine-index" aria-labelledby="ap-routines-title">
      <header><h2 id="ap-routines-title" className="ap-sec-title">Routines <span className="count num">{data.routines.length}</span></h2><span>Last runs · next run, local time</span></header>
      {data.routines.map((r) => {
        const Glyph = glyphs[r.kind] ?? Lu.Activity;
        const tasks = data.recent.filter((t) => routineOf(t, data.routines)?.id === r.id);
        const active = tasks.find((t) => t.runs.some((x) => x.state === "running" || x.state === "queued" || x.state === "review"));
        const checking = tasks.some((t) => t.preflight?.status === "checking");
        const left = countdown(r.nextRunAt);
        const kinds = r.kinds?.length ? r.kinds : [r.kind];
        const std = r.autonomy === "standard";
        const custom = kinds.includes("custom");
        return <div key={r.id} className={cx("routine-line", routine === r && "selected", !r.active && "paused")}>
          <button className="routine-choose" onClick={() => onRoutine(routine === r ? "" : r.id)} aria-pressed={routine === r} title={routine === r ? "Show every routine's runs" : `Show only ${r.name}'s runs`}>
            <span className="routine-glyph"><Glyph size={17} /></span>
            <span className="routine-name"><b>{r.name}<span className={cx("routine-mode", std ? "std" : "ai")}>{std ? "Standard · no AI" : custom ? "Custom · drafts" : "AI"}</span></b>
              <small>{custom ? `${name(r.siteIds[0] ?? "")} · ${r.template === "blog" ? "Writes a blog post" : "Follows your instructions"}` : `${plural(r.siteIds.length, "website")} · ${kinds.map((k) => data.kinds[k]?.label ?? k).join(" · ")}`}</small></span>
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
          <button type="button" className="btn ghost sm" onClick={() => onEdit(r)} aria-label={`Edit ${r.name}`}><Lu.Pencil size={14} />Edit</button>
          <Menu>
            <MenuTrigger className="icon-btn" aria-label={"More for " + r.name}><Icon.More size={17} /></MenuTrigger>
            <MenuContent align="end">
              {r.lastTaskId && <MenuItem onSelect={() => navigate(runHref(r.lastTaskId!))}><Lu.ScrollText size={15} />Open the last run</MenuItem>}
              {r.lastTaskId && <MenuItem onSelect={() => onReport(r.id)}><Lu.Clipboard size={15} />Report of the last run</MenuItem>}
              <MenuItem disabled={pending} onSelect={() => void execute(() => api.updateRoutine(r.id, { active: !r.active }), r.active ? `${r.name} paused` : `${r.name} scheduled again`)}>
                {r.active ? <Lu.Pause size={14} /> : <Icon.Calendar size={14} />}{r.active ? "Pause schedule" : "Resume schedule"}
              </MenuItem>
              {active && <MenuItem disabled={pending} onSelect={() => void stop(active)}><Icon.Stop size={16} />Stop current run</MenuItem>}
              <MenuSeparator />
              <MenuItem destructive onSelect={() => onDelete(r)}><Icon.Trash size={15} />Delete routine</MenuItem>
            </MenuContent>
          </Menu>
        </div>;
      })}
      {!data.routines.length && <p className="flow-empty">No routines yet. Press New routine to check your websites on a schedule.</p>}
    </section>

    <section className="flow-main ap-runs" aria-labelledby="ap-runs-title">
      <div className="flow-head"><div><h2 id="ap-runs-title">{routine ? `${routine.name} · runs` : "Runs"}</h2>
        <small className="num">{plural(runs.length, "run")}{filtered ? " match" : ""} · refreshes every {running ? 4 : 15}s</small></div>
        {filtered && <button type="button" className="btn sm ghost" onClick={reset}>Show all runs</button>}
      </div>
      <div className="flow-tools">
        <label className="flow-search"><Icon.Search size={16} /><input type="search" placeholder="Find a run, website or #number…" aria-label="Search runs" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <select aria-label="Filter by routine" value={routine?.id ?? ""} onChange={(e) => onRoutine(e.target.value)}><option value="">All routines</option>{data.routines.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
        <select aria-label="Filter by website" value={site} onChange={(e) => selectSite(e.target.value)}><option value="">All websites</option>{siteIds.map((id) => <option key={id} value={id}>{name(id)}</option>)}</select>
        <select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{RUN_FILTERS.map((l) => <option key={l} value={l}>{LOOK_WORD[l]}</option>)}</select>
        <button type="button" aria-label="Refresh runs" onClick={refresh} title="Refresh now"><Lu.RefreshCw size={15} /></button>
      </div>

      {shown.length > 0 && <div className="runs-list" role="list">
        {shown.map((t) => {
          const owner = routineOf(t, data.routines);
          const l = taskLook(t);
          const moving = l === "running";
          const latest = isLatest(t);
          const of = (f: (x: Look) => boolean) => t.runs.filter((x) => f(runLook(x)));
          const ready = of((x) => x === "ready"), bad = of(isBad), review = of((x) => x === "review"), post = of((x) => x === "topublish");
          const title = titleOf(t, owner);
          return <div className={cx("run-row", l, !latest && "old")} key={t.id} role="listitem">
            <span className={cx("run-row-ico", l)} title={LOOK_WORD[l]}><LookIcon look={l} size={16} /><span className="sr-only">{LOOK_WORD[l]}</span></span>
            <div className="run-row-title">
              <a href={runHref(t.id)}>{title} <span className="flow-n num">{runNumber(t.key)}</span></a>
              <small>{triggerOf(t)} · <time dateTime={t.createdAt} title={exactly(t.createdAt)}>{since(t.createdAt)}</time>{t.jira && <> · <a href={t.jira.url} target="_blank" rel="noreferrer">{t.jira.key}</a></>}</small>
            </div>
            <div className="run-row-sites">
              <span className="run-dots" aria-label="Websites">
                {t.runs.map((r) => { const rl = runLook(r); return <a key={r.siteId} className={rl} href={runHref(t.id, r.siteId)} title={`${name(r.siteId)} · ${LOOK_WORD[rl]}`} aria-label={`${name(r.siteId)}: ${LOOK_WORD[rl]}`} />; })}
              </span>
              <small className="num">{t.runs.length ? siteSummary(t) : "No websites"}</small>
            </div>
            <small className="run-row-time num" title="How long it took">{duration(t, moving)}</small>
            <span className="run-row-act">
              {moving ? <a className="btn sm" href={runHref(t.id)}><Lu.ScrollText size={13} />Watch</a>
                : ready.length && latest ? <button type="button" className="btn primary sm" disabled={pending} onClick={() => void deploy(t, ready)}><Lu.ArrowUpRight size={13} />{ready.length > 1 ? "Deploy all" : "Deploy"}</button>
                : post.length ? <a className="btn primary sm" href={runHref(t.id, post[0].siteId)}><Lu.FileText size={13} />Review post</a>
                : review.length ? <a className="btn sm" href={runHref(t.id, review.length === 1 ? review[0].siteId : undefined)}><Lu.ListChecks size={13} />Review</a>
                : bad.length === 1 && latest ? <button type="button" className="btn sm" disabled={pending} onClick={() => askDora(t, bad[0])}><Mark size={13} mono />{bad[0].fix ? "DORA's chat" : "Ask DORA"}</button>
                : <a className="run-row-link" href={runHref(t.id)}>View run <Lu.ArrowRight size={14} /></a>}
            </span>
            <Menu>
              <MenuTrigger className="icon-btn" aria-label={`More for ${title} ${runNumber(t.key)}`}><Icon.More size={16} /></MenuTrigger>
              <MenuContent align="end">
                <MenuItem onSelect={() => navigate(runHref(t.id))}><Lu.ScrollText size={15} />Open the run</MenuItem>
                {moving ? <MenuItem disabled={pending} onSelect={() => void stop(t)}><Icon.Stop size={16} />Stop the run</MenuItem> : <>
                  {bad.length > 0 && <MenuItem disabled={pending} onSelect={() => rerun(t, bad.map((x) => x.siteId))}><Lu.RefreshCw size={14} />Re-run failed websites <span className="num">({bad.length})</span></MenuItem>}
                  {t.runs.length > 0 && <MenuItem disabled={pending || t.preflight?.status === "checking"} onSelect={() => rerun(t, t.runs.map((x) => x.siteId))}><Lu.RefreshCw size={14} />Re-run every website</MenuItem>}
                </>}
                {owner && <MenuItem onSelect={() => onEdit(owner)}><Lu.Pencil size={14} />Edit {owner.name}</MenuItem>}
                <MenuItem onSelect={() => { void navigator.clipboard.writeText(location.origin + runHref(t.id)).then(() => toast.success("Link copied")); }}><Lu.Copy size={14} />Copy link</MenuItem>
              </MenuContent>
            </Menu>
          </div>;
        })}
      </div>}

      {runs.length > PAGE && <footer className="runs-pager">
        <small className="num">{at * PAGE + 1}–{Math.min(runs.length, at * PAGE + PAGE)} of {runs.length}</small>
        <button type="button" className="btn sm ghost" disabled={at === 0} onClick={() => setPage(at - 1)}><Lu.ArrowRight size={14} className="flip" />Newer</button>
        <span className="num">Page {at + 1} of {pages}</span>
        <button type="button" className="btn sm ghost" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>Older<Lu.ArrowRight size={14} /></button>
      </footer>}
      {data.recent.length >= 60 && at >= pages - 1 && <p className="runs-more">Showing the last 60 runs. Older runs are on the Tasks board.</p>}

      {!runs.length && <div className="flow-empty">{data.recent.length ? <>No runs match. <button type="button" className="btn sm" onClick={reset}>Show all runs</button></> : "No runs yet. Press Run now on a routine, or wait for its schedule."}</div>}
    </section>
  </div>;
}
