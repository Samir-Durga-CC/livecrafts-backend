/**
 * The central agent (src/centralAgent.ts): one conversation over every website. It reads (websites, threads, Automation,
 * tickets) and hands work to site sessions; it never gets a site's editing tools.
 *   - a central session has no website and only the central tools
 *   - status questions are answered from the tools
 *   - a fan-out starts one thread per website: started / skipped (does not answer) / queued (busy site)
 *   - a queued thread starts when the busy one settles; stopping it while it waits never leaves a stale stop behind
 *   - with "ask before every change" the hand-over waits for the person's yes
 *   - message_thread adds to an existing thread; Automation runs and the central session are refused
 *   - the busy-site rule (JobRunner.busyOn): waiting work lines up; a person's chat never waits; approvals block nothing
 * Run:  node --import tsx test/central-agent.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-central-"));
process.env.LC_VERIFY_CHANGES = "0";
const { JsonStore } = await import("../src/store.js");
const { FileStore } = await import("../src/files.js");
const { buildAgent } = await import("../src/agent.js");
const { JobRunner } = await import("../src/jobs.js");
const { centralKit, ago, scheduleText, kindsIn } = await import("../src/centralAgent.js");
const { autopilot } = await import("../src/autopilot.js");
const { defaultSpeedRuns } = await import("../src/pagespeed.js");
const { board } = await import("../src/board.js");
const { call, say, mockModel } = await import("./mockModel.js");
const { startFakeSite } = await import("./fakeSite.js");

const fake = await startFakeSite();
const dir = process.env.LC_DATA_DIR!;
const sites = new JsonStore<any>(path.join(dir, "sites"));
const jobs = new JsonStore<any>(path.join(dir, "jobs"));
const at = new Date().toISOString();
for (const [id, name] of [["site_a", "Northwind Coffee"], ["site_b", "Lumen Kids"], ["site_c", "Studio Forma"]])
  sites.put({ id, name, url: `${fake.url}/${id}`, username: "admin", appPassword: "x y z", createdAt: at });
// Studio Forma has a session busy on it (a person's chat): new work there must wait behind it.
jobs.put({ id: "job_busy", siteId: "site_c", prompt: "rework the footer", title: "Footer rework", status: "running", messages: [{ role: "user", content: "rework the footer" }],
  pending: [], events: [], changes: [], createdAt: at, updatedAt: at, approvalMode: "auto", requestSeq: 1 });

const isCentral = (prompt: any[]) => prompt.some((m) => m.role === "system" && String(m.content).includes("DORA's central agent"));
const lastUser = (prompt: any[]) => { const m = [...prompt].reverse().find((x) => x.role === "user"); return typeof m?.content === "string" ? m.content : (m?.content ?? []).map((p: any) => p.text ?? "").join(" "); };
const toolsAfterUser = (prompt: any) => prompt.slice(prompt.findLastIndex((m: any) => m.role === "user")).filter((m: any) => m.role === "tool").flatMap((m: any) => m.content);
let centralTools: string[] = [];

const model = mockModel(async ({ prompt, tools }: any) => {
  if (!isCentral(prompt)) return say("Footer updated on this website."); // a site thread
  centralTools = (tools ?? []).map((t: any) => t.name);
  const user = lastUser(prompt);
  const done = toolsAfterUser(prompt);
  if (/needs me/i.test(user)) {
    const r = done.find((c: any) => c.toolName === "list_websites");
    if (!r) return call("list_websites", { include_connection: true });
    const v = r.output?.value ?? r.output;
    return say(`You have ${v.count} websites; ${v.websites.filter((w: any) => /does not answer/.test(w.connection)).map((w: any) => w.name).join(", ")} does not answer.`);
  }
  if (/footer/i.test(user)) {
    if (!done.some((c: any) => c.toolName === "start_site_threads")) return call("start_site_threads", { reason: "Footer year", threads: [
      { website: "Northwind Coffee", instruction: "Change the footer year to 2027." },
      { website: "lumen kids", instruction: "Change the footer year to 2027." },
      { website: "Studio Forma", instruction: "Change the footer year to 2027." },
    ] });
    return say("Started on Northwind Coffee, queued on Studio Forma, skipped Lumen Kids.");
  }
  if (/also/i.test(user)) {
    const target = /thread (job_\w+)/.exec(user)?.[1];
    if (!done.some((c: any) => c.toolName === "message_thread")) return call("message_thread", { thread_id: target, message: "Also add the privacy link." });
    return say("Sent.");
  }
  if (/tickets/i.test(user)) {
    if (!done.some((c: any) => c.toolName === "tickets")) return call("tickets", { kind: "support" });
    return say("One support ticket.");
  }
  return say("Ok.");
});

const runner = new JobRunner(jobs, sites, buildAgent(new FileStore(), { model, hostinger: null, browser: null }));
const kit = centralKit({ runner, sites, speed: defaultSpeedRuns(),
  check: async (s) => s.id === "site_b" ? { ok: false, ms: 3, error: "connect ECONNREFUSED", checkedAt: at } : { ok: true, ms: 12, checkedAt: at } });
runner.central = (job) => kit.forRun(job);
board.attach(runner, sites);

const settle = async (id: string, want: string[] = ["completed", "failed", "waiting_approval", "paused"]) => {
  for (let i = 0; i < 200; i++) { const j = jobs.get(id); if (want.includes(j?.status)) return j; await new Promise((r) => setTimeout(r, 25)); }
  throw new Error(`${id} stayed ${jobs.get(id)?.status}`);
};
const toolEnd = (id: string, tool: string) => jobs.get(id).events.find((e: any) => e.type === "tool_end" && e.data.tool === tool)?.data;
let n = 0;
const ok = (what: string) => console.log(`  ✓ ${what}`);

// 1 · a central session: no website, only the central tools, answers from them
const c1 = runner.create("", "What needs me today?", undefined, [], { scope: "workspace", approvalMode: "auto" });
assert.equal(c1.scope, "workspace"); assert.equal(c1.siteId, "");
await settle(c1.id);
assert.equal(jobs.get(c1.id).status, "completed");
assert.ok(!sites.list().some((s: any) => s.name === "Untitled"), "no sandbox website is made for a central session");
for (const t of ["list_websites", "website_status", "list_threads", "thread_status", "automation_status", "tickets", "start_site_threads", "message_thread"]) assert.ok(centralTools.includes(t), `has ${t}`);
for (const t of ["make_change", "edit_file", "update_plugin", "read_page"]) assert.ok(!centralTools.includes(t), `no site tool ${t}`);
assert.match(jobs.get(c1.id).result, /3 websites; Lumen Kids does not answer/);
n++; ok("a central session has no website, only read-and-delegate tools, and answers from them");

// 2 · fan-out: started / skipped (down) / queued (busy site)
runner.continue(c1.id, "Update the footer to 2027 on every site.");
await settle(c1.id);
const fan = toolEnd(c1.id, "start_site_threads");
assert.ok(fan?.ok, "the hand-over ran");
const byName = Object.fromEntries(fan.ui.threads.map((t: any) => [t.website, t]));
assert.equal(byName["Northwind Coffee"].state, "started");
assert.equal(byName["Lumen Kids"].state, "skipped"); assert.match(byName["Lumen Kids"].reason, /does not answer/);
assert.equal(byName["Studio Forma"].state, "queued"); assert.equal(byName["Studio Forma"].waiting_for.thread_id, "job_busy");
const childA = jobs.get(byName["Northwind Coffee"].thread_id);
assert.equal(childA.parentJobId, c1.id); assert.equal(childA.siteId, "site_a"); assert.equal(childA.approvalMode, "auto");
assert.ok(childA.messages[0].content.includes("Handed to you by DORA's central agent"), "the thread knows who handed it over");
await settle(childA.id);
assert.equal(jobs.get(childA.id).status, "completed");
n++; ok("one thread per website: started, skipped when the site does not answer, queued behind a busy session");

// 3 · the queued thread starts once the busy session settles
const childC = byName["Studio Forma"].thread_id;
assert.equal(jobs.get(childC).status, "queued"); assert.equal(jobs.get(childC).waitingFor, "job_busy");
await new Promise((r) => setTimeout(r, 150));
assert.equal(jobs.get(childC).status, "queued", "still waiting while the other session works");
runner.stop("job_busy"); // the person stops the other chat: it settles as paused
await settle(childC);
assert.equal(jobs.get(childC).status, "completed"); assert.equal(jobs.get(childC).waitingFor, undefined);
n++; ok("a queued thread starts when the session it waits for settles");

// 4 · stopping a thread while it waits: paused, and its next run is not paused by a stale stop
jobs.put({ ...jobs.get("job_busy"), id: "job_busy2", status: "running" });
const waiting = runner.create("site_c", "Swap the hero image.", undefined, [], { after: "job_busy2", approvalMode: "auto" });
assert.equal(waiting.waitingFor, "job_busy2");
runner.stop(waiting.id);
assert.equal(jobs.get(waiting.id).status, "paused");
runner.stop("job_busy2");
await new Promise((r) => setTimeout(r, 100));
assert.equal(jobs.get(waiting.id).status, "paused", "a stopped thread does not start when the other one settles");
runner.continue(waiting.id, "Go ahead now.");
await settle(waiting.id);
assert.equal(jobs.get(waiting.id).status, "completed", "its next run is not stopped by a leftover flag");
n++; ok("stopping a waiting thread pauses it; it never starts by itself and runs normally later");

// 5 · "ask before every change": the hand-over waits for the person
const c2 = runner.create("", "Update the footer to 2027 on every site.", undefined, [], { scope: "workspace", approvalMode: "every" });
const w = await settle(c2.id);
assert.equal(w.status, "waiting_approval");
assert.equal(w.pending[0].toolName, "start_site_threads");
assert.equal(w.pending[0].input.threads.length, 3);
const before = jobs.list().filter((j: any) => j.parentJobId === c2.id).length;
assert.equal(before, 0, "nothing starts before the yes");
runner.respond(c2.id, w.pending[0].approvalId, true);
await settle(c2.id, ["completed", "failed"]);
const kids = jobs.list().filter((j: any) => j.parentJobId === c2.id);
assert.equal(kids.length, 2, "two threads after the yes (one website does not answer)");
assert.ok(kids.every((k: any) => k.approvalMode === "every"), "threads keep the person's stricter mode");
n++; ok("with ask-before-every-change the threads wait for the person's yes and keep that mode");

// 6 · message_thread: a follow-up to a thread; not to the central session or an Automation run
for (const k of kids) await settle(k.id);
runner.continue(c1.id, `also add the privacy link to thread ${childA.id}`);
await settle(c1.id);
const m = toolEnd(c1.id, "message_thread");
assert.ok(m.ok); assert.equal(m.ui.threadId, childA.id); assert.equal(m.ui.state, "sent");
await settle(childA.id);
assert.equal(jobs.get(childA.id).requestSeq, 2);
const tools = kit.toolsFor(jobs.get(c1.id)) as any;
assert.equal((await tools.message_thread.execute({ thread_id: c1.id, message: "hi" }, {} as any)).ok, false);
jobs.put({ ...jobs.get(childA.id), id: "job_run", origin: { kind: "automation", taskId: "t", taskKey: "LC-1", title: "Weekly" } });
assert.equal((await tools.message_thread.execute({ thread_id: "job_run", message: "hi" }, {} as any)).ok, false);
n++; ok("message_thread continues a thread; the central session and Automation runs are refused");

// 7 · reads: threads, one website, tickets, Automation
const lt = await tools.list_threads.execute({ started_here: true }, {} as any);
assert.ok(lt.threads.length >= 2 && lt.threads.every((t: any) => t.started_here));
const ws = await tools.website_status.execute({ website: "northwind" }, {} as any);
assert.equal(ws.website.name, "Northwind Coffee"); assert.equal(ws.connection.answers, true); assert.ok(ws.projects.some((p: any) => p.default));
const amb = await tools.website_status.execute({ website: "nowhere" }, {} as any);
assert.equal(amb.ok, false); assert.match(amb.error, /No website called/);
board.create({ title: "Contact form sends nothing", labels: ["support"], siteIds: ["site_a"] }, { id: "_root", name: "Root" });
runner.continue(c1.id, "any open tickets?");
await settle(c1.id);
const tk = toolEnd(c1.id, "tickets");
assert.ok(tk.ok);
const tkOut = (await tools.tickets.execute({ kind: "support" }, {} as any));
assert.equal(tkOut.total, 1); assert.equal(tkOut.tickets[0].websites[0].website, "Northwind Coffee");
assert.equal((await tools.automation_status.execute({}, {} as any)).count, 0);
const ts = await tools.thread_status.execute({ thread_id: childA.id }, {} as any);
assert.equal(ts.website, "Northwind Coffee"); assert.equal(ts.status, "done");
n++; ok("threads, one website, tickets and Automation are read from the real stores");

// 8 · the instructions carry the workspace and the mode; small helpers
const kitRun = await kit.forRun(jobs.get(c2.id));
assert.match(kitRun.brief, /Websites \(3\):/); assert.match(kitRun.brief, /Ask before every change/);
assert.equal(scheduleText({ every: "weekly", day: 1, time: "09:00" }), "every Monday at 09:00");
assert.equal(ago(new Date(Date.now() - 5 * 60_000).toISOString()), "5 min ago");
assert.equal(ago(new Date(Date.now() + 2 * 3600_000).toISOString()), "in 2 h");
n++; ok("instructions carry the workspace picture and the approval mode");

// 9 · the busy-site rule ("people first"): waiting work forms a line behind a busy site, re-checks when its turn
//     comes, never waits for a session that only waits for an approval; a person's own chat never waits
const tick = (ms = 6) => new Promise((r) => setTimeout(r, ms));
const fakeOn = (id: string, title: string, status = "running") => {
  const t = new Date().toISOString();
  jobs.put({ id, siteId: "site_a", prompt: title, title, status, messages: [{ role: "user", content: title }], pending: [], events: [], changes: [], createdAt: t, updatedAt: t, approvalMode: "auto", requestSeq: 1 });
};
fakeOn("job_person1", "Hero rework"); await tick();
const w1 = runner.create("site_a", "Draft the weekly blog post", undefined, [], { approvalMode: "auto", waitIfBusy: true }); await tick();
const w2 = runner.create("site_a", "Add the privacy link", undefined, [], { approvalMode: "auto", waitIfBusy: true }); await tick();
assert.equal(w1.waitingFor, "job_person1");
assert.equal(w2.waitingFor, w1.id, "the second waits behind the first: a line, not both at once");
const mine = runner.create("site_a", "Change the heading", undefined, [], { approvalMode: "auto" });
assert.equal(mine.waitingFor, undefined, "a person's chat starts at once");
await settle(mine.id);
assert.equal(jobs.get(w1.id).status, "queued"); assert.equal(jobs.get(w2.id).status, "queued");
fakeOn("job_person2", "Menu fix"); // someone starts other work on the site while the line waits
runner.stop("job_person1");
await tick(60);
assert.equal(jobs.get(w1.id).status, "queued"); assert.equal(jobs.get(w1.id).waitingFor, "job_person2", "it waits for the chat started meanwhile");
assert.equal(jobs.get(w2.id).waitingFor, w1.id);
runner.stop("job_person2");
await settle(w1.id); await settle(w2.id);
const firstRun = (id: string) => jobs.get(id).events.find((e: any) => e.type === "status" && e.data.status === "running")?.ts;
const doneAt = (id: string) => [...jobs.get(id).events].reverse().find((e: any) => e.type === "status" && e.data.status === "completed")?.ts;
assert.equal(jobs.get(w1.id).status, "completed"); assert.equal(jobs.get(w2.id).status, "completed");
assert.ok(firstRun(w2.id) >= doneAt(w1.id), "the second started only after the first finished");
fakeOn("job_asking", "Needs an OK", "waiting_approval"); await tick();
const w3 = runner.create("site_a", "Fix the contact form", undefined, [], { approvalMode: "auto", waitIfBusy: true });
assert.equal(w3.waitingFor, undefined, "a session waiting for an approval blocks nothing");
await settle(w3.id);
// an AI-session board run (an "Ask" routine, a Tasks run) waits its turn the same way
fakeOn("job_person3", "Gallery rework"); await tick();
const task = board.create({ title: "Check the gallery", siteIds: ["site_a"] }, { id: "_root", name: "Root" });
board.start(task.id, { id: "_root", name: "Root" });
await tick(60);
const runJob = jobs.get(board.get(task.id)!.runs[0].jobId!);
assert.equal(runJob.status, "queued"); assert.equal(runJob.waitingFor, "job_person3");
runner.stop("job_person3");
await settle(runJob.id);
n++; ok("busy-site rule: waiting work lines up and re-checks, approvals block nothing, a person's chat never waits, board runs wait too");

// 10 · Automation already doing the same kind of work: DORA's brief lists it and a hand-over names it
assert.deepEqual(kindsIn("Write a blog post about winter drinks"), ["blog-draft"]);
assert.deepEqual(kindsIn("Update the plugins"), ["plugin-updates"]);
assert.deepEqual(kindsIn("Change the footer year to 2027"), []);
const weekly = autopilot.create({ name: "Weekly blog", kind: "blog-draft", siteIds: ["site_a"], every: "weekly", day: 5, time: "09:00", autonomy: "ask", escalate: false, active: true });
assert.match((await kit.forRun(jobs.get(c1.id))).brief, /"Weekly blog": blog post drafts · Northwind Coffee · every Friday at 09:00/);
const handBlog = await (kit.toolsFor(jobs.get(c1.id)) as any).start_site_threads.execute({ threads: [{ website: "Northwind Coffee", instruction: "Write a blog post about the winter menu." }] }, {} as any);
assert.equal(handBlog.similar_automation?.[0]?.routine, "Weekly blog"); assert.deepEqual(handBlog.similar_automation[0].websites, ["Northwind Coffee"]);
await settle(handBlog.threads[0].thread_id);
const handFooter = await (kit.toolsFor(jobs.get(c1.id)) as any).start_site_threads.execute({ threads: [{ website: "Northwind Coffee", instruction: "Change the footer year to 2027." }] }, {} as any);
assert.equal(handFooter.similar_automation, undefined, "unrelated work names no routine");
await settle(handFooter.threads[0].thread_id);
autopilot.remove(weekly.id);
n++; ok("a routine doing the same kind of work is in DORA's brief and named on a hand-over; other work is not");

console.log(`ALL GOOD: ${n} central agent checks passed.`);
await fake.close?.();
process.exit(0);
