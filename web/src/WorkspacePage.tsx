import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { api, switchWorkspace, type WorkspaceCredentialPatch, type WorkspaceDetail, type WorkspaceList, type WorkspaceRole } from "./api";
import { Icon, Lu } from "./icons";
import { AppShell } from "./components/shell/AppShell";
import { useShell } from "./components/shell/ShellContext";
import { SecretField, ServiceCard } from "./components/HostingSettings";
import { NameModal } from "./components/NameModal";
import { YourComputer } from "./components/YourComputer";
import { ConnectGuide } from "./components/ConnectGuide";
import { ConnectionsSection } from "./components/Connections";
import { Badge, Card, EmptyState, PageHeader, Segmented, ShareBar, Skeleton, StatTile, confirmAction, toast } from "./components/ui";

/**
 * /workspace - the workspace the app shows now (backend: src/workspaces.ts).
 *   Dashboards  - teams inside the workspace; websites are distributed among them, credits stay shared.
 *   Credentials - the workspace's own API keys, Claude / Codex subscription and Railway sandboxes: its own credits.
 *   Members     - who works here, as admin or member.
 *   Usage       - tokens this month, paid by this workspace's credentials.
 */
const nf = new Intl.NumberFormat();
const short = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${Math.round(v / 1e3)}k` : nf.format(v));
const msg = (e: unknown) => (e as Error).message;

export default function WorkspacePage() {
  return <AppShell active="workspace"><WorkspaceView /></AppShell>;
}

function WorkspaceView() {
  const shell = useShell();
  const [list, setList] = useState<WorkspaceList | null>(null);
  const [d, setD] = useState<WorkspaceDetail | null>(null);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState("dashboards");
  const [renaming, setRenaming] = useState(false);

  const load = useCallback(async () => {
    try {
      const l = await api.workspaces();
      setList(l);
      setD(await api.workspace(l.current));
      setErr("");
    } catch (e) { setErr(msg(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (err) return <div className="page route-enter"><PageHeader title="Workspace" /><div className="banner error" role="alert">{err}</div></div>;
  if (!d || !list) return (
    <div className="page route-enter">
      <Skeleton style={{ width: 260, height: 32, marginBottom: 12 }} />
      <Skeleton style={{ width: "100%", height: 220 }} />
    </div>
  );

  const admin = d.role === "admin";
  const owner = shell.me?.root || shell.me?.account?.role === "owner";
  const others = list.workspaces.filter((w) => w.id !== d.workspace.id);

  async function remove() {
    if (!(await confirmAction({ title: `Delete ${d!.workspace.name}?`, description: "Its dashboards, members and credentials are deleted. Websites must be removed or moved first.", confirmLabel: "Delete workspace", destructive: true }))) return;
    try { await api.deleteWorkspace(d!.workspace.id); toast.success("Workspace deleted"); switchWorkspace(""); }
    catch (e) { toast.error(msg(e)); }
  }

  return (
    <div className="page route-enter ws-page">
      <PageHeader
        eyebrow="Workspace"
        title={d.workspace.name}
        description={d.isDefault
          ? "The original workspace: it uses DORA's own keys and Your computer."
          : `${d.sites.length} website${d.sites.length === 1 ? "" : "s"} · ${d.members.length} member${d.members.length === 1 ? "" : "s"} · credits are this workspace's own.`}
        actions={admin && (
          <Menu>
            <MenuTrigger className="btn" aria-label="Workspace actions"><Icon.Settings size={15} />Manage</MenuTrigger>
            <MenuContent align="end" sideOffset={6}>
              <MenuItem onSelect={() => setRenaming(true)}><Lu.Pencil size={15} />Rename</MenuItem>
              {!d.isDefault && <MenuItem onSelect={remove}><Icon.Trash size={15} />Delete workspace</MenuItem>}
            </MenuContent>
          </Menu>
        )}
      />
      <p className="ws-storage muted">
        <Badge tone={d.storage === "postgres" ? "success" : "outline"}>{d.storage === "postgres" ? "Postgres" : "File storage"}</Badge>
        <span>{d.storage === "postgres" ? "Saved in the backend's Postgres database." : "Saved in the backend's data folder (no DATABASE_URL set)."}</span>
        <Badge tone="outline">{admin ? "You are an admin" : "You are a member"}</Badge>
      </p>

      <Tabs className="ws-tabs" value={tab} onValueChange={(v) => setTab(String(v))}>
        <TabsList aria-label="Workspace sections">
          <TabsTab value="dashboards"><Lu.LayoutGrid size={15} />Dashboards<span className="tab-count num">{d.dashboards.length}</span></TabsTab>
          <TabsTab value="credentials"><Lu.KeyRound size={15} />Credentials</TabsTab>
          <TabsTab value="members"><Icon.Users size={15} />Members<span className="tab-count num">{d.members.length}</span></TabsTab>
          <TabsTab value="usage"><Lu.BarChart size={15} />Usage</TabsTab>
          <TabsIndicator />
        </TabsList>
        <TabsPanel value="dashboards"><Dashboards d={d} admin={admin} owner={!!owner} others={others.map((w) => ({ id: w.id, name: w.name }))} reload={load} /></TabsPanel>
        <TabsPanel value="credentials"><Credentials d={d} admin={admin} reload={load} /></TabsPanel>
        <TabsPanel value="members"><Members d={d} admin={admin} reload={load} /></TabsPanel>
        <TabsPanel value="usage"><Usage d={d} /></TabsPanel>
      </Tabs>

      {renaming && <NameModal title="Rename workspace" label="Workspace name" initial={d.workspace.name} saveLabel="Rename"
        onClose={() => setRenaming(false)} onSave={async (n) => { await api.renameWorkspace(d.workspace.id, n); await load(); toast.success("Renamed"); }} />}
    </div>
  );
}

