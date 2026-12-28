import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { newId } from "./store.js";
import { DEFAULT_WORKSPACE, wsContext, type WorkspaceCredentials } from "./workspaceContext.js";

/**
 * Workspaces: separate tenants on one backend.
 *
 *   workspace  - its own credentials (API keys, Claude / Codex subscription, Railway sandboxes), so its own credits.
 *                Its websites, chats and routines are invisible to every other workspace.
 *   member     - an account in a workspace (admin: credentials, members, dashboards; member: the work).
 *   dashboard  - a team inside a workspace. Websites are distributed among dashboards; credits stay shared.
 *   site link  - which workspace (and dashboard) a website belongs to. A website's address may be in ONE workspace:
 *                connecting it in a second one says it is already connected.
 *
 * The default workspace is the backend as it was before: the global keys (secrets.json, environment), every site that
 * was never linked, and Your computer. Other workspaces never fall back to those.
 *
 * Storage: Postgres when DATABASE_URL is set (tables below, created on start), else data/workspaces.json. Everything is
 * held in memory and written through, so the reads that every request makes stay synchronous. One backend process.
 */
export type MemberRole = "admin" | "member";
export interface Workspace { id: string; name: string; createdAt: string; createdBy?: string; /** JSON of WorkspaceLimits */ limits?: string }
/** Resources one workspace may hold at once (the owner sets them on the Resources page; equal by default). */
export interface WorkspaceLimits { sandboxes: number }
export const DEFAULT_LIMITS: WorkspaceLimits = { sandboxes: Number(process.env.LC_WORKSPACE_SANDBOXES) || 5 };
/** Something that went wrong in a workspace: a failed chat or run, an error, a limit reached. */
export interface WorkspaceEvent { id: string; workspaceId: string; at: string; kind: "failed" | "error" | "limit"; title: string; detail?: string; siteId?: string; jobId?: string; count?: number }
export interface Member { workspaceId: string; accountId: string; role: MemberRole; addedAt: string }
export interface Dashboard { id: string; workspaceId: string; name: string; createdAt: string }
export interface SiteLink { siteId: string; workspaceId: string; dashboardId?: string; host: string }
interface CredentialRow { workspaceId: string; data: string; updatedAt: string }
/** Which workspace made a sandbox, at which Railway environment (the platform's, shared, or a workspace's own). */
export interface SandboxRow { sandboxId: string; workspaceId: string; environmentId: string; createdAt: string }

interface State { workspaces: Workspace[]; members: Member[]; dashboards: Dashboard[]; sites: SiteLink[]; credentials: CredentialRow[]; events: WorkspaceEvent[]; sandboxes: SandboxRow[] }
type Table = keyof State;

export class WorkspaceError extends Error {
  constructor(public status: number, message: string) { super(message); this.name = "WorkspaceError"; }
}

/** www., scheme, port-less trailing slash and case do not make a different website. */
export function siteHost(url: string): string {
  const raw = String(url ?? "").trim();
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
    const p = u.pathname.replace(/\/+$/, "");
    return (u.host.replace(/^www\./i, "") + p).toLowerCase();
  } catch { return raw.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "").toLowerCase(); }
}

// ---------- storage ----------

interface Backend { load(): Promise<State>; upsert(t: Table, row: any): Promise<void>; remove(t: Table, key: Record<string, string>): Promise<void>; close?(): Promise<void> }

const empty = (): State => ({ workspaces: [], members: [], dashboards: [], sites: [], credentials: [], events: [], sandboxes: [] });

export class JsonBackend implements Backend {
  private state = empty();
  constructor(private file: string) {}
  async load() { try { this.state = { ...empty(), ...JSON.parse(fs.readFileSync(this.file, "utf8")) }; } catch { /* first start */ } return structuredClone(this.state); }
  private save() { fs.mkdirSync(path.dirname(this.file), { recursive: true }); const tmp = this.file + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2)); fs.renameSync(tmp, this.file); }
  async upsert(t: Table, row: any) { const k = keyOf(t, row); const list = this.state[t] as any[]; const i = list.findIndex((r) => same(keyOf(t, r), k)); if (i >= 0) list[i] = row; else list.push(row); this.save(); }
  async remove(t: Table, key: Record<string, string>) { (this.state as any)[t] = (this.state[t] as any[]).filter((r) => !same(keyOf(t, r), key)); this.save(); }
}

