import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { ErrorNote, humanizeError } from "./components/ErrorNote";
import { doingLabel } from "./components/Messages";
import { ReportBar } from "./components/ReportBar";
import { SiteGlyph } from "./components/shell/Shell";
import { useShell } from "./components/shell/ShellContext";
import { elapsed, useTick } from "./components/TaskCard";
import { navigate, runHref } from "./router";
import { ago } from "./util";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { api, buildTimeline } from "./api";
import { RunJiraModal } from "./components/RunJiraModal";
import { AppShell } from "./components/shell/AppShell";
import { Badge, Checkbox, EmptyState, Modal, PageHeader, Segmented, Skeleton, StatTile, Switch, confirmAction, cx, toast, usePoll } from "./components/ui";
import { Icon, Lu } from "./icons";
import type { Autonomy, AutopilotState, BoardTask, JobEvent, Routine, RoutineEvery, RoutineKind, RoutineReport, RunState, Site, TaskRun } from "./types";

const AUTONOMY_ITEMS: Array<{ value: Autonomy; label: string }> = [
  { value: "report", label: "Just report" },
  { value: "ask", label: "Fix & ask" },
  { value: "auto-safe", label: "Auto-safe" },
];

const EVERY_ITEMS: Array<{ value: RoutineEvery; label: string }> = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
];

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const AUTONOMY_TONE: Record<Autonomy, "default" | "warning" | "success"> = {
  report: "default",
  ask: "warning",
  "auto-safe": "success",
};

function formatSchedule(r: Routine) {
  if (r.every === "daily") return `Daily · ${r.time}`;
  if (r.every === "weekly") return `Weekly · ${DAYS[r.day] ?? "Mon"} ${r.time}`;
  return `Monthly · Day ${r.day} ${r.time}`;
}

function RoutineModal({ open, onClose, initial, sites, kinds, onSaved }: {
  open: boolean;
  onClose: () => void;
  initial: Routine | null;
  sites: Site[];
  kinds: AutopilotState["kinds"];
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [selectedKinds, setSelectedKinds] = useState<RoutineKind[]>(["health-fix"]);
  const [siteIds, setSiteIds] = useState<string[]>([]);
  const [every, setEvery] = useState<RoutineEvery>("weekly");
  const [day, setDay] = useState(1);
  const [time, setTime] = useState("09:00");
  const [autonomy, setAutonomy] = useState<Autonomy>("ask");
  const [escalate, setEscalate] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (initial) {
      setName(initial.name);
      setSelectedKinds(initial.kinds?.length ? initial.kinds : [initial.kind]);
      setSiteIds(initial.siteIds);
      setEvery(initial.every);
      setDay(initial.day);
      setTime(initial.time);
      setAutonomy(initial.autonomy);
      setEscalate(initial.escalate);
    } else {
      setName("");
      setSelectedKinds(["health-fix", "plugin-updates"]);
      setSiteIds(sites.map((s) => s.id));
      setEvery("weekly");
      setDay(1);
      setTime("09:00");
      setAutonomy("auto-safe");
      setEscalate(true);
    }
  }, [open, initial, sites]);

  const toggleKind = (k: RoutineKind) =>
    setSelectedKinds((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));

  const toggleSite = (id: string) =>
    setSiteIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!siteIds.length || !selectedKinds.length) return;
    setBusy(true);
    try {
      const defaultName = selectedKinds.length === 1
        ? kinds[selectedKinds[0]]?.label
        : `${kinds[selectedKinds[0]]?.label ?? "AMC"} + ${selectedKinds.length - 1} more`;
      const payload = {
        name: name.trim() || defaultName,
        kind: selectedKinds[0],
        kinds: selectedKinds,
        siteIds,
        every,
        day,
        time,
        tzOffset: new Date().getTimezoneOffset(),
        autonomy,
        escalate,
      };
      if (initial) {
        await api.updateRoutine(initial.id, payload);
        toast.success("Routine updated");
      } else {
        await api.createRoutine(payload);
        toast.success("Routine created");
      }
      onSaved();
      onClose();
    } catch (err) {
      toast.error((err as Error).message || "Could not save routine");
    } finally {
      setBusy(false);
    }
  };

  const kindKeys = Object.keys(kinds) as RoutineKind[];
  const safeList = [...new Set(selectedKinds.flatMap((k) => kinds[k]?.safe ?? []))];

  return (
    <Modal open={open} onClose={onClose} title={initial ? "Edit routine" : "New routine"} description="Select one or more AMC tasks to run as a unified checklist across your sites.">
      <form onSubmit={submit}>
        <div className="modal-body" style={{ display: "grid", gap: 14 }}>
          <label className="field">
            <span className="field-label">Routine name (optional)</span>
            <input className="input" data-autofocus placeholder={selectedKinds.length === 1 ? (kinds[selectedKinds[0]]?.label ?? "Routine name") : "Weekly AMC Maintenance"} value={name} onChange={(e) => setName(e.target.value)} />
          </label>

          <div className="field">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span className="field-label">AMC Tasks ({selectedKinds.length} selected)</span>
              <button type="button" className="btn ghost sm" onClick={() => setSelectedKinds(selectedKinds.length === kindKeys.length ? [kindKeys[0]] : kindKeys)}>
                {selectedKinds.length === kindKeys.length ? "Select one" : "Select all"}
              </button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, padding: "4px 2px" }}>
              {kindKeys.map((k) => (
                <label key={k} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13.5, cursor: "pointer", padding: "6px 8px", borderRadius: 8, border: "1px solid var(--border)", background: selectedKinds.includes(k) ? "var(--surface-2, rgba(255,255,255,0.03))" : "transparent" }}>
                  <Checkbox checked={selectedKinds.includes(k)} onCheckedChange={() => toggleKind(k)} />
                  <span>{kinds[k].label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="field">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span className="field-label">Sites ({siteIds.length} selected)</span>
              <button type="button" className="btn ghost sm" onClick={() => setSiteIds(siteIds.length === sites.length ? [] : sites.map((s) => s.id))}>
                {siteIds.length === sites.length ? "Clear all" : "Select all"}
              </button>
            </div>
            <div style={{ display: "grid", gap: 6, maxHeight: 150, overflowY: "auto", padding: "4px 2px", position: "relative" }}>
              {sites.map((s) => (
                <label key={s.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13.5, cursor: "pointer" }}>
                  <Checkbox checked={siteIds.includes(s.id)} onCheckedChange={() => toggleSite(s.id)} />
                  <span>{s.name}</span>
                </label>
              ))}
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1.4fr 0.8fr 0.8fr", gap: 10, alignItems: "end" }}>
            <div className="field">
              <span className="field-label">Schedule</span>
              <Segmented aria-label="Schedule frequency" value={every} onValueChange={(v) => setEvery(v as RoutineEvery)} items={EVERY_ITEMS} />
            </div>
            {every === "weekly" ? (
              <label className="field">
                <span className="field-label">Day</span>
                <select className="select-native" value={day} onChange={(e) => setDay(Number(e.target.value))}>
                  {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
                </select>
              </label>
            ) : every === "monthly" ? (
              <label className="field">
                <span className="field-label">Day (1–28)</span>
                <input className="input num" type="number" min={1} max={28} value={day} onChange={(e) => setDay(Number(e.target.value))} />
              </label>
            ) : <div />}
            <label className="field">
              <span className="field-label">Time</span>
              <input className="input mono" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
            </label>
          </div>

          <div className="field">
            <span className="field-label">Autonomy</span>
            <Segmented aria-label="Autonomy level" value={autonomy} onValueChange={(v) => setAutonomy(v as Autonomy)} items={AUTONOMY_ITEMS} />
            <span className="field-hint">
              {autonomy === "report" && "Inspect and report only; no changes made."}
              {autonomy === "ask" && "Prepares all fixes as drafts and waits for your approval."}
              {autonomy === "auto-safe" && `Safe fixes go live after checks pass${safeList.length ? ` (${safeList.join(", ")})` : ""}; everything else asks first.`}
            </span>
          </div>

          <label className="switch-row" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, cursor: "pointer" }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 500 }}>Escalate failures to support</div>
              <div className="muted" style={{ fontSize: 12.5 }}>Creates an escalation card and logs to Jira if the agent gets stuck.</div>
            </div>
            <Switch checked={escalate} onCheckedChange={setEscalate} />
          </label>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy || !siteIds.length || !selectedKinds.length}>
            {busy ? "Saving…" : initial ? "Save changes" : "Create routine"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const RUN_LABEL: Record<RunState, string> = {
  todo: "Not started", queued: "Queued", running: "Running", review: "Needs review", done: "Done", failed: "Failed", stopped: "Stopped", skipped: "Skipped",
};
const AUTONOMY_LABEL: Record<Autonomy, string> = { report: "Just report", ask: "Fix & ask", "auto-safe": "Auto-safe" };
const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");
const inWords = (iso: string) => {
  const d = Date.parse(iso) - Date.now();
  if (d <= 0) return "due now";
  const h = d / 3_600_000;
  return h < 1 ? `in ${Math.max(1, Math.round(d / 60_000))} min` : h < 48 ? `in ${Math.round(h)} h` : `in ${Math.round(h / 24)} days`;
};
/** "6d 14h" / "3h 20m" / "12m" until a time: the routine's countdown. */
const countdown = (iso: string) => {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return "now";
  if (ms < 60_000) return `${Math.ceil(ms / 1000)}s`;
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
};
const exactly = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** A ring that fills with the run's progress: the live panel's centrepiece. */
function Ring({ pct, state }: { pct: number; state: string }) {
  const r = 34, c = 2 * Math.PI * r;
  return (
    <svg className={cx("rt-ring", state)} width="84" height="84" viewBox="0 0 84 84" role="img" aria-label={`${pct}% done`}>
      <circle cx="42" cy="42" r={r} className="rt-ring-track" />
      <circle cx="42" cy="42" r={r} className="rt-ring-fill" strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)} transform="rotate(-90 42 42)" />
      <text x="42" y="47" textAnchor="middle" className="rt-ring-text num">{pct}%</text>
    </svg>
  );
}

