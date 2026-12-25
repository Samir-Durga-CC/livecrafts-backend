/**
 * An Automation routine as fixed steps run by code (src/pipeline.ts), against a fake site: no model, no browser,
 * no PageSpeed. Checks the order, the skip rules (busy site, healthy site, report only, no browser), plugin update
 * rules, the AI fix step, the recheck that undoes a change that made the site slower, and the link check.
 */
import { bumpOf, checkLinks, planPluginUpdates, runDeploy, runPipeline, type PipelineDeps, type PipelineSpec, type SpeedRunLike } from "../src/pipeline.js";

let failed = 0;
const ok = (c: unknown, w: string) => { console.log(`  ${c ? "ok " : "FAIL"} ${w}`); if (!c) failed++; };

const fix = (id: string, ms: number) => ({ id, category: "performance", title: `Fix ${id}`, detail: `${id} detail`, savingsMs: ms, savingsBytes: 0, savingsCls: 0 });
const run = (id: string, phone: number, desktop: number, fixes = [fix("render-blocking", 1200), fix("unused-css", 400), fix("tiny", 10)]): SpeedRunLike => ({
  id, status: "done", fixState: {},
  reports: [
    { device: "mobile", url: "https://a.example/", scores: { performance: phone, accessibility: 95 }, fixes },
    { device: "desktop", url: "https://a.example/", scores: { performance: desktop, accessibility: 95 }, fixes },
  ],
});

function fake(o: Partial<PipelineDeps> & { runs?: SpeedRunLike[]; status?: number; body?: string } = {}) {
  const log: Array<{ type: string; data: any }> = [];
  const calls = { updates: [] as string[], agent: [] as string[], reverted: 0, speed: 0 };
  const runs = o.runs ?? [run("before", 60, 80), run("after", 62, 81)];
  const byId = new Map(runs.map((r) => [r.id, r]));
  const deps: PipelineDeps = {
    siteUrl: "https://a.example/",
    signal: new AbortController().signal,
    emit: (type, data) => log.push({ type, data }),
    busyChats: () => [],
    fetch: (async () => new Response(o.body ?? "<html>ok</html>", { status: o.status ?? 200, headers: { "content-type": "text/html" } })) as any,
    plugins: async () => ({ canModify: true, outdated: [
      { plugin: "seo/seo.php", name: "SEO", from: "2.1.0", to: "2.1.4", compatible: true },
      { plugin: "big/big.php", name: "Big", from: "3.9.0", to: "4.0.0", compatible: true },
    ] }),
    updatePlugin: async (p) => { calls.updates.push(p); return { ok: true, from: "2.1.0", to: "2.1.4" }; },
    speedCheck: async () => runs[Math.min(calls.speed++, runs.length - 1)],
    reload: (id) => byId.get(id),
    agent: async (t) => {
      calls.agent.push(t.prompt);
      const b = byId.get("before");
      if (b) b.fixState = { "mobile:render-blocking": { status: "fixed" }, "desktop:render-blocking": { status: "fixed" } };
      return { ok: true, summary: "render-blocking: fixed", changes: [{ id: "lc_1", title: "Defer scripts", status: "live" }] };
    },
    revert: async (list) => { calls.reverted += list.length; return { reverted: list.length, failed: [] }; },
    look: async () => "the home page opens in the browser",
    ...o,
  };
  return { deps, log, calls };
}
const spec = (kinds: string[], autonomy: PipelineSpec["autonomy"] = "auto-safe"): PipelineSpec => ({ kinds, autonomy });
const lastPlan = (log: Array<{ type: string; data: any }>) => [...log].reverse().find((e) => e.type === "plan")!.data.items as Array<{ content: string; status: string }>;
const step = (log: any[], name: RegExp) => lastPlan(log).find((i) => name.test(i.content))?.status;

