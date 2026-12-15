import assert from "node:assert/strict";
import type { ModelMessage } from "ai";
import { closeOpenToolCalls } from "../src/toolPairs.js";

/**
 * A tool call with no result makes OpenAI reject the whole chat ("No tool output found for function call").
 * The AI SDK only turns approval answers into results when they are the last message.
 *   node --import tsx test/tool-pairs.ts
 */

let failed = 0;
const check = (name: string, fn: () => void) => {
  try { fn(); console.log(`  ok  ${name}`); } catch (e) { failed++; console.error(`  FAIL ${name}: ${(e as Error).message}`); }
};
const call = (id: string, name = "make_change") => ({ type: "tool-call", toolCallId: id, toolName: name, input: {} });
const ask = (id: string, approvalId: string) => ({ type: "tool-approval-request", approvalId, toolCallId: id });
const answer = (approvalId: string, approved: boolean, reason?: string) => ({ type: "tool-approval-response", approvalId, approved, reason });
const result = (id: string, name = "make_change") => ({ type: "tool-result", toolCallId: id, toolName: name, output: { type: "json", value: { ok: true } } });
const resultsFor = (msgs: ModelMessage[], id: string) => msgs.flatMap((m) => Array.isArray(m.content) ? (m.content as any[]).filter((p) => p.type === "tool-result" && p.toolCallId === id) : []);

check("a valid conversation is returned unchanged (same array)", () => {
  const msgs = [{ role: "user", content: "hi" }, { role: "assistant", content: [call("a")] }, { role: "tool", content: [result("a")] }] as ModelMessage[];
  assert.equal(closeOpenToolCalls(msgs), msgs);
});

check("declined approval followed by a new request gets an execution-denied result (the Bajrang Namkeen failure)", () => {
  const msgs = [
    { role: "user", content: "fix the speed issues" },
    { role: "assistant", content: [call("c1"), ask("c1", "ap1")] },
    { role: "tool", content: [answer("ap1", false, "Paused - the person changed the request instead.")] },
    { role: "user", content: "actually just check the plugins" },
  ] as ModelMessage[];
  const out = closeOpenToolCalls(msgs);
  const r = resultsFor(out, "c1");
  assert.equal(r.length, 1);
  assert.equal(r[0].output.type, "execution-denied");
  assert.match(r[0].output.reason, /changed the request/);
  // it sits in the tool message right after the call, before the new request
  assert.equal(out[2].role, "tool");
  assert.equal(out[3].role, "user");
  assert.equal(msgs[2].content.length, 1, "the caller's messages are not changed");
});

check("approval answers that ARE the last message are left for the SDK to run", () => {
  const msgs = [
    { role: "user", content: "change the title" },
    { role: "assistant", content: [call("c1"), ask("c1", "ap1")] },
    { role: "tool", content: [answer("ap1", true)] },
  ] as ModelMessage[];
  assert.equal(closeOpenToolCalls(msgs), msgs);
});

check("an approval still waiting on the newest turn is left alone", () => {
  const msgs = [{ role: "user", content: "x" }, { role: "assistant", content: [call("c1"), ask("c1", "ap1")] }] as ModelMessage[];
  assert.equal(closeOpenToolCalls(msgs), msgs);
});

check("a call that never finished gets a 'did not finish' result in a new tool message", () => {
  const msgs = [
    { role: "user", content: "x" },
    { role: "assistant", content: [{ type: "text", text: "on it" }, call("c1", "screenshot_page")] },
    { role: "user", content: "[Continue where you stopped.]" },
  ] as ModelMessage[];
  const out = closeOpenToolCalls(msgs);
  assert.equal(out.length, 4);
  assert.equal(out[2].role, "tool");
  const r = resultsFor(out, "c1")[0];
  assert.equal(r.output.type, "error-text");
  assert.match(r.output.value, /did not finish/);
});

check("parallel calls: only the one without a result is closed", () => {
  const msgs = [
    { role: "user", content: "x" },
    { role: "assistant", content: [call("a", "get_page_map"), call("b", "screenshot_page")] },
    { role: "tool", content: [result("a", "get_page_map")] },
    { role: "user", content: "next" },
  ] as ModelMessage[];
  const out = closeOpenToolCalls(msgs);
  assert.equal(resultsFor(out, "a").length, 1);
  assert.equal(resultsFor(out, "b").length, 1);
  assert.equal(out.length, 4, "added to the existing tool message");
});

check("provider-executed calls (results inside the assistant turn) are not touched", () => {
  const msgs = [{ role: "user", content: "x" }, { role: "assistant", content: [{ ...call("w", "web_search"), providerExecuted: true }] }, { role: "user", content: "y" }] as ModelMessage[];
  assert.equal(closeOpenToolCalls(msgs), msgs);
});

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log("\ntool-pairs: all passed");
