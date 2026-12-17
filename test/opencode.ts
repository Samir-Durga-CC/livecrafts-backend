/**
 * OpenCode as the chat engine ("opencode:<provider>/<model>"), end to end WITHOUT the opencode binary or a model key:
 *   real JobRunner + HTTP API + MCP endpoint + fake WordPress site, the real @opencode-ai/sdk client,
 *   and a fake OpenCode server (test/fakeOpenCode.ts) whose scripted model calls our MCP endpoint as OpenCode would.
 * Proves: locked-down config, approvals owned by the backend (live approval cards), policy denials, OpenCode's own
 * permission prompts refused, streamed text + usage, Stop, and that a chat's MCP endpoint is bound to its own site.
 *   node --import tsx test/opencode.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-oc-"));
process.env.LC_VERIFY_CHANGES = "0";
delete process.env.LC_API_TOKEN;
const { JsonStore } = await import("../src/store.js");
const { FileStore } = await import("../src/files.js");
const { buildAgent } = await import("../src/agent.js");
const { JobRunner } = await import("../src/jobs.js");
const { createApp } = await import("../src/server.js");
const { openCodeConfig, parseOpenCodeModel, OPENCODE_BUILTINS } = await import("../src/opencode/config.js");
const { decideToolCall } = await import("../src/toolGate.js");
const { scripted, say } = await import("./mockModel.js");
const { startFakeSite } = await import("./fakeSite.js");
const { fakeOpenCode } = await import("./fakeOpenCode.js");

let passed = 0;
const ok = (n: string) => { passed++; console.log("  ✓ " + n); };

const wpFake = await startFakeSite();
const wp = wpFake.s;
const sites = new JsonStore<any>(path.join(process.env.LC_DATA_DIR!, "sites"));
const jobs = new JsonStore<any>(path.join(process.env.LC_DATA_DIR!, "jobs"));
const files = new FileStore();
const runner = new JobRunner(jobs, sites, buildAgent(files, { model: scripted([() => say("(AI SDK path - must not be used)")]) as any, hostinger: null, browser: null }));
const oc = fakeOpenCode();
runner.openCodeHost = oc.host;
const app = createApp(runner, sites, files);
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const api = `http://127.0.0.1:${(app.address() as any).port}`;
const http = (method: string, p: string, body?: unknown) => fetch(api + p, { method, headers: body !== undefined ? { "Content-Type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined })
  .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) as any }));
const added = await http("POST", "/sites", { name: "Aero", url: wpFake.url, username: "admin", appPassword: "abcd efgh" });
assert.equal(added.status, 201);
const site = sites.get(added.body.id)!;
assert.ok(runner.localServerUrl, "the runner knows its own MCP address once the server listens");
const MODEL = "opencode:anthropic/claude-sonnet-5-5";
const heroWrites = () => wp.changes.filter((c: any) => c.target === "field_hero_title").length;

console.log("\n1) the OpenCode config has no hands of its own");
{
  assert.deepEqual(parseOpenCodeModel(MODEL), { providerID: "anthropic", modelID: "claude-sonnet-5-5" });
  assert.throws(() => parseOpenCodeModel("opencode:sonnet"), /provider and a model/);
  const c: any = openCodeConfig({ model: parseOpenCodeModel(MODEL), mcpUrl: "http://127.0.0.1:1/mcp/s?jobId=j", mcpHeaders: { "X-Livecrafts-Internal": "t" }, providerKeys: { anthropic: "k", openai: "" } });
  for (const t of OPENCODE_BUILTINS) { assert.equal(c.tools[t], false, t); assert.equal(c.permission[t], "deny", t); }
  assert.ok(["bash", "edit", "read", "webfetch"].every((t) => (OPENCODE_BUILTINS as readonly string[]).includes(t)));
  assert.equal(c.tools["livecraft_*"], true); assert.equal(c.permission["livecraft_*"], "allow"); assert.equal(c.permission.task, "deny");
  assert.deepEqual(Object.entries(c.permission).filter(([, v]) => v !== "deny").map(([k]) => k), ["todowrite", "todoread", "livecraft_*"]);
  assert.equal(c.tools.todowrite, true); assert.equal(c.tools.todoread, true);
  ok("shell, files, web, LSP and every other built-in are off AND denied; only livecraft_* tools and OpenCode's own todo list are allowed");
  assert.equal(c.mcp.livecraft.type, "remote"); assert.equal(c.mcp.livecraft.oauth, false); assert.equal(c.share, "disabled"); assert.equal(c.autoupdate, false);
  assert.deepEqual(c.provider, { anthropic: { options: { apiKey: "k" } } }); ok("our MCP endpoint is its only tool source; no sharing, no self-update; only configured keys are passed");
}

console.log("\n2) the backend's gate decides (pure)");
{
  const base = { args: {}, siteUrl: site.url, planApproved: false };
  assert.equal(decideToolCall({ ...base, tool: "make_change", mode: "every" }).decision, "ask");
  assert.equal(decideToolCall({ ...base, tool: "make_change", mode: "auto" }).decision, "allow");
  assert.equal(decideToolCall({ ...base, tool: "make_change", mode: "request", planApproved: true }).decision, "allow");
  assert.equal(decideToolCall({ ...base, tool: "get_page_map", mode: "every" }).decision, "allow");
  assert.equal(decideToolCall({ ...base, tool: "browser_eval", args: { script: "document.cookie" }, mode: "auto" }).decision, "deny");
  assert.equal(decideToolCall({ ...base, tool: "browser_click", args: { selector: "#x" }, mode: "every" }).decision, "ask");
  assert.equal(decideToolCall({ ...base, tool: "browser_snapshot", mode: "every" }).decision, "allow");
  ok("writes ask (unless auto / approved plan), reads run, the browser policy decides browser calls; deny holds even in auto");
}

console.log("\n3) a change through OpenCode waits for the person's yes on a normal approval card");
{
  let toolText = "";
  oc.setScript(async (s) => {
    assert.match(s.system, /livecraft_make_change/); assert.match(s.prompt, /change the hero title/);
    await s.call("get_page_map", {});
    toolText = (await s.call("make_change", { kind: "acf.field", target: "field_hero_title", value: "Via OpenCode", reason: "asked" })).text;
    s.say("Changed the hero title to Via OpenCode (draft).");
  });
  const before = heroWrites();
  const job = runner.create(site.id, "change the hero title to Via OpenCode", undefined, [], { approvalMode: "every", model: MODEL, pageUrl: wpFake.url + "/" });
  const w = await runner.waitUntilSettled(job.id);
  assert.equal(w.status, "waiting_approval"); assert.equal(w.pending.length, 1); assert.equal(w.pending[0].toolName, "make_change"); assert.equal(w.pending[0].live, true);
  assert.equal(heroWrites(), before); ok("paused on an approval card while OpenCode's tool call waits; nothing written before the yes");
  const scratch = oc.starts.at(-1)!.directory;
  assert.ok(path.basename(scratch).startsWith("lc-opencode-") && fs.existsSync(scratch) && fs.readdirSync(scratch).length === 0);
  ok("OpenCode works in an empty scratch folder, not the backend's own files");
  runner.respond(job.id, w.pending[0].approvalId, true);
  const done = await runner.waitUntilSettled(job.id);
  assert.equal(done.status, "completed", String(done.error ?? "")); assert.equal(heroWrites(), before + 1); assert.equal(wp.changes.at(-1)!.status, "draft");
  ok("approved → the call continues, the draft is written, the chat completes");
  assert.match(toolText, /"ok": true/); assert.equal(done.result, "Changed the hero title to Via OpenCode (draft).");
  const end: any = done.events.find((e: any) => e.type === "tool_end" && e.data.tool === "make_change");
  assert.ok(end && end.data.ok); assert.equal(done.changes!.at(-1)!.verification!.status, "not_run");
  ok("the tool is recorded once, by our MCP endpoint (timeline + change ledger, verification status not_run with checks off)");
  assert.ok(done.events.some((e: any) => e.type === "approval_response" && e.data.approved === true));
  assert.ok(done.usage && done.usage.input >= 1200 && done.usage.output >= 100); ok("OpenCode's token usage is added to the chat's usage");
  assert.equal(oc.closed, oc.starts.length); assert.ok(!fs.existsSync(oc.starts.at(-1)!.directory)); ok("the OpenCode server is closed and its scratch folder removed after the request");
}

console.log("\n4) a no is a no; a denied browser action never asks; OpenCode's own prompts are refused");
{
  let refused = "";
  oc.setScript(async (s) => { refused = (await s.call("make_change", { kind: "acf.field", target: "field_hero_title", value: "Nope", reason: "x" })).text; s.say("Understood, nothing changed."); });
  const before = heroWrites();
  const job = runner.create(site.id, "change it", undefined, [], { approvalMode: "every", model: MODEL });
  const w = await runner.waitUntilSettled(job.id);
  runner.respond(job.id, w.pending[0].approvalId, false, "not now");
  const done = await runner.waitUntilSettled(job.id);
  assert.equal(done.status, "completed"); assert.equal(heroWrites(), before); assert.match(refused, /did not approve.*not now/);
  ok("denied → the tool does not run, OpenCode is told why, the chat still answers");

  let pw = "";
  oc.setScript(async (s) => { pw = (await s.call("browser_fill", { selector: "#user_pass", value: "hunter2", submit: true, reason: "x" })).text; s.say("Please sign in yourself."); });
  const pj = runner.create(site.id, "log in for me", undefined, [], { approvalMode: "auto", model: MODEL });
  const pd = await runner.waitUntilSettled(pj.id);
  assert.equal(pd.status, "completed"); assert.match(pw, /passwords/); assert.ok(!pd.events.some((e: any) => e.type === "approval_request"));
  ok("a password fill is refused by the browser policy, without an approval card, even in auto mode");

  let reply = "";
  oc.setScript(async (s) => { reply = await s.askPermission("bash"); s.say("No shell here."); });
  const bj = runner.create(site.id, "run ls", undefined, [], { approvalMode: "auto", model: MODEL });
  const bd = await runner.waitUntilSettled(bj.id);
  assert.equal(bd.status, "completed"); assert.equal(reply, "reject"); assert.equal(oc.replies.at(-1)!.reply, "reject");
  assert.ok(bd.events.some((e: any) => e.type === "bg_log" && /refused/.test(String(e.data.message))));
  ok("OpenCode asking for its own tools (bash) is answered reject, and logged");
}

console.log("\n5) Stop while a change waits for approval");
{
  oc.setScript(async (s) => { await s.call("make_change", { kind: "acf.field", target: "field_hero_title", value: "Stopped", reason: "x" }); if (!s.aborted()) s.say("should not get here"); });
  const before = heroWrites();
  const job = runner.create(site.id, "change it", undefined, [], { approvalMode: "every", model: MODEL });
  const w = await runner.waitUntilSettled(job.id);
  assert.equal(w.status, "waiting_approval");
  runner.stop(job.id);
  const done = await new Promise<any>((resolve) => {
    const off = runner.subscribe(job.id, () => { const j = runner.get(job.id)!; if (j.status !== "waiting_approval" && j.status !== "running") { off(); resolve(j); } }, Number.MAX_SAFE_INTEGER);
  });
  assert.equal(done.status, "paused"); assert.equal(heroWrites(), before); assert.deepEqual(done.pending, []);
  assert.ok(oc.aborts.includes("ses_fake1")); ok("Stop: the waiting call is refused, OpenCode's session is aborted, the chat is paused, nothing written");
}

console.log("\n6) a chat's MCP endpoint is bound to that chat's site");
{
  const other = sites.put({ id: "site_other", name: "Other", url: "https://other.example", username: "a", appPassword: "b", createdAt: new Date().toISOString() });
  const job = runner.list().find((j) => j.siteId === site.id)!;
  const r = await fetch(`${api}/mcp/${other.id}?jobId=${job.id}`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  assert.equal(r.status, 404); sites.delete(other.id);
  ok("a chat id used against another site's MCP endpoint is refused");
}

console.log("\n7) the task list card: OpenCode's todos and update_plan; questions on the side while it works");
{
  const steps = (s: string, a: string, b: string) => [{ content: "Read the page", status: s }, { content: "Change the title", status: a }, { content: "Check the draft", status: b }];
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  oc.setScript(async (s) => {
    s.todo(steps("completed", "in_progress", "pending"));
    await s.call("update_plan", { intro: "Changing the hero title", items: steps("completed", "completed", "in_progress") });
    await hold; // still working while the person asks something
    s.todo(steps("completed", "completed", "completed"));
    s.say("Done.");
  });
  const job = runner.create(site.id, "three step job", undefined, [], { approvalMode: "auto", model: MODEL });
  const seen = async (pred: () => boolean) => { for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 25)); assert.ok(pred()); };
  const plans = () => runner.get(job.id)!.events.filter((e: any) => e.type === "plan");
  await seen(() => plans().length >= 2);
  const [first, second] = plans() as any[];
  assert.equal(first.data.source, "opencode"); assert.equal(first.data.items[1].status, "in_progress"); assert.equal(first.data.requestId, 1);
  assert.equal(second.data.source, "agent"); assert.equal(second.data.intro, "Changing the hero title");
  assert.equal(runner.get(job.id)!.plan!.items[2].status, "in_progress");
  ok("OpenCode's todo.updated and update_plan (over MCP) both become the chat's task list, stored on the chat for its request");

  const bg = await http("GET", "/background-tasks");
  const mine = bg.body.jobs.find((j: any) => j.id === job.id);
  assert.ok(mine && mine.plan && mine.plan.items.length === 3 && mine.runStartedAt);
  ok("the background list carries each busy chat's task list and when its run started");

  const asked = await http("POST", `/jobs/${job.id}/ask`, { prompt: "what are you doing now?" });
  assert.equal(asked.status, 202); assert.match(asked.body.id, /^side_/);
  await seen(() => runner.get(job.id)!.events.some((e: any) => e.type === "side_answer" && e.data.id === asked.body.id));
  const q = runner.get(job.id)!.events.find((e: any) => e.type === "side_question")!;
  assert.equal(q.data.text, "what are you doing now?");
  assert.equal(runner.get(job.id)!.status, "running");
  ok("a question while it works is taken (202) and answered on the side; the run is not stopped");

  release();
  const w = await runner.waitUntilSettled(job.id);
  assert.equal(w.status, "completed"); assert.equal(w.plan!.items.every((i: any) => i.status === "completed"), true);
  assert.ok(!w.messages.some((m: any) => JSON.stringify(m.content).includes("what are you doing now?")), "the side question never enters the run's conversation");
  const late = await http("POST", `/jobs/${job.id}/ask`, { prompt: "and now?" });
  assert.equal(late.status, 409);
  ok("the list ends all done; the side question stayed out of the conversation; asking on the side when idle is refused (send it normally)");
}

console.log("\n7b) side answers name the running step and its input; \"just do X\" offers Stop and do this now, which corrects the request");
{
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  oc.setScript(async (s) => {
    if (/CORRECTED/.test(s.prompt)) { s.say("Cloning now."); return; }
    s.todo([{ content: "Study the reference", status: "in_progress" }]);
    await hold;
    s.say("Studied.");
  });
  const job = runner.create(site.id, "clone https://stayflh.com/", undefined, [], { approvalMode: "auto", model: MODEL });
  const seen = async (pred: () => boolean) => { for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 25)); assert.ok(pred()); };
  await seen(() => runner.get(job.id)!.status === "running" && !!runner.get(job.id)!.plan);
  const asked = await http("POST", `/jobs/${job.id}/ask`, { prompt: "just start cloning from whatever you have" });
  assert.equal(asked.status, 202);
  await seen(() => runner.get(job.id)!.events.some((e: any) => e.type === "side_answer" && e.data.id === asked.body.id));
  const answer = runner.get(job.id)!.events.find((e: any) => e.type === "side_answer" && e.data.id === asked.body.id)!;
  assert.equal(answer.data.steer, true); assert.doesNotMatch(String(answer.data.text ?? ""), /\[\[STEER\]\]/);
  const plain = await http("POST", `/jobs/${job.id}/ask`, { prompt: "how long will it take?" });
  await seen(() => runner.get(job.id)!.events.some((e: any) => e.type === "side_answer" && e.data.id === plain.body.id));
  assert.equal(runner.get(job.id)!.events.find((e: any) => e.type === "side_answer" && e.data.id === plain.body.id)!.data.steer, false);
  ok("an order while it works is answered with the steer flag; a plain question is not");

  const steered = await http("POST", `/jobs/${job.id}/steer`, { prompt: "just start cloning from whatever you have" });
  assert.equal(steered.status, 200, JSON.stringify(steered.body));
  release();
  const w = await runner.waitUntilSettled(job.id);
  assert.equal(w.status, "completed");
  assert.ok(w.messages.some((m: any) => JSON.stringify(m.content).includes("CORRECTED my request") && JSON.stringify(m.content).includes("just start cloning")));
  const none = await http("POST", `/jobs/${job.id}/steer`, { prompt: "" });
  assert.equal(none.status, 400);
  ok("Stop and do this now stops the run and sends the words as the corrected request; an empty one is refused");
}

console.log("\n8) two chats on one site: each knows what the other is doing; the same field changed twice is flagged in both");
{
  let releaseA!: () => void;
  const holdA = new Promise<void>((r) => { releaseA = r; });
  let systemB = "";
  oc.setScript(async (s) => {
    if (/chat A/.test(s.prompt)) {
      s.todo([{ content: "Change the hero title", status: "in_progress" }]);
      await s.call("make_change", { kind: "acf.field", target: "field_hero_title", value: "From chat A", reason: "asked" });
      await holdA; // A is still busy while B works
      s.say("A done.");
    } else {
      systemB = s.system;
      await s.call("make_change", { kind: "acf.field", target: "field_hero_title", value: "From chat B", reason: "asked" });
      s.say("B done.");
    }
  });
  const a = runner.create(site.id, "chat A: change the hero title", undefined, [], { approvalMode: "auto", model: MODEL, pageUrl: wpFake.url + "/" });
  const seen = async (pred: () => boolean) => { for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 25)); assert.ok(pred()); };
  await seen(() => (runner.get(a.id)!.changes ?? []).length > 0);
  const b = runner.create(site.id, "chat B: also change the hero title", undefined, [], { approvalMode: "auto", model: MODEL, pageUrl: wpFake.url + "/" });
  const wb = await runner.waitUntilSettled(b.id);
  assert.equal(wb.status, "completed", String(wb.error ?? ""));
  assert.match(systemB, /OTHER CHATS WORKING ON THIS SITE RIGHT NOW/); assert.match(systemB, /chat A: change the hero title/); assert.match(systemB, /Change the hero title/);
  ok("a chat that starts while another works on the same site is told what that chat is on and what it changed");
  const ob: any = wb.events.find((e: any) => e.type === "overlap");
  assert.ok(ob, "chat B is warned"); assert.equal(ob.data.otherJobId, a.id);
  await seen(() => runner.get(a.id)!.events.some((e: any) => e.type === "overlap" && e.data.otherJobId === b.id));
  ok("the same field changed by both chats is flagged in both, naming the other chat");
  releaseA();
  const wa = await runner.waitUntilSettled(a.id);
  assert.equal(wa.status, "completed");
  assert.deepEqual(runner.othersOnSite(wa), []); ok("once both are done, nothing is reported as running on the site");
}

console.log("\n9) a server with no local http address (Hostinger listens on a socket file)");
{
  const { secrets } = await import("../src/secrets.js");
  const keepUrl = runner.localServerUrl, keepHost = runner.openCodeHost, realFetch = globalThis.fetch;
  runner.localServerUrl = "";
  const local = runner.create(site.id, "local mode", undefined, [], { approvalMode: "auto", model: MODEL });
  const l = await runner.waitUntilSettled(local.id);
  assert.match(l.error ?? "", /not listening yet/); ok("local OpenCode still needs the local address");
  // In a sandbox OpenCode calls back at the public https address: the local one does not matter.
  secrets.setShellSandboxSettings({ railwayToken: "t", railwayTokenKind: "project", railwayEnvironmentId: "e", publicUrl: "https://staging.example.test" });
  runner.openCodeHost = undefined;
  globalThis.fetch = (async (u: any, i?: any) => String(u).startsWith(api) ? realFetch(u, i) : Promise.reject(new Error("railway is unreachable in this test"))) as typeof fetch;
  try {
    const boxed = runner.create(site.id, "sandbox mode", undefined, [], { approvalMode: "auto", model: MODEL });
    const b = await Promise.race([runner.waitUntilSettled(boxed.id), new Promise<any>((r) => setTimeout(() => r(runner.get(boxed.id)), 20_000))]);
    assert.doesNotMatch(b.error ?? "", /not listening yet/); ok("a sandbox chat starts without the local address (it went on to reach Railway)");
    runner.stop?.(boxed.id);
  } finally {
    globalThis.fetch = realFetch; runner.localServerUrl = keepUrl; runner.openCodeHost = keepHost;
    secrets.setShellSandboxSettings({ railwayToken: "", railwayEnvironmentId: "", publicUrl: "" });
  }
}

console.log(`\nALL GOOD: ${passed} OpenCode checks passed.\n`);
app.close(); wpFake.close();
process.exit(0);
