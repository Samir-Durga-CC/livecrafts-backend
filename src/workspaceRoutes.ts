import type { RouteContext } from "./adminRoutes.js";
import { accounts, publicAccount } from "./accounts.js";
import { isStaff, type Caller } from "./auth.js";
import { readUsage } from "./usage.js";
import { DEFAULT_WORKSPACE } from "./workspaceContext.js";
import { WorkspaceError, workspaces as defaultWorkspaces, type Actor, type Workspaces } from "./workspaces.js";

/**
 * Workspaces (workspaces.ts), for the app's switcher and Settings › Workspace.
 *   GET    /workspaces                               { current, storage, workspaces: [{ id, name, role, sites, members }] }
 *   POST   /workspaces                               { name }  owners and developers; the creator is its admin
 *   GET    /workspaces/:id                           members, dashboards, websites, credentials (masked), usage this month
 *   PATCH  /workspaces/:id                           { name }                         admin
 *   DELETE /workspaces/:id                           only when it has no websites     admin
 *   PUT    /workspaces/:id/credentials               { providers?, claudeOauthToken?, codexAuthJson?, railwayToken?, railwayTokenKind?, railwayEnvironmentId? }  admin
 *   POST   /workspaces/:id/members                   { email, role }  an existing account    admin
 *   DELETE /workspaces/:id/members/:accountId                                           admin
 *   POST   /workspaces/:id/dashboards                { name }                         admin
 *   PATCH  /workspaces/:id/dashboards/:dashId        { name }                         admin
 *   DELETE /workspaces/:id/dashboards/:dashId        its websites become unassigned   admin
 *   PUT    /workspaces/:id/sites/:siteId             { dashboardId | null }  distribute a website   admin
 *   POST   /workspaces/:id/sites/:siteId/move        { to }  another workspace         global owner
 * The app sends the workspace it shows as X-Workspace; server.ts resolves it per request.
 */
export const actorOf = (c: Caller): Actor =>
  c.via === "admin" ? { globalOwner: true } : c.via === "account" ? { accountId: c.account.id, globalOwner: c.account.role === "owner" } : { globalOwner: false };

