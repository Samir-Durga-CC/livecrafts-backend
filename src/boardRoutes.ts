import { overLimit } from "./accounts.js";
import { jiraOwner, type RouteContext } from "./adminRoutes.js";
import { canSeeWork, canUseSite, isStaff } from "./auth.js";
import { board, BoardError, statusOf, type BoardTask, type TaskJira } from "./board.js";
import { config } from "./config.js";
import { JiraClient, KEY_RE } from "./jira.js";
import { secrets } from "./secrets.js";
import { log } from "./usage.js";

/**
 * /board - the task board (board.ts): tasks for several sites at once, their progress per site, and Jira.
 * Owners and developers only (the routes are not in CLIENT_EXTRA_ROUTES, and checked again here).
 *
 *   GET    /board                       tasks (?archived=1 for all), the sites, how many run at once, my Jira
 *   POST   /board/tasks                 one task or several (`tasks: [...]`), for the same sites; `start` queues them,
 *                                       `jiraKey` per task imports a Jira issue, `jiraProjectKey` files one per task
 *   PATCH  /board/tasks/:id             title, detail, priority, labels, sites, approval mode, model, archived
 *   DELETE /board/tasks/:id             delete (not while it works; its sessions stay in the chat history)
 *   POST   /board/tasks/:id/start       queue its sites ({ siteIds?, again? }): new, stopped and failed ones
 *   POST   /board/tasks/:id/stop        stop its work ({ siteIds? })
 *   POST   /board/tasks/:id/jira        link an issue ({ key }) or file a new one ({ projectKey })
 *   DELETE /board/tasks/:id/jira        unlink
 *   POST   /board/start                 queue several tasks ({ ids })
 *   GET    /board/jira/issues           open issues of a Jira project (?project=KEY&q=text), to import
 *   POST   /board/jira/refresh          read the linked issues' status again
 */
