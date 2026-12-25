/** Autopilot: schedule, digest, multi-task routines, report, and failures. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { approvalModeOf, Autopilot, autonomyBrief, buildDigest, buildRoutineReport, customBrief, KINDS, nextRun, needsYou, routineKindsOf, SPEED_GUARD } from "../src/autopilot.js";
import { backgroundRefusal } from "../src/autoSafe.js";
import { formatJiraWorklog, postOf } from "../src/board.js";
let failed = 0;
const ok = (c: unknown, w: string) => { console.log(`  ${c ? "ok " : "FAIL"} ${w}`); if (!c) failed++; };
const from = new Date(2026, 11, 13, 10, 0); // Sun 13 Dec 2026 10:00
ok(nextRun({ every: "daily", day: 0, time: "09:00" }, from).getDate() === 14, "daily 09:00 after 10:00 is tomorrow");
const w = nextRun({ every: "weekly", day: 1, time: "09:00" }, from); ok(w.getDay() === 1 && w.getDate() === 14, "weekly Monday");
const mo = nextRun({ every: "monthly", day: 1, time: "09:00" }, from); ok(mo.getMonth() === 0 && mo.getDate() === 1, "monthly 1st is next month");
const task: any = { id: "t", key: "LC-1", title: "Health check", labels: ["autopilot", "routine:rtn_1"], priority: "medium", updatedAt: new Date().toISOString(),
  runs: [{ siteId: "a", state: "done", changes: 2, result: "Fixed hero image" }, { siteId: "b", state: "failed", error: "Checkout 500 after update" }, { siteId: "c", state: "review", pending: 2 }] };
const n = needsYou([task]);
ok(n.approvals.length === 1 && n.failures.length === 1 && n.failures[0].severity === "P1", "approvals and a P1 failure");
const older: any = { ...task, id: "t0", key: "LC-0", createdAt: "2026-12-01T09:00:00Z" }, newer: any = { ...task, createdAt: "2026-12-08T09:00:00Z", runs: [{ siteId: "b", state: "done" }] };
ok(needsYou([older, newer]).failures.length === 0, "a routine's newer run replaces the older run's failures");
const d = buildDigest([task], (id) => id.toUpperCase());
ok(d.counts.done === 1 && d.counts.failed === 1 && d.subject.includes("needs you") && d.html.includes("Checkout") === false && d.text.includes("✓ A"), "digest counts and lines");
const wl = formatJiraWorklog({ ...task, runs: [{ siteId: "a", state: "done", changes: 2, result: "Compressed hero", jobId: "job_1" }, { siteId: "b", state: "failed", error: "Checkout 500", attempts: 2, jobId: "job_2" }] }, (id) => id.toUpperCase());
ok(wl.includes("1 of 2 sites done (1 failed)") && wl.includes("done (2 changes)") && wl.includes("failed (P1)") && wl.includes("chat: job_2"), "concise jira worklog format");

// Multi-task routines & business report
const kinds = routineKindsOf({ kind: "health-fix", kinds: ["health-fix", "plugin-updates", "broken-links"] });
ok(kinds.length === 3 && kinds[1] === "plugin-updates", "multi-task routineKindsOf");
const ab = autonomyBrief("auto-safe", kinds);
ok(ab.includes("minor and patch plugin updates") && ab.includes("image optimisation"), "autonomyBrief merges safe fixes across tasks");
const rep = buildRoutineReport([task], (id) => `Site ${id.toUpperCase()}`);
ok(rep.counts.healthy === 1 && rep.counts.needsReview === 1 && rep.counts.issues === 1 && rep.counts.approvals === 2 && rep.rows.length === 3, "buildRoutineReport counts and rows");

// Health and speed routines work through the Health tab and undo a fix that made the site slower
for (const k of ["health-fix", "speed"] as const) {
  const b = KINDS[k].brief;
  ok(b.includes("health_cycle") && b.includes("mark_finding") && b.includes(SPEED_GUARD), `${k} brief uses the Health tab and the speed guard`);
}
ok(/LOWER/.test(SPEED_GUARD) && SPEED_GUARD.includes("revert_change") && SPEED_GUARD.includes("pagespeed_compare"), "speed guard examines and rolls back");

// custom routines: one standing instruction, drafts only, one website, the post kept for review
const ap = new Autopilot(fs.mkdtempSync(path.join(os.tmpdir(), "lc-ap-")));
const bad = (f: () => unknown) => { try { f(); return ""; } catch (e) { return (e as Error).message; } };
ok(/instructions/i.test(bad(() => ap.create({ kinds: ["custom"], siteIds: ["a"] }))), "a custom routine needs its instructions");
ok(/one website/i.test(bad(() => ap.create({ kinds: ["custom"], siteIds: ["a", "b"], instructions: "Write a post about the newest AI trend for shop owners." }))), "a custom routine runs on one website");
ok(/combined/i.test(bad(() => ap.create({ kinds: ["custom", "speed"], siteIds: ["a"], instructions: "Write a post about the newest AI trend for shop owners." }))), "custom is not mixed with other tasks");
const blog = ap.create({ kinds: ["custom"], template: "blog", siteIds: ["a"], every: "daily", time: "07:00", autonomy: "auto-safe", instructions: "Write a post about the newest AI trend for shop owners." });
ok(blog.autonomy === "drafts" && approvalModeOf(blog.autonomy) === "drafts" && blog.name === "Daily blog post" && blog.template === "blog", "a custom routine is drafts only, named from its template");
const plain = ap.update(blog.id, { kinds: ["speed"], autonomy: "standard", siteIds: ["a", "b"] });
ok(plain.instructions === undefined && plain.autonomy === "standard", "turning it standard drops the instructions");
const brief = customBrief({ name: "Daily blog post", instructions: "Explain the newest AI trend." }, [{ title: "AI agents for shops", at: "2026-12-24T07:00:00Z" }], new Date(2026, 11, 25));
ok(brief.includes("Explain the newest AI trend.") && brief.includes("AI agents for shops (2026-12-24)") && /never ask/i.test(brief) && /Sources/.test(brief) && brief.includes("25 December 2026"), "the run gets the instructions, today, the rules and the topics already written");
ok(backgroundRefusal("drafts", "create_blog_post") === null && backgroundRefusal("drafts", "generate_image") === null && !!backgroundRefusal("drafts", "deploy_site") && !!backgroundRefusal("drafts", "update_plugins"), "drafts mode makes drafts and refuses the rest");
const job: any = { changes: [{ id: "lc_9", tool: "create_blog_post" }], events: [
  { seq: 1, ts: "2026-12-25T07:01:00Z", type: "tool_start", data: { tool: "create_blog_post", input: { title: "Small models on phones", content: "<p>Hi</p>", categories: ["AI"], tags: [] } } },
  { seq: 2, ts: "2026-12-25T07:02:00Z", type: "tool_end", data: { tool: "create_blog_post", ok: true, ui: { id: 41, changeId: 9, preview: "https://a.test/?p=41", image: "https://a.test/img.png", words: 912, categories: ["AI"], tags: ["phones"] } } }] };
const post = postOf(job);
ok(post?.title === "Small models on phones" && post.postId === 41 && post.words === 912 && post.changeId === "9" && post.tags[0] === "phones", "a run's post comes from its create_blog_post call");
ok(postOf({ ...job, changes: [{ id: "lc_9", tool: "create_blog_post", revertedAt: "2026-12-25T08:00:00Z" }] }) === undefined, "an undone post is no longer the run's");
const withPost: any = { ...task, id: "tp", runs: [{ siteId: "a", state: "done", post }, { siteId: "b", state: "done", post, review: { state: "published", by: "Sam", at: "x" } }] };
ok(needsYou([withPost]).posts.length === 1 && needsYou([withPost]).posts[0].postTitle === "Small models on phones", "a post waiting for review needs you; a published one does not");

console.log(failed ? `\n${failed} FAILED` : "\nall autopilot checks passed"); process.exit(failed ? 1 : 0);
