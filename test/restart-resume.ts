/**
 * A deploy cuts a running chat off: recover() marks it interrupted and names it, resumeAfterRestart() carries on with
 * it (with a note to the model) and it completes. Old leftovers and finished chats are not picked up.
 * Run:  node --import tsx test/restart-resume.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-restart-"));
process.env.LC_VERIFY_CHANGES = "0";
const { JsonStore } = await import("../src/store.js");
const { FileStore } = await import("../src/files.js");
const { buildAgent } = await import("../src/agent.js");
const { JobRunner } = await import("../src/jobs.js");
const { say, mockModel } = await import("./mockModel.js");
const { startFakeSite } = await import("./fakeSite.js");

const fake = await startFakeSite();
const dir = process.env.LC_DATA_DIR!;
const sites = new JsonStore<any>(path.join(dir, "sites"));
const jobs = new JsonStore<any>(path.join(dir, "jobs"));
sites.put({ id: "site_r", name: "R", url: fake.url, username: "admin", appPassword: "x y z", createdAt: new Date().toISOString() });
const now = new Date().toISOString(), old = new Date(Date.now() - 2 * 3600_000).toISOString();
const base = { siteId: "site_r", prompt: "add a banner", pending: [], events: [], changes: [], createdAt: now, approvalMode: "auto", requestSeq: 1 };
jobs.put({ ...base, id: "job_cut", status: "running", messages: [{ role: "user", content: "add a banner" }], updatedAt: now });
jobs.put({ ...base, id: "job_old", status: "running", messages: [{ role: "user", content: "old" }], updatedAt: old });
jobs.put({ ...base, id: "job_done", status: "completed", messages: [{ role: "user", content: "done" }], updatedAt: now });

let sawNote = false;
const model = mockModel(async ({ prompt }: any) => {
  sawNote ||= JSON.stringify(prompt).includes("The server restarted while you were working");
  return say("Banner added.");
});
const runner = new JobRunner(jobs, sites, buildAgent(new FileStore(), { model, hostinger: null, browser: null }));
const cut = runner.recover();
assert.deepEqual(cut, ["job_cut"]);
assert.equal(jobs.get("job_cut").status, "interrupted");
assert.equal(jobs.get("job_old").status, "interrupted");
console.log("  ✓ recover names only the chat cut off just now");

assert.deepEqual(runner.resumeAfterRestart(cut), ["job_cut"]);
for (let i = 0; i < 100 && jobs.get("job_cut").status !== "completed"; i++) await new Promise((r) => setTimeout(r, 50));
assert.equal(jobs.get("job_cut").status, "completed");
assert.ok(sawNote, "the model is told the server restarted");
assert.equal(jobs.get("job_old").status, "interrupted");
assert.equal(jobs.get("job_done").status, "completed");
console.log("  ✓ it carries on by itself and completes; the old one waits for Resume");

assert.deepEqual(runner.resumeAfterRestart(["job_cut", "job_missing"]), []);
console.log("  ✓ a finished or unknown chat is not resumed twice");
console.log("ALL GOOD: 3 restart checks passed.");
process.exit(0);
