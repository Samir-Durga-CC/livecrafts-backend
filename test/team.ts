/** AI Team Room: message store, roles, suggestion detection, and safe workspace file access. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TeamRoom, listWorkspaceFiles, readWorkspaceFile } from "../src/team.js";

let failed = 0;
const ok = (c: unknown, w: string) => { console.log(`  ${c ? "ok " : "FAIL"} ${w}`); if (!c) failed++; };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-team-test-"));
const room = new TeamRoom(dir);
ok(room.list().length === 2 && room.list()[0].sender === "owner" && room.list()[1].sender === "antigravity", "fresh room seeds Owner + Antigravity");

const m1 = room.post({ sender: "owner", name: "Samir (Host)", text: "Review our AMC workflow." });
ok(m1.role === "host" && m1.seq === 3 && m1.kind === "message", "owner message is host role");

const m2 = room.post({ sender: "claude", text: "I suggest adding retry backoff on failed checks." });
ok(m2.role === "agent" && m2.seq === 4 && m2.kind === "suggestion", "agent suggestion auto-detected");

const m3 = room.post({ sender: "codex", text: "Agreed, let's also add a unit test.", kind: "decision" });
ok(m3.seq === 5 && m3.kind === "decision", "explicit decision kind preserved");

ok(room.list(3).length === 2 && room.latestSeq() === 5, "sinceSeq filtering works");

const files = listWorkspaceFiles("livecrafts-backend/src", 200);
ok(files.some((f) => f.endsWith("team.ts")), "listWorkspaceFiles finds team.ts");

const snippet = readWorkspaceFile("livecrafts-backend/src/team.ts", 1, 10);
ok(snippet.content.includes("TeamMessage"), "readWorkspaceFile returns numbered lines");

let blocked = false;
try { readWorkspaceFile("../../etc/passwd"); } catch { blocked = true; }
ok(blocked, "readWorkspaceFile blocks path traversal");

room.clear();
ok(room.list().length === 0, "clear removes all messages");
fs.rmSync(dir, { recursive: true, force: true });

console.log(failed ? `\n${failed} FAILED` : "\nall team checks passed");
process.exit(failed ? 1 : 0);
