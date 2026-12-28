import type { RouteContext } from "./adminRoutes.js";
import { jiraOwner } from "./adminRoutes.js";
import { canSeeWork, isStaff } from "./auth.js";
import { autopilot, AutopilotError, buildDigest, buildRoutineReport, KINDS, needsYou } from "./autopilot.js";
import { board, type BoardTask } from "./board.js";
import { buildRunView, type RunSite } from "./runView.js";
import { JiraClient } from "./jira.js";
import { secrets } from "./secrets.js";
import { catalogText, MOTION_PRESETS, SECTIONS } from "./design/sections.js";
import { checkBlocks, renderPlan, validatePlan } from "./design/plan.js";
import { compileThemeJson, lintCss, lintTokens, parseDesignMd, TokenError } from "./design/tokens.js";

/**
 * /autopilot (owners and developers):
 *   GET    /autopilot                    routines, kinds, what needs a person (approvals, failures), today's digest, the last 60 runs
 *   POST   /autopilot/routines           create   { name?, kind, siteIds, every, day, time, autonomy, escalate, active }
 *   PATCH  /autopilot/routines/:id       update
 *   DELETE /autopilot/routines/:id       delete
 *   POST   /autopilot/routines/:id/run   run now (a board task, started)
 *   GET    /autopilot/runs/:taskId       one run for its page: per site steps with times, log, changes waiting
 *   POST   /autopilot/approve-all        { routineId? | taskId?, siteId? } approve what is waiting
 *   POST   /autopilot/runs/:taskId/deploy { siteId? }  deploy what a standard run prepared (one site, or every ready one)
 *   POST   /autopilot/runs/:taskId/rerun  { siteIds? | failed: true }  run sites again (a new attempt each)
 *   POST   /autopilot/runs/:taskId/ask    { siteId, model? }  "Ask DORA": the site chat for this failure (made once)
 *   POST   /autopilot/runs/:taskId/review { siteId, state: published | discarded }  a custom run's post: mark it published (after the Deploy dialog) or discard the draft
 * /design:
 *   GET    /design/catalog               sections and motion presets
 *   POST   /design/tokens                { md, css? } → tokens, theme.json, lint issues
 *   POST   /design/plan                  { plan, motionLevel? } → validation, and when valid the markup
 */
