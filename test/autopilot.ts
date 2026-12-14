/** Autopilot: schedule, digest and escalations (pure parts; the board run is covered by test/board.ts). */
import { buildDigest, nextRun, needsYou } from "../src/autopilot.js";
import { formatJiraWorklog } from "../src/board.js";
let failed = 0;
const ok = (c: unknown, w: string) => { console.log(`  ${c ? "ok " : "FAIL"} ${w}`); if (!c) failed++; };
const from = new Date(2026, 11, 13, 10, 0); // Sun 13 Dec 2026 10:00
ok(nextRun({ every: "daily", day: 0, time: "09:00" }, from).getDate() === 14, "daily 09:00 after 10:00 is tomorrow");
const w = nextRun({ every: "weekly", day: 1, time: "09:00" }, from); ok(w.getDay() === 1 && w.getDate() === 14, "weekly Monday");
const mo = nextRun({ every: "monthly", day: 1, time: "09:00" }, from); ok(mo.getMonth() === 0 && mo.getDate() === 1, "monthly 1st is next month");
const task: any = { id: "t", key: "LC-1", title: "Health check", labels: ["autopilot"], priority: "medium", updatedAt: new Date().toISOString(),
  runs: [{ siteId: "a", state: "done", result: "Fixed hero image" }, { siteId: "b", state: "failed", error: "Checkout 500 after update" }, { siteId: "c", state: "review", pending: 2 }] };
const n = needsYou([task]);
ok(n.approvals.length === 1 && n.escalations.length === 1 && n.escalations[0].severity === "P1", "approvals and a P1 escalation");
const d = buildDigest([task], (id) => id.toUpperCase());
ok(d.counts.done === 1 && d.counts.failed === 1 && d.subject.includes("needs you") && d.html.includes("Checkout") === false && d.text.includes("✓ A"), "digest counts and lines");
const wl = formatJiraWorklog({ ...task, runs: [{ siteId: "a", state: "done", changes: 2, result: "Compressed hero", jobId: "job_1" }, { siteId: "b", state: "failed", error: "Checkout 500", attempts: 2, jobId: "job_2" }] }, (id) => id.toUpperCase());
ok(wl.includes("1 of 2 sites done (1 escalated)") && wl.includes("done (2 changes)") && wl.includes("failed (P1)") && wl.includes("chat: job_2"), "concise jira worklog format");
console.log(failed ? `\n${failed} FAILED` : "\nall autopilot checks passed"); process.exit(failed ? 1 : 0);
