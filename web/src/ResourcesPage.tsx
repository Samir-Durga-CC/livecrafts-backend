import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type ResourcesReport, type WorkspaceEvent, type WorkspaceResources } from "./api";
import { Icon, Lu } from "./icons";
import { AppShell } from "./components/shell/AppShell";
import { useShell } from "./components/shell/ShellContext";
import { Badge, Card, EmptyState, PageHeader, Segmented, Skeleton, StatTile, toast, usePoll } from "./components/ui";

/**
 * /resources - the platform owner's view of what every workspace uses (backend: GET /workspaces/resources).
 * Sandboxes against each workspace's limit (equal by default, the owner changes them here), the shared browser and
 * who waits for it, AI usage this month, and failures from every workspace.
 */
const nf = new Intl.NumberFormat();
const short = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${Math.round(v / 1e3)}k` : nf.format(v));
const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
};

export default function ResourcesPage() {
  return <AppShell active="resources"><ResourcesView /></AppShell>;
}

function ResourcesView() {
  const shell = useShell();
  const owner = !!(shell.me?.root || shell.me?.account?.role === "owner");
  const [r, setR] = useState<ResourcesReport | null>(null);
  const [events, setEvents] = useState<WorkspaceEvent[] | null>(null);
  const [err, setErr] = useState("");
  const [filter, setFilter] = useState("all");

  const load = useCallback(async () => {
    try {
      const [rep, ev] = await Promise.all([api.resources(), api.workspaceEvents()]);
      setR(rep); setEvents(ev.events); setErr("");
    } catch (e) { setErr((e as Error).message); }
  }, []);
  useEffect(() => { if (owner) void load(); }, [owner, load]);
  usePoll(() => { if (owner) void load(); }, 30_000, [owner]);

  if (shell.me && !owner) return (
    <div className="page route-enter">
      <PageHeader title="Resources" />
      <EmptyState icon={<Icon.Lock size={22} />} title="Only the platform owner sees resources" description="Ask the owner if a workspace needs more sandboxes." />
    </div>
  );
  if (err) return <div className="page route-enter"><PageHeader title="Resources" /><div className="banner error" role="alert">{err}</div></div>;
  if (!r || !events) return (
    <div className="page route-enter">
      <Skeleton style={{ width: 240, height: 32, marginBottom: 16 }} />
      <div className="stats-row">{[0, 1, 2, 3].map((i) => <Skeleton key={i} style={{ height: 96 }} />)}</div>
      <Skeleton style={{ width: "100%", height: 240, marginTop: 24 }} />
    </div>
  );

  const names = Object.fromEntries(r.workspaces.map((w) => [w.id, w.name]));
  const boxes = r.workspaces.reduce((n, w) => n + (w.sandboxes?.count ?? 0), 0);
  const failures = r.workspaces.reduce((n, w) => n + w.failures24h, 0);
  const tokens = r.workspaces.reduce((n, w) => n + w.usage.tokens, 0);
  const waiting = Object.values(r.browser.waiting).reduce((a, b) => a + b, 0);
  const shown = filter === "all" ? events : events.filter((e) => e.workspaceId === filter);

  return (
    <div className="page route-enter">
      <PageHeader eyebrow="Platform owner" title="Resources" description="What each workspace uses right now. Sandboxes run on the platform's Railway (or a workspace's own, if it added one), each workspace within its own limit; AI credits are each workspace's own; the server's browser is shared fairly." />

      <div className="stats-row">
        <StatTile label="Workspaces" value={<span className="num">{r.workspaces.length}</span>} hint={`${r.workspaces.reduce((n, w) => n + w.sites, 0)} websites`} />
        <StatTile label="Sandboxes" value={<span className="num">{boxes}</span>} hint="across every workspace" />
        <StatTile label="Browser pages" value={<span className="num">{r.browser.open}/{r.browser.slots}</span>} tone={waiting ? "warning" : "default"} hint={waiting ? `${waiting} waiting now` : r.browser.waits ? `${r.browser.waits} waits, about ${Math.round(r.browser.avgWaitMs / 1000)} s each` : "no waiting so far"} />
        <StatTile label="Failures, last 24 h" value={<span className="num">{failures}</span>} tone={failures ? "danger" : "success"} hint={`${short(tokens)} AI tokens this month`} />
      </div>

      <section className="res-section">
        <h2 className="res-h">Workspaces</h2>
        <div className="res-grid">
          {r.workspaces.map((w, i) => <WorkspaceCard key={w.id} w={w} browserOpen={r.browser.openBy[w.id] ?? 0} browserWaiting={r.browser.waiting[w.id] ?? 0} i={i} onSaved={load} />)}
        </div>
      </section>

      <section className="res-section">
        <div className="res-head">
          <h2 className="res-h">Failures</h2>
          {r.workspaces.length > 1 && (
            <Segmented aria-label="Workspace" value={filter} onValueChange={setFilter}
              items={[{ value: "all", label: "All" }, ...r.workspaces.map((w) => ({ value: w.id, label: w.name }))]} />
          )}
        </div>
        {shown.length === 0 ? (
          <EmptyState compact icon={<Lu.Sparkles size={22} />} title="Nothing failed" description="Failed chats and runs, errors and limits reached show here and in your notifications." />
        ) : (
          <Card className="res-events">
            {shown.slice(0, 60).map((e) => (
              <div key={e.id} className="res-event">
                <Badge tone={e.kind === "limit" ? "warning" : "danger"}>{e.kind === "failed" ? "Failed" : e.kind === "limit" ? "Limit" : "Error"}</Badge>
                <div className="grow">
                  <div className="res-event-title">{e.title}{(e.count ?? 1) > 1 && <span className="muted num"> ×{e.count}</span>}</div>
                  <div className="muted small">{names[e.workspaceId] ?? e.workspaceId}{e.siteName ? ` · ${e.siteName}` : ""} · {ago(e.at)}</div>
                  {e.detail && <div className="res-event-detail mono small">{e.detail}</div>}
                </div>
                {e.jobId && e.siteId && <a className="btn sm" href={`/?site=${e.siteId}&job=${e.jobId}`}>Open</a>}
              </div>
            ))}
          </Card>
        )}
      </section>
    </div>
  );
}

function WorkspaceCard({ w, browserOpen, browserWaiting, i, onSaved }: { w: WorkspaceResources; browserOpen: number; browserWaiting: number; i: number; onSaved: () => Promise<void> }) {
  const [limit, setLimit] = useState(String(w.limits.sandboxes));
  const [busy, setBusy] = useState(false);
  useEffect(() => setLimit(String(w.limits.sandboxes)), [w.limits.sandboxes]);
  const used = w.sandboxes?.count ?? 0;
  const full = !!w.sandboxes && used >= w.limits.sandboxes;
  const credits = useMemo(() => {
    if (w.isDefault) return "Platform keys";
    const parts = [w.ai.keys ? `${w.ai.keys} API key${w.ai.keys === 1 ? "" : "s"}` : "", w.ai.claude ? "Claude" : "", w.ai.codex ? "Codex" : ""].filter(Boolean);
    return parts.length ? parts.join(", ") : "None yet";
  }, [w]);

  async function save() {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 0 || n > 100) { toast.error("Use a whole number from 0 to 100."); return; }
    setBusy(true);
    try { await api.setWorkspaceLimits(w.id, { sandboxes: n }); toast.success(`${w.name}: up to ${n} sandboxes`); await onSaved(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <Card className="res-card anim-rise" style={{ "--i": i } as React.CSSProperties}>
      <div className="res-card-head">
        <span className="sb-ws-ico" aria-hidden="true">{w.name.slice(0, 1).toUpperCase()}</span>
        <div className="grow">
          <h3>{w.name}</h3>
          <span className="muted small num">{w.sites} website{w.sites === 1 ? "" : "s"} · {w.members} member{w.members === 1 ? "" : "s"}</span>
        </div>
        {w.failures24h > 0 ? <Badge tone="danger">{w.failures24h} failed today</Badge> : <Badge tone="success">Healthy</Badge>}
      </div>

      <dl className="res-facts">
        <div>
          <dt>Sandboxes</dt>
          <dd>
            {!w.sandboxes ? <span className="muted">Sandboxes are not set up on this server</span>
              : w.sandboxes.error ? <span className="danger-text">Railway did not answer</span>
              : <><span className="num">{used}</span> <span className="muted num">of {w.limits.sandboxes}</span>{full && <Badge tone="warning">Full</Badge>}</>}
          </dd>
        </div>
        <div><dt>Runs on</dt><dd>{!w.sandboxes ? <span className="muted">—</span> : w.sandboxes.shared || w.isDefault ? "Platform Railway" : "Its own Railway"}</dd></div>
        <div><dt>Browser</dt><dd className="num">{browserOpen} open{browserWaiting ? `, ${browserWaiting} waiting` : ""}</dd></div>
        <div><dt>AI credits</dt><dd>{credits}</dd></div>
        <div><dt>Your computer</dt><dd>{w.computer.connected ? <>Connected <span className="muted">({w.computer.machine})</span></> : <span className="muted">Not connected</span>}</dd></div>
        <div><dt>Tokens this month</dt><dd className="num">{short(w.usage.tokens)}</dd></div>
      </dl>
      {w.sandboxes?.error && <p className="muted small">{w.sandboxes.error}</p>}

      <div className="field res-limit">
        <label className="field-label" htmlFor={`lim-${w.id}`}>Sandbox limit</label>
        <div className="svc-line">
          <input id={`lim-${w.id}`} className="input num" type="number" min={0} max={100} value={limit} onChange={(e) => setLimit(e.target.value)} />
          <button type="button" className="btn" disabled={busy || limit === String(w.limits.sandboxes)} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</button>
        </div>
        <span className="field-hint">Sandboxes this workspace may hold at once.</span>
      </div>
    </Card>
  );
}
