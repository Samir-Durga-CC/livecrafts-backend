/**
 * The task board: the real backend process, two sites, and a fake Jira Cloud on this machine.
 *
 * What must hold: tasks are made for several sites at once (one run per site) and checked before anything is saved;
 * only owners and developers reach the board; starting queues the runs and the board starts them within its limits
 * (LC_BOARD_PARALLEL=1 here, so one at a time); each run becomes an ordinary session whose fate the board follows;
 * stopping takes queued runs out; a failed run is continued, not started over; Jira issues import with their text,
 * a task files its own issue, and Jira hears when the work starts and how it ended.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { statusOf } from "../src/board.js";
import { fromAdf, toAdf } from "../src/jira.js";

const PORT = 8789, JIRA_PORT = 8785;
const B = `http://127.0.0.1:${PORT}`, JIRA = `http://127.0.0.1:${JIRA_PORT}`;
const ROOT = "root-key-for-the-board-test";
const EMAIL = "me@example.com", TOKEN = "atlassian-api-token-456";
const data = fs.mkdtempSync(path.join(os.tmpdir(), "lc-board-"));

let failed = 0;
const ok = (cond: unknown, what: string) => { console.log(`  ${cond ? "ok " : "FAIL"} ${what}`); if (!cond) failed++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ---------------------------------------------------------------- a fake Jira Cloud */
const created: any[] = [], comments: { key: string; text: string }[] = [], moved: { key: string; id: string }[] = [];
const issue = (key: string, summary: string) => ({ key, fields: { summary, status: { name: "To Do" }, issuetype: { name: "Task" }, priority: { name: "High" }, assignee: null, labels: ["footer"], updated: "2026-11-05T10:00:00.000+0000",
  description: toAdf("Change the footer year to 2027 on every site."), comment: { comments: [] } } });
const jira = http.createServer((req, res) => {
  const reply = (status: number, body: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.headers.authorization !== "Basic " + Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64")) return reply(401, { errorMessages: ["Unauthorized"] });
  const u = new URL(req.url ?? "/", JIRA);
  let body = ""; req.on("data", (d) => (body += d)); req.on("end", () => {
    const b = body ? JSON.parse(body) : {};
    if (u.pathname === "/rest/api/3/myself") return reply(200, { accountId: "a1", displayName: "Me Myself" });
    if (u.pathname === "/rest/api/3/project/ACME") return reply(200, { key: "ACME", name: "Acme maintenance", issueTypes: [{ name: "Task" }] });
    if (u.pathname === "/rest/api/3/search/jql") return reply(200, { issues: [issue("ACME-1", "Fix footer year"), issue("OTHER-9", "Not this project")] });
    const im = u.pathname.match(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)(\/comment|\/transitions)?$/);
    if (im && req.method === "GET" && !im[2]) return im[1] === "ACME-404" ? reply(404, { errorMessages: ["Issue does not exist"] }) : reply(200, issue(im[1], "Fix footer year"));
    if (im && im[2] === "/comment") { comments.push({ key: im[1], text: fromAdf(b.body).trim() }); return reply(201, { id: "c" + comments.length }); }
    if (im && im[2] === "/transitions" && req.method === "GET") return reply(200, { transitions: [{ id: "21", name: "Start", to: { name: "In Progress" } }, { id: "31", name: "Finish", to: { name: "Done" } }] });
    if (im && im[2] === "/transitions") { moved.push({ key: im[1], id: b.transition?.id }); return reply(204, null); }
    if (u.pathname === "/rest/api/3/issue" && req.method === "POST") { created.push(b.fields); return reply(201, { id: "100", key: `ACME-${10 + created.length}` }); }
    reply(404, { errorMessages: ["not in the fake"] });
  });
});
await new Promise<void>((r) => jira.listen(JIRA_PORT, "127.0.0.1", () => r()));

/* ---------------------------------------------------------------- the backend */
fs.mkdirSync(path.join(data, "sites"), { recursive: true });
for (const [id, name] of [["site_one", "Site One"], ["site_two", "Site Two"]])
  fs.writeFileSync(path.join(data, "sites", `${id}.json`), JSON.stringify({ id, name, url: `http://127.0.0.1:1/${id}`, username: "u", appPassword: "p", createdAt: new Date().toISOString() }));
