import assert from "node:assert/strict";
import { buildRunView, closeOut, inputDetail, runLog, stepTimes } from "../src/runView.js";
import type { BoardTask } from "../src/board.js";
import type { Job, JobEvent } from "../src/types.js";

/**
 * The Automation run page (src/runView.ts): steps with their times, a log a person can read, what waits for review.
 *   node --import tsx test/run-view.ts
 */

let failed = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); console.log(`  ok  ${name}`); } catch (e) { failed++; console.error(`  FAIL ${name}: ${(e as Error).message}`); }
};
let seq = 0;
const ev = (type: JobEvent["type"], data: Record<string, unknown>, sec: number): JobEvent => ({ seq: ++seq, ts: new Date(Date.UTC(2026, 11, 15, 10, 0, sec)).toISOString(), type, data });
const items = (n: number) => ["Health check", "Update plugins", "Summarize"].map((content, i) => ({ content, status: i < n ? "completed" : i === n ? "in_progress" : "pending" }));

const events: JobEvent[] = [
  ev("user", { text: "go", requestId: 1 }, 0),
  ev("status", { status: "running" }, 1),
  ev("tool_start", { tool: "update_plan", input: {} }, 2),
  ev("plan", { items: items(0) }, 2),
  ev("tool_end", { tool: "update_plan", ok: true }, 2),
  ev("tool_start", { tool: "get_page_map", input: { url: "https://a.test/" } }, 3),
  ev("tool_end", { tool: "get_page_map", ok: true, ui: { summary: "8 fields" } }, 5),
  ev("plan", { items: items(1) }, 10),
  ev("tool_start", { tool: "update_plugin", input: { plugin: "woocommerce/woocommerce.php" } }, 11),
  ev("tool_end", { tool: "update_plugin", ok: false, error: "Rolled back" }, 20),
  ev("approval_request", { approvalId: "ap1", tool: "make_change", input: { target: "field_hero_title" } }, 21),
  ev("status", { status: "waiting_approval" }, 21),
];

check("steps get the time they started and ended", () => {
  const steps = stepTimes(events, items(1));
  assert.equal(steps[0].startedAt, events[3].ts);
  assert.equal(steps[0].endedAt, events[7].ts);
  assert.equal(steps[1].startedAt, events[7].ts);
  assert.equal(steps[1].endedAt, undefined);
  assert.equal(steps[2].startedAt, undefined);
});

check("a step ticked off without being in progress runs from the end of the one before", () => {
  const e = [ev("status", { status: "running" }, 0), ev("plan", { items: [{ content: "A", status: "completed" }, { content: "B", status: "pending" }] }, 5)];
  assert.equal(stepTimes(e, [{ content: "A", status: "completed" }, { content: "B", status: "pending" }])[0].startedAt, e[0].ts);
});

check("log pairs tool start and end with a duration, hides the step-list tool", () => {
  const log = runLog(events);
  assert.ok(!log.some((l) => l.tool === "update_plan"), "update_plan is the steps themselves");
  const read = log.find((l) => l.tool === "get_page_map")!;
  assert.equal(read.ok, true); assert.equal(read.running, false); assert.equal(read.ms, 2000); assert.equal(read.detail, "https://a.test/");
  const up = log.find((l) => l.tool === "update_plugin")!;
  assert.equal(up.ok, false); assert.equal(up.text, "Rolled back");
  assert.ok(log.some((l) => l.kind === "approval"));
  assert.ok(log.some((l) => l.kind === "status" && l.text === "waiting_approval"));
});

check("a tool still running stays open", () => {
  const log = runLog([ev("tool_start", { tool: "pagespeed_report", input: { url: "https://a.test" } }, 1)]);
  assert.equal(log[0].running, true);
});

check("inputDetail picks the telling field", () => {
  assert.equal(inputDetail({ plugin: "akismet", other: 1 }), "akismet");
  assert.equal(inputDetail({ nothing: true }), undefined);
  assert.equal(inputDetail(null), undefined);
});

check("buildRunView: per site steps, the open approvals and what is running", () => {
  const job = {
    id: "job_1", siteId: "s1", prompt: "p", status: "waiting_approval", messages: [], events, changes: [], requestSeq: 1,
    pending: [{ approvalId: "ap1", toolCallId: "c1", toolName: "make_change", input: {} }, { approvalId: "ap0", toolCallId: "c0", toolName: "make_change", input: {}, approved: true }],
    plan: { items: items(1), requestId: 1, updatedAt: "", source: "agent" }, createdAt: "", updatedAt: "",
  } as unknown as Job;
  const task = {
    id: "tsk_1", key: "LC-1", title: "Weekly (15 Dec)", labels: ["autopilot", "routine:rtn_1"], createdAt: "", updatedAt: "",
    runs: [{ siteId: "s1", state: "review", jobId: "job_1", attempts: 1 }, { siteId: "s2", state: "todo", attempts: 0 }],
  } as unknown as BoardTask;
  const v = buildRunView(task, (id) => (id === "job_1" ? job : undefined), (id) => ({ name: id.toUpperCase() }));
  assert.equal(v.task.routineId, "rtn_1");
  assert.equal(v.sites.length, 2);
  assert.equal(v.sites[0].approvals.length, 1, "only unanswered approvals");
  assert.equal(v.sites[0].approvals[0].seq, events[10].seq);
  assert.equal(v.sites[0].steps.length, 3);
  assert.equal(v.sites[0].activity, null, "nothing runs while it waits");
  assert.equal(v.sites[1].siteName, "S2");
  assert.deepEqual(v.sites[1].steps, []);
});

check("a failed run: the step it died in is red with the error and the failed action, nothing keeps running", () => {
  const steps = [{ content: "Check", status: "completed" }, { content: "Fix", status: "in_progress" }, { content: "Report", status: "pending" }];
  const log = [
    { ts: "t1", seq: 1, kind: "tool" as const, tool: "browser_open", detail: "https://a.example", ok: false, running: false, text: "502 Bad Gateway" },
    { ts: "t2", seq: 2, kind: "tool" as const, tool: "read_page", running: true },
  ];
  const r = closeOut(steps, log, { status: "failed", error: "The browser host is down." }, "t3");
  assert.deepEqual(r.steps.map((x) => x.status), ["completed", "failed", "skipped"]);
  assert.equal(r.steps[1].error, "The browser host is down.");
  assert.match(r.steps[1].failedAction ?? "", /read_page.*Not finished|browser_open/);
  assert.ok(r.log.every((l) => !l.running), "no tool line still running");
});
check("a run that ended early: the open step is 'notdone', not failed; a live run is left alone", () => {
  const steps = [{ content: "Check", status: "completed" }, { content: "Fix", status: "in_progress" }];
  assert.deepEqual(closeOut(steps, [], { status: "completed" }).steps.map((x) => x.status), ["completed", "notdone"]);
  assert.deepEqual(closeOut(steps, [], { status: "running" }).steps.map((x) => x.status), ["completed", "in_progress"]);
});

if (failed) { console.error(`\n${failed} run-view check(s) failed`); process.exit(1); }
console.log("\nall run-view checks passed");