const KEYS: Record<Table, string[]> = { workspaces: ["id"], members: ["workspaceId", "accountId"], dashboards: ["id"], sites: ["siteId"], credentials: ["workspaceId"], events: ["id"], sandboxes: ["sandboxId"] };
const keyOf = (t: Table, row: any) => Object.fromEntries(KEYS[t].map((k) => [k, row[k]]));
const same = (a: Record<string, string>, b: Record<string, string>) => Object.keys(a).every((k) => a[k] === b[k]);

/** Postgres: one table per kind; columns in snake_case. */
const PG: Record<Table, { table: string; cols: Record<string, string> }> = {
  workspaces: { table: "workspaces", cols: { id: "id", name: "name", createdAt: "created_at", createdBy: "created_by", limits: "limits" } },
  members: { table: "workspace_members", cols: { workspaceId: "workspace_id", accountId: "account_id", role: "role", addedAt: "added_at" } },
  dashboards: { table: "dashboards", cols: { id: "id", workspaceId: "workspace_id", name: "name", createdAt: "created_at" } },
  sites: { table: "workspace_sites", cols: { siteId: "site_id", workspaceId: "workspace_id", dashboardId: "dashboard_id", host: "host" } },
  credentials: { table: "workspace_credentials", cols: { workspaceId: "workspace_id", data: "data", updatedAt: "updated_at" } },
  sandboxes: { table: "workspace_sandboxes", cols: { sandboxId: "sandbox_id", workspaceId: "workspace_id", environmentId: "environment_id", createdAt: "created_at" } },
  events: { table: "workspace_events", cols: { id: "id", workspaceId: "workspace_id", at: "at", kind: "kind", title: "title", detail: "detail", siteId: "site_id", jobId: "job_id", count: "count" } },
};
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS workspaces (
  id text PRIMARY KEY, name text NOT NULL, created_at text NOT NULL, created_by text);
CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, account_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','member')), added_at text NOT NULL, PRIMARY KEY (workspace_id, account_id));
CREATE TABLE IF NOT EXISTS dashboards (
  id text PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, name text NOT NULL, created_at text NOT NULL);
CREATE TABLE IF NOT EXISTS workspace_sites (
  site_id text PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  dashboard_id text REFERENCES dashboards(id) ON DELETE SET NULL, host text NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS workspace_sites_host ON workspace_sites (host) WHERE host <> '';
CREATE TABLE IF NOT EXISTS workspace_credentials (
  workspace_id text PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE, data text NOT NULL, updated_at text NOT NULL);
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS limits text;
CREATE TABLE IF NOT EXISTS workspace_events (
  id text PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, at text NOT NULL,
  kind text NOT NULL, title text NOT NULL, detail text, site_id text, job_id text, count integer);
CREATE INDEX IF NOT EXISTS workspace_events_ws_at ON workspace_events (workspace_id, at);
CREATE TABLE IF NOT EXISTS workspace_sandboxes (
  sandbox_id text PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  environment_id text NOT NULL, created_at text NOT NULL);
`;

export class PgBackend implements Backend {
  private pool: any;
  constructor(private url: string) {}
  async load() {
    const { default: pg } = await import("pg");
    const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(this.url) || /\.railway\.internal[:/]/.test(this.url);
    this.pool = new pg.Pool({ connectionString: this.url, max: 4, ...(local ? {} : { ssl: { rejectUnauthorized: false } }) });
    await this.pool.query(SCHEMA);
    const s = empty();
    for (const t of Object.keys(PG) as Table[]) {
      const { table, cols } = PG[t];
      const r = await this.pool.query(`SELECT * FROM ${table}`);
      (s as any)[t] = r.rows.map((row: any) => Object.fromEntries(Object.entries(cols).filter(([, c]) => row[c] !== null && row[c] !== undefined).map(([k, c]) => [k, row[c]])));
    }
    return s;
  }
  async upsert(t: Table, row: any) {
    const { table, cols } = PG[t];
    const ks = Object.keys(cols);
    const names = ks.map((k) => cols[k]);
    const keys = KEYS[t].map((k) => cols[k]);
    const upd = names.filter((n) => !keys.includes(n)).map((n) => `${n} = EXCLUDED.${n}`).join(", ");
    await this.pool.query(
      `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")}) ON CONFLICT (${keys.join(", ")}) DO ${upd ? `UPDATE SET ${upd}` : "NOTHING"}`,
      ks.map((k) => row[k] ?? null));
  }
  async remove(t: Table, key: Record<string, string>) {
    const { table, cols } = PG[t];
    const ks = Object.keys(key);
    await this.pool.query(`DELETE FROM ${table} WHERE ${ks.map((k, i) => `${cols[k]} = $${i + 1}`).join(" AND ")}`, ks.map((k) => key[k]));
  }
  async close() { await this.pool?.end(); }
}

