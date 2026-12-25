import { useCallback, useEffect, useState, type FormEvent } from "react";
import { humanizeError } from "./components/ErrorNote";
import { ReportBar } from "./components/ReportBar";
import { useShell } from "./components/shell/ShellContext";
import { replaceUrl, runHref } from "./router";
import { RunExplorer, needsOf } from "./automation/RunExplorer";
import { api } from "./api";
import { RunJiraModal } from "./components/RunJiraModal";
import { AppShell } from "./components/shell/AppShell";
import { Checkbox, EmptyState, Modal, PageHeader, Segmented, Skeleton, confirmAction, cx, toast, usePoll } from "./components/ui";
import { Lu } from "./icons";
import type { Autonomy, AutopilotState, Routine, RoutineEvery, RoutineKind, RoutineReport, RunState, Site, TaskRun } from "./types";

const AUTONOMY_ITEMS: Array<{ value: Autonomy; label: string }> = [
  { value: "standard", label: "Standard" },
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



/** The daily blog template's instructions: written once, every run follows them and picks its own topic. */
const BLOG_INSTRUCTIONS = [
  "Write one blog post about the newest AI trend from the last two days.",
  "Audience: small-business owners who are not technical.",
  "Explain what it is, why it matters to them and how they could use it, with one practical example.",
  "Friendly, plain English, 800–1,000 words, clear H2 sections.",
  "Add a featured image and one image inside the post.",
  "End with the sources.",
].join("\n");

const TYPE_ITEMS: Array<{ value: "standard" | "custom"; label: string }> = [
  { value: "standard", label: "Standard" },
  { value: "custom", label: "Custom" },
];
const TEMPLATE_ITEMS: Array<{ value: "blog" | "blank"; label: string }> = [
  { value: "blog", label: "Daily AI blog" },
  { value: "blank", label: "Blank" },
];

function RoutineModal({ open, onClose, initial, sites, kinds, onSaved }: {
  open: boolean;
  onClose: () => void;
  initial: Routine | null;
  sites: Site[];
  kinds: AutopilotState["kinds"];
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [type, setType] = useState<"standard" | "custom">("standard");
  const [selectedKinds, setSelectedKinds] = useState<RoutineKind[]>(["health-fix"]);
  const [siteIds, setSiteIds] = useState<string[]>([]);
  const [siteId, setSiteId] = useState("");
  const [template, setTemplate] = useState<"blog" | "blank">("blog");
  const [instructions, setInstructions] = useState("");
  const [every, setEvery] = useState<RoutineEvery>("weekly");
  const [day, setDay] = useState(1);
  const [time, setTime] = useState("09:00");
  const [autonomy, setAutonomy] = useState<Autonomy>("standard");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (initial) {
      const custom = (initial.kinds ?? [initial.kind]).includes("custom");
      setName(initial.name);
      setType(custom ? "custom" : "standard");
      setSelectedKinds(custom ? ["health-fix", "plugin-updates"] : initial.kinds?.length ? initial.kinds : [initial.kind]);
      setSiteIds(initial.siteIds);
      setSiteId(initial.siteIds[0] ?? sites[0]?.id ?? "");
      setTemplate(initial.template === "blog" ? "blog" : "blank");
      setInstructions(initial.instructions ?? "");
      setEvery(initial.every);
      setDay(initial.day);
      setTime(initial.time);
      setAutonomy(initial.autonomy === "drafts" ? "standard" : initial.autonomy);
    } else {
      setName("");
      setType("standard");
      setSelectedKinds(["health-fix", "plugin-updates"]);
      setSiteIds(sites.map((s) => s.id));
      setSiteId(sites[0]?.id ?? "");
      setTemplate("blog");
      setInstructions(BLOG_INSTRUCTIONS);
      setEvery("weekly");
      setDay(1);
      setTime("09:00");
      setAutonomy("standard");
    }
  }, [open, initial, sites]);

  const custom = type === "custom";
  /** Switching to Custom on a new routine: a blog post goes out every morning unless the person changes it. */
  const chooseType = (v: "standard" | "custom") => {
    setType(v);
    if (v === "custom" && !initial) { setEvery("daily"); setTime("07:00"); }
    if (v === "standard" && !initial) { setEvery("weekly"); setTime("09:00"); }
  };
  const chooseTemplate = (v: "blog" | "blank") => {
    setTemplate(v);
    // never throw away instructions the person wrote: only swap the template's own text
    if (v === "blog" && !instructions.trim()) setInstructions(BLOG_INSTRUCTIONS);
    if (v === "blank" && instructions === BLOG_INSTRUCTIONS) setInstructions("");
  };

  const toggleKind = (k: RoutineKind) =>
    setSelectedKinds((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));

  const toggleSite = (id: string) =>
    setSiteIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const ready = custom ? !!siteId && instructions.trim().length >= 20 : siteIds.length > 0 && selectedKinds.length > 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      const defaultName = custom ? (template === "blog" ? "Daily blog post" : "Custom routine")
        : selectedKinds.length === 1 ? kinds[selectedKinds[0]]?.label
        : `${kinds[selectedKinds[0]]?.label ?? "AMC"} + ${selectedKinds.length - 1} more`;
      const when = { every, day, time, tzOffset: new Date().getTimezoneOffset() };
      const payload = custom
        ? { name: name.trim() || defaultName, kind: "custom" as RoutineKind, kinds: ["custom" as RoutineKind], siteIds: [siteId], instructions: instructions.trim(), ...(template === "blog" ? { template: "blog" as const } : {}), ...when }
        : { name: name.trim() || defaultName, kind: selectedKinds[0], kinds: selectedKinds, siteIds, autonomy, ...when };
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

  // the blog lives in Custom now; an older routine that still has the "Blog draft" task keeps it visible
  const kindKeys = (Object.keys(kinds) as RoutineKind[]).filter((k) => k !== "custom" && (k !== "blog-draft" || selectedKinds.includes(k)));
  const safeList = [...new Set(selectedKinds.flatMap((k) => kinds[k]?.safe ?? []))];
  const placeholder = custom ? (template === "blog" ? "Daily blog post" : "Custom routine") : selectedKinds.length === 1 ? (kinds[selectedKinds[0]]?.label ?? "Routine name") : "Weekly AMC Maintenance";

  return (
    <Modal open={open} onClose={onClose} title={initial ? "Edit routine" : "New routine"}
      description={custom ? "DORA follows your instructions on every run and makes drafts. You review each result and publish it." : "Select one or more AMC tasks to run as a unified checklist across your sites."}>
      <form onSubmit={submit}>
        <div className="modal-body" style={{ display: "grid", gap: 14 }}>
          <div className="field">
            <span className="field-label">Type</span>
            <Segmented aria-label="Routine type" value={type} onValueChange={(v) => chooseType(v as "standard" | "custom")} items={TYPE_ITEMS} />
            <span className="field-hint">{custom ? "Your instructions, written once. AI does the work as drafts; you publish." : "Fixed checks with no AI; you deploy what they prepare."}</span>
          </div>

          <label className="field">
            <span className="field-label">Routine name (optional)</span>
            <input className="input" data-autofocus placeholder={placeholder} value={name} onChange={(e) => setName(e.target.value)} />
          </label>

          {custom ? <>
            <div className="field">
              <span className="field-label">Start from</span>
              <Segmented aria-label="Template" value={template} onValueChange={(v) => chooseTemplate(v as "blog" | "blank")} items={TEMPLATE_ITEMS} />
            </div>
            <label className="field">
              <span className="field-label">Instructions</span>
              <textarea className="textarea" rows={7} value={instructions} onChange={(e) => setInstructions(e.target.value)}
                placeholder="What DORA should make on every run: the kind of post, the audience, the tone, the length, pictures." />
              <span className="field-hint">Written once and used for every run. DORA picks each day's topic itself and never repeats one it already wrote.</span>
            </label>
            <label className="field">
              <span className="field-label">Website</span>
              <select className="select-native" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <span className="field-hint">One website per routine: the same post on several websites hurts their search ranking.</span>
            </label>
          </> : <>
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
          </>}

          <div className="routine-when">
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

          {custom ? (
            <div className="routine-drafts" role="note">
              <Lu.FileText size={16} aria-hidden="true" />
              <p><b>Drafts only.</b> Nothing goes live by itself: each post waits on its run page, where you publish it, ask DORA for changes or discard it. While 3 posts are waiting, the schedule skips new ones.</p>
            </div>
          ) : (
            <div className="field">
              <span className="field-label">Autonomy</span>
              <Segmented aria-label="Autonomy level" value={autonomy} onValueChange={(v) => setAutonomy(v as Autonomy)} items={AUTONOMY_ITEMS} />
              <span className="field-hint">
                {autonomy === "standard" && "No AI. Checks every website and prepares the safe updates; you press Deploy when the run is ready, or Ask DORA when it failed."}
                {autonomy === "report" && "Inspect and report only; no changes made."}
                {autonomy === "ask" && "Prepares all fixes as drafts and waits for your approval."}
                {autonomy === "auto-safe" && `Safe fixes go live after checks pass${safeList.length ? ` (${safeList.join(", ")})` : ""}; everything else asks first.`}
              </span>
            </div>
          )}

        </div>
        <div className="modal-foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy || !ready}>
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
const exactly = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const live = (r: TaskRun) => r.state === "running" || r.state === "queued";
/** A run's report as plain text: the agent writes Markdown, the preview shows words. */
const plain = (md: string) => md.replace(/```[\s\S]*?```/g, " ").replace(/[*_`#>]+/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\n{3,}/g, "\n\n").trim();

/** The header's one line: what Automation is doing and what waits for you, from the page's own data. */
function statusLine(d: AutopilotState, routines: Routine[]) {
  const active = routines.filter((r) => r.active);
  const next = active.map((r) => r.nextRunAt).sort()[0];
  const going = d.digest.counts.running;
  const you = needsOf(d).length;
  const parts = [
    `${routines.length} routine${routines.length === 1 ? "" : "s"}${active.length < routines.length ? ` (${routines.length - active.length} paused)` : ""}`,
    going ? `${going} site${going === 1 ? "" : "s"} working now` : next ? `next run ${exactly(next)}` : "nothing scheduled",
    you ? `${you} need${you === 1 ? "s" : ""} you` : "nothing needs you",
  ];
  return parts.join(" · ");
}

export default function AutopilotPage() {
  const shell = useShell();
  const [data, setData] = useState<AutopilotState | null>(null);
  const [error, setError] = useState("");
  const [routineSel, setRoutineSel] = useState(() => new URLSearchParams(location.search).get("routine") ?? "");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Routine | null>(null);
  const [jiraOpen, setJiraOpen] = useState(false);
  const [reportRoutineId, setReportRoutineId] = useState<string | null | undefined>(undefined);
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

  const routines = data?.routines ?? [];

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast.success(ok); void load(); shell.refreshJobs(); }
    catch (e) { toast.error((e as Error).message); }
  };
  const removeRoutine = async (r: Routine) => {
    const ok = await confirmAction({ title: `Delete "${r.name}"?`, description: "Scheduled runs will stop. Past runs stay on the Tasks board.", confirmLabel: "Delete", destructive: true });
    if (ok) await act(() => api.deleteRoutine(r.id), "Routine deleted");
  };

  const needCount = data ? needsOf(data).length : 0;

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
          <div style={{ display: "grid", gap: 12 }}><Skeleton style={{ height: 96 }} /><Skeleton style={{ height: 150 }} /><Skeleton style={{ height: 320 }} /></div>
        ) : data && (
          <>
            <RunExplorer data={data} sites={sites} running={running} routineId={routines.some((r) => r.id === routineSel) ? routineSel : ""}
              onRoutine={(id) => { setRoutineSel(id); replaceUrl(id ? `/autopilot?routine=${encodeURIComponent(id)}` : "/autopilot"); }}
              onEdit={(r) => { setEditing(r); setModalOpen(true); }} onDelete={(r) => void removeRoutine(r)} onReport={(id) => setReportRoutineId(id)}
              refresh={() => { void load(); shell.refreshJobs(); }} />
            <ReportBar icon={<Lu.Clipboard size={17} />} title={data.digest.subject || "Daily report"}
              tone={data.digest.counts.failed ? "warning" : undefined}
              actions={<div style={{ display: "flex", gap: 8 }}>
                <button type="button" className="btn sm" onClick={() => { void navigator.clipboard.writeText(data.digest.text).then(() => toast.success("Report copied")); }}><Lu.Copy size={14} />Copy report</button>
                <button type="button" className="btn primary sm" onClick={() => setReportRoutineId(null)}>View report →</button>
              </div>}>
              In the last 24 hours: <b className="num">{data.digest.counts.done}</b> website run{data.digest.counts.done === 1 ? "" : "s"} done,
              {" "}<b className="num">{data.digest.counts.review}</b> waiting for review, <b className="num">{data.digest.counts.failed}</b> failed{data.digest.counts.running ? <>, <b className="num">{data.digest.counts.running}</b> running</> : ""}.
            </ReportBar>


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
    </AppShell>
  );
}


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