/* ------------------------------------------------------------------ dashboards */

function Dashboards({ d, admin, owner, others, reload }: { d: WorkspaceDetail; admin: boolean; owner: boolean; others: { id: string; name: string }[]; reload: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const groups = useMemo(() => {
    const out = d.dashboards.map((dash) => ({ id: dash.id as string | null, name: dash.name, sites: d.sites.filter((s) => s.dashboardId === dash.id) }));
    const loose = d.sites.filter((s) => !s.dashboardId || !d.dashboards.some((x) => x.id === s.dashboardId));
    if (loose.length || !out.length) out.push({ id: null, name: "Not on a dashboard", sites: loose });
    return out;
  }, [d]);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try { await api.createDashboard(d.workspace.id, name.trim()); setName(""); await reload(); toast.success("Dashboard created"); }
    catch (e2) { toast.error(msg(e2)); }
    finally { setBusy(false); }
  }
  async function act(fn: () => Promise<unknown>, done: string) {
    try { await fn(); await reload(); toast.success(done); } catch (e) { toast.error(msg(e)); }
  }
  async function removeDash(id: string, n: string) {
    if (!(await confirmAction({ title: `Delete ${n}?`, description: "Its websites stay in the workspace, on no dashboard.", confirmLabel: "Delete dashboard", destructive: true }))) return;
    await act(() => api.deleteDashboard(d.workspace.id, id), "Dashboard deleted");
  }

  return (
    <div className="ws-section">
      <p className="ws-lead">Dashboards are teams inside this workspace. Give each team its websites; everyone shares the workspace's credits.</p>
      {admin && (
        <form className="ws-inline" onSubmit={create}>
          <input className="input" aria-label="New dashboard name" placeholder="New dashboard, e.g. Sales team" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          <button className="btn primary" disabled={busy || !name.trim()}><Lu.Plus size={15} />{busy ? "Creating…" : "Add dashboard"}</button>
        </form>
      )}
      <div className="ws-dash-grid">
        {groups.map((g, i) => (
          <Card key={g.id ?? "none"} className="ws-dash anim-rise" style={{ ["--i" as string]: i }}>
            <header className="ws-dash-head">
              <span className="ws-dash-ico" aria-hidden="true">{g.id ? <Lu.LayoutGrid size={16} /> : <Lu.Folder size={16} />}</span>
              <h3 className="grow">{g.name}</h3>
              <Badge tone="outline"><span className="num">{g.sites.length}</span> website{g.sites.length === 1 ? "" : "s"}</Badge>
              {admin && g.id && (
                <Menu>
                  <MenuTrigger className="btn ghost sm" aria-label={`Actions for ${g.name}`}><Icon.More size={15} /></MenuTrigger>
                  <MenuContent align="end" sideOffset={4}>
                    <MenuItem onSelect={() => setRenaming({ id: g.id!, name: g.name })}><Lu.Pencil size={15} />Rename</MenuItem>
                    <MenuItem onSelect={() => removeDash(g.id!, g.name)}><Icon.Trash size={15} />Delete</MenuItem>
                  </MenuContent>
                </Menu>
              )}
            </header>
            {g.sites.length === 0
              ? <p className="ws-empty muted">{g.id ? "No websites yet. Move one here from another dashboard." : "Every website is on a dashboard."}</p>
              : (
                <ul className="ws-sites">
                  {g.sites.map((s) => (
                    <li key={s.siteId}>
                      <Lu.Globe size={15} aria-hidden="true" />
                      <span className="grow"><b>{s.name}</b><small className="mono">{s.host || "address pending"}</small></span>
                      {admin && (
                        <select className="select-native sm" aria-label={`Dashboard for ${s.name}`} value={s.dashboardId ?? ""}
                          onChange={(e) => act(() => api.assignSite(d.workspace.id, s.siteId, e.target.value || null), "Website moved")}>
                          <option value="">No dashboard</option>
                          {d.dashboards.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </select>
                      )}
                      {owner && others.length > 0 && (
                        <select className="select-native sm" aria-label={`Move ${s.name} to another workspace`} value=""
                          onChange={async (e) => {
                            const to = others.find((w) => w.id === e.target.value);
                            if (!to) return;
                            if (!(await confirmAction({ title: `Move ${s.name} to ${to.name}?`, description: "It leaves this workspace: its chats and routines follow the website, and it will use the other workspace's credits.", confirmLabel: "Move website" }))) return;
                            await act(() => api.moveSite(d.workspace.id, s.siteId, to.id), `Moved to ${to.name}`);
                          }}>
                          <option value="">Move to workspace…</option>
                          {others.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                        </select>
                      )}
                    </li>
                  ))}
                </ul>
              )}
          </Card>
        ))}
      </div>
      {d.sites.length === 0 && (
        <EmptyState compact icon={<Lu.Globe size={22} />} title="No websites in this workspace yet"
          description="Connect a website from Websites. A website already connected in another workspace cannot be added here."
          action={<a className="btn" href="/">Go to Websites</a>} />
      )}
      {renaming && <NameModal title="Rename dashboard" label="Dashboard name" initial={renaming.name} saveLabel="Rename"
        onClose={() => setRenaming(null)} onSave={async (n) => { await api.renameDashboard(d.workspace.id, renaming.id, n); await reload(); toast.success("Renamed"); }} />}
    </div>
  );
}

/* ------------------------------------------------------------------ credentials */

const PROVIDERS: { id: string; label: string; placeholder: string }[] = [
  { id: "openai", label: "OpenAI API key", placeholder: "sk-…" },
  { id: "anthropic", label: "Anthropic API key", placeholder: "sk-ant-…" },
  { id: "google", label: "Google AI (Gemini) key", placeholder: "AIza…" },
  { id: "openrouter", label: "OpenRouter key", placeholder: "sk-or-…" },
  { id: "groq", label: "Groq key", placeholder: "gsk_…" },
];

function Credentials({ d, admin, reload }: { d: WorkspaceDetail; admin: boolean; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState("");
  const [kind, setKind] = useState<"project" | "account">((d.credentials?.railway?.kind as "project" | "account") ?? "project");
  const [env, setEnv] = useState(d.credentials?.railway?.environmentId ?? "");
  if (d.isDefault) return (
    <div className="ws-section">
      <EmptyState compact icon={<Lu.KeyRound size={22} />} title="This workspace uses DORA's own keys"
        description="The original workspace spends the keys saved in Settings › AI connections and the backend's environment, and can use Your computer. Other workspaces never use them."
        action={<a className="btn" href="/?view=settings">Open Settings</a>} />
    </div>
  );
  if (!admin || !d.credentials) return <div className="ws-section"><EmptyState compact icon={<Icon.Lock size={22} />} title="Only admins see credentials" description="Ask an admin of this workspace to add or change its keys." /></div>;
  const c = d.credentials;

  const save = (key: string, patch: WorkspaceCredentialPatch, done: string) => async (): Promise<boolean> => {
    setBusy(key);
    try { await api.setWorkspaceCredentials(d.workspace.id, patch); await reload(); toast.success(done); return true; }
    catch (e) { toast.error(msg(e)); return false; }
    finally { setBusy(""); }
  };
  const nAi = Object.keys(c.providers).length;

  return (
    <div className="ws-section">
      <p className="ws-lead">Everything this workspace runs is paid with these: chats, Automation, DORA and website sandboxes. Nothing falls back to another workspace's keys. Keys are encrypted on the server and never shown again.</p>

      <ServiceCard icon={<Lu.Sparkles size={18} />} title="AI API keys" text="Pay per use with your own provider accounts." tone={nAi ? "success" : "default"} state={nAi ? `${nAi} connected` : "None yet"}>
        {PROVIDERS.map((p) => (
          <SecretField key={p.id} label={p.label} what={p.label} source={c.providers[p.id] ? "saved" : "none"} placeholder={p.placeholder}
            busy={busy.startsWith(p.id) ? busy.slice(p.id.length + 1) : ""} saveLabel="Save" busyLabel="Saving…"
            extra={c.providers[p.id] ? <small className="mono muted">{c.providers[p.id]}</small> : undefined}
            onSave={(v) => save(`${p.id}:save`, { providers: { [p.id]: v } }, `${p.label} saved`)()}
            onRemove={() => void save(`${p.id}:remove`, { providers: { [p.id]: "" } }, `${p.label} removed`)()} />
        ))}
      </ServiceCard>

      <ServiceCard icon={<Lu.Monitor size={18} />} title="Your computer" text="Claude Code and Codex on a computer signed in with this workspace's own subscription. Start the connector there with this workspace's token; it answers only this workspace." tone="default" state={null}>
        <YourComputer onChange={() => void reload()} />
      </ServiceCard>
      <ConnectGuide />

      <ServiceCard icon={<Lu.Bot size={18} />} title="Claude subscription" text="Claude Code on your own Claude plan (staging and testing only)." tone={c.claudeSubscription ? "success" : "default"} state={c.claudeSubscription ? "Connected" : "Not connected"}>
        <SecretField label="Claude Code token" what="Claude Code token" source={c.claudeSubscription ? "saved" : "none"} placeholder="sk-ant-oat01-…"
          hint={<>Run <code>claude setup-token</code> on your computer and paste the token.</>}
          busy={busy.startsWith("claude") ? busy.slice(7) : ""} saveLabel="Connect" busyLabel="Connecting…"
          onSave={(v) => save("claude:save", { claudeOauthToken: v }, "Claude subscription connected")()}
          onRemove={() => void save("claude:remove", { claudeOauthToken: "" }, "Claude subscription removed")()} />
      </ServiceCard>

      <ServiceCard icon={<Icon.Code size={18} />} title="Codex subscription" text="Codex CLI on your own ChatGPT plan (staging and testing only)." tone={c.codexSubscription ? "success" : "default"} state={c.codexSubscription ? "Connected" : "Not connected"}>
        <SecretField label="Codex sign-in (auth.json)" what="Codex sign-in" source={c.codexSubscription ? "saved" : "none"} placeholder='{"tokens": …}'
          hint={<>Run <code>codex login</code> on your computer, then paste the contents of <code>~/.codex/auth.json</code>.</>}
          busy={busy.startsWith("codex") ? busy.slice(6) : ""} saveLabel="Connect" busyLabel="Connecting…"
          onSave={(v) => save("codex:save", { codexAuthJson: v }, "Codex subscription connected")()}
          onRemove={() => void save("codex:remove", { codexAuthJson: "" }, "Codex subscription removed")()} />
      </ServiceCard>

      <ServiceCard icon={<Lu.Server size={18} />} title="Website sandboxes (Railway)" text="Optional. Without a token, this workspace's sandboxes run on the platform, within the limit the owner sets. Add your own Railway token to run them on your own account and bill instead." tone={c.railway ? "success" : "default"} state={c.railway ? "Own Railway" : "Platform"}>
        <div className="field">
          <span className="field-label">Token kind</span>
          <Segmented aria-label="Railway token kind" value={kind} onValueChange={(v) => setKind(v)} items={[{ value: "project", label: "Project token" }, { value: "account", label: "Account token" }]} />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="ws-rw-env">Environment id</label>
          <div className="svc-line">
            <input id="ws-rw-env" className="input mono" value={env} onChange={(e) => setEnv(e.target.value)} placeholder="e.g. 40084a0a-…" autoComplete="off" data-lpignore="true" />
            {c.railway && <button type="button" className="btn" disabled={!!busy} onClick={() => void save("rwenv:save", { railwayEnvironmentId: env.trim(), railwayTokenKind: kind }, "Railway settings saved")()}>Save</button>}
          </div>
          <span className="field-hint">Railway › your project › Settings. The token's project must have this environment.</span>
        </div>
        <SecretField label="Railway token" what="Railway token" source={c.railway ? "saved" : "none"} placeholder="Railway token"
          busy={busy.startsWith("rw:") ? busy.slice(3) : ""} saveLabel="Connect" busyLabel="Connecting…"
          extra={c.railway ? <small className="mono muted">{c.railway.token}</small> : undefined}
          onSave={(v) => { if (!env.trim()) { toast.error("Add the environment id first."); return Promise.resolve(false); } return save("rw:save", { railwayToken: v, railwayTokenKind: kind, railwayEnvironmentId: env.trim() }, "Railway connected")(); }}
          onRemove={() => void save("rw:remove", { railwayToken: "", railwayEnvironmentId: "", railwayTokenKind: "" }, "Railway removed")()} />
      </ServiceCard>
    </div>
  );
}

/* ------------------------------------------------------------------ members */

function Members({ d, admin, reload }: { d: WorkspaceDetail; admin: boolean; reload: () => Promise<void> }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<WorkspaceRole>("member");
  const [busy, setBusy] = useState(false);
  async function add(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try { await api.addWorkspaceMember(d.workspace.id, email.trim(), role); setEmail(""); await reload(); toast.success("Member added"); }
    catch (e2) { toast.error(msg(e2)); }
    finally { setBusy(false); }
  }
  async function act(fn: () => Promise<unknown>, done: string) { try { await fn(); await reload(); toast.success(done); } catch (e) { toast.error(msg(e)); } }

  return (
    <div className="ws-section">
      {admin && (
        <form className="ws-inline" onSubmit={add}>
          <input className="input" type="email" required aria-label="Email of the account to add" placeholder="Email of an existing account" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Segmented aria-label="Role" value={role} onValueChange={(v) => setRole(v)} items={[{ value: "member", label: "Member" }, { value: "admin", label: "Admin" }]} />
          <button className="btn primary" disabled={busy || !email.trim()}><Lu.Plus size={15} />{busy ? "Adding…" : "Add member"}</button>
        </form>
      )}
      {admin && <p className="field-hint">The account must exist first: an owner creates it in Admin › Accounts.</p>}
      <Card pad={false} className="ws-members">
        <table className="table">
          <thead><tr><th scope="col">Person</th><th scope="col">Role</th><th scope="col">Added</th>{admin && <th scope="col"><span className="sr-only">Actions</span></th>}</tr></thead>
          <tbody>
            {d.members.map((m) => (
              <tr key={m.accountId}>
                <th scope="row"><b>{m.name || m.email}</b><small className="mono muted ws-email">{m.email}</small></th>
                <td>{admin
                  ? <select className="select-native sm" aria-label={`Role of ${m.email}`} value={m.role} onChange={(e) => act(() => api.setWorkspaceMember(d.workspace.id, m.accountId, e.target.value as WorkspaceRole), "Role changed")}>
                      <option value="member">Member</option><option value="admin">Admin</option>
                    </select>
                  : <Badge tone={m.role === "admin" ? "dark" : "outline"}>{m.role === "admin" ? "Admin" : "Member"}</Badge>}</td>
                <td className="num muted">{new Date(m.addedAt).toLocaleDateString()}</td>
                {admin && <td className="ws-row-act"><button type="button" className="btn ghost danger sm" onClick={async () => {
                  if (!(await confirmAction({ title: `Remove ${m.email}?`, description: "They lose access to this workspace's websites and chats. Their account stays.", confirmLabel: "Remove", destructive: true }))) return;
                  await act(() => api.removeWorkspaceMember(d.workspace.id, m.accountId), "Member removed");
                }}>Remove</button></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ usage */

function Usage({ d }: { d: WorkspaceDetail }) {
  const models = Object.entries(d.usage.byModel).sort((a, b) => b[1] - a[1]);
  const month = new Date(d.usage.month + "-01T00:00:00Z").toLocaleDateString(undefined, { month: "long", year: "numeric" });
  return (
    <div className="ws-section">
      <div className="stats-row">
        <StatTile label="Tokens this month" value={short(d.usage.tokens)} hint={month} />
        <StatTile label="Agent steps" value={nf.format(d.usage.steps)} hint="Model calls paid by this workspace" />
      </div>
      {models.length === 0
        ? <EmptyState compact icon={<Lu.BarChart size={22} />} title="Nothing used this month yet" description="Every model call made in this workspace is counted here." />
        : <Card className="ws-usage">{models.map(([m, t], i) => <ShareBar key={m} i={i} label={<span className="mono">{m}</span>} value={t} total={d.usage.tokens} suffix={<span className="num">{short(t)}</span>} />)}</Card>}
    </div>
  );
}

/**
 * Settings › AI connections: the owner's workspace keeps DORA's own connections page; any other workspace sees only
 * its own credentials (API keys, Your computer, Claude / Codex subscription, Railway sandboxes).
 */
export function AiConnectionsPanel() {
  const [d, setD] = useState<WorkspaceDetail | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    try { const l = await api.workspaces(); setD(await api.workspace(l.current)); setErr(""); } catch (e) { setErr(msg(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (err) return <div className="banner error" role="alert">{err}</div>;
  if (!d) return <Skeleton style={{ width: "100%", height: 220 }} />;
  if (d.isDefault) return <ConnectionsSection />;
  return (
    <>
      <div className="int-head">
        <span className="int-logo"><Lu.KeyRound size={18} /></span>
        <div className="grow">
          <h2>AI connections · {d.workspace.name}</h2>
          <p className="muted small">This workspace's own credits. Chats, Automation, DORA and sandboxes here use only these, never another workspace's keys.</p>
        </div>
      </div>
      <Credentials d={d} admin={d.role === "admin"} reload={load} />
    </>
  );
}