// ---------- credentials at rest ----------

/** AES-256-GCM with LC_WORKSPACE_KEY (32 bytes, hex or base64), else a key generated once in data/workspace.key. */
function secretKey(dataDir: string): Buffer {
  const env = process.env.LC_WORKSPACE_KEY;
  if (env) { const b = /^[0-9a-f]{64}$/i.test(env) ? Buffer.from(env, "hex") : Buffer.from(env, "base64"); if (b.length === 32) return b; throw new Error("LC_WORKSPACE_KEY must be 32 bytes (64 hex characters or base64)."); }
  const file = path.join(dataDir, "workspace.key");
  try { const b = Buffer.from(fs.readFileSync(file, "utf8").trim(), "hex"); if (b.length === 32) return b; } catch { /* make one */ }
  const b = crypto.randomBytes(32);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, b.toString("hex"), { mode: 0o600 });
  return b;
}
const seal = (key: Buffer, v: object) => { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv("aes-256-gcm", key, iv); const body = Buffer.concat([c.update(JSON.stringify(v), "utf8"), c.final()]); return `v1.${iv.toString("base64")}.${c.getAuthTag().toString("base64")}.${body.toString("base64")}`; };
const open = (key: Buffer, s: string): WorkspaceCredentials => {
  const [v, iv, tag, body] = s.split(".");
  if (v !== "v1") return {};
  const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8"));
};

/** What the browser may see of a workspace's credentials: which are set, with the last 4 characters. */
export interface PublicCredentials {
  providers: Record<string, string>;
  claudeSubscription?: string;
  codexSubscription?: string;
  railway?: { token: string; kind?: string; environmentId?: string };
}
const EVENTS_KEPT = 300;
const tail = (s?: string) => (s ? `••••${s.slice(-4)}` : "");

/** Who may do what: a global owner (or the root key) manages every workspace. */
export interface Actor { accountId?: string; globalOwner: boolean }

// ---------- the service ----------

export class Workspaces {
  private s = empty();
  private key!: Buffer;
  private plain = new Map<string, WorkspaceCredentials>();
  private writes: Promise<void> = Promise.resolve();
  readonly storage: "postgres" | "file";

  constructor(private backend: Backend = process.env.DATABASE_URL ? new PgBackend(process.env.DATABASE_URL) : new JsonBackend(path.join(config.dataDir, "workspaces.json")), private dataDir = config.dataDir) {
    this.storage = backend instanceof PgBackend ? "postgres" : "file";
  }

  private started?: Promise<this>;
  /** init() once; later calls wait for the same start. */
  ensure(seed: Parameters<Workspaces["init"]>[0] = {}) { return (this.started ??= this.init(seed)); }

  /** Load, make the default workspace, and put every account and site that has none into it. */
  async init(seed: { accounts?: { id: string; role: string }[]; sites?: { id: string; url: string }[] } = {}) {
    this.key = secretKey(this.dataDir);
    this.s = await this.backend.load();
    if (!this.get(DEFAULT_WORKSPACE)) this.put("workspaces", { id: DEFAULT_WORKSPACE, name: "Livecrafts", createdAt: new Date().toISOString() });
    const now = new Date().toISOString();
    for (const a of seed.accounts ?? []) if (!this.s.members.some((m) => m.accountId === a.id)) this.put("members", { workspaceId: DEFAULT_WORKSPACE, accountId: a.id, role: a.role === "client" ? "member" : "admin", addedAt: now });
    for (const site of seed.sites ?? []) if (!this.link(site.id)) this.put("sites", { siteId: site.id, workspaceId: DEFAULT_WORKSPACE, host: this.hostFree(siteHost(site.url), site.id) ? siteHost(site.url) : "" });
    wsContext.install({
      credentials: (id) => this.credentials(id), siteWorkspace: (id) => this.siteWorkspace(id),
      connectorHashes: () => this.s.workspaces.filter((w) => w.id !== DEFAULT_WORKSPACE).map((w) => ({ workspaceId: w.id, hash: this.credentials(w.id).connectorTokenHash ?? "" })).filter((x) => x.hash),
      setConnectorHash: (id, hash) => this.setCredentials(id, { connectorTokenHash: hash }),
      limits: (id) => this.limits(id),
      reportFailure: (e) => { try { this.addEvent(e); } catch { /* never let a report break the caller */ } },
      recordSandbox: (sandboxId, workspaceId, environmentId) => { if (this.get(workspaceId)) this.put("sandboxes", { sandboxId, workspaceId, environmentId, createdAt: new Date().toISOString() }); },
      forgetSandbox: (sandboxId) => { if (this.s.sandboxes.some((x) => x.sandboxId === sandboxId)) this.drop("sandboxes", { sandboxId }); },
      sandboxOwners: (environmentId) => new Map(this.s.sandboxes.filter((x) => x.environmentId === environmentId).map((x) => [x.sandboxId, x.workspaceId])),
    });
    await this.flush();
    return this;
  }

