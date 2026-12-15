import type { RouteContext } from "./adminRoutes.js";
import { jiraOwner } from "./adminRoutes.js";
import { isStaff } from "./auth.js";
import { autopilot, AutopilotError, buildDigest, buildRoutineReport, KINDS, needsYou } from "./autopilot.js";
import { board } from "./board.js";
import { buildRunView } from "./runView.js";
import { JiraClient } from "./jira.js";
import { secrets } from "./secrets.js";
import { catalogText, MOTION_PRESETS, SECTIONS } from "./design/sections.js";
import { checkBlocks, renderPlan, validatePlan } from "./design/plan.js";
import { compileThemeJson, lintCss, lintTokens, parseDesignMd, TokenError } from "./design/tokens.js";

/**
 * /autopilot (owners and developers):
 *   GET    /autopilot                    routines, kinds, what needs a person (approvals, escalations), today's digest
 *   POST   /autopilot/routines           create   { name?, kind, siteIds, every, day, time, autonomy, escalate, active }
 *   PATCH  /autopilot/routines/:id       update
 *   DELETE /autopilot/routines/:id       delete
 *   POST   /autopilot/routines/:id/run   run now (a board task, started)
 *   GET    /autopilot/runs/:taskId       one run for its page: per site steps with times, log, changes waiting
 *   POST   /autopilot/approve-all        { routineId? | taskId?, siteId? } approve what is waiting
 * /design:
 *   GET    /design/catalog               sections and motion presets
 *   POST   /design/tokens                { md, css? } → tokens, theme.json, lint issues
 *   POST   /design/plan                  { plan, motionLevel? } → validation, and when valid the markup
 */