/** What DORA gets when a person presses Ask DORA on a website of a run: the failure, the steps, the end of the log. */
function fixPrompt(t: BoardTask, s: RunSite, siteName: string): string {
  const failed = s.steps.find((x) => x.status === "failed");
  const deployFailed = s.deploy && (s.deploy.state === "failed" || s.deploy.state === "skipped") ? s.deploy : undefined;
  const lines = (deployFailed ? deployFailed.log : s.log).filter((l) => l.kind === "tool" || l.kind === "error").slice(-14)
    .map((l) => `- ${l.kind === "error" ? "ERROR" : l.ok === false ? "FAILED" : "ok"} ${l.tool ?? ""}${l.detail ? ` (${l.detail})` : ""}${l.text ? `: ${l.text.replace(/\s+/g, " ").slice(0, 200)}` : ""}`);
  const warnings = s.outcome?.warnings ?? [];
  // a post waiting for review: the person wants changes to the draft, and says what in this chat
  if (s.post && !s.review && s.state === "done") return [
    `The routine run ${t.key} "${t.title}" wrote this blog post on ${siteName} as a draft: "${s.post.title}"${s.post.postId ? ` (post ${s.post.postId})` : ""}${s.post.preview ? `, preview: ${s.post.preview}` : ""}.`,
    "",
    "I want changes to it. Say in one line that you have the draft open, then wait for what I want changed. Change this draft (not a new post), keep it a draft, and tell me when it is ready to publish.",
  ].join("\n");
  return [
    deployFailed ? `The deploy on ${siteName} (from the routine run ${t.key} "${t.title}") ${deployFailed.state === "skipped" ? "was skipped" : "failed"}. Find out why and fix it.`
      : s.state === "failed" ? `The routine run ${t.key} "${t.title}" failed on ${siteName}. Find out why and fix it.`
      : `Look at the routine run ${t.key} "${t.title}" on ${siteName} and fix what it found.`,
    "",
    ...(failed ? [`Failed step: ${failed.content}${failed.failedAction ? ` (at ${failed.failedAction})` : ""}`] : []),
    ...(deployFailed?.error ? [`Deploy error: ${deployFailed.error}`] : s.error ? [`Error: ${s.error}`] : []),
    ...(warnings.length ? ["Warnings:", ...warnings.map((w) => `- ${w}`)] : []),
    ...(lines.length ? ["", "End of the log:", ...lines] : []),
    "",
    "Fix it on this website only, as drafts where you can, and verify the site loads afterwards. When it is fixed, tell me in one line, so I can re-run this website's routine from the run page to confirm.",
  ].join("\n");
}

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
      const tasks = board.list().filter((t) => t.labels.includes("autopilot") && canSeeWork(caller, t, t.runs.map((r) => r.siteId)));
      return send(res, 200, { routines: autopilot.list().filter((r) => canSeeWork(caller, r, r.siteIds)), kinds: KINDS, ...needsYou(tasks), digest: buildDigest(tasks, siteName), recent: tasks.slice(-60).reverse() }), true;
    }
    if (req.method === "GET" && /^\/autopilot\/runs\/[\w-]+$/.test(url.pathname)) {
      const t = board.get(url.pathname.split("/").pop()!);
      if (!t || !t.labels.includes("autopilot")) return send(res, 404, { error: "No such run." }), true;
      const view = buildRunView(t, (id) => c.runner.get(id), (id) => c.sites.get(id));
      const routine = view.task.routineId ? autopilot.get(view.task.routineId) : undefined;
      return send(res, 200, { ...view, task: { ...view.task, latest: !routine || routine.lastTaskId === t.id } }), true;
    }
    const rev = /^\/autopilot\/runs\/([\w-]+)\/review$/.exec(url.pathname);
    if (rev && req.method === "POST") {
      const t = board.get(rev[1]);
      if (!t || !t.labels.includes("autopilot")) return send(res, 404, { error: "No such run." }), true;
      const b = await readJson(req).catch(() => ({} as Record<string, unknown>));
      const r = t.runs.find((x) => x.siteId === b.siteId);
      const state = b.state === "published" || b.state === "discarded" ? b.state : undefined;
      if (!r?.post || !state) return send(res, 400, { error: "Pick a website of this run that wrote a post, and published or discarded." }), true;
      if (r.review) return send(res, 409, { error: `This post was already ${r.review.state}.` }), true;
      // discard = undo the draft on the site (the post goes; its AI pictures stay in the Media Library)
      if (state === "discarded" && r.jobId && r.post.changeId) {
        const id = r.post.changeId.startsWith("lc_") ? r.post.changeId : `lc_${r.post.changeId}`;
        try { await c.runner.revertChange(r.jobId, id, "button"); }
        catch (e) { if (!/already reverted/i.test((e as Error).message)) return send(res, 502, { error: `The draft could not be removed: ${(e as Error).message}` }), true; }
      }
      return send(res, 200, board.setReview(t.id, r.siteId, state, who.name)), true;
    }
    const act = /^\/autopilot\/runs\/([\w-]+)\/(deploy|rerun|ask)$/.exec(url.pathname);
    if (act && req.method === "POST") {
      const t = board.get(act[1]);
      if (!t || !t.labels.includes("autopilot")) return send(res, 404, { error: "No such run." }), true;
      const b = await readJson(req).catch(() => ({} as Record<string, unknown>));
      const siteId = typeof b.siteId === "string" ? b.siteId : undefined;
      if (act[2] === "deploy") {
        const routineId = t.labels.find((l) => l.startsWith("routine:"))?.slice(8);
        const routine = routineId ? autopilot.get(routineId) : undefined;
        // an undeployed "ready" is replaced by the next run's: deploy from the newest run, never an older list
        if (routine && routine.lastTaskId !== t.id) return send(res, 409, { error: "A newer run of this routine prepared its own updates. Deploy from that run." }), true;
        return send(res, 200, board.deploy(t.id, who, siteId ? [siteId] : undefined)), true;
      }
      if (act[2] === "rerun") {
        const ids = Array.isArray(b.siteIds) ? b.siteIds.map(String)
          : b.failed ? t.runs.filter((r) => r.state === "failed" || r.state === "skipped" || r.state === "stopped").map((r) => r.siteId)
          : siteId ? [siteId] : t.runs.map((r) => r.siteId);
        if (!ids.length) return send(res, 409, { error: "No failed websites to run again." }), true;
        return send(res, 200, board.start(t.id, who, ids, true)), true;
      }
      // ask: a normal chat on that website with the run attached; the same failure (same attempt) reopens it
      const r = t.runs.find((x) => x.siteId === siteId);
      const site = siteId ? c.sites.get(siteId) : undefined;
      if (!r || !site) return send(res, 400, { error: "Pick a website of this run." }), true;
      const view = buildRunView(t, (id) => c.runner.get(id), (id) => c.sites.get(id)).sites.find((x) => x.siteId === site.id)!;
      // the same website's failures stay in one chat: a re-run that failed again is sent there as a follow-up
      const old = r.fix ? c.runner.get(r.fix.jobId) : undefined;
      if (old) {
        if (r.fix!.attempt !== (r.attempts ?? 0)) {
          c.runner.enqueue(old.id, `The re-run (attempt ${r.attempts}) ${view.state === "failed" ? "failed again" : "finished"}.\n\n${fixPrompt(t, view, site.name)}`, "[From the Automation run page, Ask DORA again.]", [],
            { ...(caller.via === "account" ? { account: { id: caller.account.id, name: caller.account.name } } : {}) });
          board.setFix(t.id, site.id, old.id);
        }
        return send(res, 200, { jobId: old.id, reused: true }), true;
      }
      const job = c.runner.create(site.id, fixPrompt(t, view, site.name), "[Opened from an Automation run with Ask DORA. The run's steps and log are below; the person follows this chat beside the run page.]", [], {
        ...(typeof b.model === "string" && b.model ? { model: b.model } : {}),
        account: caller.via === "account" ? { id: caller.account.id, name: caller.account.name } : undefined,
        waitIfBusy: true,
      });
      board.setFix(t.id, site.id, job.id);
      return send(res, 201, { jobId: job.id, reused: false }), true;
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