  /** Writes go to storage in order, in the background; flush() waits for them (tests, shutdown). */
  flush() { return this.writes; }
  async close() { await this.flush(); await this.backend.close?.(); }

  private put<T extends Table>(t: T, row: State[T][number]) {
    const list = this.s[t] as any[];
    const k = keyOf(t, row);
    const i = list.findIndex((r) => same(keyOf(t, r), k));
    if (i >= 0) list[i] = row; else list.push(row);
    this.writes = this.writes.then(() => this.backend.upsert(t, row)).catch((e) => console.error(`[workspaces] could not save ${t}:`, e?.message ?? e));
  }
  private drop(t: Table, key: Record<string, string>) {
    (this.s as any)[t] = (this.s[t] as any[]).filter((r) => !same(keyOf(t, r), key));
    this.writes = this.writes.then(() => this.backend.remove(t, key)).catch((e) => console.error(`[workspaces] could not delete from ${t}:`, e?.message ?? e));
  }

  // limits and failures (the owner's Resources page)
  limits(id: string): WorkspaceLimits {
    const w = this.get(id);
    try { return { ...DEFAULT_LIMITS, ...(w?.limits ? JSON.parse(w.limits) : {}) }; } catch { return { ...DEFAULT_LIMITS }; }
  }
  setLimits(id: string, patch: Partial<WorkspaceLimits>) {
    const w = this.mustGet(id);
    const next = this.limits(id);
    if (patch.sandboxes !== undefined) {
      const n = Math.floor(Number(patch.sandboxes));
      if (!(n >= 0 && n <= 100)) throw new WorkspaceError(400, "Sandboxes must be a number from 0 to 100.");
      next.sandboxes = n;
    }
    this.put("workspaces", { ...w, limits: JSON.stringify(next) });
    return next;
  }
  /** Keeps the last EVENTS_KEPT per workspace; the same title again within 10 minutes only counts up. */
  addEvent(e: Omit<WorkspaceEvent, "id" | "at" | "workspaceId"> & { workspaceId?: string }) {
    const workspaceId = e.workspaceId && this.get(e.workspaceId) ? e.workspaceId : (e.siteId ? this.siteWorkspace(e.siteId) : DEFAULT_WORKSPACE);
    const at = new Date().toISOString();
    const title = String(e.title ?? "").slice(0, 200) || "Something failed";
    const detail = e.detail ? String(e.detail).slice(0, 1000) : undefined;
    const recent = this.s.events.find((x) => x.workspaceId === workspaceId && x.title === title && x.siteId === e.siteId && Date.now() - Date.parse(x.at) < 10 * 60_000);
    if (recent) { this.put("events", { ...recent, at, detail: detail ?? recent.detail, count: (recent.count ?? 1) + 1 }); return recent.id; }
    const ev: WorkspaceEvent = { id: "ev_" + crypto.randomBytes(6).toString("hex"), workspaceId, at, kind: e.kind, title, ...(detail ? { detail } : {}), ...(e.siteId ? { siteId: e.siteId } : {}), ...(e.jobId ? { jobId: e.jobId } : {}), count: 1 };
    this.put("events", ev);
    const mine = this.s.events.filter((x) => x.workspaceId === workspaceId).sort((a, b) => a.at.localeCompare(b.at));
    for (const old of mine.slice(0, Math.max(0, mine.length - EVENTS_KEPT))) this.drop("events", { id: old.id });
    return ev.id;
  }
  /** Newest first; since = an ISO time (only later ones). */
  events(workspaceIds: string[], since?: string, limit = 100): WorkspaceEvent[] {
    const ids = new Set(workspaceIds);
    return this.s.events.filter((x) => ids.has(x.workspaceId) && (!since || x.at > since)).sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
  }