export async function handleBoardRoutes(c: RouteContext): Promise<boolean> {
  const { req, res, url, route, caller, send, readJson } = c;
  if (!/^\/board(\/|$)/.test(url.pathname)) return false;
  if (!isStaff(caller)) return send(res, 403, { error: "The task board is for owners and developers." }), true;
  board.attach(c.runner, c.sites);
  const owner = jiraOwner(caller);
  const who = { id: owner, name: caller.via === "account" ? caller.account.name : "Root key" };
  const jira = () => {
    const conn = secrets.jira(owner);
    if (!conn) throw new BoardError(400, "Connect your Jira first (account menu → Jira).");
    return { client: new JiraClient(conn), siteUrl: conn.siteUrl };
  };
  const limit = () => { const l = caller.via === "account" ? overLimit(caller.account) : null; if (l) throw new BoardError(429, l); };
  const visible = () => c.sites.list().filter((s) => canUseSite(caller, s.id)).map((s) => ({ id: s.id, name: s.name, url: s.url }));
  const view = (archived = false) => {
    const conn = secrets.jira(owner);
    return {
      tasks: board.list(archived).filter((t) => canSeeWork(caller, t, t.runs.map((r) => r.siteId))).map(withStatus),
      sites: visible(),
      parallel: config.boardParallel,
      jira: { connected: !!conn, siteUrl: conn?.siteUrl },
    };
  };

  try {
    if (route === "GET /board") {
      board.refresh();
      return send(res, 200, view(url.searchParams.get("archived") === "1")), true;
    }

    if (route === "POST /board/tasks") {
      const b = await readJson(req);
      const items: any[] = Array.isArray(b.tasks) ? b.tasks : [b];
      if (!items.length) throw new BoardError(400, "Add at least one task.");
      if (items.length > 50) throw new BoardError(400, "At most 50 tasks at a time.");
      if (b.start) limit();
      // Jira issues to import are read first, so a wrong key stops the whole batch before anything is made.
      const imported = new Map<string, { jira: TaskJira; summary: string; description: string; labels: string[]; priority: string | null }>();
      const keys = [...new Set(items.map((i) => String(i.jiraKey ?? "").trim().toUpperCase()).filter(Boolean))];
      if (keys.length) {
        const { client } = jira();
        for (const key of keys) {
          if (!ISSUE_KEY.test(key)) throw new BoardError(400, `"${key}" is not a Jira issue key (like ACME-12).`);
          const i = await client.issue(key);
          imported.set(key, { jira: { key: i.key, url: i.url, summary: i.summary, status: i.status, syncedAt: new Date().toISOString() }, summary: i.summary, description: i.description, labels: i.labels, priority: i.priority });
        }
      }
      const fileIn = String(b.jiraProjectKey ?? "").trim().toUpperCase();
      if (fileIn && !KEY_RE.test(fileIn)) throw new BoardError(400, `"${fileIn}" is not a Jira project key.`);
      const made: BoardTask[] = [];
      const problems: { title: string; error: string }[] = [];
      for (const i of items) {
        const imp = imported.get(String(i.jiraKey ?? "").trim().toUpperCase());
        const t = board.create({
          title: i.title || imp?.summary, detail: i.detail ?? imp?.description, labels: i.labels ?? imp?.labels,
          priority: i.priority ?? jiraPriority(imp?.priority), approvalMode: b.approvalMode ?? i.approvalMode, model: b.model ?? i.model,
          siteIds: b.siteIds ?? i.siteIds,
        }, who, imp?.jira);
        made.push(t);
      }
      if (fileIn) {
        const { client } = jira();
        for (const t of made) {
          try { const r = await client.create(fileIn, { summary: t.title, description: ticketText(t, c), labels: t.labels }); made[made.indexOf(t)] = board.setJira(t.id, { key: r.key, url: r.url, summary: t.title, syncedAt: new Date().toISOString() }); }
          catch (e) { problems.push({ title: t.title, error: `Jira: ${(e as Error).message}` }); }
        }
      }
      if (b.start) for (const t of [...made]) {
        try { made[made.indexOf(t)] = board.start(t.id, who); } catch (e) { problems.push({ title: t.title, error: (e as Error).message }); }
      }
      return send(res, 201, { tasks: made.map((t) => withStatus(board.get(t.id) ?? t)), problems }), true;
    }

    if (route === "POST /board/start") {
      const b = await readJson(req);
      const ids: string[] = Array.isArray(b.ids) ? b.ids.map(String) : [];
      if (!ids.length) throw new BoardError(400, "Pick the tasks to start.");
      limit();
      const problems: { id: string; error: string }[] = [];
      let started = 0;
      for (const id of ids) { try { board.start(id, who); started++; } catch (e) { problems.push({ id, error: (e as Error).message }); } }
      return send(res, 200, { started, problems, ...view() }), true;
    }

    if (route === "GET /board/jira/issues") {
      const project = String(url.searchParams.get("project") ?? "").trim().toUpperCase();
      if (!KEY_RE.test(project)) throw new BoardError(400, "Pick a Jira project.");
      const q = String(url.searchParams.get("q") ?? "").trim().slice(0, 100).replace(/["\\]/g, " ");
      const { client, siteUrl } = jira();
      const jql = `project = ${project} AND statusCategory != Done${q ? ` AND text ~ "${q}"` : ""} ORDER BY priority DESC, updated DESC`;
      const issues = (await client.search(jql, 50))
        // Only that project: a Jira can answer with more than was asked for.
        .filter((i: any) => i.key.startsWith(project + "-"))
        .map((i: any) => ({ ...i, url: `${siteUrl}/browse/${i.key}`, task: board.linked(i.key)?.key ?? null }));
      return send(res, 200, { issues }), true;
    }

    if (route === "POST /board/jira/refresh") {
      const { client } = jira();
      const linked = board.list().filter((t) => t.jira);
      for (let i = 0; i < linked.length; i += 40) {
        const part = linked.slice(i, i + 40);
        const found = await client.search(`key in (${part.map((t) => t.jira!.key).join(",")})`, 50);
        for (const t of part) {
          const f = found.find((x: any) => x.key === t.jira!.key);
          if (f) board.setJira(t.id, { ...t.jira!, summary: f.summary, status: f.status, syncedAt: new Date().toISOString(), error: undefined });
        }
      }
      return send(res, 200, view()), true;
    }

    const m = url.pathname.match(/^\/board\/tasks\/(tsk_\w+)(?:\/(start|stop|jira))?$/);
    if (!m) return send(res, 404, { error: "Not found" }), true;
    const [, id, sub] = m;
    if (!sub && req.method === "PATCH") return send(res, 200, withStatus(board.update(id, await readJson(req)))), true;
    if (!sub && req.method === "DELETE") { board.remove(id); log("info", "board task deleted", { task: id, by: who.name }); return send(res, 200, { ok: true }), true; }
    if (sub === "start" && req.method === "POST") {
      const b = await readJson(req);
      limit();
      return send(res, 200, withStatus(board.start(id, who, Array.isArray(b.siteIds) ? b.siteIds.map(String) : undefined, !!b.again))), true;
    }
    if (sub === "stop" && req.method === "POST") {
      const b = await readJson(req);
      return send(res, 200, withStatus(board.stop(id, Array.isArray(b.siteIds) ? b.siteIds.map(String) : undefined))), true;
    }
    if (sub === "jira" && req.method === "DELETE") return send(res, 200, withStatus(board.setJira(id, undefined))), true;
    if (sub === "jira" && req.method === "POST") {
      const t = board.get(id);
      if (!t) throw new BoardError(404, "Unknown task.");
      const b = await readJson(req);
      const { client } = jira();
      const key = String(b.key ?? "").trim().toUpperCase();
      if (key) {
        if (!ISSUE_KEY.test(key)) throw new BoardError(400, `"${key}" is not a Jira issue key (like ACME-12).`);
        const i = await client.issue(key);
        return send(res, 200, withStatus(board.setJira(id, { key: i.key, url: i.url, summary: i.summary, status: i.status, syncedAt: new Date().toISOString() }))), true;
      }
      const projectKey = String(b.projectKey ?? "").trim().toUpperCase();
      if (!KEY_RE.test(projectKey)) throw new BoardError(400, "Pick the Jira project to file it in.");
      const r = await client.create(projectKey, { summary: t.title, description: ticketText(t, c), labels: t.labels });
      log("info", "board task filed in Jira", { task: t.key, issue: r.key, by: who.name });
      return send(res, 200, withStatus(board.setJira(id, { key: r.key, url: r.url, summary: t.title, syncedAt: new Date().toISOString() }))), true;
    }
    return send(res, 405, { error: "Method not allowed" }), true;
  } catch (e) {
    const status = e instanceof BoardError ? e.status : typeof (e as any)?.status === "number" && (e as any).status >= 400 ? 400 : 500;
    if (status === 500) log("error", "board request failed", { route, error: (e as Error).message });
    return send(res, status, { error: (e as Error).message }), true;
  }
}

/** A Jira issue key, like ACME-12 (the same shape jira.ts accepts). */
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,19}-\d{1,9}$/;
const withStatus = (t: BoardTask) => ({ ...t, status: statusOf(t) });

/** Jira's priority names onto the board's. */
function jiraPriority(p: string | null | undefined) {
  const v = String(p ?? "").toLowerCase();
  return ["highest", "high", "medium", "low", "lowest"].includes(v) ? v : v === "critical" || v === "blocker" ? "highest" : v === "major" ? "high" : v === "minor" ? "low" : v === "trivial" ? "lowest" : undefined;
}

/** What a filed Jira issue says: the instructions, and which sites the work runs on. */
function ticketText(t: BoardTask, c: RouteContext) {
  const sites = t.runs.map((r) => { const s = c.sites.get(r.siteId); return s ? `- ${s.name} (${s.url})` : null; }).filter(Boolean);
  return [t.detail || t.title, "", `Sites (${sites.length}):`, ...sites, "", `Filed from the Livecrafts task board as ${t.key}. Livecrafts comments here when the work starts and finishes.`].join("\n");
}

