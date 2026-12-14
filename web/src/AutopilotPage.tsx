import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { api } from "./api";
import { RunJiraModal } from "./components/RunJiraModal";
import { AppShell } from "./components/shell/AppShell";
import { Badge, Card, Checkbox, EmptyState, Modal, PageHeader, SectionHeading, Segmented, Skeleton, StatTile, Switch, confirmAction, toast, usePoll } from "./components/ui";
import { Icon } from "./icons";
import type { Autonomy, AutopilotState, Routine, RoutineEvery, RoutineKind, RunState, Site } from "./types";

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

const RUN_TONE: Record<RunState, "default" | "info" | "warning" | "success" | "danger"> = {
  todo: "default",
  queued: "info",
  running: "info",
  review: "warning",
  done: "success",
  failed: "danger",
  stopped: "default",
};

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

export default function AutopilotPage() {
  const [data, setData] = useState<AutopilotState | null>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("overview");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Routine | null>(null);
  const [jiraOpen, setJiraOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const [ap, s] = await Promise.all([api.autopilot(), api.sites()]);
      setData(ap);
      setSites(s);
      setError("");
    } catch (e) {
      setError((e as Error).message || "Could not load automation");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  usePoll(() => { if (!modalOpen && !jiraOpen) void load(); }, 15_000, [modalOpen, jiraOpen]);

  const siteMap = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);
  const siteName = (id: string) => siteMap.get(id)?.name ?? id;

  const toggleActive = async (r: Routine, active: boolean) => {
    try {
      await api.updateRoutine(r.id, { active });
      toast.success(active ? "Routine resumed" : "Routine paused");
      void load();
    } catch (e) { toast.error((e as Error).message); }
  };

  const runNow = async (r: Routine) => {
    try {
      const t = await api.runRoutine(r.id);
      toast.success(`Started ${t.key} across ${r.siteIds.length} site${r.siteIds.length === 1 ? "" : "s"}`);
      void load();
    } catch (e) { toast.error((e as Error).message); }
  };

  const removeRoutine = async (r: Routine) => {
    const ok = await confirmAction({
      title: `Delete "${r.name}"?`,
      description: "Scheduled runs will stop. Past task history remains on the board.",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.deleteRoutine(r.id);
      toast.success("Routine deleted");
      void load();
    } catch (e) { toast.error((e as Error).message); }
  };

  const badgeCount = (data?.approvals.length ?? 0) + (data?.escalations.length ?? 0);

  return (
    <AppShell active="autopilot" badges={badgeCount ? { autopilot: badgeCount } : undefined}>
      <div className="page route-enter">
        <PageHeader
          eyebrow="Maintenance & AMC"
          title="Automation"
          description="Self-healing routines across all sites, pending approvals, and daily digest."
          actions={
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="btn ghost" onClick={() => setJiraOpen(true)}>
                <Icon.Link size={15} /> Run Jira ticket
              </button>
              <button type="button" className="btn primary" onClick={() => { setEditing(null); setModalOpen(true); }}>
                <Icon.Plus size={15} /> New routine
              </button>
            </div>
          }
        />

        {error && (
          <Card style={{ borderColor: "var(--danger-line)", background: "var(--danger-bg)", padding: 14, marginBottom: 16 }}>
            <strong style={{ color: "var(--danger)" }}>Could not load automation:</strong> {error}
          </Card>
        )}

        {!data && !error ? (
          <div style={{ display: "grid", gap: 12 }}>
            <div className="stats-row">
              <Skeleton style={{ height: 76 }} /><Skeleton style={{ height: 76 }} /><Skeleton style={{ height: 76 }} /><Skeleton style={{ height: 76 }} />
            </div>
            <Skeleton style={{ height: 180 }} />
          </div>
        ) : data && (
          <Tabs value={tab} onValueChange={(v) => { if (v) setTab(v); }}>
            <TabsList style={{ marginBottom: 18 }}>
              <TabsTab value="overview">Overview{badgeCount > 0 && <span className="count num" style={{ marginLeft: 6 }}>{badgeCount}</span>}</TabsTab>
              <TabsTab value="routines">Routines<span className="count num" style={{ marginLeft: 6 }}>{data.routines.length}</span></TabsTab>
              <TabsTab value="activity">Activity<span className="count num" style={{ marginLeft: 6 }}>{data.recent.length}</span></TabsTab>
              <TabsIndicator />
            </TabsList>

            <TabsPanel value="overview" style={{ display: "grid", gap: 20 }}>
              <div className="stats-row">
                <StatTile label="Done (24h)" value={data.digest.counts.done} tone="success" />
                <StatTile label="Needs approval" value={data.approvals.length} tone={data.approvals.length ? "warning" : undefined} />
                <StatTile label="Escalated" value={data.escalations.length} tone={data.escalations.length ? "danger" : undefined} />
                <StatTile label="Running now" value={data.digest.counts.running} tone={data.digest.counts.running ? "info" : undefined} />
              </div>

              <div>
                <SectionHeading title="Needs you" actions={<a className="btn ghost sm" href="/support">Open Support queue</a>} />
                {data.approvals.length === 0 && data.escalations.length === 0 ? (
                  <EmptyState icon={<Icon.Check size={20} />} title="Everything looks healthy" description="No drafts are waiting for approval and no runs have escalated." />
                ) : (
                  <div style={{ display: "grid", gap: 10 }}>
                    {data.approvals.map((a) => (
                      <Card key={`${a.taskId}-${a.siteId}`} style={{ padding: 14, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                        <div>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <Badge tone="warning">Approval</Badge>
                            <strong>{siteName(a.siteId)}</strong>
                            <span className="muted mono" style={{ fontSize: 12 }}>{a.taskKey}</span>
                          </div>
                          <div style={{ fontSize: 13.5, marginTop: 4 }}>{a.title} · {a.pending} fix{a.pending === 1 ? "" : "es"} waiting</div>
                        </div>
                        {a.jobId && <a className="btn primary sm" href={`/?site=${encodeURIComponent(a.siteId)}&job=${encodeURIComponent(a.jobId)}`}>Review</a>}
                      </Card>
                    ))}
                    {data.escalations.map((e) => (
                      <Card key={`${e.taskId}-${e.siteId}`} style={{ padding: 14, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                        <div>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <Badge tone="danger">{e.severity}</Badge>
                            <strong>{siteName(e.siteId)}</strong>
                            <span className="muted mono" style={{ fontSize: 12 }}>{e.taskKey}{e.jira ? ` · ${e.jira}` : ""}</span>
                          </div>
                          <div style={{ fontSize: 13.5, marginTop: 4 }}>{e.title}: <span className="muted">{e.what}</span></div>
                        </div>
                        <div style={{ display: "flex", gap: 8 }}>
                          {e.jobId && <a className="btn ghost sm" href={`/?site=${encodeURIComponent(e.siteId)}&job=${encodeURIComponent(e.jobId)}`}>Inspect chat</a>}
                          <a className="btn sm" href="/support">Support</a>
                        </div>
                      </Card>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <SectionHeading
                  title="Daily digest"
                  actions={
                    <button type="button" className="btn ghost sm" onClick={() => { void navigator.clipboard.writeText(data.digest.text); toast.success("Digest copied"); }}>
                      <Icon.Copy size={14} /> Copy summary
                    </button>
                  }
                />
                <Card style={{ padding: 16 }}>
                  <div style={{ fontWeight: 600, marginBottom: 8 }}>{data.digest.subject}</div>
                  <pre className="mono" style={{ margin: 0, fontSize: 12.5, whiteSpace: "pre-wrap", color: "var(--fg-2)" }}>{data.digest.text}</pre>
                </Card>
              </div>
            </TabsPanel>

            <TabsPanel value="routines" style={{ display: "grid", gap: 12 }}>
              {data.routines.length === 0 ? (
                <EmptyState
                  icon={<Icon.Sparkle size={20} />}
                  title="No maintenance routines yet"
                  description="Create a routine to run health checks, plugin updates, or speed audits automatically across your sites."
                  action={<button type="button" className="btn primary" onClick={() => { setEditing(null); setModalOpen(true); }}>Create first routine</button>}
                />
              ) : data.routines.map((r) => (
                <Card key={r.id} style={{ padding: 14, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                  <div style={{ minWidth: 240, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong>{r.name}</strong>
                      <Badge tone={AUTONOMY_TONE[r.autonomy]}>{r.autonomy}</Badge>
                      {!r.active && <Badge>Paused</Badge>}
                    </div>
                    <div className="muted" style={{ fontSize: 12.5, marginTop: 4 }}>
                      {formatSchedule(r)} · {r.siteIds.map(siteName).join(", ")}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <Switch checked={r.active} onCheckedChange={(v) => void toggleActive(r, v)} aria-label={`Toggle ${r.name}`} />
                    <button type="button" className="btn sm" onClick={() => void runNow(r)}><Icon.Play size={13} /> Run now</button>
                    <button type="button" className="btn ghost sm" onClick={() => { setEditing(r); setModalOpen(true); }} aria-label="Edit routine"><Icon.Edit size={14} /></button>
                    <button type="button" className="btn ghost sm" onClick={() => void removeRoutine(r)} aria-label="Delete routine"><Icon.Trash size={14} /></button>
                  </div>
                </Card>
              ))}
            </TabsPanel>

            <TabsPanel value="activity" style={{ display: "grid", gap: 10 }}>
              {data.recent.length === 0 ? (
                <EmptyState icon={<Icon.Logs size={20} />} title="No autopilot runs yet" description="Runs triggered by schedules or Run now appear here." />
              ) : data.recent.map((t) => (
                <Card key={t.id} style={{ padding: 14, display: "grid", gap: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span className="mono muted" style={{ fontSize: 12 }}>{t.key}</span>
                      <strong>{t.title}</strong>
                      {t.jira && <a className="badge outline mono" href={t.jira.url} target="_blank" rel="noreferrer">{t.jira.key}</a>}
                    </div>
                    <span className="muted num" style={{ fontSize: 12 }}>{new Date(t.updatedAt).toLocaleString()}</span>
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {t.runs.map((r) => (
                      <a
                        key={r.siteId}
                        href={r.jobId ? `/?site=${encodeURIComponent(r.siteId)}&job=${encodeURIComponent(r.jobId)}` : "/tasks"}
                        style={{ textDecoration: "none" }}
                      >
                        <Badge tone={RUN_TONE[r.state]}>
                          {siteName(r.siteId)}: {r.state}
                        </Badge>
                      </a>
                    ))}
                  </div>
                </Card>
              ))}
            </TabsPanel>
          </Tabs>
        )}
      </div>

      {data && (
        <RoutineModal
          open={modalOpen}
          onClose={() => setModalOpen(false)}
          initial={editing}
          sites={sites}
          kinds={data.kinds}
          onSaved={() => void load()}
        />
      )}

      <RunJiraModal open={jiraOpen} onClose={() => setJiraOpen(false)} sites={sites} onCreated={() => void load()} />
    </AppShell>
  );
}