  // workspaces
  list(): Workspace[] { return [...this.s.workspaces].sort((a, b) => (a.id === DEFAULT_WORKSPACE ? -1 : b.id === DEFAULT_WORKSPACE ? 1 : a.createdAt.localeCompare(b.createdAt))); }
  get(id: string) { return this.s.workspaces.find((w) => w.id === id); }
  /** The workspaces an account can open: all of them for a global owner, else its memberships. */
  forActor(a: Actor): Workspace[] { return a.globalOwner ? this.list() : this.list().filter((w) => this.s.members.some((m) => m.workspaceId === w.id && m.accountId === a.accountId)); }
  role(workspaceId: string, a: Actor): MemberRole | null {
    if (a.globalOwner) return "admin";
    return this.s.members.find((m) => m.workspaceId === workspaceId && m.accountId === a.accountId)?.role ?? null;
  }
  /** The workspace a request runs in: the one asked for when the actor may open it, else its first one. */
  resolve(a: Actor, asked?: string): string | undefined {
    if (asked && this.get(asked) && this.role(asked, a)) return asked;
    return this.forActor(a)[0]?.id;
  }
  create(name: string, a: Actor): Workspace {
    const n = String(name ?? "").trim().slice(0, 60);
    if (!n) throw new WorkspaceError(400, "Give the workspace a name.");
    if (this.s.workspaces.some((w) => w.name.toLowerCase() === n.toLowerCase())) throw new WorkspaceError(409, `A workspace called "${n}" already exists.`);
    const now = new Date().toISOString();
    const w: Workspace = { id: newId("ws"), name: n, createdAt: now, createdBy: a.accountId };
    this.put("workspaces", w);
    if (a.accountId) this.put("members", { workspaceId: w.id, accountId: a.accountId, role: "admin", addedAt: now });
    this.put("dashboards", { id: newId("dash"), workspaceId: w.id, name: "Main", createdAt: now });
    return w;
  }
  rename(id: string, name: string) {
    const w = this.mustGet(id);
    const n = String(name ?? "").trim().slice(0, 60);
    if (!n) throw new WorkspaceError(400, "Give the workspace a name.");
    this.put("workspaces", { ...w, name: n });
    return this.get(id)!;
  }
  remove(id: string) {
    this.mustGet(id);
    if (id === DEFAULT_WORKSPACE) throw new WorkspaceError(400, "The default workspace cannot be deleted.");
    const n = this.s.sites.filter((l) => l.workspaceId === id).length;
    if (n) throw new WorkspaceError(409, `Remove or move its ${n} website${n === 1 ? "" : "s"} first.`);
    for (const m of this.members(id)) this.drop("members", { workspaceId: id, accountId: m.accountId });
    for (const d of this.dashboards(id)) this.drop("dashboards", { id: d.id });
    this.drop("credentials", { workspaceId: id });
    for (const e of this.s.events.filter((x) => x.workspaceId === id)) this.drop("events", { id: e.id });
    for (const x of this.s.sandboxes.filter((y) => y.workspaceId === id)) this.drop("sandboxes", { sandboxId: x.sandboxId });
    this.plain.delete(id);
    this.drop("workspaces", { id });
  }
  private mustGet(id: string) { const w = this.get(id); if (!w) throw new WorkspaceError(404, "Unknown workspace."); return w; }

