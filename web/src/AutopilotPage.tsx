import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { ErrorNote, humanizeError } from "./components/ErrorNote";
import { doingLabel } from "./components/Messages";
import { ReportBar } from "./components/ReportBar";
import { SiteGlyph } from "./components/shell/Shell";
import { useShell } from "./components/shell/ShellContext";
import { elapsed, useTick } from "./components/TaskCard";
import { navigate } from "./router";
import { ago } from "./util";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { api } from "./api";
import { RunJiraModal } from "./components/RunJiraModal";
import { AppShell } from "./components/shell/AppShell";
import { Badge, Checkbox, EmptyState, Modal, PageHeader, Segmented, Skeleton, StatTile, Switch, confirmAction, cx, toast, usePoll } from "./components/ui";
import { Icon, Lu } from "./icons";
import type { Autonomy, AutopilotState, BoardTask, Routine, RoutineEvery, RoutineKind, RunState, Site, TaskRun } from "./types";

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
  const [kind, setKind] = useState<RoutineKind>("health-fix");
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
      setKind(initial.kind);
      setSiteIds(initial.siteIds);
      setEvery(initial.every);
      setDay(initial.day);
      setTime(initial.time);
      setAutonomy(initial.autonomy);
      setEscalate(initial.escalate);
    } else {
      setName("");
      setKind("health-fix");
      setSiteIds(sites.map((s) => s.id));
      setEvery("weekly");
      setDay(1);
      setTime("09:00");
      setAutonomy("auto-safe");
      setEscalate(true);
    }
  }, [open, initial, sites]);

  const toggleSite = (id: string) =>
    setSiteIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!siteIds.length) return;
    setBusy(true);
    try {
      const payload = { name: name.trim() || kinds[kind]?.label, kind, siteIds, every, day, time, tzOffset: new Date().getTimezoneOffset(), autonomy, escalate };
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
  const safeList = kinds[kind]?.safe ?? [];

  return (
    <Modal open={open} onClose={onClose} title={initial ? "Edit routine" : "New routine"} description="Schedule automated maintenance across one or more sites.">
      <form onSubmit={submit}>
        <div className="modal-body" style={{ display: "grid", gap: 14 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <label className="field">
              <span className="field-label">Task</span>
              <select className="select-native" value={kind} onChange={(e) => setKind(e.target.value as RoutineKind)}>
                {kindKeys.map((k) => <option key={k} value={k}>{kinds[k].label}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Name (optional)</span>
              <input className="input" data-autofocus placeholder={kinds[kind]?.label ?? "Routine name"} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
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
          <button type="submit" className="btn primary" disabled={busy || !siteIds.length}>
            {busy ? "Saving…" : initial ? "Save changes" : "Create routine"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const RUN_LABEL: Record<RunState, string> = {
  todo: "Not started", queued: "Queued", running: "Running", review: "Needs review", done: "Done", failed: "Failed", stopped: "Stopped",
};
const AUTONOMY_LABEL: Record<Autonomy, string> = { report: "Just report", ask: "Fix & ask", "auto-safe": "Auto-safe" };
const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");
const inWords = (iso: string) => {
  const d = Date.parse(iso) - Date.now();
  if (d <= 0) return "due now";
  const h = d / 3_600_000;
  return h < 1 ? `in ${Math.max(1, Math.round(d / 60_000))} min` : h < 48 ? `in ${Math.round(h)} h` : `in ${Math.round(h / 24)} days`;
};
const chatHref = (siteId: string, jobId: string) => `/?site=${encodeURIComponent(siteId)}&job=${encodeURIComponent(jobId)}`;
const live = (r: TaskRun) => r.state === "running" || r.state === "queued";
/** "just now" / "5m ago" */
const since = (iso: string) => { const a = ago(iso); return a === "now" ? "just now" : `${a} ago`; };
/** A run's report as plain text: the agent writes Markdown, the preview shows words. */
const plain = (md: string) => md.replace(/```[\s\S]*?```/g, " ").replace(/[*_`#>]+/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\n{3,}/g, "\n\n").trim();

export default function AutopilotPage() {
  const shell = useShell();
  const [data, setData] = useState<AutopilotState | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("routines");
  const [sel, setSel] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Routine | null>(null);
  const [jiraOpen, setJiraOpen] = useState(false);
  const sites = shell.sites;

  const load = useCallback(async () => {
    try { setData(await api.autopilot()); setError(""); }
    catch (e) { setError((e as Error).message || "Could not load automation"); }
  }, []);

  useEffect(() => { void load(); }, [load]);
  const running = !!data?.recent.some((t) => t.runs.some(live));
  // every 4 s while a run is going (the live panel follows it), every 15 s otherwise
  usePoll(() => { if (!modalOpen && !jiraOpen) void load(); }, running ? 4_000 : 15_000, [modalOpen, jiraOpen, running]);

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
        <PageHeader eyebrow="Maintenance" title="Automation"
          description="Routines that check and fix your sites on a schedule: what is running now, what each run found, and what needs you."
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
            <div className="stats-row dash-stats">
              <StatTile label={<><Lu.CircleCheck size={15} />Done today</>} value={data.digest.counts.done} tone={data.digest.counts.done ? "success" : undefined} hint="Site runs finished in 24 h" />
              <StatTile label={<><Lu.ListChecks size={15} />Needs approval</>} value={data.approvals.length} tone={data.approvals.length ? "warning" : undefined} hint="Fixes ready for your OK"
                onOpen={data.approvals.length ? () => setTab("needs") : undefined} openLabel="Show approvals" />
              <StatTile label={<><Lu.TriangleAlert size={15} />Escalated</>} value={data.escalations.length} tone={data.escalations.length ? "danger" : undefined} hint="Runs that got stuck"
                onOpen={data.escalations.length ? () => setTab("needs") : undefined} openLabel="Show escalations" />
              <StatTile label={<><Lu.Activity size={15} />Running now</>} value={data.digest.counts.running} tone={data.digest.counts.running ? "info" : undefined} hint={`${routines.filter((r) => r.active).length} of ${routines.length} routines scheduled`} />
            </div>

            <Tabs value={tab} onValueChange={(v) => { if (v) setTab(v); }} className="ap-tabs">
              <TabsList>
                <TabsTab value="routines"><Lu.CalendarCheck size={15} />Routines<span className="count num">{routines.length}</span></TabsTab>
                <TabsTab value="needs"><Lu.CircleAlert size={15} />Needs you{needCount > 0 && <span className="count num">{needCount}</span>}</TabsTab>
                <TabsTab value="activity"><Lu.ScrollText size={15} />Activity<span className="count num">{data.recent.length}</span></TabsTab>
                <TabsIndicator />
              </TabsList>

              <TabsPanel value="routines" className="ap-panel">
                {routines.length === 0 ? (
                  <EmptyState icon={<Lu.CalendarCheck size={22} />} title="No routines yet"
                    description="A routine checks your sites on a schedule: health and fixes, plugin updates, speed, security scans or broken links."
                    action={<button type="button" className="btn primary" onClick={() => { setEditing(null); setModalOpen(true); }}><Lu.Plus size={15} />Create the first routine</button>} />
                ) : <>
                  {routines.length > 1 && (
                    <div className="rt-pick" role="tablist" aria-label="Routines">
                      {routines.map((r) => {
                        const t = taskOf(r);
                        const on = r.id === current?.id;
                        const state = t?.runs.some(live) ? "run" : !r.active ? "off" : t?.runs.some((x) => x.state === "failed") ? "bad" : t?.runs.some((x) => x.state === "review") ? "ask" : "ok";
                        return (
                          <button key={r.id} type="button" role="tab" aria-selected={on} className={cx("rt-pick-item", on && "on")} onClick={() => setSel(r.id)}>
                            <span className={cx("rt-dot", state)} aria-hidden="true" />
                            <span className="rt-pick-text"><b>{r.name}</b><small>{r.active ? formatSchedule(r) : "Paused"}</small></span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {current && <RoutineView key={current.id} r={current} task={taskOf(current)} kinds={data.kinds} siteName={siteName} siteMap={siteMap}
                    onEdit={() => { setEditing(current); setModalOpen(true); }} onDelete={() => void removeRoutine(current)} act={act} />}
                </>}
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
                          {a.jobId && <div className="att-acts"><a className="btn sm" href={chatHref(a.siteId, a.jobId)}>Review</a></div>}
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
                            {e.jobId && <a className="btn ghost sm" href={chatHref(e.siteId, e.jobId)}>Inspect chat</a>}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </TabsPanel>

              <TabsPanel value="activity" className="ap-panel">
                {data.recent.length === 0 ? (
                  <EmptyState icon={<Lu.ScrollText size={22} />} title="No runs yet" description="Runs started by a schedule or by Run now show here." />
                ) : (
                  <div className="table-wrap">
                    <table className="table-v ap-activity">
                      <thead><tr><th>Run</th><th>Websites</th><th>When</th></tr></thead>
                      <tbody>
                        {data.recent.map((t) => (
                          <tr key={t.id}>
                            <td><b>{t.title}</b><div className="tpl-sub mono">{t.key}{t.jira && <> · <a href={t.jira.url} target="_blank" rel="noreferrer">{t.jira.key}</a></>}</div></td>
                            <td><div className="ap-chips">{t.runs.map((r) => (
                              <a key={r.siteId} href={r.jobId ? chatHref(r.siteId, r.jobId) : "/tasks"} className={cx("run-chip", r.state)}>
                                <RunIcon state={r.state} />{siteName(r.siteId)}<span className="sr-only">: {RUN_LABEL[r.state]}</span>
                              </a>
                            ))}</div></td>
                            <td className="tpl-sub num">{new Date(t.updatedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </TabsPanel>
            </Tabs>

            <ReportBar icon={<Lu.Clipboard size={17} />} title={data.digest.subject || "Daily report"}
              tone={data.escalations.length ? "danger" : data.digest.counts.failed ? "warning" : undefined}
              actions={<button type="button" className="btn sm" onClick={() => { void navigator.clipboard.writeText(data.digest.text).then(() => toast.success("Report copied")); }}><Lu.Copy size={14} />Copy report</button>}>
              In the last 24 hours: <b className="num">{data.digest.counts.done}</b> site run{data.digest.counts.done === 1 ? "" : "s"} done,
              {" "}<b className="num">{data.digest.counts.review}</b> waiting for review, <b className="num">{data.digest.counts.failed}</b> failed{data.digest.counts.running ? <>, <b className="num">{data.digest.counts.running}</b> running</> : ""}.
              {data.escalations.length > 0 && <> <span className="num">{data.escalations.length}</span> escalated to Support.</>}
            </ReportBar>
          </>
        )}
      </div>

      {data && (
        <RoutineModal open={modalOpen} onClose={() => setModalOpen(false)} initial={editing} sites={sites} kinds={data.kinds} onSaved={() => void load()} />
      )}
      <RunJiraModal open={jiraOpen} onClose={() => setJiraOpen(false)} sites={sites} onCreated={() => void load()} />
    </AppShell>
  );
}

function RunIcon({ state }: { state: RunState }) {
  if (state === "running") return <span className="spin xs" aria-hidden="true" />;
  if (state === "done") return <Lu.CircleCheck size={13} />;
  if (state === "failed") return <Lu.CircleAlert size={13} />;
  if (state === "review") return <Lu.ListChecks size={13} />;
  if (state === "queued") return <Lu.Clock size={13} />;
  if (state === "stopped") return <Lu.Square size={12} />;
  return <Lu.CircleDashed size={13} />;
}

/**
 * One routine: its schedule and controls, the sites of its latest run with what each is doing, the run that is going
 * on right now step by step, and a one-line report of the run.
 */
function RoutineView({ r, task, kinds, siteName, siteMap, onEdit, onDelete, act }: {
  r: Routine; task?: BoardTask; kinds: AutopilotState["kinds"]; siteName: (id: string) => string; siteMap: Map<string, Site>;
  onEdit: () => void; onDelete: () => void; act: (fn: () => Promise<unknown>, ok: string) => Promise<void>;
}) {
  const shell = useShell();
  const jobOf = (run: TaskRun) => (run.jobId ? shell.jobs.find((j) => j.id === run.jobId) : undefined);
  const runs = task?.runs ?? [];
  const going = runs.filter(live);
  useTick(going.length > 0);
  const focus = runs.find((x) => x.state === "running") ?? going[0];
  const lastDone = [...runs].filter((x) => x.finishedAt).sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""))[0];
  const count = (st: RunState) => runs.filter((x) => x.state === st).length;
  const changes = runs.reduce((n, x) => n + (x.changes ?? 0), 0);
  const progressOf = (run: TaskRun) => {
    const plan = jobOf(run)?.plan;
    const total = plan?.items.length ?? 0;
    const done = plan ? plan.items.filter((i) => i.status === "completed").length : 0;
    return { plan, total, done, pct: run.state === "done" ? 100 : total ? Math.round((done / total) * 100) : 0 };
  };
  const overall = runs.length ? Math.round(runs.reduce((n, x) => n + progressOf(x).pct, 0) / runs.length) : 0;

  return (
    <section className="rt" aria-labelledby={`rt-${r.id}`}>
      <header className="rt-head">
        <span className="rt-ico" aria-hidden="true"><Lu.CalendarCheck size={20} /></span>
        <div className="rt-title">
          <h2 id={`rt-${r.id}`}>{r.name}</h2>
          <div className="rt-meta">
            <span className="rt-tag"><Lu.CalendarClock size={13} />{formatSchedule(r)}</span>
            {r.active ? <span className="rt-tag">Next run {inWords(r.nextRunAt)}</span> : <Badge tone="warning">Schedule paused</Badge>}
            <span className="rt-tag"><Lu.Globe size={13} />{r.siteIds.length} site{r.siteIds.length === 1 ? "" : "s"}</span>
            <Badge tone={AUTONOMY_TONE[r.autonomy]}>{AUTONOMY_LABEL[r.autonomy]}</Badge>
            <span className="rt-kind">{kinds[r.kind]?.label ?? r.kind}</span>
          </div>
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
          <button type="button" className="btn primary sm" disabled={going.length > 0} onClick={() => void act(() => api.runRoutine(r.id), `Started on ${r.siteIds.length} site${r.siteIds.length === 1 ? "" : "s"}`)}>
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
            <table className="rt-table">
              <thead><tr><th>Website</th><th>Status</th><th>Progress</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {runs.map((run) => {
                  const p = progressOf(run);
                  const job = jobOf(run);
                  const site = siteMap.get(run.siteId);
                  return (
                    <tr key={run.siteId} className={cx(run === focus && "focus")}>
                      <td><span className="st-site"><SiteGlyph name={siteName(run.siteId)} /><span><b>{siteName(run.siteId)}</b>{site && <small className="mono">{host(site.url)}</small>}</span></span></td>
                      <td><span className={cx("run-chip", run.state)}><RunIcon state={run.state} />{RUN_LABEL[run.state]}</span></td>
                      <td className="rt-progress">
                        {run.state === "running" ? <>
                          <span className="rt-bar"><span style={{ width: `${Math.max(4, p.pct)}%` }} /></span>
                          <small>{p.total ? <span className="num">Step {Math.min(p.done + 1, p.total)} of {p.total} · </span> : null}{job?.activity ? doingLabel(job.activity.tool) : "Starting"}{run.startedAt && <span className="num"> · {elapsed(run.startedAt)}</span>}</small>
                        </> : run.state === "queued" ? <small>Waiting for a free slot</small>
                          : run.state === "failed" ? <small className="rt-err">{humanizeError(run.error ?? "").title || "Stopped with an error"}</small>
                          : run.state === "review" ? <small><span className="num">{run.pending ?? 0}</span> fix{run.pending === 1 ? "" : "es"} waiting for your OK</small>
                          : run.state === "done" ? <small><span className="num">{run.changes ?? 0}</span> change{run.changes === 1 ? "" : "s"}{run.finishedAt ? <> · finished {since(run.finishedAt)}</> : ""}</small>
                          : run.state === "stopped" ? <small>Stopped{run.finishedAt ? ` ${since(run.finishedAt)}` : ""}</small>
                          : <small>Not started</small>}
                      </td>
                      <td className="rt-row-acts">
                        {live(run) && <button type="button" className="btn ghost sm" onClick={() => void act(() => api.stopTask(task.id, { siteIds: [run.siteId] }), `Stopped on ${siteName(run.siteId)}`)}><Lu.Square size={12} />Stop</button>}
                        {(run.state === "failed" || run.state === "stopped") && <button type="button" className="btn ghost sm" onClick={() => void act(() => api.startTask(task.id, { siteIds: [run.siteId], again: true }), `Running again on ${siteName(run.siteId)}`)}><Lu.RefreshCw size={13} />Retry</button>}
                        {run.state === "review" && run.jobId && <a className="btn sm" href={chatHref(run.siteId, run.jobId)}>Review</a>}
                        {run.state === "done" && run.jobId && <a className="btn ghost sm" href={chatHref(run.siteId, run.jobId)}><Lu.FileText size={13} />Report</a>}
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
              const job = jobOf(focus);
              return <>
                <div className="rt-live-head"><span className="rt-live-dot" aria-hidden="true" />Live · {siteName(focus.siteId)}</div>
                <div className="rt-live-pct"><b className="num">{focus.state === "queued" ? 0 : p.pct}%</b><small>{focus.state === "queued" ? "queued" : "complete"}</small></div>
                <span className="rt-bar lg"><span style={{ width: `${Math.max(3, p.pct)}%` }} /></span>
                {p.plan?.items.length ? (
                  <ol className="rt-check">
                    {p.plan.items.map((it, i) => (
                      <li key={i} className={it.status}>
                        {it.status === "completed" ? <Lu.CircleCheck size={14} /> : it.status === "in_progress" ? <span className="spin xs" aria-hidden="true" /> : <Lu.CircleDashed size={14} />}
                        <span>{it.content}</span>
                      </li>
                    ))}
                  </ol>
                ) : <p className="rt-live-note">{focus.state === "queued" ? "Starts when a slot is free." : job?.activity ? doingLabel(job.activity.tool) : "Getting started…"}</p>}
                {focus.jobId && <a className="btn sm rt-logs" href={chatHref(focus.siteId, focus.jobId)}><Lu.ScrollText size={14} />View logs</a>}
              </>;
            })() : lastDone ? <>
              <div className="rt-live-head calm"><Lu.CircleCheck size={14} />Latest report · {siteName(lastDone.siteId)}</div>
              <p className="rt-report-text">{plain(lastDone.result ?? lastDone.error ?? "No report was written.").slice(0, 420)}</p>
              {lastDone.jobId && <a className="btn sm rt-logs" href={chatHref(lastDone.siteId, lastDone.jobId)}><Lu.FileText size={14} />Open the full report</a>}
            </> : <p className="rt-live-note">Nothing running. {r.active ? `Next run ${inWords(r.nextRunAt)}.` : "The schedule is paused."}</p>}
          </aside>
        </div>
      )}

      {task && runs.length > 0 && (
        <ReportBar icon={<Lu.BarChart size={17} />} title="Run report" tone={count("failed") ? "danger" : count("review") ? "warning" : going.length ? undefined : "success"}>
          {going.length ? <><b className="num">{going.length}</b> of <span className="num">{runs.length}</span> site{runs.length === 1 ? "" : "s"} still going · </> : null}
          <span className="num">{count("done")}</span> done, <span className="num">{count("review")}</span> need review, <span className="num">{count("failed")}</span> failed{count("stopped") ? <>, <span className="num">{count("stopped")}</span> stopped</> : ""}
          {" "}· <b className="num">{changes}</b> change{changes === 1 ? "" : "s"} made.
          {r.escalate && " Failures are escalated to Support."}
        </ReportBar>
      )}
    </section>
  );
}
