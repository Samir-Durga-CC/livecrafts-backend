import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { Icon } from "../icons";
import type { ApprovalMode, BoardSite, BoardTask, JiraIssueRow, Priority } from "../types";
import { Checkbox, EmptyState, Modal, Segmented, Skeleton, Switch, toast } from "../components/ui";
import { MODES, PRIORITIES } from "./meta";
import { PriorityIcon, SitePicker } from "./parts";

const remembered = () => { try { return JSON.parse(localStorage.getItem("lc_board_sites") ?? "[]") as string[]; } catch { return []; } };
const remember = (ids: string[]) => { try { localStorage.setItem("lc_board_sites", JSON.stringify(ids)); } catch { /* private mode */ } };

/** Where the work runs and how: shared by "New task" and "Import from Jira". */
function RunOptions({ sites, siteIds, setSiteIds, mode, setMode, start, setStart }: {
  sites: BoardSite[]; siteIds: string[]; setSiteIds: (v: string[]) => void; mode: ApprovalMode; setMode: (m: ApprovalMode) => void; start: boolean; setStart: (v: boolean) => void;
}) {
  return (
    <>
      <div className="field"><span className="field-label">Sites</span><SitePicker sites={sites} value={siteIds} onChange={setSiteIds} /></div>
      <div className="field">
        <span className="field-label">Approval</span>
        <Segmented aria-label="Approval" value={mode} onValueChange={setMode} items={MODES.map((m) => ({ value: m.value, label: m.label }))} fill />
        <span className="field-hint">{MODES.find((m) => m.value === mode)?.hint}</span>
      </div>
      <label className="switch-row">
        <Switch checked={start} onCheckedChange={setStart} />
        <span><strong>Start right away</strong><small>The board runs a few sessions at a time and one per site; the rest wait their turn.</small></span>
      </label>
    </>
  );
}

