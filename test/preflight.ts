/**
 * Preflight before an Automation routine starts its sites: the AI agent and the browser must be there.
 * Missing one: every site is "skipped" with the reason and no session starts. Both there: the sites are queued.
 * Fake checks only (no model, no browser); the board has no runner, so nothing really runs.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "lc-preflight-"));
process.env.LC_DATA_DIR = data;

const { runPreflight, modelToTest } = await import("../src/preflight.js");
const { Autopilot, needsYou, buildDigest, agentsToTry, approvalModeOf } = await import("../src/autopilot.js");
const { decideToolCall } = await import("../src/toolGate.js");
const { board, statusOf } = await import("../src/board.js");

let failed = 0;
const ok = (c: unknown, w: string) => { console.log(`  ${c ? "ok " : "FAIL"} ${w}`); if (!c) failed++; };
const noWait = async () => {};
const modelOk = async () => ({ ok: true, reply: "OK" });
const modelBad = async () => ({ ok: false, error: "The provider rejected the API key." });
const browserOk = async () => ({});
const browserBad = async () => { throw new Error("browserType.connectOverCDP: WebSocket error: wss://steel.example/ 502 Bad Gateway\n  at stack"); };

/* the checks on their own */
{
  const r = await runPreflight({ testModel: modelOk, openBrowser: browserOk, sleep: noWait }, { models: ["openai:gpt-5.5"] });
  ok(r.status === "passed" && r.checks.length === 2 && r.checks.every((c) => c.ok) && !r.summary, "both there: passed");
}
{
  let tries = 0;
  const r = await runPreflight({ testModel: modelOk, openBrowser: async () => { if (++tries < 2) throw new Error("502"); }, sleep: noWait }, { models: ["openai:gpt-5.5"] });
  ok(r.status === "passed" && r.checks.find((c) => c.id === "browser")?.attempts === 2, "a flaky browser gets a second try");
}
{
  const r = await runPreflight({ testModel: modelOk, openBrowser: browserBad, sleep: noWait }, { models: ["openai:gpt-5.5"], attempts: 3 });
  const b = r.checks.find((c) => c.id === "browser")!;
  ok(r.status === "failed" && !b.ok && b.attempts === 3 && b.detail.includes("502 Bad Gateway") && !b.detail.includes("at stack") && !!b.fix, "browser down: failed, first line of the error, a fix");
  ok(r.summary?.startsWith("Skipped: Browser not available") === true, "summary names the browser");
}
{
  const r = await runPreflight({ testModel: modelBad, openBrowser: browserOk, sleep: noWait }, { models: ["openai:gpt-5.5"] });
  ok(r.status === "failed" && r.checks.find((c) => c.id === "agent")?.detail === "openai:gpt-5.5: The provider rejected the API key.", "agent missing: failed with the provider's reason");
}
{
  // no API key, but Claude Code answers through its CLI: the routine runs on it
  const tried: string[] = [];
  const r = await runPreflight({ testModel: async (m) => { tried.push(m); return m.startsWith("claudecli:") ? { ok: true } : { ok: false, error: "No API key for OpenAI." }; }, openBrowser: browserOk, sleep: noWait },
    { models: agentsToTry("openai:gpt-5.5") });
  ok(r.status === "passed" && r.model === "claudecli:sonnet" && tried.join() === "openai:gpt-5.5,claudecli:sonnet", "no key: falls back to Claude Code CLI and uses it");
  ok(/Claude Code \(sonnet\) answered/.test(r.checks[0].detail), "says which agent answered");
  const none = await runPreflight({ testModel: modelBad, openBrowser: browserOk, sleep: noWait }, { models: agentsToTry("openai:gpt-5.5"), attempts: 1 });
  ok(none.status === "failed" && /Claude Code.*Codex/.test(none.checks[0].detail) && /claude auth login/.test(none.checks[0].fix ?? ""), "no agent at all: every one tried is named, with how to sign in");
}
ok(agentsToTry("claudecli:opus").join() === "claudecli:opus,codexcli:default" && agentsToTry("codexcli:gpt-5.5").join() === "codexcli:gpt-5.5,claudecli:sonnet", "a CLI routine model is not tried twice");

/* background modes never wait */
{
  const g = (mode: any, tool: string, args: any = {}) => decideToolCall({ tool, args, siteUrl: "https://a.example", mode, planApproved: false }).decision;
  ok(g("safe", "update_plugins") === "allow" && g("safe", "make_change") === "allow" && g("safe", "optimize_image") === "allow", "auto-safe: safe changes run without asking");
  ok(g("safe", "edit_file") === "deny" && g("safe", "deploy_site") === "deny" && g("safe", "install_plugin") === "deny", "auto-safe: other changes are refused, not asked");
  ok(g("report", "update_plugins") === "deny" && g("report", "make_change") === "deny", "report only: every change refused");
  ok(g("safe", "site_health") === "allow" && g("report", "site_health") === "allow", "reads always run");
  ok(g("every", "update_plugins") === "ask", "a chat still asks");
  ok(approvalModeOf("auto-safe") === "safe" && approvalModeOf("report") === "report" && approvalModeOf("ask") === "every", "routine autonomy maps to the modes");
}
{
  const r = await runPreflight({ testModel: () => new Promise(() => {}), openBrowser: browserOk, sleep: noWait }, { models: ["openai:gpt-5.5"], attempts: 1, timeoutMs: 30 });
  ok(r.status === "failed" && /did not answer within/.test(r.checks[0].detail), "a model that hangs times out");
}
ok(modelToTest("opencode:openai/gpt-5.5") === "openai:gpt-5.5" && modelToTest("anthropic:claude-sonnet-5-5") === "anthropic:claude-sonnet-5-5", "opencode models are tested on their provider");