const chatHref = (siteId: string, jobId: string) => `/?site=${encodeURIComponent(siteId)}&job=${encodeURIComponent(jobId)}`;
const live = (r: TaskRun) => r.state === "running" || r.state === "queued";
/** "just now" / "5m ago" */
const since = (iso: string) => { const a = ago(iso); return a === "now" ? "just now" : `${a} ago`; };
/** A run's report as plain text: the agent writes Markdown, the preview shows words. */
const plain = (md: string) => md.replace(/```[\s\S]*?```/g, " ").replace(/[*_`#>]+/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\n{3,}/g, "\n\n").trim();

/** The header's one line: what Automation is doing and what waits for you, from the page's own data. */
function statusLine(d: AutopilotState, routines: Routine[]) {
  const active = routines.filter((r) => r.active);
  const next = active.map((r) => r.nextRunAt).sort()[0];
  const going = d.digest.counts.running;
  const you = d.approvals.length + d.escalations.length;
  const parts = [
    `${routines.length} routine${routines.length === 1 ? "" : "s"}${active.length < routines.length ? ` (${routines.length - active.length} paused)` : ""}`,
    going ? `${going} site${going === 1 ? "" : "s"} working now` : next ? `next run ${exactly(next)}` : "nothing scheduled",
    you ? `${you} need${you === 1 ? "s" : ""} you` : "nothing needs you",
  ];
  return parts.join(" · ");
}

const routineIcons = {
  "health-fix": Lu.Activity, "plugin-updates": Lu.Puzzle, speed: Icon.Gauge,
  "vuln-scan": Icon.Shield, "broken-links": Icon.Link, "blog-draft": Icon.Edit,
};

function RunExplorer({ data, sites, manage, refresh, running }: {
  data: AutopilotState; sites: Site[]; manage: (id: string) => void; refresh: () => void; running: boolean;
}) {
  const [routineId, selectRoutine] = useState("");
  const [site, selectSite] = useState("");
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);
  const routine = data.routines.find(r => r.id === routineId);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const chooseSite = (id: string) => {
    selectSite(id);
    setCollapsed([]);
    if (routine && id && !routine.siteIds.includes(id)) selectRoutine("");
  };
  useTick(running || data.routines.some(r=>r.active));
  const name = (id: string) => sites.find(s => s.id === id)?.name ?? id;
  const siteIds = [...new Set([...sites.map(s => s.id), ...data.recent.flatMap(t => t.runs.map(r => r.siteId))])];
  const rows = data.recent.flatMap(task => {
    const owner = data.routines.find(r => task.labels.includes("routine:" + r.id) || r.lastTaskId === task.id);
    if (routine && owner?.id !== routine.id) return [];
    return task.runs.filter(r => (!site || site === r.siteId) && (!status || r.state === status) &&
      [name(r.siteId), task.title, task.key, owner?.name, task.jira?.key].join(" ").toLowerCase().includes(query.trim().toLowerCase()))
      .map(run => ({task, run, owner}));
  });
  const execute = async (action: () => Promise<unknown>) => {
    if (pending) return;
    setPending(true);
    try { await action(); refresh(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setPending(false); }
  };
  const reset = () => { selectRoutine(""); chooseSite(""); setStatus(""); setQuery(""); };
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const id = row.run.siteId;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(row);
  }
  return <div className="flow-grid">
    <section className="routine-index" aria-label="All routines">
      <header><button aria-pressed={!routine} onClick={reset}>All routines</button><span>Next execution · local time</span></header>
      {data.routines.map(r => {
        const Glyph = routineIcons[r.kind] ?? Lu.Activity;
        const tasks = data.recent.filter(t => t.id === r.lastTaskId || t.labels.includes("routine:"+r.id));
        const active = tasks.find(t => t.runs.some(x => live(x) || x.state === "review"));
        const checking = tasks.some(t => t.preflight?.status === "checking");
        const next = Date.parse(r.nextRunAt);
        const left = Math.max(0,Math.ceil((next-Date.now())/1000));
        const timer = left ? [
          left >= 86400 && Math.floor(left/86400)+"d",
          left >= 3600 && Math.floor(left/3600)%24+"h",
          Math.floor(left/60)%60+"m",
          String(left%60).padStart(2,"0")+"s",
        ].filter(Boolean).join(" ") : "Due now";
        const kinds = r.kinds?.length ? r.kinds : [r.kind];
        return <div key={r.id} className={cx("routine-line",routine === r && "selected")}>
          <button className="routine-choose" onClick={() => {
            if (r.lastTaskId) navigate(runHref(r.lastTaskId));
            else manage(r.id);
          }}>
            <Glyph size={18}/>
            <span><b>{r.name}</b><small>{r.siteIds.length} {r.siteIds.length === 1 ? "website" : "websites"} · {kinds.map(k=>data.kinds[k]?.label ?? k).join(" · ")}</small></span>
            <span className="routine-next">
              {r.active ? <><b><Icon.Clock size={14}/>{left ? "In " : ""}{timer}</b><small>{exactly(r.nextRunAt)}</small></> :
                <><b><Lu.Pause size={13}/>Paused</b><small>{formatSchedule(r)}</small></>}
            </span>
          </button>
          {r.lastTaskId && <a className="routine-logs" href={runHref(r.lastTaskId)}><Lu.ScrollText size={15}/>Run logs</a>}
          <Menu>
            <MenuTrigger className="icon-btn" aria-label={"Routine options for "+r.name}><Icon.More size={17}/></MenuTrigger>
            <MenuContent align="end">
              <MenuItem disabled={pending || !!active || checking} onSelect={()=>void execute(async()=>{
                const task = await api.runRoutine(r.id);
                navigate(runHref(task.id));
              })}><Icon.Play size={14}/>Start now</MenuItem>
              <MenuItem disabled={pending} onSelect={()=>void execute(()=>api.updateRoutine(r.id,{active:!r.active}))}>
                {r.active ? <Lu.Pause size={14}/> : <Icon.Calendar size={14}/>}{r.active ? "Pause schedule" : "Resume schedule"}
              </MenuItem>
              <MenuItem disabled={pending || !active} onSelect={async()=>{
                if (active && await confirmAction({title:"Stop "+active.key+"?", description:"Stop active websites after their current step. Their progress is saved. The schedule stays unchanged.",confirmLabel:"Stop run"}))
                  void execute(()=>api.stopTask(active.id,{siteIds:active.runs.filter(x=>live(x)||x.state==="review").map(x=>x.siteId)}));
              }}><Icon.Stop size={16}/>Stop current run</MenuItem>
              <MenuItem onSelect={()=>{reset(); selectRoutine(r.id);}}><Lu.ScrollText size={15}/>Filter run history</MenuItem>
              <MenuItem onSelect={()=>manage(r.id)}><Icon.Settings size={15}/>Manage routine</MenuItem>
            </MenuContent>
          </Menu>
        </div>;
      })}
      {!data.routines.length && <p className="flow-empty">Create a routine to schedule work across your websites.</p>}
    </section>
    <section className="flow-main">
      <div className="flow-head"><div><h2>{routine?.name ?? "Run history"}</h2>
        <small>{rows.length} site runs · Refreshes every {running ? 4 : 15}s</small></div>
        {routine && <><button className="btn sm" onClick={()=>manage(routine.id)}>Manage</button><button className="btn sm ghost" onClick={reset}>Show all</button></>}
      </div>
      <div className="flow-tools">
        <label className="flow-search"><Icon.Search size={16}/><input type="search" placeholder="Find a routine, site or task…" aria-label="Search runs" value={query} onChange={e=>{setQuery(e.target.value);setCollapsed([]);}}/></label>
        <select aria-label="Filter by website" value={site} onChange={e=>chooseSite(e.target.value)}><option value="">All sites</option>{siteIds.map(id=><option key={id} value={id}>{name(id)}</option>)}</select>
        <select aria-label="Filter by status" value={status} onChange={e=>{setStatus(e.target.value);setCollapsed([]);}}><option value="">All statuses</option>{Object.entries(RUN_LABEL).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select>
        <button aria-label="Refresh runs" onClick={refresh} title="Refresh now"><Lu.RefreshCw size={15}/></button>
      </div>
      {Array.from(groups, ([id, group]) => {
        const closed = collapsed.includes(id);
        const completed = group.filter(x => x.run.state === "done").length;
        return <section key={id} className="flow-list">
          <header>
            <button className="flow-fold" aria-expanded={!closed} onClick={() => setCollapsed(closed ? collapsed.filter(x => x !== id) : [...collapsed,id])}>
              <SiteGlyph name={name(id)}/><b>{name(id)}</b>
              <small>{completed}/{group.length} done</small>
              <Icon.ChevronDown size={15}/>
            </button>
            <div className="flow-history" aria-label="Recent runs, latest first">
              {group.slice(0,16).map(({task,run}) => <a key={task.id} className={run.state}
                title={task.title+" · "+RUN_LABEL[run.state]} aria-label={task.key+" "+RUN_LABEL[run.state]+" on "+name(id)} href={runHref(task.id,id)}/>)}
            </div>
          </header>
          {!closed && group.map(({task,run:r,owner})=>{
          const Glyph = owner ? routineIcons[owner.kind] ?? Lu.Activity : Lu.Activity;
          const active = live(r) || r.state === "review";
          const action = active ? "Stop" : r.state === "stopped" ? "Resume" : r.state === "done" ? "Restart" : r.state === "failed" ? "Retry" : "Start";
          const target = {siteIds:[r.siteId]};
          return <div className="flow-row" key={task.id+r.siteId}>
            <Glyph size={16}/>
            <div className="flow-title"><a href={runHref(task.id)}>{task.title}</a>
              <small>{task.key} · {since(r.startedAt ?? task.createdAt)} {task.jira && <a href={task.jira.url}>{task.jira.key}</a>}</small>
            </div>
            <span className={"flow-state "+r.state}><RunIcon state={r.state}/>{RUN_LABEL[r.state]}</span>
            <small className="flow-when" title={exactly(r.startedAt ?? task.createdAt)}>{r.startedAt && (r.finishedAt || live(r)) ? elapsed(r.startedAt,r.finishedAt ? Date.parse(r.finishedAt) : Date.now()) : "—"}</small>
            <a className="flow-site" href={runHref(task.id,r.siteId)} aria-label={"Steps for "+task.key+" on "+name(id)}>Logs <Lu.ArrowRight size={14}/></a>
            <Menu><MenuTrigger className="icon-btn" aria-label={"Actions for "+task.key+" on "+name(r.siteId)}><Icon.More size={16}/></MenuTrigger>
              <MenuContent align="end">
                <MenuItem onSelect={()=>navigate(runHref(task.id,r.siteId))}><Lu.ScrollText size={15}/>View steps and logs</MenuItem>
                <MenuItem disabled={pending || task.preflight?.status === "checking"} onSelect={async ()=>{
                  if (active && !await confirmAction({title:"Stop work on "+name(r.siteId)+"?",description:"This site will pause after its current step. You can resume it later. Other sites and schedules continue.",confirmLabel:"Stop"})) return;
                  void execute(()=>active ? api.stopTask(task.id,target) : api.startTask(task.id,{...target,again:r.state==="done"}));
                }}>{active ? <Icon.Stop size={16}/> : <Icon.Play size={14}/>}{action} on this site</MenuItem>
                {owner && <MenuItem onSelect={()=>manage(owner.id)}><Icon.Settings size={15}/>Manage routine</MenuItem>}
              </MenuContent>
            </Menu>
          </div>;
        })}
        </section>;
      })}
        {!rows.length && <div className="flow-empty">{data.recent.length ? <>No matching site runs. <button className="btn sm" onClick={reset}>Clear filters</button></> : "No runs yet. Create a routine or select one to run it now."}</div>}
    </section>
  </div>;
}

export default function AutopilotPage() {
  const shell = useShell();
  const [data, setData] = useState<AutopilotState | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("activity");
  const [sel, setSel] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Routine | null>(null);
  const [jiraOpen, setJiraOpen] = useState(false);
  const [reportRoutineId, setReportRoutineId] = useState<string | null | undefined>(undefined);
  const [logsTarget, setLogsTarget] = useState<{ jobId: string; siteName: string } | null>(null);
  const sites = shell.sites;

  const load = useCallback(async () => {
    try { setData(await api.autopilot()); setError(""); }
    catch (e) { setError((e as Error).message || "Could not load automation"); }
  }, []);

  useEffect(() => { void load(); }, [load]);
  const running = !!data?.recent.some((t) => t.runs.some(live) || t.preflight?.status === "checking");
  // a routine due within 2 minutes (or already due): follow it closely so its run shows the moment it starts
  const dueSoon = !!data?.routines.some((r) => r.active && Date.parse(r.nextRunAt) - Date.now() < 120_000);
  // every 4 s while a run is going or about to (the live panel follows it), every 15 s otherwise
  usePoll(() => { if (!modalOpen && !jiraOpen) void load(); }, running || dueSoon ? 4_000 : 15_000, [modalOpen, jiraOpen, running, dueSoon]);

  const siteMap = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  const siteName = (id: string) => siteMap.get(id)?.name ?? id;
  const taskOf = (r: Routine) => data?.recent.find((t) => t.id === r.lastTaskId);
  const routines = data?.routines ?? [];
  const current = routines.find((r) => r.id === sel) ?? routines.find((r) => taskOf(r)?.runs.some(live)) ?? routines[0];

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast.success(ok); void load(); shell.refreshJobs(); }
    catch (e) { toast.error((e as Error).message); }
  };
  const removeRoutine = async (r: Routine) => {
    const ok = await confirmAction({ title: `Delete "${r.name}"?`, description: "Scheduled runs will stop. Past runs stay on the Tasks board.", confirmLabel: "Delete", destructive: true });
    if (ok) await act(() => api.deleteRoutine(r.id), "Routine deleted");
  };

  const needCount = (data?.approvals.length ?? 0) + (data?.escalations.length ?? 0);

  return (
    <AppShell active="autopilot" badges={needCount ? { autopilot: needCount } : undefined}>
      <div className="page route-enter ap-page">
        <PageHeader title="Automation"
          description={data ? <span className="ap-summary num">{statusLine(data, routines)}</span> : "Routines that check and fix your sites on a schedule."}
          actions={<>
            <button type="button" className="btn ghost" onClick={() => setJiraOpen(true)}><Lu.Link size={15} />Run a Jira ticket</button>
            <button type="button" className="btn primary" onClick={() => { setEditing(null); setModalOpen(true); }}><Lu.Plus size={15} />New routine</button>
          </>} />

        {error && <div className="banner error">Could not load automation: {error}</div>}

        {!data && !error ? (
          <div style={{ display: "grid", gap: 12 }}>
            <div className="stats-row"><Skeleton style={{ height: 76 }} /><Skeleton style={{ height: 76 }} /><Skeleton style={{ height: 76 }} /><Skeleton style={{ height: 76 }} /></div>
            <Skeleton style={{ height: 260 }} />
          </div>
        ) : data && (
          <>
            {tab !== "activity" && (<div className="stats-row dash-stats">
              <StatTile label={<><Lu.CircleCheck size={15} />Done today</>} value={data.digest.counts.done} tone={data.digest.counts.done ? "success" : undefined} hint="Site runs finished in 24 h" />
              <StatTile label={<><Lu.ListChecks size={15} />Needs approval</>} value={data.approvals.length} tone={data.approvals.length ? "warning" : undefined} hint="Fixes ready for your OK"
                onOpen={data.approvals.length ? () => setTab("needs") : undefined} openLabel="Show approvals" />
              <StatTile label={<><Lu.TriangleAlert size={15} />Escalated</>} value={data.escalations.length} tone={data.escalations.length ? "danger" : undefined} hint="Runs that got stuck"
                onOpen={data.escalations.length ? () => setTab("needs") : undefined} openLabel="Show escalations" />
              <StatTile label={<><Lu.Activity size={15} />Running now</>} value={data.digest.counts.running} tone={data.digest.counts.running ? "info" : undefined} hint={`${routines.filter((r) => r.active).length} of ${routines.length} routines scheduled`} />
            </div>)}
            <Tabs value={tab} onValueChange={(v) => { if (v) setTab(v); }} className="ap-tabs">
              <TabsList>
                <TabsTab value="activity"><Lu.ScrollText size={15} />Routines<span className="count num">{routines.length}</span></TabsTab>
                <TabsTab value="routines"><Lu.CalendarCheck size={15} />Manage schedules<span className="count num">{routines.length}</span></TabsTab>
                <TabsTab value="needs"><Lu.CircleAlert size={15} />Needs you{needCount > 0 && <span className="count num">{needCount}</span>}</TabsTab>

                <TabsIndicator />
              </TabsList>

              <TabsPanel value="routines" className="ap-panel">
                {routines.length === 0 ? (
                  <EmptyState icon={<Lu.CalendarCheck size={22} />} title="No routines yet"
                    description="A routine checks your sites on a schedule: health and fixes, plugin updates, speed, security scans or broken links."
                    action={<button type="button" className="btn primary" onClick={() => { setEditing(null); setModalOpen(true); }}><Lu.Plus size={15} />Create the first routine</button>} />
                ) : <div className="ap-routines">
                  <nav className="rt-list" aria-label="Routines">
                    {routines.map((r) => {
                      const t = taskOf(r);
                      const on = r.id === current?.id;
                      const runs = t?.runs ?? [];
                      const checkingNow = t?.preflight?.status === "checking";
                      const state = runs.some(live) || checkingNow ? "run" : !r.active ? "off" : runs.some((x) => x.state === "failed") ? "bad" : runs.some((x) => x.state === "skipped") ? "skip" : runs.some((x) => x.state === "review") ? "ask" : t ? "ok" : "new";
                      const done = runs.filter((x) => x.state === "done").length;
                      const word = { run: checkingNow ? "Checking agent and browser" : "Running now", off: "Schedule paused", bad: "Last run had a failure", skip: "Last run skipped: agent or browser missing", ask: "Waiting for your review", ok: "Last run all good", new: "Not run yet" }[state];
                      return (
                        <button key={r.id} type="button" aria-current={on ? "true" : undefined} className={cx("rt-card", on && "on", state === "skip" ? "bad" : state)} onClick={() => setSel(r.id)}>
                          <span className="rt-card-top">
                            <span className={cx("rt-card-ico", state)} aria-hidden="true">{state === "run" ? <span className="spin xs" /> : state === "bad" ? <Lu.CircleAlert size={16} /> : state === "ask" ? <Lu.ListChecks size={16} /> : state === "off" ? <Lu.Pause size={15} /> : <Lu.CalendarCheck size={16} />}</span>
                            <span className="rt-card-name"><b>{r.name}</b><small>{word}</small></span>
                          </span>
                          <span className="rt-card-meta">
                            <span><Lu.CalendarClock size={13} />{formatSchedule(r)}</span>
                            {r.active && <span className="num"><Lu.Clock size={13} />{Date.parse(r.nextRunAt) <= Date.now() ? "starting" : `in ${countdown(r.nextRunAt)}`}</span>}
                          </span>
                          {runs.length > 0 && <span className={cx("rt-card-bar", state)} aria-hidden="true">{runs.map((x) => <span key={x.siteId} className={x.state} />)}</span>}
                          {runs.length > 0 && <span className="rt-card-foot num">{done} of {runs.length} site{runs.length === 1 ? "" : "s"} done</span>}
                        </button>
                      );
                    })}
                    <button type="button" className="rt-card add" onClick={() => { setEditing(null); setModalOpen(true); }}><Lu.Plus size={16} />New routine</button>
                  </nav>
                  {current && <RoutineView key={current.id} r={current} task={taskOf(current)} kinds={data.kinds} siteName={siteName} siteMap={siteMap}
                    onEdit={() => { setEditing(current); setModalOpen(true); }} onDelete={() => void removeRoutine(current)}
                    onViewLogs={(jobId, siteLabel) => setLogsTarget({ jobId, siteName: siteLabel })}
                    onViewReport={(id) => setReportRoutineId(id)} act={act} />}
                </div>}
              </TabsPanel>

              <TabsPanel value="needs" className="ap-panel">
                {needCount === 0 ? (
                  <EmptyState icon={<Lu.CircleCheck size={22} />} title="Nothing needs you" description="No fixes are waiting for approval and no runs got stuck." />
                ) : (
                  <ul className="att-list ap-needs">
                    {data.approvals.map((a) => (
                      <li key={`${a.taskId}-${a.siteId}`} className="att-item warning">
                        <span className="att-ico" aria-hidden="true"><Lu.CircleCheck size={15} /></span>
                        <div className="att-body">
                          <b className="att-name">{a.title}</b>
                          <small className="att-meta"><span className="att-site">{siteName(a.siteId)}</span>{a.taskKey} · {a.pending} fix{a.pending === 1 ? "" : "es"} waiting for your OK</small>
                          <div className="att-acts"><a className="btn sm" href={runHref(a.taskId, a.siteId)}>Review</a></div>
                        </div>
                      </li>
                    ))}
                    {data.escalations.map((e) => (
                      <li key={`${e.taskId}-${e.siteId}`} className={cx("att-item", e.severity === "P1" ? "danger" : "warning")}>
                        <span className="att-ico" aria-hidden="true"><Lu.Headset size={15} /></span>
                        <div className="att-body">
                          <b className="att-name">{e.title}</b>
                          <small className="att-meta"><span className="att-site">{siteName(e.siteId)}</span>{e.severity} · {e.taskKey}{e.jira ? ` · ${e.jira}` : ""}</small>
                          <ErrorNote text={e.what} compact className="ap-err" />
                          <div className="att-acts">
                            <a className="btn sm" href="/support">Open in Support</a>
                            <a className="btn ghost sm" href={runHref(e.taskId, e.siteId)}>View run</a>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </TabsPanel>

              <TabsPanel value="activity" className="ap-panel">
                <RunExplorer data={data} sites={sites} refresh={() => void load()} running={running} manage={id => { setSel(id); setTab("routines"); }} />
              <ReportBar icon={<Lu.Clipboard size={17} />} title={data.digest.subject || "Daily report"}
                tone={data.escalations.length ? "danger" : data.digest.counts.failed ? "warning" : undefined}
                actions={<div style={{ display: "flex", gap: 8 }}>
                  <button type="button" className="btn sm" onClick={() => { void navigator.clipboard.writeText(data.digest.text).then(() => toast.success("Report copied")); }}><Lu.Copy size={14} />Copy report</button>
                  <button type="button" className="btn primary sm" onClick={() => setReportRoutineId(null)}>View report →</button>
                </div>}>
                In the last 24 hours: <b className="num">{data.digest.counts.done}</b> site run{data.digest.counts.done === 1 ? "" : "s"} done,
                {" "}<b className="num">{data.digest.counts.review}</b> waiting for review, <b className="num">{data.digest.counts.failed}</b> failed{data.digest.counts.running ? <>, <b className="num">{data.digest.counts.running}</b> running</> : ""}.
                {data.escalations.length > 0 && <> <span className="num">{data.escalations.length}</span> escalated to Support.</>}
              </ReportBar>
              </TabsPanel>
            </Tabs>


          </>
        )}
      </div>

      {data && (
        <RoutineModal open={modalOpen} onClose={() => setModalOpen(false)} initial={editing} sites={sites} kinds={data.kinds} onSaved={() => void load()} />
      )}
      <RunJiraModal open={jiraOpen} onClose={() => setJiraOpen(false)} sites={sites} onCreated={() => void load()} />
      {reportRoutineId !== undefined && (
        <ReportModal open onClose={() => setReportRoutineId(undefined)} routineId={reportRoutineId ?? undefined} onChanged={() => { void load(); shell.refreshJobs(); }} />
      )}
      {logsTarget && (
        <LogsModal open onClose={() => setLogsTarget(null)} jobId={logsTarget.jobId} siteName={logsTarget.siteName} />
      )}
    </AppShell>
  );
}

export function RunIcon({ state }: { state: RunState }) {
  if (state === "running") return <span className="spin xs" aria-hidden="true" />;
  if (state === "done") return <Lu.CircleCheck size={13} />;
  if (state === "failed") return <Lu.CircleAlert size={13} />;
  if (state === "review") return <Lu.ListChecks size={13} />;
  if (state === "queued") return <Lu.Clock size={13} />;
  if (state === "stopped") return <Lu.Square size={12} />;
  if (state === "skipped") return <Lu.CircleAlert size={13} />;
  return <Lu.CircleDashed size={13} />;
}

/**
 * One routine: its schedule and controls, the sites of its latest run with what each is doing, the run that is going
 * on right now step by step, and a one-line report of the run.
 */
function RoutineView({ r, task, kinds, siteName, siteMap, onEdit, onDelete, onViewLogs, onViewReport, act }: {
  r: Routine; task?: BoardTask; kinds: AutopilotState["kinds"]; siteName: (id: string) => string; siteMap: Map<string, Site>;
  onEdit: () => void; onDelete: () => void;
  onViewLogs: (jobId: string, siteLabel: string) => void;
  onViewReport: (routineId: string) => void;
  act: (fn: () => Promise<unknown>, ok: string) => Promise<void>;
}) {
  const shell = useShell();
  const [selectedSiteId, setSelectedSiteId] = useState("");
  const jobOf = (run: TaskRun) => (run.jobId ? shell.jobs.find((j) => j.id === run.jobId) : undefined);
  const runs = task?.runs ?? [];
  const going = runs.filter(live);
  const pre = task?.preflight;
  const checking = pre?.status === "checking";
  // the countdown ticks by the second in its last minute
  useTick(going.length > 0 || checking || (r.active && Date.parse(r.nextRunAt) - Date.now() < 120_000));
  const lastDone = [...runs].filter((x) => x.finishedAt).sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""))[0];
  const focus = runs.find((x) => x.siteId === selectedSiteId) ?? runs.find((x) => x.state === "running") ?? going[0] ?? lastDone ?? runs[0];
  const count = (st: RunState) => runs.filter((x) => x.state === st).length;
  const changes = runs.reduce((n, x) => n + (x.changes ?? 0), 0);
  const routineKinds = r.kinds?.length ? r.kinds : [r.kind];
  const progressOf = (run: TaskRun) => {
    const plan = jobOf(run)?.plan;
    const total = plan?.items.length ?? routineKinds.length;
    const done = plan ? plan.items.filter((i) => i.status === "completed").length : (run.state === "done" ? total : 0);
    // a run the agent ended before its last step is not 100%, whatever the board says
    return { plan, total, done, pct: plan?.items.length ? Math.round((done / total) * 100) : run.state === "done" ? 100 : 0 };
  };
  const overall = runs.length ? Math.round(runs.reduce((n, x) => n + progressOf(x).pct, 0) / runs.length) : 0;

  return (
    <section className="rt" aria-labelledby={`rt-${r.id}`}>
      <header className="rt-head">
        <span className={cx("rt-ico", going.length ? "run" : count("failed") ? "bad" : count("review") ? "ask" : !r.active ? "off" : "ok")} aria-hidden="true">{going.length ? <span className="spin" /> : <Lu.CalendarCheck size={20} />}</span>
        <div className="rt-title">
          <h2 id={`rt-${r.id}`}>{r.name}</h2>
          <div className="rt-meta">
            <span className="rt-tag"><Lu.CalendarClock size={13} />{formatSchedule(r)}</span>
            {!r.active && <Badge tone="warning">Schedule paused</Badge>}
            <span className="rt-tag"><Lu.Globe size={13} />{r.siteIds.length} site{r.siteIds.length === 1 ? "" : "s"}</span>
            <Badge tone={AUTONOMY_TONE[r.autonomy]}>{AUTONOMY_LABEL[r.autonomy]}</Badge>
            {routineKinds.map((k) => <span key={k} className="rt-kind">{kinds[k]?.label ?? k}</span>)}
          </div>
        </div>
        <div className="rt-next" aria-label="Next run">
          {going.length ? <><small>Running now</small><b className="num">{overall}%</b><span className="num">{going.length} of {runs.length} site{runs.length === 1 ? "" : "s"} going</span></>
            : r.active ? (Date.parse(r.nextRunAt) <= Date.now()
              ? <><small>Scheduled for {exactly(r.nextRunAt)}</small><b className="rt-starting"><span className="spin xs" aria-hidden="true" />Starting</b><span>within a few seconds</span></>
              : <><small>Next run in</small><b className="num">{countdown(r.nextRunAt)}</b><span>{exactly(r.nextRunAt)}</span></>)
            : <><small>Next run</small><b>Paused</b><span>Resume the schedule to run it again</span></>}
        </div>
        <div className="rt-acts">
          {going.length > 0 && task && (
            <button type="button" className="btn sm" onClick={() => void (async () => {
              if (await confirmAction({ title: "Stop this run on every site?", description: "Sites that already finished keep their result. Changes made so far stay as drafts or are live, as they were.", confirmLabel: "Stop all", destructive: true }))
                await act(() => api.stopTask(task.id), "Run stopped");
            })()}><Lu.Square size={13} />Stop all</button>
          )}
          <button type="button" className="btn sm" onClick={() => void act(() => api.updateRoutine(r.id, { active: !r.active }), r.active ? "Schedule paused" : "Schedule resumed")}>
            {r.active ? <><Lu.Pause size={14} />Pause schedule</> : <><Lu.CirclePlay size={14} />Resume schedule</>}
          </button>
          <button type="button" className="btn sm" onClick={onEdit}><Lu.Pencil size={14} />Edit routine</button>
          <button type="button" className="btn primary sm" disabled={going.length > 0 || checking} onClick={() => void act(() => api.runRoutine(r.id), "Checking the agent and the browser, then starting")}>
            <Lu.CirclePlay size={14} />Run now
          </button>
          <Menu>
            <MenuTrigger className="icon-btn" aria-label={`More for ${r.name}`}><Icon.More size={16} /></MenuTrigger>
            <MenuContent side="bottom" align="end" sideOffset={6}>
              {task && <MenuItem onSelect={() => navigate("/tasks")}><Lu.ListChecks size={15} />Open on the Tasks board</MenuItem>}
              <MenuItem destructive onSelect={onDelete}><Icon.Trash size={15} />Delete routine</MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </header>

      {!task ? (
        <div className="rt-empty">
          <Lu.CircleDashed size={18} />
          <span>Not run yet. {r.active ? <>The first run starts {inWords(r.nextRunAt)}, or press <b>Run now</b>.</> : <>The schedule is paused; press <b>Run now</b> to run it once.</>}</span>
        </div>
      ) : (
        <div className="rt-body">
          <div className="rt-runs">
            <div className="rt-runs-head">
              <span><b>{going.length ? "This run" : "Last run"}</b> · <span className="mono">{task.key}</span> · started {since(task.createdAt)}</span>
              {runs.length > 1 && <span className="rt-overall num">{overall}% done</span>}
            </div>
            {pre && pre.status !== "passed" && (
              <div className={cx("rt-pre", pre.status)} role={pre.status === "failed" ? "alert" : "status"}>
                <div className="rt-pre-head">
                  {checking ? <span className="spin xs" aria-hidden="true" /> : <Lu.CircleAlert size={15} />}
                  {checking ? "Checking the AI agent and the browser before starting" : "Skipped: this run did not start"}
                  {!checking && <button type="button" className="btn sm" onClick={() => void act(() => api.runRoutine(r.id), "Checking again")}><Lu.RefreshCw size={13} />Check again</button>}
                </div>
                {pre.checks.length > 0 && (
                  <ul>
                    {pre.checks.map((c) => (
                      <li key={c.id} className={c.ok ? "ok" : "bad"}>
                        {c.ok ? <Lu.CircleCheck size={14} /> : <Lu.CircleAlert size={14} />}
                        <span><b>{c.label}</b> · {c.ok ? "available" : "not available"}</span>
                        {!c.ok && <small>{c.detail}{c.attempts > 1 ? ` (tried ${c.attempts} times)` : ""}</small>}
                        {!c.ok && c.fix && <small>{c.fix}</small>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <table className="rt-table">
              <thead><tr><th>Website</th><th>Status</th><th>Progress</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {runs.map((run) => {
                  const p = progressOf(run);
                  const job = jobOf(run);
                  const site = siteMap.get(run.siteId);
                  return (
                    <tr key={run.siteId} className={cx(run === focus && "focus")} style={{ cursor: "pointer" }} onClick={() => setSelectedSiteId(run.siteId)}>
                      <td><span className="st-site"><SiteGlyph name={siteName(run.siteId)} /><span><b>{siteName(run.siteId)}</b>{site && <small className="mono">{host(site.url)}</small>}</span></span></td>
                      <td>{run.state === "done" && p.plan?.items.length && p.done < p.total
                        ? <span className="run-chip early"><Lu.TriangleAlert size={13} />Finished early</span>
                        : <span className={cx("run-chip", run.state)}><RunIcon state={run.state} />{RUN_LABEL[run.state]}</span>}</td>
                      <td className="rt-progress">
                        {run.state === "running" ? <>
                          <span className="rt-bar"><span style={{ width: `${Math.max(4, p.pct)}%` }} /></span>
                          <small>{p.total ? <span className="num">Step {Math.min(p.done + 1, p.total)} of {p.total} · </span> : null}{job?.activity ? doingLabel(job.activity.tool) : "Starting"}{run.startedAt && <span className="num"> · {elapsed(run.startedAt)}</span>}</small>
                        </> : run.state === "queued" ? <small>Waiting for a free slot</small>
                          : run.state === "skipped" ? <small className="rt-err">Not started: agent or browser missing</small>
                          : run.state === "todo" && checking ? <small>Checking agent and browser</small>
                          : run.state === "failed" ? <small className="rt-err">{humanizeError(run.error ?? "").title || "Stopped with an error"}</small>
                          : run.state === "review" ? <small><span className="num">{run.pending ?? 0}</span> fix{run.pending === 1 ? "" : "es"} waiting for your OK</small>
                          : run.state === "done" ? <small><span className="num">{run.changes ?? 0}</span> change{run.changes === 1 ? "" : "s"}{run.finishedAt ? <> · finished {since(run.finishedAt)}</> : ""}</small>
                          : run.state === "stopped" ? <small>Stopped{run.finishedAt ? ` ${since(run.finishedAt)}` : ""}</small>
                          : <small>Not started</small>}
                      </td>
                      <td className="rt-row-acts">
                        {live(run) && <button type="button" className="btn ghost sm" onClick={() => void act(() => api.stopTask(task.id, { siteIds: [run.siteId] }), `Stopped on ${siteName(run.siteId)}`)}><Lu.Square size={12} />Stop</button>}
                        {(run.state === "failed" || run.state === "stopped") && <button type="button" className="btn ghost sm" onClick={() => void act(() => api.startTask(task.id, { siteIds: [run.siteId], again: true }), `Running again on ${siteName(run.siteId)}`)}><Lu.RefreshCw size={13} />Retry</button>}
                        {run.state === "review" ? <a className="btn sm" href={runHref(task.id, run.siteId)}>Review</a>
                          : run.state === "done" ? <a className="btn ghost sm" href={runHref(task.id, run.siteId)}><Lu.FileText size={13} />Report</a>
                          : run.jobId ? <a className="btn ghost sm" href={runHref(task.id, run.siteId)}><Lu.ScrollText size={13} />Logs</a> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <aside className="rt-live" aria-label="Live run">
            {focus ? (() => {
              const p = progressOf(focus);
              const items = p.plan?.items.length
                ? p.plan.items
                : routineKinds.map((k) => ({
                    content: kinds[k]?.label ?? k,
                    status: focus.state === "done" ? ("completed" as const) : focus.state === "running" ? ("in_progress" as const) : ("pending" as const),
                  }));
              const doneCount = items.filter((i) => i.status === "completed").length;
              return <>
                <div className={cx("rt-live-head", !live(focus) && "calm")}>
                  {live(focus) ? <span className="rt-live-dot" aria-hidden="true" /> : <RunIcon state={focus.state} />}
                  {live(focus) ? "Live" : RUN_LABEL[focus.state]} · {siteName(focus.siteId)}
                </div>
                <div className="rt-live-ring">
                  <Ring pct={focus.state === "queued" ? 0 : p.pct} state={focus.state} />
                  <div><b className="num">{doneCount} of {items.length}</b><small>{focus.state === "queued" ? "Waiting for a free slot" : "checks done"}</small>
                    {focus.startedAt && <small className="num">{live(focus) ? `Started ${since(focus.startedAt)}` : focus.finishedAt ? `Finished ${since(focus.finishedAt)}` : ""}</small>}</div>
                </div>
                <ol className="rt-check">
                  {items.map((it, i) => {
                    // a run that is over has nothing in progress: where it was working is where it failed or stopped
                    const over = !live(focus);
                    const st = over && it.status === "in_progress" ? (focus.state === "failed" ? "failed" : "notdone") : it.status;
                    return (
                      <li key={i} className={st}>
                        {st === "completed" ? <Lu.CircleCheck size={14} /> : st === "in_progress" ? <span className="spin xs" aria-hidden="true" /> : st === "failed" ? <Lu.CircleAlert size={14} /> : st === "notdone" ? <Lu.Square size={12} /> : <Lu.CircleDashed size={14} />}
                        <span>{it.content}{st === "failed" ? " · failed here" : st === "notdone" ? " · not finished" : over && st === "pending" ? " · not reached" : ""}</span>
                      </li>
                    );
                  })}
                </ol>
                {focus.error && <ErrorNote text={focus.error} compact className="ap-err" />}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
                  {live(focus) && (
                    <button type="button" className="btn sm" onClick={() => void act(() => api.stopTask(task.id, { siteIds: [focus.siteId] }), `Stopped on ${siteName(focus.siteId)}`)}>
                      <Lu.Square size={12} />Stop run
                    </button>
                  )}
                  {(focus.state === "failed" || focus.state === "stopped") && (
                    <button type="button" className="btn primary sm" onClick={() => void act(() => api.startTask(task.id, { siteIds: [focus.siteId], again: true }), `Retrying on ${siteName(focus.siteId)}`)}>
                      <Lu.RefreshCw size={13} />Retry
                    </button>
                  )}
                  {focus.state === "review" && focus.jobId && (
                    <a className="btn primary sm" href={runHref(task.id, focus.siteId)}>Review</a>
                  )}
                  {focus.jobId && (
                    <a className="btn sm rt-logs" href={runHref(task.id, focus.siteId)}>
                      <Lu.ScrollText size={14} />View logs
                    </a>
                  )}
                </div>
              </>;
            })() : <p className="rt-live-note">Nothing running. {r.active ? `Next run ${inWords(r.nextRunAt)}.` : "The schedule is paused."}</p>}
          </aside>
        </div>
      )}

      {task && runs.length > 0 && (
        <ReportBar icon={<Lu.BarChart size={17} />} title="Run report" tone={count("failed") ? "danger" : count("review") ? "warning" : going.length ? undefined : "success"}
          actions={<button type="button" className="btn primary sm" onClick={() => onViewReport(r.id)}>View report →</button>}>
          {going.length ? <><b className="num">{going.length}</b> of <span className="num">{runs.length}</span> site{runs.length === 1 ? "" : "s"} still going · </> : null}
          <span className="num">{count("done")}</span> done, <span className="num">{count("review")}</span> need review, <span className="num">{count("failed")}</span> failed{count("stopped") ? <>, <span className="num">{count("stopped")}</span> stopped</> : ""}
          {" "}· <b className="num">{changes}</b> change{changes === 1 ? "" : "s"} made.
          {r.escalate && " Failures are escalated to Support."}
        </ReportBar>
      )}
    </section>
  );
}

/** Business-friendly summary modal: health chart, plain-English outcome table, batch Approve all, and Ask Autopilot. */
function ReportModal({ open, onClose, routineId, onChanged }: {
  open: boolean; onClose: () => void; routineId?: string; onChanged: () => void;
}) {
  const [report, setReport] = useState<RoutineReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [approving, setApproving] = useState(false);
  const [askText, setAskText] = useState("");
  const [asking, setAsking] = useState(false);

  const loadReport = useCallback(async () => {
    setLoading(true);
    try { setReport(await api.autopilotReport(routineId)); }
    catch (e) { toast.error((e as Error).message || "Could not load report"); }
    finally { setLoading(false); }
  }, [routineId]);

  useEffect(() => { if (open) void loadReport(); }, [open, loadReport]);

  const approveAll = async () => {
    setApproving(true);
    try {
      const r = await api.autopilotApproveAll(routineId);
      toast.success(r.approved ? `Approved ${r.approved} pending fix${r.approved === 1 ? "" : "es"}` : "No pending approvals found");
      if (r.errors.length) toast.error(r.errors[0]);
      onChanged();
      void loadReport();
    } catch (e) {
      toast.error((e as Error).message || "Could not approve all");
    } finally {
      setApproving(false);
    }
  };

  const askAutopilot = async (e: FormEvent) => {
    e.preventDefault();
    if (!askText.trim()) return;
    setAsking(true);
    try {
      await api.autopilotAsk({ prompt: askText.trim(), routineId });
      toast.success("Autopilot started your request across the sites");
      setAskText("");
      onChanged();
      onClose();
    } catch (err) {
      toast.error((err as Error).message || "Could not run request");
    } finally {
      setAsking(false);
    }
  };

  const c = report?.counts;
  const total = Math.max(1, c?.total ?? 0);
  const pct = (n: number) => `${Math.round((n / total) * 100)}%`;

  return (
    <Modal open={open} onClose={onClose} title={report?.title ?? "Automation Report"} description="Plain-English status across your websites.">
      <div className="modal-body" style={{ display: "grid", gap: 16 }}>
        {loading && !report ? (
          <Skeleton style={{ height: 160 }} />
        ) : !report || report.rows.length === 0 ? (
          <EmptyState icon={<Lu.BarChart size={22} />} title="No runs in this report yet" description="Run a routine first to see results and metrics here." />
        ) : (
          <>
            <div style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "flex", height: 12, borderRadius: 999, overflow: "hidden", background: "var(--surface-2, rgba(128,128,128,0.16))" }} aria-label="Health distribution">
                {c!.healthy > 0 && <div style={{ width: pct(c!.healthy), background: "#10b981" }} title={`Healthy: ${c!.healthy}`} />}
                {c!.needsReview > 0 && <div style={{ width: pct(c!.needsReview), background: "#f59e0b" }} title={`Needs review: ${c!.needsReview}`} />}
                {c!.issues > 0 && <div style={{ width: pct(c!.issues), background: "#ef4444" }} title={`Issues: ${c!.issues}`} />}
                {c!.running > 0 && <div style={{ width: pct(c!.running), background: "#3b82f6" }} title={`Running: ${c!.running}`} />}
                {c!.stopped > 0 && <div style={{ width: pct(c!.stopped), background: "#6b7280" }} title={`Stopped: ${c!.stopped}`} />}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 14, fontSize: 12.5 }}>
                <span><b className="num" style={{ color: "#10b981" }}>{c!.healthy}</b> Healthy</span>
                <span><b className="num" style={{ color: "#f59e0b" }}>{c!.needsReview}</b> Needs review</span>
                <span><b className="num" style={{ color: "#ef4444" }}>{c!.issues}</b> Issues</span>
                {c!.running > 0 && <span><b className="num" style={{ color: "#3b82f6" }}>{c!.running}</b> Running</span>}
                <span><b className="num">{c!.changes}</b> Changes made</span>
              </div>
            </div>

            <div className="table-wrap" style={{ maxHeight: 280, overflowY: "auto" }}>
              <table className="table-v">
                <thead><tr><th>Website</th><th>Status</th><th>Outcome</th><th></th></tr></thead>
                <tbody>
                  {report.rows.map((row) => (
                    <tr key={`${row.taskId}-${row.siteId}`}>
                      <td><b>{row.siteName}</b><div className="tpl-sub">{row.routineTitle}</div></td>
                      <td><span className={cx("run-chip", row.state)}>{RUN_LABEL[row.state as RunState] ?? row.state}</span></td>
                      <td style={{ fontSize: 13 }}>
                        <div>{plain(row.summary).slice(0, 180)}</div>
                        {row.issue && <div className="rt-err" style={{ marginTop: 2 }}>{humanizeError(row.issue).title || row.issue}</div>}
                      </td>
                      <td><a className="btn ghost sm" href={runHref(row.taskId, row.siteId)}>Open</a></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {c!.approvals > 0 && (
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 12px", borderRadius: 10, border: "1px solid var(--border)", background: "var(--surface-2, rgba(245,158,11,0.08))" }}>
                <span style={{ fontSize: 13.5 }}><b>{c!.approvals}</b> fix{c!.approvals === 1 ? "" : "es"} waiting for your approval</span>
                <button type="button" className="btn primary sm" disabled={approving} onClick={() => void approveAll()}>
                  {approving ? "Approving…" : "Approve all"}
                </button>
              </div>
            )}

            <form onSubmit={askAutopilot} style={{ display: "flex", gap: 8 }}>
              <input
                className="input grow"
                placeholder="Ask Autopilot to summarize or apply fixes (e.g. 'Apply all safe SEO & speed fixes')…"
                value={askText}
                onChange={(e) => setAskText(e.target.value)}
              />
              <button type="submit" className="btn primary sm" disabled={asking || !askText.trim()}>
                {asking ? "Starting…" : "Ask Autopilot"}
              </button>
            </form>
          </>
        )}
      </div>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}

/** Live trace & logs modal for a single site's routine run. */
function LogsModal({ open, onClose, jobId, siteName }: {
  open: boolean; onClose: () => void; jobId: string; siteName: string;
}) {
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [job, setJob] = useState<{ status?: string; result?: string; error?: string; siteId?: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.adminJob(jobId);
      setJob(r.job);
      setEvents(r.events ?? []);
    } catch { /* ignore */ }
  }, [jobId]);

  useEffect(() => { if (open) void load(); }, [open, load]);
  const liveRun = job?.status === "running" || job?.status === "queued";
  usePoll(() => { void load(); }, liveRun ? 2_500 : 12_000, [liveRun, load]);

  const timeline = useMemo(() => buildTimeline(events), [events]);

  return (
    <Modal open={open} onClose={onClose} title={`Live trace · ${siteName}`} description={`Session ${jobId}${job?.status ? ` · ${job.status}` : ""}`}>
      <div className="modal-body" style={{ display: "grid", gap: 10, maxHeight: 420, overflowY: "auto" }}>
        {timeline.length === 0 ? (
          <p className="muted">Waiting for trace events…</p>
        ) : (
          timeline.map((item, idx) => (
            <div key={idx} style={{ padding: "8px 10px", borderRadius: 8, border: "1px solid var(--border)", fontSize: 13 }}>
              {item.kind === "tool" ? (
                <div><b>{doingLabel(item.tool)}</b> <span className="mono muted">({item.tool})</span> · <span className="muted">{item.state}</span></div>
              ) : item.kind === "assistant" ? (
                <div style={{ whiteSpace: "pre-wrap" }}>{item.text}</div>
              ) : (
                <div className="muted">{item.kind}</div>
              )}
            </div>
          ))
        )}
        {job?.error && <ErrorNote text={job.error} compact />}
      </div>
      <div className="modal-foot">
        {job?.siteId && <a className="btn ghost" href={chatHref(job.siteId, jobId)}>Open full chat</a>}
        <button type="button" className="btn primary" onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}
