import { useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { Icon } from "./icons";
import type { BoardTask, BoardView, TaskStatus } from "./types";
import { AppShell } from "./components/shell/AppShell";
import { SignIn } from "./components/SignIn";
import { JiraDialog } from "./components/JiraDialog";
import { Checkbox, DateTimeRangePicker, EmptyState, Num, PageHeader, Segmented, Skeleton, StatTile, Switch, Tip, reduceMotion, toast, usePoll } from "./components/ui";
import { BoardColumns, ProgressMap } from "./tasks/views";
import { TaskSheet } from "./tasks/TaskSheet";
import { JiraImportDialog, NewTaskDialog } from "./tasks/NewTaskDialog";
import { COLUMNS, PRIORITIES, canStart, canStop } from "./tasks/meta";

type View = "board" | "map" | "list";
type Dialog = "" | "new" | "jira" | "connect";

const param = (k: string) => new URLSearchParams(location.search).get(k) ?? "";
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const rank = (t: BoardTask) => PRIORITIES.findIndex((p) => p.value === t.priority);
/** "3 working · 2 queued", leaving out a zero. */
const working = (c: { running: number; queued: number }) => [c.running && `${c.running} working`, c.queued && `${c.queued} queued`].filter(Boolean).join(" · ");

/** How many tasks are in each column, and how many site runs in each state. */
function count(tasks: BoardTask[]) {
  const c = { todo: 0, active: 0, review: 0, done: 0, runs: 0, running: 0, queued: 0, approvals: 0, paused: 0, failed: 0, stopped: 0, doneRuns: 0 };
  for (const t of tasks) {
    c[t.status]++;
    for (const r of t.runs) {
      c.runs++;
      if (r.state === "running") c.running++;
      else if (r.state === "queued") c.queued++;
      else if (r.state === "review") { if (r.jobStatus === "paused") c.paused++; else c.approvals++; }
      else if (r.state === "failed") c.failed++;
      else if (r.state === "stopped") c.stopped++;
      else if (r.state === "done") c.doneRuns++;
    }
  }
  return c;
}

/**
 * The task board: one task for many sites. Each site runs the task in its own chat session, a few sessions at a
 * time and one per site; the board shows where every task stands (Board) and every site's state (Progress map).
 */
export default function TasksPage() {
  const [data, setData] = useState<BoardView | null>(null);
  const [err, setErr] = useState<{ status: number; message: string } | null>(null);
  const [view, setView] = useState<View>(() => (param("view") === "map" ? "map" : param("view") === "list" ? "list" : "board"));
  const [q, setQ] = useState(() => param("q"));
  const [site, setSite] = useState(() => param("site"));
  const [range, setRange] = useState({ since: "", until: "" });
  const [archived, setArchived] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [openKey, setOpenKey] = useState(() => param("task"));
  const [dialog, setDialog] = useState<Dialog>("");
  const searchRef = useRef<HTMLInputElement>(null);
  /** Each load and each local change takes a number; a poll that answers after a newer one is dropped. */
  const seq = useRef(0);

  const fatal = err?.status === 401 || err?.status === 403;
  async function load() {
    const n = ++seq.current;
    try {
      const v = await api.board(archived);
      if (n === seq.current) { setData(v); setErr(null); }
      return v;
    } catch (e) {
      if (n === seq.current) setErr({ status: e instanceof ApiError ? e.status : 0, message: (e as Error).message });
      return null;
    }
  }
  const tasks = data?.tasks ?? [];
  const sites = data?.sites ?? [];
  const all = useMemo(() => count(tasks), [tasks]);
  // Poll fast while something runs, slowly otherwise; a hidden tab doesn't poll.
  usePoll(() => { if (!fatal) void load(); }, all.active ? 2500 : 8000, [archived, fatal]);

  // The view, the filters and the open task live in the address, so a link opens the same board.
  useEffect(() => {
    const u = new URL(location.href);
    const put = (k: string, v: string) => (v ? u.searchParams.set(k, v) : u.searchParams.delete(k));
    put("view", view === "board" ? "" : view); put("q", q.trim()); put("site", site); put("task", openKey);
    history.replaceState(null, "", u);
  }, [view, q, site, openKey]);

  const siteMap = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  const filtered = !!(q.trim() || site || range.since || range.until);
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const from = range.since ? Date.parse(range.since) : -Infinity;
    const to = range.until ? Date.parse(range.until) + 59_999 : Infinity;
    return tasks
      .filter((t) => {
        if (site && !t.runs.some((r) => r.siteId === site)) return false;
        const at = Date.parse(t.updatedAt);
        if (at < from || at > to) return false;
        if (!words.length) return true;
        const hay = `${t.key} ${t.title} ${t.labels.join(" ")} ${t.jira?.key ?? ""} ${t.runs.map((r) => siteMap.get(r.siteId)?.name ?? "").join(" ")}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt));
  }, [tasks, q, site, range, siteMap]);
  const stats = useMemo(() => count(shown), [shown]);
  const needsYou = tasks.filter((t) => !t.archived && t.status === "review").length;
  const openTask = openKey ? tasks.find((t) => t.key === openKey || t.id === openKey) : undefined;
  const sel = tasks.filter((t) => selected.has(t.id));
  const mapSites = site && siteMap.has(site) ? new Map([[site, siteMap.get(site)!]]) : siteMap;

  useEffect(() => { document.title = `${needsYou ? `(${needsYou}) ` : ""}Tasks · Livecrafts`; }, [needsYou]);
  // A task that left the board (deleted, archived) closes; a selection keeps only tasks still on it.
  useEffect(() => { if (data && openKey && !openTask) setOpenKey(""); }, [data, openKey, openTask]);
  useEffect(() => {
    setSelected((s) => { const ids = new Set(tasks.map((t) => t.id)); const n = new Set([...s].filter((id) => ids.has(id))); return n.size === s.size ? s : n; });
  }, [tasks]);

  // C: new task. /: search. Escape: clear the selection. Not while typing or while a dialog is open.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || dialog || openKey || !data) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable='true'], dialog, [role='dialog'], [role='menu']")) return;
      if ((e.key === "c" || e.key === "C") && sites.length) { e.preventDefault(); setDialog("new"); }
      else if (e.key === "/") { e.preventDefault(); searchRef.current?.focus(); }
      else if (e.key === "Escape" && selected.size) setSelected(new Set());
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [dialog, openKey, data, sites.length, selected.size]);

  /* ------------------------------------------------------------ changes */
  const merge = (t: BoardTask) => {
    seq.current++;
    setData((d) => d && {
      ...d,
      tasks: t.archived && !archived ? d.tasks.filter((x) => x.id !== t.id)
        : d.tasks.some((x) => x.id === t.id) ? d.tasks.map((x) => (x.id === t.id ? t : x)) : [t, ...d.tasks],
    });
  };
  const drop = (id: string) => { seq.current++; setData((d) => d && { ...d, tasks: d.tasks.filter((x) => x.id !== id) }); };
  const created = (ts: BoardTask[]) => {
    seq.current++;
    setData((d) => d && { ...d, tasks: [...ts, ...d.tasks.filter((x) => !ts.some((y) => y.id === x.id))] });
    setDialog("");
  };
  const mark = (id: string, on: boolean) => setBusy((b) => { const n = new Set(b); if (on) n.add(id); else n.delete(id); return n; });
  const select = (id: string, on: boolean) => setSelected((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  const openById = (id: string) => setOpenKey(tasks.find((t) => t.id === id)?.key ?? id);
  const clearFilters = () => { setQ(""); setSite(""); setRange({ since: "", until: "" }); };

  async function startOne(t: BoardTask) {
    mark(t.id, true);
    try {
      const n = await api.startTask(t.id);
      merge(n);
      toast.success(`${t.key} queued on ${plural(n.runs.filter((r) => r.state === "queued" || r.state === "running").length, "site")}`);
    } catch (e) { toast.error((e as Error).message); }
    finally { mark(t.id, false); }
  }

  async function bulk(kind: "start" | "stop" | "archive") {
    const list = kind === "start" ? sel.filter(canStart) : kind === "stop" ? sel.filter(canStop) : sel.filter((t) => !t.archived && t.status !== "active");
    if (!list.length) return;
    setBulkBusy(true);
    try {
      if (kind === "start") {
        const r = await api.startTasks(list.map((t) => t.id));
        for (const p of r.problems) toast.error(`${tasks.find((t) => t.id === p.id)?.key ?? "A task"}: ${p.error}`);
        if (r.started) toast.success(`${plural(r.started, "task")} queued`);
      } else {
        const res = await Promise.allSettled(list.map((t) => (kind === "stop" ? api.stopTask(t.id) : api.updateTask(t.id, { archived: true }))));
        const ok = list.filter((_, i) => res[i].status === "fulfilled");
        res.forEach((x, i) => { if (x.status === "rejected") toast.error(`${list[i].key}: ${(x.reason as Error).message}`); });
        if (ok.length && kind === "stop") toast.success(`${plural(ok.length, "task")} stopped`);
        if (ok.length && kind === "archive") toast(`${plural(ok.length, "task")} archived`, { action: { label: "Undo", onAction: () => void restore(ok.map((t) => t.id)) } });
      }
      setSelected(new Set());
    } catch (e) { toast.error((e as Error).message); }
    finally { setBulkBusy(false); void load(); }
  }
  async function restore(ids: string[]) {
    await Promise.allSettled(ids.map((id) => api.updateTask(id, { archived: false })));
    void load();
  }

  async function syncJira() {
    setSyncing(true);
    try { await api.refreshBoardJira(); await load(); toast.success("Jira statuses updated"); }
    catch (e) { toast.error((e as Error).message); }
    finally { setSyncing(false); }
  }
  async function afterConnect() {
    const was = !!data?.jira.connected;
    setDialog("");
    const v = await load();
    if (v?.jira.connected && !was) setDialog("jira");
  }
  function showColumn(status: TaskStatus) {
    setView("board");
    requestAnimationFrame(() => document.getElementById(`col-${status}`)?.scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "nearest", inline: "nearest" }));
  }

  if (err?.status === 401) return <SignIn reason="Sign in to open the task board." />;

  const ready = !!data && !fatal;
  return (
    <AppShell active="tasks" badges={{ tasks: needsYou }} wide>
      <div className="page wide tb-page route-enter">
        <PageHeader
          eyebrow={ready ? (all.running || all.queued
            ? <><span className="live-dot info" aria-hidden="true" />{working(all)} · up to {data!.parallel} at a time</>
            : <>Task board · up to {plural(data!.parallel, "session")} at a time</>) : "Task board"}
          title="Tasks"
          description="Give one job to many sites. Each site runs it in its own session, a few at a time; approve changes as they come and follow every site here."
          actions={ready && sites.length > 0 && <>
            <button type="button" className="btn" onClick={() => setDialog("jira")}><Icon.Ticket size={15} />Import from Jira</button>
            <Tip content={<>New task <span className="tip-kbd">C</span></>}>
              <button type="button" className="btn primary" onClick={() => setDialog("new")}><Icon.Plus size={15} />New task</button>
            </Tip>
          </>}
        />

        {err?.status === 403 ? (
          <EmptyState icon={<Icon.Shield size={22} />} title="The task board is for owners and developers" description="Ask an owner of this workspace for access, or go back to your chat." action={<a className="btn" href="/">Back to the chat</a>} />
        ) : !data ? (
          err ? <div className="banner error tb-error">{err.message}<button type="button" className="btn sm" onClick={() => void load()}>Try again</button></div> : <BoardSkeleton />
        ) : !sites.length ? (
          <EmptyState icon={<Icon.Globe size={22} />} title="Connect a site first" description="Tasks run on your WordPress sites. Add one in the chat (Sites), then come back to give it work." action={<a className="btn primary" href="/">Open the chat</a>} />
        ) : !tasks.length && !filtered ? (
          <Onboarding onNew={() => setDialog("new")} onImport={() => setDialog("jira")} />
        ) : (
          <>
            {err && <div className="banner error tb-error" role="status">Couldn't refresh the board: {err.message}. Trying again.</div>}
            <details className="task-stats"><summary>Task summary · {stats.review} need review</summary><div className="stats-row">
              <StatTile label="In progress" value={<Num value={stats.active} />}
                hint={stats.running || stats.queued ? working(stats) : "Nothing running"} />
              <StatTile label="Needs you" value={<Num value={stats.review} />} tone={stats.review ? "warning" : undefined}
                hint={stats.review ? [stats.approvals && plural(stats.approvals, "approval"), stats.failed && `${stats.failed} failed`, stats.paused && `${stats.paused} paused`, stats.stopped && `${stats.stopped} stopped`].filter(Boolean).join(" · ") : "Nothing waits for you"}
                onOpen={stats.review ? () => showColumn("review") : undefined} openLabel="Show the tasks that need you" />
              <StatTile label="Done" value={<Num value={stats.done} />} hint={`of ${plural(shown.length, "task")}${filtered ? " shown" : ""}`} />
              <StatTile label="Site runs done" value={<><Num value={stats.doneRuns} /><span className="stat-of num">/{stats.runs}</span></>} />
            </div></details>

            <div className="tb-bar">
              <Segmented size="sm" aria-label="View" value={view} onValueChange={setView}
                items={[{ value: "board", label: <><Icon.Board size={14} />Board</> }, {value:"list",label:"List"}, { value: "map", label: <><Icon.Grid size={14} />Progress map</> }]} />
              <div className="tb-search">
                <Icon.Search size={14} />
                <input ref={searchRef} className="input sm" type="search" value={q} placeholder="Search tasks" aria-label="Search tasks"
                  onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && q) { e.preventDefault(); setQ(""); } }} />
                {!q && <kbd className="kbd" aria-hidden="true">/</kbd>}
              </div>
              <select className="select-native sm tb-site" aria-label="Filter by site" value={site} onChange={(e) => setSite(e.target.value)}>
                <option value="">All sites</option>
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <DateTimeRangePicker label="Updated" className="sm" since={range.since} until={range.until} onChange={(since, until) => setRange({ since, until })} />
              {filtered && <button type="button" className="btn sm ghost" onClick={clearFilters}>Clear filters</button>}
              <span className="grow" />
              <label className="check-row tb-switch"><Switch checked={archived} onCheckedChange={setArchived} />Show archived</label>
              {data.jira.connected && (
                <Tip content="Read the status of every linked issue from Jira">
                  <button type="button" className="btn sm ghost" disabled={syncing} onClick={() => void syncJira()}>{syncing ? <span className="spin xs" /> : <Icon.Retry size={14} />}Sync Jira</button>
                </Tip>
              )}
            </div>

            {sel.length > 0 && (
              <div className="tb-bulk anim-pop" role="region" aria-label="Selected tasks">
                <Checkbox checked={sel.length >= shown.length ? true : "indeterminate"} aria-label="Select every task shown"
                  onCheckedChange={(c) => setSelected(c ? new Set(shown.map((t) => t.id)) : new Set())} />
                <strong className="num">{sel.length} selected</strong>
                <span className="tb-bulk-sep" aria-hidden="true" />
                <button type="button" className="btn sm" disabled={bulkBusy || !sel.some(canStart)} onClick={() => void bulk("start")}><Icon.Play size={13} />Start</button>
                <button type="button" className="btn sm" disabled={bulkBusy || !sel.some(canStop)} onClick={() => void bulk("stop")}><Icon.Stop size={13} />Stop</button>
                <button type="button" className="btn sm" disabled={bulkBusy || !sel.some((t) => !t.archived && t.status !== "active")} onClick={() => void bulk("archive")}><Icon.Archive size={13} />Archive</button>
                {bulkBusy && <span className="spin xs" />}
                <span className="grow" />
                <button type="button" className="btn sm ghost" onClick={() => setSelected(new Set())}>Clear selection</button>
              </div>
            )}

            {!shown.length ? (
              filtered
                ? <EmptyState compact icon={<Icon.Filter size={20} />} title="No task matches" description="Try other words, another site or a wider date range." action={<button type="button" className="btn" onClick={clearFilters}>Clear filters</button>} />
                : <EmptyState compact icon={<Icon.Archive size={20} />} title="Nothing here" description="No task is on the board." />
            ) : view === "list" ? (
              <div className="task-list">{shown.map(t=><button key={t.id} onClick={()=>openById(t.id)}>
                <b>{t.title}</b><span>{t.runs.map(r=>siteMap.get(r.siteId)?.name).join(", ")}</span>
                <span>{{todo:"To do",active:"In progress",review:"Needs review",done:"Done"}[t.status]}</span>
              </button>)}</div>
            ) : view === "board" ? (
              <BoardColumns tasks={shown} sites={siteMap} selected={selected} onSelect={select} onOpen={openById} onStart={(t) => void startOne(t)} busy={busy} />
            ) : (
              <ProgressMap tasks={shown} sites={mapSites} onOpen={openById} />
            )}
          </>
        )}
      </div>

      {openTask && data && (
        <TaskSheet key={openTask.id} task={openTask} sites={sites} jiraConnected={data.jira.connected}
          onClose={() => setOpenKey("")} onChanged={merge} onDeleted={(id) => { drop(id); setOpenKey(""); }} />
      )}
      {dialog === "new" && data && <NewTaskDialog sites={sites} jiraConnected={data.jira.connected} onClose={() => setDialog("")} onCreated={created} />}
      {dialog === "jira" && data && <JiraImportDialog sites={sites} jiraConnected={data.jira.connected} onConnect={() => setDialog("connect")} onClose={() => setDialog("")} onCreated={created} />}
      {dialog === "connect" && <JiraDialog onClose={() => void afterConnect()} />}
    </AppShell>
  );
}

/** The first visit: what the board does, in three steps, and the two ways to start. */
function Onboarding({ onNew, onImport }: { onNew: () => void; onImport: () => void }) {
  return (
    <div className="card-v tb-onboard anim-rise">
      <EmptyState icon={<Icon.Board size={22} />} title="One task, many sites"
        description="Write a task once and pick the sites. Livecrafts runs a session on each, a few at a time, and shows every site's progress here."
        action={<div className="tb-onboard-actions">
          <button type="button" className="btn primary" onClick={onNew}><Icon.Plus size={15} />New task</button>
          <button type="button" className="btn" onClick={onImport}><Icon.Ticket size={15} />Import from Jira</button>
        </div>} />
      <ol className="tb-steps">
        <li><span className="tb-step-n num">1</span><div><strong>Write the task</strong><p>One task or a whole list, with instructions, a priority and labels.</p></div></li>
        <li><span className="tb-step-n num">2</span><div><strong>Pick the sites</strong><p>Each site gets its own session. A site never runs two tasks at once.</p></div></li>
        <li><span className="tb-step-n num">3</span><div><strong>Approve and follow</strong><p>Approve changes as they come and watch the map fill in. Linked Jira issues are updated as you go.</p></div></li>
      </ol>
    </div>
  );
}

function BoardSkeleton() {
  return (
    <div className="tb-skeleton" aria-busy="true" aria-label="Loading the board">
      <div className="stats-row">
        {[0, 1, 2, 3].map((i) => <div key={i} className="stat-tile"><Skeleton style={{ width: 84 }} /><Skeleton style={{ width: 44, height: 26, marginTop: 16 }} /></div>)}
      </div>
      <div className="board">
        {COLUMNS.map((c) => (
          <section key={c.status} className="bcol">
            <header className="bcol-head"><Skeleton style={{ width: 88 }} /></header>
            <div className="bcol-list">
              {[0, 1].map((i) => <div key={i} className="tcard skel"><Skeleton style={{ width: "36%" }} /><Skeleton style={{ width: "82%", height: 16 }} /><Skeleton style={{ height: 6 }} /></div>)}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