export async function handleAutopilotRoutes(c: RouteContext): Promise<boolean> {
  const { req, res, url, route, caller, send, readJson } = c;
  if (!/^\/(autopilot|design)(\/|$)/.test(url.pathname)) return false;
  if (!isStaff(caller)) return send(res, 403, { error: "Autopilot is for owners and developers." }), true;
  board.attach(c.runner, c.sites);
  autopilot.attach();
  const who = { id: jiraOwner(caller), name: caller.via === "account" ? caller.account.name : "Root key" };
  const siteName = (id: string) => c.sites.get(id)?.name ?? id;
  const m = /^\/autopilot\/routines\/([A-Za-z0-9_-]+)(\/run)?$/.exec(url.pathname);
  try {
    if (route === "GET /autopilot") {
      const tasks = board.list().filter((t) => t.labels.includes("autopilot"));
      return send(res, 200, { routines: autopilot.list(), kinds: KINDS, ...needsYou(tasks), digest: buildDigest(tasks, siteName), recent: tasks.slice(-30).reverse() }), true;
    }
    if (req.method === "GET" && /^\/autopilot\/runs\/[\w-]+$/.test(url.pathname)) {
      const t = board.get(url.pathname.split("/").pop()!);
      if (!t || !t.labels.includes("autopilot")) return send(res, 404, { error: "No such run." }), true;
      return send(res, 200, buildRunView(t, (id) => c.runner.get(id), (id) => c.sites.get(id))), true;
    }
    if (route === "GET /autopilot/report") {
      const tasks = board.list().filter((t) => t.labels.includes("autopilot"));
      const routineId = url.searchParams.get("routineId") || undefined;
      const routine = routineId ? autopilot.get(routineId) : undefined;
      if (routineId && !routine) return send(res, 404, { error: "No such routine." }), true;
      return send(res, 200, buildRoutineReport(tasks, siteName, routine)), true;
    }
    if (route === "POST /autopilot/approve-all") {
      const b = await readJson(req).catch(() => ({} as Record<string, unknown>));
      const routineId = typeof b.routineId === "string" ? b.routineId : undefined;
      // one run (taskId), one site of it (taskId + siteId), one routine, or everything waiting
      const taskId = typeof b.taskId === "string" ? b.taskId : undefined;
      const siteId = typeof b.siteId === "string" ? b.siteId : undefined;
      const tasks = board.list().filter((t) => t.labels.includes("autopilot") && (!routineId || t.labels.includes(`routine:${routineId}`)) && (!taskId || t.id === taskId));
      const approvals = needsYou(tasks).approvals.filter((a) => !siteId || a.siteId === siteId);
      let approved = 0;
      const errors: string[] = [];
      for (const a of approvals) {
        if (!a.jobId) continue;
        try {
          const job = c.runner.get(a.jobId);
          if (!job || job.status !== "waiting_approval") continue;
          for (const p of job.pending) {
            if (p.approved === undefined) {
              c.runner.respond(job.id, p.approvalId, true, "Approved with the rest of the run");
              approved++;
            }
          }
        } catch (err) {
          errors.push(`${siteName(a.siteId)}: ${(err as Error).message}`);
        }
      }
      return send(res, 200, { approved, errors }), true;
    }
    if (route === "POST /autopilot/ask") {
      const b = await readJson(req);
      const prompt = String(b.prompt ?? "").trim();
      if (!prompt) return send(res, 400, { error: "Prompt is required." }), true;
      const routineId = typeof b.routineId === "string" ? b.routineId : undefined;
      const routine = routineId ? autopilot.get(routineId) : undefined;
      const tasks = board.list().filter((t) => t.labels.includes("autopilot"));
      const report = buildRoutineReport(tasks, siteName, routine);
      const siteIds = Array.isArray(b.siteIds) && b.siteIds.length
        ? [...new Set(b.siteIds.map(String))]
        : routine?.siteIds?.length
          ? routine.siteIds
          : [...new Set(report.rows.map((r) => r.siteId))];
      if (!siteIds.length) return send(res, 400, { error: "No websites in scope for this request." }), true;
      const summaryContext = report.rows.slice(0, 12).map((r) => `- ${r.siteName} (${r.state}): ${r.summary}`).join("\n");
      const t = board.create({
        title: `Autopilot: ${prompt.slice(0, 60)}`,
        detail: `BUSINESS OWNER REQUEST:\n${prompt}\n\nRECENT AUTOMATION CONTEXT:\n${summaryContext || "No recent runs."}\n\nCarry out the requested checks or safe fixes and report back in plain English.`,
        priority: "medium",
        labels: ["autopilot", "ask", ...(routine ? [`routine:${routine.id}`] : [])],
        approvalMode: "request",
        siteIds,
      }, who);
      const started = board.start(t.id, who);
      return send(res, 201, started), true;
    }
    if (route === "POST /autopilot/routines") return send(res, 201, autopilot.create(await readJson(req))), true;
    if (m && !m[2] && req.method === "PATCH") return send(res, 200, autopilot.update(m[1], await readJson(req))), true;
    if (m && !m[2] && req.method === "DELETE") { autopilot.remove(m[1]); return send(res, 200, { ok: true }), true; }
    if (m && m[2] && req.method === "POST") return send(res, 200, autopilot.run(m[1], who)), true;
    if (route === "POST /autopilot/from-jira") {
      const b = await readJson(req);
      const issueKey = String(b.issueKey ?? "").trim().toUpperCase();
      const siteIds = Array.isArray(b.siteIds) ? [...new Set(b.siteIds.map(String))] : [];
      if (!issueKey) return send(res, 400, { error: "issueKey is required." }), true;
      if (!siteIds.length) return send(res, 400, { error: "Pick at least one site." }), true;
      const conn = secrets.jira(who.id);
      if (!conn) return send(res, 400, { error: "Jira is not connected for this account." }), true;
      const jira = new JiraClient(conn);
      const issue = await jira.issue(issueKey);
      const approvalMode = b.approvalMode === "auto" || b.approvalMode === "request" || b.approvalMode === "every" ? b.approvalMode : "every";
      const t = board.create({
        title: `${issue.key}: ${issue.summary}`,
        detail: [issue.description ? `Jira description:\n${issue.description}` : "", "Log a concise summary of what you checked, changed, or why it failed."].filter(Boolean).join("\n\n"),
        priority: (issue.priority?.toLowerCase() as "low" | "medium" | "high" | "highest") || "medium",
        labels: ["autopilot", "jira"],
        approvalMode,
        siteIds,
      }, who, { key: issue.key, url: issue.url, summary: issue.summary, status: issue.status });
      const out = b.start === false ? t : board.start(t.id, who);
      return send(res, 201, out), true;
    }

    if (route === "GET /design/catalog") return send(res, 200, { sections: SECTIONS.map((s) => ({ type: s.type, label: s.label, use: s.use, variants: s.variants, motions: s.motions })), presets: MOTION_PRESETS, text: catalogText() }), true;
    if (route === "POST /design/tokens") {
      const b = await readJson(req);
      const tokens = parseDesignMd(String(b.md ?? ""));
      return send(res, 200, { tokens, themeJson: compileThemeJson(tokens), issues: [...lintTokens(tokens), ...(b.css ? lintCss(String(b.css), tokens) : [])] }), true;
    }
    if (route === "POST /design/plan") {
      const b = await readJson(req);
      const v = validatePlan(b.plan, { motionLevel: b.motionLevel });
      if (!v.ok) return send(res, 422, v), true;
      const r = renderPlan(b.plan);
      return send(res, 200, { ...v, ...r, blockIssues: checkBlocks(r.markup) }), true;
    }
  } catch (e) {
    const status = e instanceof AutopilotError ? e.status : e instanceof TokenError ? 400 : (e as { status?: number }).status ?? 500;
    return send(res, status, { error: (e as Error).message }), true;
  }
  return send(res, 404, { error: "Not found." }), true;
}