/* a routine run (a board with two fake sites; its fake runner never runs anything) */
let made = 0;
board.attach({ get: () => undefined, stop: () => {}, create: () => ({ id: `job_fake_${++made}` }) } as any,
  { get: (id: string) => (id.startsWith("site_") ? { id, name: id, url: `https://${id}.example` } : undefined) } as any);
const who = { id: "_root", name: "Test" };
const routine = (ap: InstanceType<typeof Autopilot>) => ap.create({ kinds: ["health-fix", "broken-links"], siteIds: ["site_a", "site_b"], every: "weekly", day: 3, time: "12:00", autonomy: "auto-safe" });

{
  const ap = new Autopilot(path.join(data, "ap-bad"), { testModel: modelBad, openBrowser: browserBad, sleep: noWait });
  const r = routine(ap);
  const t = ap.run(r.id, who);
  ok(t.preflight?.status === "checking" && t.runs.every((x) => x.state === "todo"), "run now: checking first, nothing queued yet");
  await ap.checking.get(t.id);
  const after = board.get(t.id)!;
  ok(after.runs.every((x) => x.state === "skipped" && /AI agent not available/.test(x.error ?? "") && !x.jobId), "no AI agent: every site skipped with the reason, no session");
  ok(after.preflight?.status === "failed" && statusOf(after) === "review", "task shows the failed checks and sits in Needs you");
  ok(ap.get(r.id)?.lastPreflight?.status === "failed", "the routine remembers the last preflight");
  const n = needsYou([after]);
  ok(n.skipped.length === 1 && n.skipped[0].siteIds.length === 2 && n.escalations.length === 0, "needs-you lists it as skipped, not as an escalation");
  ok(buildDigest([after], (id) => id).counts.skipped === 2, "digest counts skipped sites");
  // fixed: starting the same task again queues the skipped sites
  const again = board.start(after.id, who);
  ok(again.runs.every((x) => x.state === "queued"), "a skipped site can be started again");
  board.stop(after.id);
}
{
  const ap = new Autopilot(path.join(data, "ap-good"), { testModel: modelOk, openBrowser: browserOk, sleep: noWait });
  const r = routine(ap);
  const t = ap.run(r.id, who);
  await ap.checking.get(t.id);
  const after = board.get(t.id)!;
  ok(after.preflight?.status === "passed" && after.runs.every((x) => x.state === "queued"), "both there: the sites are queued");
  board.stop(after.id);
}
{
  // an auto-safe routine runs as fixed steps: the browser is only its last look, so a missing browser is a warning
  const ap = new Autopilot(path.join(data, "ap-nobrowser"), { testModel: modelOk, openBrowser: browserBad, sleep: noWait });
  const r = routine(ap);
  const t = ap.run(r.id, who);
  await ap.checking.get(t.id);
  const after = board.get(t.id)!;
  const b = after.preflight?.checks.find((c) => c.id === "browser");
  ok(after.preflight?.status === "passed" && b && !b.ok && /runs without it/.test(b.detail), "pipeline routine, browser down: passes with a warning on the browser check");
  ok(!!after.pipeline && after.pipeline.kinds.join() === "health-fix,broken-links", "the task carries its pipeline");
  board.stop(after.id);
}
{
  const { pipelineOf } = await import("../src/autopilot.js");
  ok(!pipelineOf({ kind: "health-fix", autonomy: "ask" }) && pipelineOf({ kind: "blog-draft", autonomy: "auto-safe" })?.aiTasks?.[0].label === "Blog draft", "'ask' routines stay one AI session; AI-by-nature tasks become AI steps");
}
{
  // staging runs two server processes on one data folder: a due routine starts once, not twice
  const dir = path.join(data, "ap-two");
  const one = new Autopilot(dir, { testModel: modelOk, openBrowser: browserBad, sleep: noWait });
  const two = new Autopilot(dir, { testModel: modelOk, openBrowser: browserBad, sleep: noWait });
  const r = routine(one);
  const later = new Date(Date.parse(r.nextRunAt) + 1000);
  const ran = [...one.tick(later), ...two.tick(later)];
  ok(ran.length === 1, "two processes, one due routine: it runs once");
  await Promise.all([...one.checking.values(), ...two.checking.values()]);
  ok(one.tick(later).length === 0 && two.tick(later).length === 0, "and not again at the same time");
}

fs.rmSync(data, { recursive: true, force: true });
console.log(failed ? `\n${failed} FAILED` : "\nall preflight checks passed"); process.exit(failed ? 1 : 0);
