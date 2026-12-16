import { useEffect, useState } from "react";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { api } from "../api";
import { Icon } from "../icons";
import type { ApprovalMode, BoardSite, BoardTask, Priority } from "../types";
import { Badge, Segmented, SidePanel, confirmAction, toast } from "../components/ui";
import { COLUMNS, MODES, PRIORITIES, ago, canStart, canStop, modeLabel, progressOf, sessionUrl } from "./meta";
import { JiraKey, Labels, PriorityIcon, ProgressBar, RunBadge, SitePicker } from "./parts";

/**
 * A task's detail, beside the board: every site with its state and session, the instructions, Jira, and the
 * task's actions. Edit swaps the body for a form.
 */
export function TaskSheet({ task, sites, jiraConnected, onClose, onChanged, onDeleted }: {
  task: BoardTask; sites: BoardSite[]; jiraConnected: boolean;
  onClose: () => void; onChanged: (t: BoardTask) => void; onDeleted: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState("");
  const siteMap = new Map(sites.map((s) => [s.id, s]));
  const p = progressOf(task);
  const col = COLUMNS.find((c) => c.status === task.status)!;

  const run = async (what: string, fn: () => Promise<BoardTask | void>, done?: string) => {
    setBusy(what);
    try { const t = await fn(); if (t) onChanged(t); if (done) toast.success(done); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(""); }
  };
  const start = (siteIds?: string[], again = false) => run("start" + (siteIds?.join() ?? "") + again, () => api.startTask(task.id, { siteIds, again }), again ? "Running again" : "Queued");
  const stop = (siteIds?: string[]) => run("stop" + (siteIds?.join() ?? ""), () => api.stopTask(task.id, { siteIds }), "Stopped");

  async function remove() {
    if (!(await confirmAction({ title: `Delete ${task.key}?`, description: "The task leaves the board for good. Its sessions stay in the chat history, with every change they made.", confirmLabel: "Delete task", destructive: true }))) return;
    try { await api.deleteTask(task.id); toast.success(`${task.key} deleted`); onDeleted(task.id); }
    catch (e) { toast.error((e as Error).message); }
  }
  const archive = (archived: boolean) => run("archive", () => api.updateTask(task.id, { archived }), archived ? `${task.key} archived` : `${task.key} restored`);
  async function unlink() {
    if (!(await confirmAction({ title: `Unlink ${task.jira?.key}?`, description: "The issue stays in Jira. Livecrafts stops commenting on it.", confirmLabel: "Unlink" }))) return;
    await run("jira", () => api.unlinkTaskJira(task.id), "Unlinked from Jira");
  }

  const menu = (
    <Menu>
      <MenuTrigger className="icon-btn" aria-label="Task actions"><Icon.More size={17} /></MenuTrigger>
      <MenuContent side="bottom" align="end" sideOffset={4}>
        <MenuItem onSelect={() => setEditing(true)} disabled={!!task.archived}><Icon.Edit size={15} />Edit task</MenuItem>
        {task.jira && <MenuItem onSelect={() => window.open(task.jira!.url, "_blank", "noopener")}><Icon.External size={15} />Open {task.jira.key} in Jira</MenuItem>}
        {task.jira && <MenuItem onSelect={() => void unlink()}><Icon.Link size={15} />Unlink from Jira</MenuItem>}
        <MenuSeparator />
        <MenuItem onSelect={() => void archive(!task.archived)} disabled={!task.archived && task.status === "active"}><Icon.Archive size={15} />{task.archived ? "Restore to the board" : "Archive"}</MenuItem>
        <MenuItem destructive onSelect={() => void remove()} disabled={canStop(task)}><Icon.Trash size={15} />Delete</MenuItem>
      </MenuContent>
    </Menu>
  );

  return (
    <SidePanel onClose={onClose} title={task.title} actions={menu}
      description={<><span className="tkey">{task.key}</span><Badge tone={task.status === "done" ? "success" : task.status === "review" ? "warning" : task.status === "active" ? "info" : "outline"} dot>{col.label}</Badge><PriorityIcon p={task.priority} withLabel />{task.jira && <JiraKey jira={task.jira} />}{task.archived && <Badge>Archived</Badge>}</>}
      footer={editing ? undefined : (
        <>
          {canStart(task) && <button type="button" className="btn primary" disabled={!!busy} onClick={() => void start()}>
            {busy.startsWith("start") ? <span className="spin" /> : <Icon.Play size={14} />}{p.todo === p.total ? `Start on ${p.total} site${p.total === 1 ? "" : "s"}` : "Start what's not done"}
          </button>}
          {canStop(task) && <button type="button" className="btn" disabled={!!busy} onClick={() => void stop()}><Icon.Stop size={14} />Stop</button>}
          {p.done > 0 && !canStop(task) && <button type="button" className="btn ghost" disabled={!!busy || !!task.archived} onClick={() => void start(task.runs.filter((r) => r.state === "done").map((r) => r.siteId), true)}><Icon.Retry size={14} />Run again where done</button>}
          <span className="grow" />
          <span className="muted num" style={{ fontSize: 12.5 }}>{p.done} of {p.total} done</span>
        </>
      )}>
      {editing
        ? <EditTask task={task} sites={sites} onCancel={() => setEditing(false)} onSaved={(t) => { onChanged(t); setEditing(false); toast.success("Saved"); }} />
        : <>
          <section className="ts-section">
            <ProgressBar t={task} />
            <div className="ts-sites">
              {task.runs.map((r) => {
                const s = siteMap.get(r.siteId);
                const startable = r.state === "todo" || r.state === "skipped" || r.state === "stopped" || r.state === "failed" || (r.state === "review" && r.jobStatus === "paused");
                const stoppable = r.state === "queued" || r.state === "running" || (r.state === "review" && r.jobStatus === "waiting_approval");
                return (
                  <div key={r.siteId} className="ts-site">
                    <div className="ts-site-main">
                      <div className="ts-site-name"><strong>{s?.name ?? r.siteId}</strong><small>{s?.url.replace(/^https?:\/\//, "") ?? "Site removed"}</small></div>
                      <RunBadge r={r} />
                    </div>
                    {(r.error || r.result) && <p className={r.error ? "ts-site-error" : "ts-site-result"}>{r.error ?? r.result}</p>}
                    <div className="ts-site-meta">
                      {r.jobId && <a href={sessionUrl(r)} className="ts-link"><Icon.Chat size={13} />{r.state === "review" && r.jobStatus === "waiting_approval" ? "Review and approve" : "Open session"}</a>}
                      {!!r.changes && <span className="num">{r.changes} change{r.changes === 1 ? "" : "s"}</span>}
                      {r.attempts > 1 && <span className="num">{r.attempts} attempts</span>}
                      {(r.finishedAt || r.startedAt || r.queuedAt) && <span>{r.finishedAt ? `Finished ${ago(r.finishedAt)}` : r.startedAt ? `Started ${ago(r.startedAt)}` : `Queued ${ago(r.queuedAt)}`}</span>}
                      <span className="grow" />
                      {startable && !task.archived && <button type="button" className="btn sm" disabled={!!busy} onClick={() => void start([r.siteId])}>{r.state === "todo" ? "Start" : r.state === "failed" ? "Retry" : "Continue"}</button>}
                      {stoppable && <button type="button" className="btn sm ghost" disabled={!!busy} onClick={() => void stop([r.siteId])}>Stop</button>}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="ts-section">
            <h3 className="ts-h">Instructions</h3>
            {task.detail ? <div className="ts-text">{task.detail}</div> : <p className="muted ts-note">No instructions: each session is asked to do “{task.title}”.</p>}
          </section>

          <section className="ts-section">
            <h3 className="ts-h">Details</h3>
            <dl className="ts-dl">
              <dt>Approval</dt><dd>{modeLabel(task.approvalMode)}</dd>
              <dt>Model</dt><dd>{task.model || "Each site's default"}</dd>
              <dt>Labels</dt><dd>{task.labels.length ? <Labels labels={task.labels} /> : <span className="muted">None</span>}</dd>
              <dt>Created</dt><dd>{ago(task.createdAt)} by {task.createdBy.name}</dd>
              {task.startedBy && <><dt>Started by</dt><dd>{task.startedBy.name}</dd></>}
            </dl>
          </section>

          <JiraSection task={task} connected={jiraConnected} onChanged={onChanged} />
        </>}
    </SidePanel>
  );
}

function JiraSection({ task, connected, onChanged }: { task: BoardTask; connected: boolean; onChanged: (t: BoardTask) => void }) {
  const [key, setKey] = useState("");
  const [projects, setProjects] = useState<{ key: string; name: string }[]>([]);
  const [project, setProject] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (connected && !task.jira) api.jiraProjects().then((r) => { setProjects(r.projects); setProject((p) => p || r.projects[0]?.key || ""); }).catch(() => {}); }, [connected, task.jira]);
  const go = async (b: { key?: string; projectKey?: string }) => {
    setBusy(true);
    try { const t = await api.linkTaskJira(task.id, b); onChanged(t); toast.success(b.key ? `Linked to ${t.jira?.key}` : `Filed as ${t.jira?.key}`); setKey(""); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <section className="ts-section">
      <h3 className="ts-h">Jira</h3>
      {task.jira ? (
        <div className="ts-jira">
          <div className="ts-jira-row"><JiraKey jira={task.jira} />{task.jira.status && <Badge tone="outline">{task.jira.status}</Badge>}<span className="grow" />{task.jira.syncedAt && <small className="muted">Updated {ago(task.jira.syncedAt)}</small>}</div>
          {task.jira.summary && task.jira.summary !== task.title && <p className="ts-note">{task.jira.summary}</p>}
          {task.jira.error ? <p className="ts-site-error">{task.jira.error}</p> : <p className="muted ts-note">Livecrafts comments on the issue when the work starts and when every site has finished, and moves it to In Progress and Done.</p>}
        </div>
      ) : !connected ? (
        <p className="muted ts-note">Connect your Jira (account menu in the chat → Jira) to link this task to an issue.</p>
      ) : (
        <div className="ts-jira-forms">
          <form className="ts-inline" onSubmit={(e) => { e.preventDefault(); if (key.trim()) void go({ key: key.trim() }); }}>
            <input className="input" placeholder="Issue key, like ACME-12" aria-label="Jira issue key" value={key} onChange={(e) => setKey(e.target.value)} />
            <button type="submit" className="btn" disabled={busy || !key.trim()}>Link</button>
          </form>
          {projects.length > 0 && (
            <div className="ts-inline">
              <select className="select-native" aria-label="Jira project" value={project} onChange={(e) => setProject(e.target.value)}>
                {projects.map((p) => <option key={p.key} value={p.key}>{p.name} ({p.key})</option>)}
              </select>
              <button type="button" className="btn" disabled={busy || !project} onClick={() => void go({ projectKey: project })}><Icon.Ticket size={14} />File new issue</button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function EditTask({ task, sites, onCancel, onSaved }: { task: BoardTask; sites: BoardSite[]; onCancel: () => void; onSaved: (t: BoardTask) => void }) {
  const [f, setF] = useState({ title: task.title, detail: task.detail, priority: task.priority, labels: task.labels.join(", "), approvalMode: task.approvalMode, model: task.model ?? "" });
  const [siteIds, setSiteIds] = useState(task.runs.map((r) => r.siteId));
  const [busy, setBusy] = useState(false);
  const locked = task.runs.filter((r) => r.state === "running" || r.state === "queued" || (r.state === "review" && r.jobStatus === "waiting_approval")).map((r) => r.siteId);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      onSaved(await api.updateTask(task.id, { title: f.title, detail: f.detail, priority: f.priority, labels: f.labels.split(",").map((x) => x.trim()).filter(Boolean), approvalMode: f.approvalMode, model: f.model, siteIds }));
    } catch (err) { toast.error((err as Error).message); }
    finally { setBusy(false); }
  }
  return (
    <form className="ts-edit" onSubmit={save}>
      <label className="field"><span className="field-label">Title</span><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required maxLength={200} /></label>
      <label className="field"><span className="field-label">Instructions</span><textarea className="textarea" rows={6} value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} placeholder="What the assistant should do on each site." /></label>
      <div className="field-row">
        <label className="field"><span className="field-label">Priority</span>
          <select className="select-native" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value as Priority })}>{PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select>
        </label>
        <label className="field"><span className="field-label">Labels</span><input className="input" value={f.labels} onChange={(e) => setF({ ...f, labels: e.target.value })} placeholder="footer, legal" /></label>
      </div>
      <div className="field"><span className="field-label">Approval</span>
        <Segmented aria-label="Approval" value={f.approvalMode} onValueChange={(v) => setF({ ...f, approvalMode: v as ApprovalMode })} items={MODES.map((m) => ({ value: m.value, label: m.label }))} fill />
        <span className="field-hint">{MODES.find((m) => m.value === f.approvalMode)?.hint}</span>
      </div>
      <div className="field"><span className="field-label">Sites</span><SitePicker sites={sites} value={siteIds} onChange={setSiteIds} locked={locked} /></div>
      <div className="ts-edit-foot">
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn primary" disabled={busy || !f.title.trim() || !siteIds.length}>{busy && <span className="spin" />}Save</button>
      </div>
    </form>
  );
}