export async function handleWorkspaceRoutes(c: RouteContext, o: { workspaces?: Workspaces; siteName?: (id: string) => string | undefined } = {}): Promise<boolean> {
  const { req, res, url, route, caller, send, readJson } = c;
  if (!url.pathname.startsWith("/workspaces")) return false;
  const ws = o.workspaces ?? defaultWorkspaces;
  const actor = actorOf(caller);
  if (caller.via === "widget") return send(res, 403, { error: "Not available from the widget." }), true;
  const fail = (e: unknown) => send(res, e instanceof WorkspaceError ? e.status : 500, { error: (e as Error).message });

  try {
    if (route === "GET /workspaces") {
      return send(res, 200, {
        current: caller.workspaceId ?? DEFAULT_WORKSPACE,
        storage: ws.storage,
        canCreate: isStaff(caller),
        workspaces: ws.forActor(actor).map((w) => ({ id: w.id, name: w.name, role: ws.role(w.id, actor), sites: ws.sitesIn(w.id).length, members: ws.members(w.id).length, isDefault: w.id === DEFAULT_WORKSPACE })),
      }), true;
    }
    if (route === "POST /workspaces") {
      if (!isStaff(caller)) return send(res, 403, { error: "Only owners and developers can create a workspace." }), true;
      const b = await readJson(req);
      const w = ws.create(String(b.name ?? ""), actor);
      return send(res, 201, w), true;
    }

    const m = url.pathname.match(/^\/workspaces\/([\w-]+)(?:\/(credentials|members|dashboards|sites)(?:\/([\w-]+))?(?:\/(move))?)?$/);
    if (!m) return send(res, 404, { error: "Unknown address." }), true;
    const [, id, part, sub, action] = m;
    const role = ws.role(id, actor);
    if (!ws.get(id) || !role) return send(res, 404, { error: "Unknown workspace." }), true;
    const admin = role === "admin";
    const needAdmin = () => { if (!admin) throw new WorkspaceError(403, "Only this workspace's admins can do that."); };

    if (!part && req.method === "GET") {
      const month = new Date().toISOString().slice(0, 7);
      const rows = readUsage(month, (r) => (r.workspace ?? DEFAULT_WORKSPACE) === id);
      const byModel: Record<string, number> = {};
      for (const r of rows) byModel[r.model] = (byModel[r.model] ?? 0) + r.total;
      const members = ws.members(id).map((mm) => { const a = accounts.get(mm.accountId); return { accountId: mm.accountId, role: mm.role, addedAt: mm.addedAt, email: a?.email ?? "(deleted account)", name: a?.name ?? "" }; });
      return send(res, 200, {
        workspace: ws.get(id), role, isDefault: id === DEFAULT_WORKSPACE, storage: ws.storage,
        members, dashboards: ws.dashboards(id),
        sites: ws.sitesIn(id).map((l) => ({ ...l, name: o.siteName?.(l.siteId) ?? l.host })),
        credentials: admin ? ws.publicCredentials(id) : undefined,
        usage: { month, tokens: rows.reduce((n, r) => n + r.total, 0), steps: rows.length, byModel },
      }), true;
    }
    if (!part && req.method === "PATCH") { needAdmin(); const b = await readJson(req); return send(res, 200, ws.rename(id, String(b.name ?? ""))), true; }
    if (!part && req.method === "DELETE") { needAdmin(); ws.remove(id); return send(res, 200, { ok: true }), true; }

    if (part === "credentials" && req.method === "PUT") {
      needAdmin();
      const b = await readJson(req);
      return send(res, 200, ws.setCredentials(id, {
        providers: b.providers && typeof b.providers === "object" ? Object.fromEntries(Object.entries(b.providers).map(([k, v]) => [k, String(v ?? "")])) : undefined,
        claudeOauthToken: b.claudeOauthToken, codexAuthJson: b.codexAuthJson,
        railwayToken: b.railwayToken, railwayTokenKind: b.railwayTokenKind, railwayEnvironmentId: b.railwayEnvironmentId,
      })), true;
    }

    if (part === "members" && !sub && req.method === "POST") {
      needAdmin();
      const b = await readJson(req);
      const email = String(b.email ?? "").trim().toLowerCase();
      const acc = accounts.list().find((a) => a.email === email);
      if (!acc) return send(res, 404, { error: "No account with that email. An owner creates the account first (Admin › Accounts), then adds it here." }), true;
      ws.setMember(id, acc.id, b.role === "admin" ? "admin" : "member");
      return send(res, 200, { ok: true, account: publicAccount(acc) }), true;
    }
    if (part === "members" && sub && req.method === "PATCH") { needAdmin(); const b = await readJson(req); ws.setMember(id, sub, b.role === "admin" ? "admin" : "member"); return send(res, 200, { ok: true }), true; }
    if (part === "members" && sub && req.method === "DELETE") { needAdmin(); ws.removeMember(id, sub); return send(res, 200, { ok: true }), true; }

    if (part === "dashboards" && !sub && req.method === "POST") { needAdmin(); const b = await readJson(req); return send(res, 201, ws.createDashboard(id, String(b.name ?? ""))), true; }
    if (part === "dashboards" && sub && req.method === "PATCH") { needAdmin(); const b = await readJson(req); ws.renameDashboard(id, sub, String(b.name ?? "")); return send(res, 200, { ok: true }), true; }
    if (part === "dashboards" && sub && req.method === "DELETE") { needAdmin(); ws.removeDashboard(id, sub); return send(res, 200, { ok: true }), true; }

    if (part === "sites" && sub && !action && req.method === "PUT") {
      needAdmin();
      const b = await readJson(req);
      ws.assignSite(id, sub, b.dashboardId ? String(b.dashboardId) : null);
      return send(res, 200, { ok: true }), true;
    }
    if (part === "sites" && sub && action === "move" && req.method === "POST") {
      if (!actor.globalOwner) return send(res, 403, { error: "Only an owner can move a website to another workspace." }), true;
      if (ws.siteWorkspace(sub) !== id) return send(res, 404, { error: "Unknown website." }), true;
      const b = await readJson(req);
      ws.moveSite(sub, String(b.to ?? ""));
      return send(res, 200, { ok: true }), true;
    }
    return send(res, 404, { error: "Unknown address." }), true;
  } catch (e) { return fail(e), true; }
}