  // members
  members(id: string): Member[] { return this.s.members.filter((m) => m.workspaceId === id); }
  workspacesOf(accountId: string): string[] { return this.s.members.filter((m) => m.accountId === accountId).map((m) => m.workspaceId); }
  setMember(id: string, accountId: string, role: MemberRole) {
    this.mustGet(id);
    if (role !== "admin" && role !== "member") throw new WorkspaceError(400, "Role must be admin or member.");
    const cur = this.s.members.find((m) => m.workspaceId === id && m.accountId === accountId);
    if (cur?.role === "admin" && role !== "admin" && this.members(id).filter((m) => m.role === "admin").length === 1) throw new WorkspaceError(400, "A workspace needs at least one admin.");
    this.put("members", { workspaceId: id, accountId, role, addedAt: cur?.addedAt ?? new Date().toISOString() });
  }
  removeMember(id: string, accountId: string) {
    const cur = this.s.members.find((m) => m.workspaceId === id && m.accountId === accountId);
    if (!cur) return;
    if (cur.role === "admin" && this.members(id).filter((m) => m.role === "admin").length === 1) throw new WorkspaceError(400, "A workspace needs at least one admin.");
    this.drop("members", { workspaceId: id, accountId });
  }
  /** An account deleted: out of every workspace. */
  forgetAccount(accountId: string) { for (const m of this.s.members.filter((x) => x.accountId === accountId)) this.drop("members", { workspaceId: m.workspaceId, accountId }); }