/** One task, or several at once (a line each), for one or more sites. */
export function NewTaskDialog({ sites, jiraConnected, onClose, onCreated }: {
  sites: BoardSite[]; jiraConnected: boolean; onClose: () => void; onCreated: (tasks: BoardTask[]) => void;
}) {
  const [kind, setKind] = useState<"one" | "many">("one");
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [lines, setLines] = useState("");
  const [shared, setShared] = useState("");
  const [priority, setPriority] = useState<Priority>("medium");
  const [labels, setLabels] = useState("");
  const [siteIds, setSiteIds] = useState<string[]>(() => remembered().filter((id) => sites.some((s) => s.id === id)));
  const [mode, setMode] = useState<ApprovalMode>("request");
  const [start, setStart] = useState(true);
  const [fileJira, setFileJira] = useState(false);
  const [projects, setProjects] = useState<{ key: string; name: string }[]>([]);
  const [project, setProject] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (jiraConnected) api.jiraProjects().then((r) => { setProjects(r.projects); setProject(r.projects[0]?.key ?? ""); }).catch(() => {}); }, [jiraConnected]);

  const titles = kind === "one" ? (title.trim() ? [title.trim()] : []) : lines.split("\n").map((l) => l.trim()).filter(Boolean);
  const sessions = titles.length * siteIds.length;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!titles.length || !siteIds.length) return;
    setBusy(true);
    try {
      const lab = labels.split(",").map((x) => x.trim()).filter(Boolean);
      const r = await api.createTasks({
        tasks: titles.map((t) => ({ title: t, detail: kind === "one" ? detail : shared, priority, labels: lab })),
        siteIds, approvalMode: mode, start, jiraProjectKey: fileJira && project ? project : undefined,
      });
      remember(siteIds);
      for (const pr of r.problems) toast.error(`${pr.title}: ${pr.error}`);
      toast.success(r.tasks.length === 1 ? `${r.tasks[0].key} ${start ? "queued" : "created"}` : `${r.tasks.length} tasks ${start ? "queued" : "created"}`, { description: `${siteIds.length} site${siteIds.length === 1 ? "" : "s"} each` });
      onCreated(r.tasks);
    } catch (err) { toast.error((err as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <Modal onClose={onClose} size="lg" title="New task" description="Describe the work once; it runs on every site you pick, each in its own session."
      footer={<>
        <span className="muted num modal-foot-note">{sessions ? `${titles.length} task${titles.length === 1 ? "" : "s"} × ${siteIds.length} site${siteIds.length === 1 ? "" : "s"} = ${sessions} session${sessions === 1 ? "" : "s"}` : "Add a title and pick sites"}</span>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="submit" form="new-task" className="btn primary" disabled={busy || !sessions}>{busy && <span className="spin" />}{start ? "Create and start" : "Create"}</button>
      </>}>
      <form id="new-task" className="form-stack" onSubmit={submit}>
        <Segmented aria-label="How many tasks" value={kind} onValueChange={setKind} items={[{ value: "one", label: "One task" }, { value: "many", label: "Several tasks" }]} />
        {kind === "one" ? <>
          <label className="field"><span className="field-label">Title</span>
            <input className="input" data-autofocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Update the footer year to 2027" maxLength={200} />
          </label>
          <label className="field"><span className="field-label">Instructions <span className="muted">(optional)</span></span>
            <textarea className="textarea" rows={4} value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="What exactly to change, where, and how to check it. The title is used when this is empty." />
          </label>
        </> : <>
          <label className="field"><span className="field-label">Tasks, one per line</span>
            <textarea className="textarea mono-ish" rows={6} value={lines} onChange={(e) => setLines(e.target.value)} placeholder={"Update the footer year to 2027\nAdd the privacy policy link to the footer\nCheck every contact form sends"} />
            <span className="field-hint num">{titles.length} task{titles.length === 1 ? "" : "s"}</span>
          </label>
          <label className="field"><span className="field-label">Shared instructions <span className="muted">(optional)</span></span>
            <textarea className="textarea" rows={2} value={shared} onChange={(e) => setShared(e.target.value)} placeholder="Added to every task above." />
          </label>
        </>}
        <div className="field-row">
          <label className="field"><span className="field-label">Priority</span>
            <select className="select-native" value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>{PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select>
          </label>
          <label className="field"><span className="field-label">Labels</span><input className="input" value={labels} onChange={(e) => setLabels(e.target.value)} placeholder="footer, legal" /></label>
        </div>
        <RunOptions sites={sites} siteIds={siteIds} setSiteIds={setSiteIds} mode={mode} setMode={setMode} start={start} setStart={setStart} />
        {jiraConnected && projects.length > 0 && (
          <div className="jira-file">
            <label className="check-row"><Checkbox checked={fileJira} onCheckedChange={setFileJira} />File {titles.length > 1 ? "an issue for each task" : "a Jira issue"} in</label>
            <select className="select-native" aria-label="Jira project" value={project} disabled={!fileJira} onChange={(e) => setProject(e.target.value)}>
              {projects.map((p) => <option key={p.key} value={p.key}>{p.name} ({p.key})</option>)}
            </select>
          </div>
        )}
      </form>
    </Modal>
  );
}

/** Open issues of a Jira project, picked and turned into tasks for the chosen sites. */
export function JiraImportDialog({ sites, jiraConnected, onConnect, onClose, onCreated }: {
  sites: BoardSite[]; jiraConnected: boolean; onConnect: () => void; onClose: () => void; onCreated: (tasks: BoardTask[]) => void;
}) {
  const [projects, setProjects] = useState<{ key: string; name: string }[] | null>(null);
  const [project, setProject] = useState(() => localStorage.getItem("lc_board_jira") ?? "");
  const [q, setQ] = useState("");
  const [issues, setIssues] = useState<JiraIssueRow[] | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [siteIds, setSiteIds] = useState<string[]>(() => remembered().filter((id) => sites.some((s) => s.id === id)));
  const [mode, setMode] = useState<ApprovalMode>("request");
  const [start, setStart] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!jiraConnected) return;
    api.jiraProjects().then((r) => { setProjects(r.projects); setProject((p) => (r.projects.some((x) => x.key === p) ? p : r.projects[0]?.key ?? "")); }).catch((e) => setError((e as Error).message));
  }, [jiraConnected]);
  useEffect(() => {
    if (!project) return;
    localStorage.setItem("lc_board_jira", project);
    setIssues(null); setError("");
    const t = setTimeout(() => api.boardJiraIssues(project, q).then((r) => setIssues(r.issues)).catch((e) => { setIssues([]); setError((e as Error).message); }), q ? 300 : 0);
    return () => clearTimeout(t);
  }, [project, q]);

  const open = useMemo(() => (issues ?? []).filter((i) => !i.task), [issues]);
  const allPicked = open.length > 0 && open.every((i) => picked.includes(i.key));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.createTasks({ tasks: picked.map((k) => ({ jiraKey: k })), siteIds, approvalMode: mode, start });
      remember(siteIds);
      for (const pr of r.problems) toast.error(`${pr.title}: ${pr.error}`);
      toast.success(`${r.tasks.length} issue${r.tasks.length === 1 ? "" : "s"} imported`, { description: start ? "Queued on the board" : "Waiting in To do" });
      onCreated(r.tasks);
    } catch (err) { toast.error((err as Error).message); }
    finally { setBusy(false); }
  }

  if (!jiraConnected) return (
    <Modal onClose={onClose} title="Import from Jira" size="md">
      <EmptyState compact icon={<Icon.Ticket size={22} />} title="Connect your Jira first" description="Livecrafts reads and updates issues as you, with your own Jira token. Nobody else's token is used."
        action={<button type="button" className="btn primary" onClick={onConnect}>Connect Jira</button>} />
    </Modal>
  );

  return (
    <Modal onClose={onClose} size="lg" title="Import from Jira" description="Pick open issues; each becomes a task on the sites you choose. Livecrafts comments on the issue as the work goes."
      footer={<>
        <span className="muted num modal-foot-note">{picked.length && siteIds.length ? `${picked.length} issue${picked.length === 1 ? "" : "s"} × ${siteIds.length} site${siteIds.length === 1 ? "" : "s"}` : "Pick issues and sites"}</span>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="submit" form="jira-import" className="btn primary" disabled={busy || !picked.length || !siteIds.length}>{busy && <span className="spin" />}Import {picked.length || ""}</button>
      </>}>
      <form id="jira-import" className="form-stack" onSubmit={submit}>
        <div className="field-row">
          <label className="field"><span className="field-label">Project</span>
            <select className="select-native" value={project} onChange={(e) => { setProject(e.target.value); setPicked([]); }} disabled={!projects?.length}>
              {!projects && <option>Loading…</option>}
              {projects?.map((p) => <option key={p.key} value={p.key}>{p.name} ({p.key})</option>)}
            </select>
          </label>
          <label className="field"><span className="field-label">Search</span><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Words in the issue" /></label>
        </div>
        {error && <div className="banner error">{error}</div>}
        <div className="issue-list thin-scroll" aria-busy={!issues}>
          {issues === null ? [0, 1, 2, 3].map((i) => <div key={i} className="issue-row"><Skeleton style={{ width: 16, height: 16 }} /><Skeleton style={{ width: 60 }} /><Skeleton style={{ flex: 1 }} /></div>)
            : !issues.length ? <div className="muted" style={{ padding: 14, fontSize: 13 }}>{error ? "" : "No open issues here."}</div>
            : <>
              <label className="issue-row head">
                <Checkbox checked={allPicked ? true : picked.length ? "indeterminate" : false} onCheckedChange={(c) => setPicked(c ? open.map((i) => i.key) : [])} disabled={!open.length} />
                <span>{open.length} open issue{open.length === 1 ? "" : "s"}{issues.length > open.length ? `, ${issues.length - open.length} already on the board` : ""}</span>
              </label>
              {issues.map((i) => (
                <label key={i.key} className={`issue-row${i.task ? " taken" : ""}`}>
                  <Checkbox checked={picked.includes(i.key)} disabled={!!i.task} onCheckedChange={(c) => setPicked(c ? [...picked, i.key] : picked.filter((k) => k !== i.key))} />
                  <span className="tkey">{i.key}</span>
                  <span className="issue-sum">{i.summary}</span>
                  {i.priority && <PriorityIcon p={(["highest", "high", "medium", "low", "lowest"].includes(i.priority.toLowerCase()) ? i.priority.toLowerCase() : "medium") as Priority} />}
                  <span className="issue-status">{i.task ? `On ${i.task}` : i.status}</span>
                </label>
              ))}
            </>}
        </div>
        <RunOptions sites={sites} siteIds={siteIds} setSiteIds={setSiteIds} mode={mode} setMode={setMode} start={start} setStart={setStart} />
      </form>
    </Modal>
  );
}