const server = spawn(process.execPath, ["server.js"], {
  cwd: path.resolve(import.meta.dirname, ".."),
  // LC_MODEL points at nothing that can answer: every session fails at its first step, which is all the board needs
  // to follow a run from queued to finished.
  env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1", LC_DATA_DIR: data, LC_API_TOKEN: ROOT, LC_VERIFY_CHANGES: "0", LC_MODEL: "custom:none", LC_JIRA_TEST_URL: JIRA, LC_BOARD_PARALLEL: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let out = ""; server.stdout.on("data", (d) => (out += d)); server.stderr.on("data", (d) => (out += d));
const call = async (method: string, p: string, body?: unknown, token = ROOT) => {
  const r = await fetch(B + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let json: any = null; try { json = await r.json(); } catch { /* not JSON */ }
  return { status: r.status, body: json };
};
const task = async (id: string) => (await call("GET", "/board")).body.tasks.find((t: any) => t.id === id);
/** Waits until the task's runs all reach one of `states` (the board looks every two seconds). */
async function settle(id: string, states: string[], ms = 20_000) {
  const until = Date.now() + ms;
  for (;;) {
    const t = await task(id);
    if (t && t.runs.every((r: any) => states.includes(r.state))) return t;
    if (Date.now() > until) return t;
    await sleep(300);
  }
}

try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(B + "/health")).ok) break; } catch { /* starting */ } await sleep(250); }

  console.log("columns");
  ok(statusOf({ runs: [] }) === "todo" && statusOf({ runs: [{ state: "done" }, { state: "running" }] as any }) === "active", "a task with a working site is in progress");
  ok(statusOf({ runs: [{ state: "done" }, { state: "failed" }] as any }) === "review" && statusOf({ runs: [{ state: "done" }, { state: "done" }] as any }) === "done", "a failed site needs someone; all done is done");

  console.log("access");
  ok((await call("GET", "/board", undefined, "")).status === 401, "the board needs a sign-in");
  await call("POST", "/admin/accounts", { email: "owner@example.com", name: "Owner", password: "owner-password-1", role: "owner" }); // the first account is always the owner
  let s = await call("POST", "/admin/accounts", { email: "client@example.com", name: "Client", password: "client-password-1", role: "client", siteIds: ["site_one"] });
  const login = await call("POST", "/auth/login", { email: "client@example.com", password: "client-password-1" }, "");
  ok(s.status === 201 && login.body?.token && (await call("GET", "/board", undefined, login.body.token)).status === 403, "a client account cannot see the board");

  console.log("making tasks");
  ok((await call("POST", "/board/tasks", { title: "  ", siteIds: ["site_one"] })).status === 400, "a task needs a title");
  ok((await call("POST", "/board/tasks", { title: "Hello", siteIds: [] })).status === 400, "a task needs at least one site");
  ok((await call("POST", "/board/tasks", { title: "Hello", siteIds: ["site_nope"] })).status === 400, "an unknown site is refused");
  s = await call("POST", "/board/tasks", { tasks: [{ title: "Update the footer year", detail: "Make it 2027." }, { title: "Add the privacy link", priority: "high", labels: ["legal", "legal", "footer links"] }], siteIds: ["site_one", "site_two"] });
  const [t1, t2] = s.body?.tasks ?? [];
  ok(s.status === 201 && t1?.key === "LC-1" && t2?.key === "LC-2", "several tasks at once, each with its own key");
  ok(t1?.runs.length === 2 && t1.runs.every((r: any) => r.state === "todo") && t1.status === "todo", "each task has a run per site, waiting to start");
  ok(t2?.priority === "high" && JSON.stringify(t2.labels) === '["legal","footer-links"]', "priority and labels are kept, labels cleaned");
  s = await call("GET", "/board");
  ok(s.body.tasks.length === 2 && s.body.sites.length === 2 && s.body.parallel === 1 && s.body.jira.connected === false, "the board lists the tasks, the sites and its limit");

  console.log("editing");
  s = await call("PATCH", `/board/tasks/${t2.id}`, { siteIds: ["site_two"], approvalMode: "auto", title: "Add the privacy policy link" });
  ok(s.status === 200 && s.body.runs.length === 1 && s.body.runs[0].siteId === "site_two" && s.body.approvalMode === "auto" && s.body.title === "Add the privacy policy link", "sites, approval mode and title change");

  console.log("Jira");
  ok((await call("GET", "/board/jira/issues?project=ACME")).status === 400, "importing needs the person's own Jira");
  s = await call("PUT", "/auth/jira", { siteUrl: JIRA, email: EMAIL, token: TOKEN });
  ok(s.status === 200, "Jira connects");
  s = await call("GET", "/board/jira/issues?project=acme");
  ok(s.status === 200 && s.body.issues.length === 1 && s.body.issues[0].key === "ACME-1" && s.body.issues[0].url.endsWith("/browse/ACME-1"), "a project's open issues list, without other projects' issues");
  ok((await call("POST", "/board/tasks", { tasks: [{ jiraKey: "ACME-404" }], siteIds: ["site_one"] })).status === 400, "an issue that does not exist stops the import");
  s = await call("POST", "/board/tasks", { tasks: [{ jiraKey: "acme-1" }], siteIds: ["site_one", "site_two"], approvalMode: "auto" });
  const t3 = s.body?.tasks?.[0];
  ok(s.status === 201 && t3?.title === "Fix footer year" && t3.detail.includes("2027") && t3.jira?.key === "ACME-1" && t3.priority === "high", "an imported issue brings its summary, text and priority");
  ok((await call("GET", "/board/jira/issues?project=ACME")).body.issues[0].task === "LC-3", "the issue list shows which task an issue is on");
  s = await call("POST", `/board/tasks/${t1.id}/jira`, { projectKey: "ACME" });
  ok(s.status === 200 && s.body.jira?.key === "ACME-11" && created[0]?.summary === "Update the footer year", "a task files its own issue");
  ok(fromAdf(created[0]?.description).includes("Site Two"), "the filed issue says which sites the work runs on");

  console.log("running");
  s = await call("POST", `/board/tasks/${t3.id}/start`, {});
  ok(s.status === 200 && s.body.status === "active", "start queues the task");
  let t = await settle(t3.id, ["failed", "done"]);
  ok(t?.runs.every((r: any) => r.state === "failed" && r.jobId && r.error), "each site got its own session; the board saw them end (no model here, so they fail)");
  ok(t?.runs[0].jobId !== t?.runs[1].jobId && t?.status === "review", "two sessions, and a failed task waits for someone");
  const jobs = (await call("GET", "/jobs")).body;
  ok(t?.runs.every((r: any) => jobs.some((j: any) => j.id === r.jobId && j.prompt.startsWith("Fix footer year"))), "the sessions are ordinary chat sessions, named after the task");
  for (let i = 0; i < 20 && comments.length < 2; i++) await sleep(250);
  ok(comments[0]?.key === "ACME-1" && /started LC-3 on 2 sites: Site One, Site Two/.test(comments[0].text), "Jira hears when the work starts, and where");
  ok(moved[0]?.id === "21", "the issue moves to In Progress");
  ok(/0 of 2 sites done/.test(comments[1]?.text ?? "") && /Site One: failed/.test(comments[1].text), "Jira hears how each site ended");
  ok(!moved.some((m) => m.id === "31"), "a failed task does not move to Done");

  console.log("again");
  const firstJob = t.runs[0].jobId;
  s = await call("POST", `/board/tasks/${t3.id}/start`, { siteIds: ["site_one"] });
  ok(s.status === 200 && s.body.runs[0].state === "queued" && s.body.runs[1].state === "failed", "one site can be started again on its own");
  t = await settle(t3.id, ["failed"]);
  ok(t?.runs[0].jobId === firstJob && t.runs[0].attempts === 2, "a failed run continues its own session instead of starting over");

  console.log("stopping");
  s = await call("POST", `/board/tasks/${t1.id}/start`, {});
  const stopped = await call("POST", `/board/tasks/${t1.id}/stop`, {});
  ok(stopped.status === 200 && stopped.body.runs.some((r: any) => r.state === "stopped"), "stop takes the queued sites out of the queue (one runs at a time here)");
  t = await settle(t1.id, ["failed", "stopped"]);
  ok(t?.runs.every((r: any) => ["failed", "stopped"].includes(r.state)), "nothing of the task is left running");
  ok((await call("POST", `/board/tasks/${t1.id}/stop`, {})).status === 409, "stopping a task that is not working says so");

  console.log("several at once");
  s = await call("POST", "/board/start", { ids: [t1.id, t2.id] });
  ok(s.status === 200 && s.body.started === 2, "several tasks start together");
  t = await settle(t2.id, ["failed"]);
  ok(t?.runs[0].state === "failed", "the board works through the queue, one at a time");

  console.log("removing");
  s = await call("PATCH", `/board/tasks/${t2.id}`, { archived: true });
  ok(s.status === 200 && (await call("GET", "/board")).body.tasks.every((x: any) => x.id !== t2.id), "an archived task leaves the board");
  ok((await call("GET", "/board?archived=1")).body.tasks.some((x: any) => x.id === t2.id), "and is still there with the archived ones");
  await settle(t1.id, ["failed", "stopped"]);
  s = await call("DELETE", `/board/tasks/${t1.id}`);
  ok(s.status === 200 && (await call("GET", "/board?archived=1")).body.tasks.every((x: any) => x.id !== t1.id), "a task can be deleted");
  ok(JSON.stringify((await call("GET", "/board")).body).indexOf(TOKEN) === -1, "the Jira token never reaches the board");
} finally {
  server.kill(); jira.close();
  fs.rmSync(data, { recursive: true, force: true });
}
if (failed) { console.log(`\n${failed} check(s) FAILED\n--- server output ---\n${out.slice(-3000)}`); process.exit(1); }
console.log("\nall board checks passed");