ok(bumpOf("2.1.0", "2.1.4") === "patch" && bumpOf("2.1.0", "2.2") === "minor" && bumpOf("3.9", "4.0") === "major" && bumpOf("x", "1") === "major", "version bumps");
{
  const p = planPluginUpdates([
    { plugin: "a", name: "A", from: "1.0.0", to: "1.1.0", compatible: true },
    { plugin: "b", name: "B", from: "1.0.0", to: "1.0.1", compatible: true },
    { plugin: "c", name: "C", from: "1.0", to: "2.0", compatible: true },
    { plugin: "d", name: "D", from: "1.0", to: "1.0.1", compatible: false },
    { plugin: "e", name: "Elementor", from: "3.1.0", to: "3.2.0", compatible: true, dbHeavy: true },
    { plugin: "f", name: "Woo", from: "3.1.0", to: "3.1.2", compatible: true, dbHeavy: true },
  ]);
  ok(p.go.map((x) => x.plugin).join() === "b,f,a" && p.wait.map((x) => x.plugin).join() === "c,d,e", "auto-safe updates minor/patch, patches first; major, incompatible and database-changing minor wait");
}

/* the whole thing, not healthy: plugins, check, AI fix, recheck, links, look, report */
{
  const f = fake();
  const r = await runPipeline(spec(["plugin-updates", "health-fix"]), f.deps);
  ok(r.status === "completed", "a normal run completes");
  ok(f.calls.updates.join() === "seo/seo.php", "only the patch update ran; the major one waits");
  ok(/Update Big 3\.9\.0 → 4\.0\.0 \(major update/.test(r.report), "the major update is listed under Needs approval");
  ok(f.calls.agent.length === 1 && /render-blocking/.test(f.calls.agent[0]) && /unused-css/.test(f.calls.agent[0]) && !/tiny/.test(f.calls.agent[0]), "the AI gets the high and medium findings only");
  ok(/Do NOT run health_cycle/.test(f.calls.agent[0]), "and is told the routine rechecks by itself");
  ok(f.calls.speed === 2 && /phone 60 → 62/.test(r.report), "rechecked and compared");
  ok(lastPlan(f.log).every((i) => i.status === "completed"), "every step completed");
  ok(f.log.filter((e) => e.type === "tool_start").length === f.log.filter((e) => e.type === "tool_end").length, "every log line that started ended");
  const order = lastPlan(f.log).map((i) => i.content);
  ok(order.indexOf("Update plugins") < order.indexOf("Run the health check") && order.indexOf("Run the health check") < order.indexOf("Fix important findings (AI)"), "plugins before the health check, the check before the fixes");
  ok(/1 of 2 marked fixed/.test(r.report) && /Fix: Fix unused-css/.test(r.report), "the report counts the marks; an unfixed finding needs approval");
}

/* healthy: no AI, no recheck when nothing changed */
{
  const f = fake({ runs: [run("before", 95, 99, [fix("unused-css", 400)])] });
  const r = await runPipeline(spec(["health-fix"]), f.deps);
  ok(r.status === "completed" && f.calls.agent.length === 0 && f.calls.speed === 1, "healthy (90+): no AI, no recheck");
  ok(step(f.log, /^Fix/) === "cancelled" && step(f.log, /^Recheck/) === "cancelled" && /healthy/.test(r.report), "the skipped steps say so");
}

/* slower after the fixes: undone, raised */
{
  const f = fake({ runs: [run("before", 70, 85), run("after", 60, 84)] });
  const r = await runPipeline(spec(["health-fix"]), f.deps);
  ok(r.status === "failed" && f.calls.reverted === 1 && /^P2: the site is slower/.test(r.error ?? ""), "slower after the fixes: the AI's change is undone and the run asks a person to look (P2)");
}

/* a drop that does not show twice is PageSpeed noise: nothing undone */
{
  const f = fake({ runs: [run("before", 70, 89), run("after", 64, 65), run("again", 71, 88)] });
  const r = await runPipeline(spec(["health-fix"]), f.deps);
  ok(r.status === "completed" && f.calls.reverted === 0 && f.calls.speed === 3 && /phone 70 → 71, desktop 89 → 88/.test(r.report), "slower once, fine on the second recheck: noise, nothing undone");
}

/* slower twice, but the AI only made drafts: the drafts cannot be the cause */
{
  const f = fake({ runs: [run("before", 70, 89), run("after", 60, 65)] });
  f.deps.agent = async () => ({ ok: true, changes: [{ id: "lc_9", title: "Poster image", status: "draft" }] });
  const r = await runPipeline(spec(["health-fix"]), f.deps);
  ok(r.status === "completed" && f.calls.reverted === 0 && /nothing this run changed is live yet/.test(r.report), "slower, drafts only: no undo, a warning instead of a red run");
}

/* a plugin that could not be updated (nothing changed) does not stop the others */
{
  let n = 0;
  const f = fake({
    plugins: async () => ({ canModify: true, outdated: [
      { plugin: "acf/acf.php", name: "ACF", from: "6.8.12", to: "6.8.13", compatible: true },
      { plugin: "seo/seo.php", name: "SEO", from: "2.1.0", to: "2.1.4", compatible: true },
    ] }),
    updatePlugin: async (p) => (++n === 1 ? { ok: false, error: "Could not download the update" } : { ok: true, from: "2.1.0", to: "2.1.4" }),
  });
  const r = await runPipeline(spec(["plugin-updates"]), f.deps);
  ok(r.status === "completed" && n === 2 && /updated SEO/.test(r.report) && /ACF was not updated/.test(r.report), "a harmless update failure: a warning, the next plugin still updates");
}

/* accessibility is not an automatic speed fix */
{
  const withA11y = run("before", 60, 80);
  for (const rep of withA11y.reports) rep.scores.accessibility = 70;
  const f = fake({ runs: [withA11y, run("after", 61, 80)] });
  const r = await runPipeline(spec(["health-fix"]), f.deps);
  ok(f.calls.agent.length === 1 && !/a11y/.test(f.calls.agent[0]) && /accessibility fixes change content/.test(r.report) && /Never change forms/.test(f.calls.agent[0]), "accessibility goes to you, not the AI; the AI is told: speed changes only");
}

/* Livecrafts first: 1.5.1+ updates itself before anything else; older ones are asked for once */
{
  const order: string[] = [];
  const f = fake({ updatePlugin: async (p) => { order.push(p); return { ok: true, from: "1.5.1", to: "1.6.0" }; } });
  f.deps.livecrafts = async () => ({ plugin: "livecrafts/livecrafts.php", version: "1.5.1", latest: "1.6.0" });
  const r = await runPipeline(spec(["health-fix"]), f.deps);
  ok(order[0] === "livecrafts/livecrafts.php" && /Livecrafts:\*\* updated 1\.5\.1 → 1\.6\.0/.test(r.report), "Livecrafts 1.5.1 → 1.6.0 is updated as the first change");
}
{
  const order: string[] = [];
  const f = fake({ updatePlugin: async (p) => { order.push(p); return { ok: true }; } });
  f.deps.livecrafts = async () => ({ plugin: "livecrafts/livecrafts.php", version: "1.2.3", latest: "1.5.1" });
  const r = await runPipeline(spec(["health-fix"]), f.deps);
  ok(!order.includes("livecrafts/livecrafts.php") && r.status === "completed" && /Update Livecrafts 1\.2\.3 → 1\.5\.1 once in wp-admin/.test(r.report), "Livecrafts 1.2.3 cannot update itself: asked for once, the run goes on");
}
{
  const order: string[] = [];
  const f = fake({
    plugins: async () => ({ canModify: true, outdated: [{ plugin: "seo/seo.php", name: "SEO", from: "2.1.0", to: "2.1.4", compatible: true }] }),
    updatePlugin: async (p) => { order.push(p); return p.startsWith("livecrafts") ? { ok: false, rolledBack: true, error: "broke" } : { ok: true }; },
  });
  f.deps.livecrafts = async () => ({ plugin: "livecrafts/livecrafts.php", version: "1.5.1", latest: "1.6.0" });
  const r = await runPipeline(spec(["plugin-updates"]), f.deps);
  ok(r.status === "failed" && !order.includes("seo/seo.php") && /rolled back to 1\.5\.1/.test(r.report), "Livecrafts update rolled back: red run, no other plugin updated");
}
{
  let n = 0;
  const f = fake({
    plugins: async () => ({ canModify: true, outdated: [{ plugin: "acf/acf.php", name: "ACF", from: "6.8.12", to: "6.8.13", compatible: true }] }),
    updatePlugin: async () => (++n === 1 ? { ok: false, error: "ACF was not updated: the server stopped the update before it changed anything." } : { ok: true, to: "6.8.13" }),
  });
  const r = await runPipeline(spec(["plugin-updates"]), f.deps);
  ok(n === 2 && /updated ACF/.test(r.report), "a host time-out before anything changed is tried once more");
}

/* no browser: found at the start, the look is skipped without trying, the AI is told, the run is not red for it */
{
  let looked = 0;
  const f = fake({ runs: [run("before", 60, 80), run("after", 62, 81)] });
  f.deps.browser = async () => { throw new Error("Steel is not running"); };
  f.deps.look = async () => { looked++; return "seen"; };
  const r = await runPipeline(spec(["health-fix"]), f.deps);
  const lookLines = f.log.filter((e) => e.type === "tool_start" && e.data.tool === "look_at_home_page").length;
  ok(r.status === "completed" && looked === 0 && lookLines === 0 && step(f.log, /Check the browser/) === "completed" && step(f.log, /Look at/) === "cancelled" && !f.log.some((e) => e.type === "tool_end" && e.data.ok === false) && /NO browser in this run/.test(f.calls.agent[0]) && /no browser in this run/.test(r.report), "no browser: checked first, look skipped without an error, AI told, run not red");
}
{
  let looked = 0;
  const f = fake();
  f.deps.browser = async () => ({});
  f.deps.look = async () => { looked++; return "the home page opens"; };
  const r = await runPipeline(spec(["health-fix"]), f.deps);
  ok(looked === 1 && /the home page opens/.test(r.report), "browser there: checked first, then the look runs");
}

/* a chat is busy on the site */
{
  const f = fake({ busyChats: () => ["Change the hero title"] });
  const r = await runPipeline(spec(["plugin-updates", "health-fix"]), f.deps);
  ok(r.status === "skipped" && /a chat is changing this site/.test(r.reason ?? "") && !f.calls.updates.length && !f.calls.speed, "a chat busy on the site: skipped, nothing touched");
}

/* the site is down */
{
  const f = fake({ status: 500 });
  const r = await runPipeline(spec(["plugin-updates", "health-fix"]), f.deps);
  ok(r.status === "failed" && /^P1 CRITICAL: the site is down/.test(r.error ?? "") && !f.calls.updates.length, "site down (500): P1, nothing changed");
  const g = fake({ body: "<p>There has been a critical error on this website.</p>" });
  ok((await runPipeline(spec(["health-fix"]), g.deps)).status === "failed", "a PHP critical error page counts as down");
}

/* report only */
{
  const f = fake();
  const r = await runPipeline(spec(["plugin-updates", "health-fix"], "report"), f.deps);
  ok(r.status === "completed" && !f.calls.updates.length && !f.calls.agent.length && /Update SEO/.test(r.report) && /Fix: Fix render-blocking/.test(r.report), "report only: nothing changed, everything listed");
}

/* no browser */
{
  const f = fake({ look: async () => { throw new Error("browserType.connectOverCDP: 502"); } });
  const r = await runPipeline(spec(["health-fix"]), f.deps);
  ok(r.status === "completed" && step(f.log, /^Look/) === "cancelled" && /browser is not available/.test(r.report), "no browser: only the look is skipped, the run completes");
}

/* a plugin update that rolls back */
{
  const f = fake({ updatePlugin: async () => ({ ok: true, rolledBack: true, error: "home page broke" }) });
  const r = await runPipeline(spec(["plugin-updates"]), f.deps);
  ok(r.status === "failed" && /broke the site and was rolled back/.test(r.error ?? ""), "a rolled-back update is reported for a person");
}

/* an old Livecrafts plugin cannot list plugins: a warning, not a failed run */
{
  const f = fake({ plugins: async () => { throw new Error("This needs the Livecrafts plugin 0.19 or newer"); } });
  const r = await runPipeline(spec(["plugin-updates"]), f.deps);
  ok(r.status === "completed" && /Plugins could not be read.*0\.19/.test(r.report), "plugins unreadable (old plugin): the run completes and says why");
}

/* stop */
{
  const ac = new AbortController();
  const f = fake({ signal: ac.signal, updatePlugin: async () => { ac.abort(new Error("Stopped by the person")); return { ok: true, to: "2.1.4" }; } });
  const r = await runPipeline(spec(["plugin-updates", "health-fix"]), f.deps).then(() => "finished", (e) => (e as Error).message);
  ok(r === "Stopped by the person" && f.calls.speed === 0, "Stop ends the run at the next step");
}

/* standard (Phase 1): no AI, no change; prepares the safe updates; a person's Deploy applies them */
{
  const f = fake({ livecrafts: async () => ({ plugin: "livecrafts/livecrafts.php", version: "1.5.1", latest: "1.5.2" }) });
  f.deps.agent = async () => { throw new Error("standard runs must never call the AI"); };
  const r = await runPipeline({ kinds: ["plugin-updates", "health-fix", "blog-draft"], autonomy: "standard", aiTasks: [{ label: "Blog", brief: "x" }] }, f.deps);
  ok(r.status === "completed", "standard: completes");
  ok(f.calls.updates.length === 0, "standard: nothing is updated during the run");
  ok(r.outcome?.ready?.map((x) => x.name).join() === "Livecrafts,SEO" && r.outcome?.ready?.[0].self === true, "standard: Livecrafts and the patch update are ready to deploy");
  ok(r.outcome?.held?.map((x) => x.name).join() === "Big", "standard: the major update is held back");
  ok(r.outcome?.speed?.phone === 60 && r.outcome?.speed?.desktop === 80, "standard: the speed is kept for the deploy's comparison");
  ok(!lastPlan(f.log).some((i) => /\(AI\)/.test(i.content)), "standard: no AI step in the list (fix, blog)");
  ok(/ready to deploy/.test(r.report) && /Held back/.test(r.report), "standard: the report says what is ready and what is held back");
  ok(!!r.outcome?.warnings?.some((w) => /Speed: phone 60/.test(w)), "standard: a slow site is a warning, not a failure");
}
{
  const f = fake({ status: 503 });
  const r = await runPipeline(spec(["plugin-updates"], "standard"), f.deps);
  ok(r.status === "failed" && /P1/.test(r.error ?? "") && !r.outcome?.ready, "standard: a site that is down fails, nothing is prepared");
}
{
  const f = fake({ speedCheck: async () => { throw new Error("PageSpeed quota"); } });
  const r = await runPipeline(spec(["health-fix"], "standard"), f.deps);
  ok(r.status === "completed" && !!r.outcome?.warnings?.some((w) => /speed test did not run/.test(w)), "standard: a speed test that did not run is a warning");
}
{
  const updates = [
    { plugin: "seo/seo.php", name: "SEO", from: "2.1.0", to: "2.1.4" },
    { plugin: "livecrafts/livecrafts.php", name: "Livecrafts", from: "1.5.1", to: "1.5.2", self: true },
  ];
  const f = fake({ runs: [run("after", 61, 82)] });
  const r = await runDeploy({ kinds: ["plugin-updates", "health-fix"], autonomy: "standard", deploy: { updates, before: { phone: 60, desktop: 80 } } }, f.deps);
  ok(r.status === "completed" && f.calls.updates.join() === "livecrafts/livecrafts.php,seo/seo.php", "deploy: Livecrafts first, then the rest");
  ok(f.calls.speed === 1 && /phone 60 → 61/.test(r.report), "deploy: measured again and compared");
  ok(lastPlan(f.log).every((i) => i.status === "completed"), "deploy: every step completed");
}
{
  const f = fake({ runs: [run("after", 60, 80)] });
  f.deps.updatePlugin = async (p) => { f.calls.updates.push(p); return p === "a/a.php" ? { ok: false, rolledBack: true, error: "the site broke" } : { ok: true }; };
  const r = await runDeploy({ kinds: ["plugin-updates"], autonomy: "standard", deploy: { updates: [{ plugin: "a/a.php", name: "A", from: "1.0.0", to: "1.0.1" }, { plugin: "b/b.php", name: "B", from: "1.0.0", to: "1.0.1" }] } }, f.deps);
  ok(r.status === "failed" && f.calls.updates.join() === "a/a.php" && /rolled back/.test(r.error ?? ""), "deploy: an update that broke the site is rolled back and nothing more goes on");
  ok(!!r.outcome?.warnings?.some((w) => /B 1\.0\.0 → 1\.0\.1 was not deployed/.test(w)), "deploy: the update left out is listed");
}
{
  const f = fake({ busyChats: () => ["Edit the footer"] });
  const r = await runDeploy({ kinds: ["plugin-updates"], autonomy: "standard", deploy: { updates: [{ plugin: "a/a.php", name: "A", from: "1", to: "1.1" }] } }, f.deps);
  ok(r.status === "skipped" && f.calls.updates.length === 0 && /Edit the footer/.test(r.reason ?? ""), "deploy: a busy site is skipped, nothing deployed");
}

/* links */
{
  const pages: Record<string, { status: number; html?: string }> = {
    "https://a.example/": { status: 200, html: '<a href="/about">About</a><img src="/img/gone.png"><a href="https://other.example/x">x</a><a href="https://blocked.example/">b</a>' },
    "https://a.example/about": { status: 200, html: '<a href="/missing">m</a>' },
    "https://a.example/img/gone.png": { status: 404 },
    "https://a.example/missing": { status: 410 },
    "https://other.example/x": { status: 200 },
    "https://blocked.example/": { status: 403 },
  };
  const f = (async (u: string) => {
    const p = pages[u] ?? { status: 404 };
    return new Response(p.html ?? "", { status: p.status, headers: { "content-type": p.html ? "text/html" : "image/png" } });
  }) as any;
  const r = await checkLinks("https://a.example/", f, new AbortController().signal);
  ok(r.pages === 2 && r.broken.map((b) => b.url).sort().join() === "https://a.example/img/gone.png,https://a.example/missing", "links: own 404/410 found, a site that refuses robots (403) is not reported");
}

{
  // when a website's job offers Deploy: checks passed with updates ready, and no deploy that went on or is running
  const { readyToDeploy } = await import("../src/board.js");
  const item = { plugin: "seo/seo.php", name: "SEO", from: "1.0", to: "1.1" };
  const base = { siteId: "s", state: "done", outcome: { ready: [item] } } as any;
  const dep = (state: string) => ({ ...base, deploy: { state, updates: [item], startedAt: "" } });
  ok(readyToDeploy(base), "deploy offered: checks passed with an update ready");
  ok(!readyToDeploy({ ...base, outcome: { ready: [] } }) && !readyToDeploy({ ...base, state: "failed" }), "deploy not offered: nothing ready, or the checks failed");
  ok(!readyToDeploy(dep("running")) && !readyToDeploy(dep("deployed")), "deploy not offered while one runs or after it went on");
  ok(readyToDeploy(dep("failed")) && readyToDeploy(dep("skipped")) && readyToDeploy(dep("stopped")), "deploy offered again after a failed, skipped or stopped deploy");
}

console.log(failed ? `\n${failed} FAILED` : "\nall pipeline checks passed"); process.exit(failed ? 1 : 0);
