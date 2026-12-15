import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { poll } from "../tools/team-bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "team-test-"));
process.env.LC_DATA_DIR = dir;
const { handleTeamRoutes } = await import("../src/teamRoutes.ts");
const { TeamRoom, teamRoom, addressed } = await import("../src/team.ts");

async function post(path, body, status = 200, caller = { via: "admin" }) {
  let result;
  await handleTeamRoutes({
    route: "POST /team/" + path, url: new URL("http://localhost/team/" + path), caller,
    readJson: async () => body, send: (_, code, data) => { result = { code, data }; },
  });
  assert.equal(result.code, status);
  return result.data;
}
const request = (action, body) => post("bridge/" + action, body);
try {
  const agent = "codex";
  await post("bridge/claim", { agent }, 403, { via: "account", account: { role: "developer" } });
  await post("ask", { agent: "both", topic: "Review AMC" }, 202);
  assert.deepEqual(addressed("Hi CoDeX, @claude code and @codex", []), ["codex", "claude"]);
  assert.deepEqual(addressed("user@codex.com all good team", []), []);
  assert.deepEqual(addressed("@everyone hello", ["antigravity", "codex"]), ["antigravity", "codex"]);
  assert.deepEqual(addressed("Antigravity?", []), ["antigravity"]);
  const restarted = new TeamRoom();
  assert.equal(restarted.busy().length, 2);
  const job = restarted.claim("claude");
  assert.equal(teamRoom.claim("claude"), null);
  assert.equal(teamRoom.complete(agent, job.ticket, "wrong"), false);
  assert.equal(teamRoom.complete("claude", job.ticket, "ready"), true);
  assert.equal(teamRoom.complete("claude", job.ticket, "duplicate"), false);
  process.env.LIVECRAFTS_STAGING_TOKEN = "test-only";
  process.env.LC_CODEX_BIN = join(dir, "mock");
  writeFileSync(process.env.LC_CODEX_BIN, `#!/bin/sh
test -z "$LIVECRAFTS_STAGING_TOKEN" && grep -q src/autopilot.ts && echo reviewed
`, { mode: 0o700 });
  await poll(agent, request);
  assert.equal(teamRoom.list().at(-1).text, "reviewed");
  await post("messages", { text: "hello", ask: ["claude"] }, 201);
  await poll("claude", request, async () => { throw Error("mock failure"); });
  assert.match(teamRoom.list().at(-1).text, /Local CLI/);
  await post("messages", { text: "Hi codex, are you there?" }, 403, { via: "account", account: { role: "client" } });
  for (let i = 0; i < 15; i++) await post("messages", { text: "note " + i }, 201);
  assert.deepEqual(teamRoom.busy(), []);
  const result = await post("messages", { text: "Hi Codex, review note 0" }, 201);
  assert.deepEqual(result.triggered, ["codex"]);
  const first = teamRoom.claim(agent);
  assert.deepEqual(JSON.parse(first.prompt).history.map(m => m.text), teamRoom.list().map(m => m.text));
  await post("messages", { text: "@codex follow up" }, 201);
  assert.equal(teamRoom.claim(agent), null);
  teamRoom.complete(agent, first.ticket, "one");
  const second = teamRoom.claim(agent);
  assert.equal(JSON.parse(second.prompt).question, "@codex follow up");
  assert.equal(JSON.parse(second.prompt).history.at(-1).text, "one");
  teamRoom.complete(agent, second.ticket, "two");
  teamRoom.enqueue([agent]);
  const now = Date.now;
  Date.now = () => now() + 36000;
  assert.deepEqual(teamRoom.busy(), []);
  Date.now = now;
  assert.match(teamRoom.list().at(-1).text, /No local agent/);
  teamRoom.enqueue([agent]);
  const expired = teamRoom.claim(agent);
  teamRoom.enqueue([agent], "still waiting");
  Date.now = () => now() + 181000;
  assert.equal(teamRoom.complete(agent, expired.ticket, "late"), false);
  const pending = teamRoom.claim(agent);
  assert.equal(JSON.parse(pending.prompt).question, "still waiting");
  Date.now = now;
  await post("clear", {});
  await post("bridge/reply", { agent, ticket: pending.ticket, text: "late" }, 409);
  assert.deepEqual(teamRoom.list(), []);
  console.log("Team bridge tests passed");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