  // dashboards
  dashboards(id: string): Dashboard[] { return this.s.dashboards.filter((d) => d.workspaceId === id).sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
  createDashboard(id: string, name: string): Dashboard {
    this.mustGet(id);
    const n = String(name ?? "").trim().slice(0, 60);
    if (!n) throw new WorkspaceError(400, "Give the dashboard a name.");
    if (this.dashboards(id).some((d) => d.name.toLowerCase() === n.toLowerCase())) throw new WorkspaceError(409, `This workspace already has a dashboard called "${n}".`);
    const d: Dashboard = { id: newId("dash"), workspaceId: id, name: n, createdAt: new Date().toISOString() };
    this.put("dashboards", d);
    return d;
  }
  renameDashboard(id: string, dashId: string, name: string) {
    const d = this.dashboards(id).find((x) => x.id === dashId);
    if (!d) throw new WorkspaceError(404, "Unknown dashboard.");
    const n = String(name ?? "").trim().slice(0, 60);
    if (!n) throw new WorkspaceError(400, "Give the dashboard a name.");
    this.put("dashboards", { ...d, name: n });
  }
  removeDashboard(id: string, dashId: string) {
    if (!this.dashboards(id).some((x) => x.id === dashId)) throw new WorkspaceError(404, "Unknown dashboard.");
    for (const l of this.s.sites.filter((x) => x.dashboardId === dashId)) { const { dashboardId: _d, ...rest } = l; this.put("sites", rest); }
    this.drop("dashboards", { id: dashId });
  }

  // websites
  link(siteId: string) { return this.s.sites.find((l) => l.siteId === siteId); }
  siteWorkspace(siteId: string): string { return this.link(siteId)?.workspaceId ?? DEFAULT_WORKSPACE; }
  sitesIn(id: string): SiteLink[] { return this.s.sites.filter((l) => l.workspaceId === id); }
  private hostFree(host: string, siteId: string) { return !host || !this.s.sites.some((l) => l.host === host && l.siteId !== siteId); }
  /** The workspace that already has this address (another site record), if any. */
  hostOwner(url: string, exceptSiteId = ""): string | undefined {
    const h = siteHost(url);
    return h ? this.s.sites.find((l) => l.host === h && l.siteId !== exceptSiteId)?.workspaceId : undefined;
  }
  /** Refuses an address another workspace has; the same workspace may reconnect it. */
  assertAddressFree(url: string, workspaceId: string, exceptSiteId = "") {
    const owner = this.hostOwner(url, exceptSiteId);
    if (owner && owner !== workspaceId) throw new WorkspaceError(409, "This website is already connected in another workspace. Ask that workspace's admin to remove it first.");
  }
  /**
   * A site saved: a new one joins the workspace it was made in; a known one keeps its workspace and follows its new
   * address (sandbox websites change address every chat). An address taken elsewhere is not claimed again.
   */
  sawSite(site: { id: string; url: string }, workspaceId = wsContext.current() ?? DEFAULT_WORKSPACE) {
    const cur = this.link(site.id);
    const host = siteHost(site.url);
    const free = this.hostFree(host, site.id);
    if (cur) { if (cur.host !== host && free) this.put("sites", { ...cur, host }); return; }
    const ws = this.get(workspaceId) ? workspaceId : DEFAULT_WORKSPACE;
    const dash = this.dashboards(ws)[0];
    this.put("sites", { siteId: site.id, workspaceId: ws, host: free ? host : "", ...(dash && ws !== DEFAULT_WORKSPACE ? { dashboardId: dash.id } : {}) });
  }
  forgetSite(siteId: string) { if (this.link(siteId)) this.drop("sites", { siteId }); }
  assignSite(workspaceId: string, siteId: string, dashboardId: string | null) {
    const l = this.link(siteId);
    if (!l || l.workspaceId !== workspaceId) throw new WorkspaceError(404, "Unknown website.");
    if (dashboardId && !this.dashboards(workspaceId).some((d) => d.id === dashboardId)) throw new WorkspaceError(404, "Unknown dashboard.");
    const { dashboardId: _d, ...rest } = l;
    this.put("sites", dashboardId ? { ...rest, dashboardId } : rest);
  }
  /** Move a website to another workspace (global owner only, at the route). */
  moveSite(siteId: string, to: string) {
    this.mustGet(to);
    const l = this.link(siteId);
    if (!l) throw new WorkspaceError(404, "Unknown website.");
    const dash = this.dashboards(to)[0];
    this.put("sites", { siteId, workspaceId: to, host: l.host, ...(dash && to !== DEFAULT_WORKSPACE ? { dashboardId: dash.id } : {}) });
  }

  // credentials
  credentials(id: string): WorkspaceCredentials {
    if (id === DEFAULT_WORKSPACE) return {};
    const hit = this.plain.get(id);
    if (hit) return hit;
    const row = this.s.credentials.find((c) => c.workspaceId === id);
    let v: WorkspaceCredentials = {};
    try { v = row ? open(this.key, row.data) : {}; } catch { console.error(`[workspaces] credentials of ${id} could not be read (another LC_WORKSPACE_KEY?)`); }
    this.plain.set(id, v);
    return v;
  }
  /** Patch: a value sets, "" removes, undefined keeps. */
  setCredentials(id: string, patch: { providers?: Record<string, string>; claudeOauthToken?: string; codexAuthJson?: string; railwayToken?: string; railwayTokenKind?: string; railwayEnvironmentId?: string; connectorTokenHash?: string }) {
    this.mustGet(id);
    if (id === DEFAULT_WORKSPACE) throw new WorkspaceError(400, "The default workspace uses the backend's own keys (Settings › Integrations).");
    const cur = structuredClone(this.credentials(id));
    const next: WorkspaceCredentials = { ...cur, providers: { ...cur.providers } };
    for (const [p, v] of Object.entries(patch.providers ?? {})) { if (!/^[a-z]{2,20}$/.test(p)) continue; if (v) next.providers![p] = String(v).trim(); else delete next.providers![p]; }
    if (patch.codexAuthJson) { try { JSON.parse(patch.codexAuthJson); } catch { throw new WorkspaceError(400, "The Codex sign-in must be the contents of ~/.codex/auth.json (JSON)."); } }
    if (patch.railwayTokenKind && patch.railwayTokenKind !== "project" && patch.railwayTokenKind !== "account") throw new WorkspaceError(400, "Railway token kind must be project or account.");
    for (const k of ["claudeOauthToken", "codexAuthJson", "railwayToken", "railwayTokenKind", "railwayEnvironmentId", "connectorTokenHash"] as const) {
      const v = patch[k];
      if (v === undefined) continue;
      if (v) (next as any)[k] = String(v).trim(); else delete next[k];
    }
    if (!Object.keys(next.providers!).length) delete next.providers;
    this.put("credentials", { workspaceId: id, data: seal(this.key, next), updatedAt: new Date().toISOString() });
    this.plain.set(id, next);
    return this.publicCredentials(id);
  }
  publicCredentials(id: string): PublicCredentials {
    const c = this.credentials(id);
    return {
      providers: Object.fromEntries(Object.entries(c.providers ?? {}).map(([p, v]) => [p, tail(v)])),
      ...(c.claudeOauthToken ? { claudeSubscription: tail(c.claudeOauthToken) } : {}),
      ...(c.codexAuthJson ? { codexSubscription: "signed in" } : {}),
      ...(c.railwayToken ? { railway: { token: tail(c.railwayToken), kind: c.railwayTokenKind, environmentId: c.railwayEnvironmentId } } : {}),
    };
  }
}

/** The backend's one instance (server.ts calls init). */
export const workspaces = new Workspaces();
