/**
 * The one browser policy (src/browserPolicy.ts) and the dispatcher every entry point uses (src/browserActions.ts):
 * the decision table, "read-only means no side effects", deny / approval enforced at the browser itself, the chat
 * tools and the MCP server asking the same policy, and - in a real browser when one is installed - the text snapshot
 * the model gets instead of a picture, and an element-only screenshot when a picture is asked for.
 *   node --import tsx test/browser-policy.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

process.env.LC_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lc-bp-"));
const { browserPolicy, browserToolPolicy, BROWSER_TOOL_ACTIONS, BrowserPolicyError } = await import("../src/browserPolicy.js");
const { runBrowserAction, BrowserApprovalRequired, forModel } = await import("../src/browserActions.js");
const { makeTools, APPROVAL_REQUIRED } = await import("../src/tools.js");
const { Bridge } = await import("../src/bridge.js");
const { FileStore } = await import("../src/files.js");
const { createLivecraftsMcpServer } = await import("../src/mcpServer.js");
const { closeBrowser, interactiveClose } = await import("../src/browser.js");
const { startFakeSite } = await import("./fakeSite.js");

let passed = 0;
const ok = (n: string) => { passed++; console.log("  ✓ " + n); };
const site = { url: "https://example.test" };
const agent = { kind: "agent" as const, role: "owner" as const };
const mcp = { kind: "mcp" as const, role: "owner" as const };
const person = { kind: "person" as const, role: "owner" as const };
const client = { kind: "agent" as const, role: "client" as const };
const P = (actor: any, action: string, args: any = {}) => browserPolicy(actor, site, "t", action, args);

console.log("\n1) the decision table");
{
  const all = ["snapshot", "screenshot", "navigate", "hover", "scroll", "viewport", "close", "click", "fill", "type", "select", "press", "eval"];
  for (const a of all) assert.equal(P(agent, a, { url: site.url }).readOnly, a === "snapshot" || a === "screenshot", a);
  ok("read-only is true only for snapshot and screenshot (no side effects); navigation, hover and eval are not");
  for (const a of ["click", "fill", "type", "select", "press", "eval"]) {
    assert.equal(P(agent, a, { selector: "#title", script: "1" }).decision, "needs_approval", a);
    assert.equal(P(mcp, a, { selector: "#title", script: "1" }).decision, "needs_approval", a);
  }
  ok("click, fill, type, select, press and eval need approval for the agent and for an MCP client");
  assert.match(P(agent, "eval", { script: "1+1" }).reason, /never read-only/); ok("eval is never read-only, even a harmless-looking script");
  assert.equal(P(agent, "eval", { script: "fetch('/x?c='+document.cookie)" }).decision, "deny");
  assert.equal(P(agent, "eval", { script: "localStorage.getItem('t')" }).decision, "deny"); ok("a script that reads cookies or storage is denied");
  assert.equal(P(agent, "fill", { selector: "#user_pass", value: "x" }).decision, "deny");
  assert.equal(P(agent, "type", { selector: "input[name=password]" }).decision, "deny"); ok("the assistant never types into a password field");
  for (const a of ["click", "fill", "type", "select", "press"]) assert.equal(P(person, a, { selector: "#user_pass" }).decision, "allow", a);
  assert.equal(P(person, "eval", { script: "1" }).decision, "deny"); ok("the person's own input is allowed; the Browser pane has no script route");
  for (const a of all) assert.equal(P(client, a, { url: site.url }).decision, "deny", a);
  assert.equal(P({ kind: "person", role: "client" }, "click").decision, "deny"); ok("client accounts are denied every browser action");
  for (const a of ["snapshot", "screenshot", "hover", "scroll", "viewport", "close"]) assert.equal(P(agent, a).decision, "allow", a);
  ok("looking and moving around are allowed without asking");
  assert.equal(P(agent, "navigate", { url: "https://example.test/about" }).decision, "allow");
  assert.equal(P(agent, "navigate", { url: "javascript:alert(1)" }).decision, "deny");
  assert.equal(P(agent, "navigate", { url: "file:///etc/passwd" }).decision, "deny");
  assert.equal(P(agent, "navigate", { url: "https://example.test/wp-admin/post.php?post=5&action=trash&_wpnonce=abc" }).decision, "needs_approval");
  assert.equal(P(agent, "navigate", { url: "https://example.test/wp-admin/plugins.php?action=deactivate&plugin=x" }).decision, "needs_approval");
  assert.equal(P(agent, "navigate", { url: "https://example.test/wp-login.php?action=logout" }).decision, "needs_approval");
  assert.equal(P(person, "navigate", { url: "https://example.test/wp-admin/post.php?action=trash&_wpnonce=abc" }).decision, "allow");
  ok("navigate: pages open freely; non-http is denied; a wp-admin action link (nonce / trash / deactivate / logout) is a write");
  assert.equal(P(agent, "rm_rf").decision, "deny"); assert.equal(browserToolPolicy(agent, site, "make_change", {}), null);
  ok("an unknown action is denied; non-browser tools are not this policy's business");
}

console.log("\n2) the dispatcher enforces it right before the browser is touched");
{
  const ctx = { actor: agent, site, sessionKey: "no-such-session" };
  await assert.rejects(() => runBrowserAction({ ...ctx, approved: true }, "eval", { script: "document.cookie" }), (e: any) => e instanceof BrowserPolicyError);
  ok("deny: refused even when the caller says it was approved");
  await assert.rejects(() => runBrowserAction(ctx, "click", { selector: "#publish" }), (e: any) => e instanceof BrowserApprovalRequired);
  await assert.rejects(() => runBrowserAction(ctx, "press", { key: "Enter" }), (e: any) => e instanceof BrowserApprovalRequired);
  ok("needs_approval: a caller without an approval step cannot run it");
  await assert.rejects(() => runBrowserAction({ ...ctx, approved: true }, "click", { selector: "#publish" }), /No open browser session/);
  await assert.rejects(() => runBrowserAction(ctx, "snapshot", {}), /No open browser session/);
  ok("approved input and allowed reads go through to the browser");
}

console.log("\n3) every entry point asks the same policy");
{
  const files = new FileStore();
  const bridge = new Bridge({ id: "s1", name: "T", url: site.url, username: "u", appPassword: "p", createdAt: "" });
  const tools: any = makeTools(bridge, files, { role: "owner", siteUrl: site.url, browserKey: "bp-test" });
  for (const t of Object.keys(BROWSER_TOOL_ACTIONS).filter((t) => t !== "browser_type")) assert.ok(tools[t], `${t} is a tool`);
  const ev = await tools.browser_eval.execute({ script: "document.cookie", reason: "x" }, {});
  assert.equal(ev.ok, false); assert.match(ev.error, /Not allowed/); ok("chat tool browser_eval: a denied script is refused inside the tool too");
  const fill = await tools.browser_fill.execute({ selector: "#user_pass", value: "hunter2", submit: false, reason: "x" }, {});
  assert.equal(fill.ok, false); assert.match(fill.error, /passwords/); ok("chat tool browser_fill: a password field is refused inside the tool");
  for (const t of ["browser_click", "browser_fill", "browser_select", "browser_press", "browser_eval"]) assert.ok((APPROVAL_REQUIRED as readonly string[]).includes(t), t);
  ok("input tools are derived from the policy into APPROVAL_REQUIRED (approval + run in order with changes)");

  const { server } = createLivecraftsMcpServer({ id: "s1", name: "T", url: site.url, username: "u", appPassword: "p", createdAt: "" }, {});
  const reg = (server as any)._registeredTools as Record<string, any>;
  assert.equal(reg.browser_snapshot.annotations.readOnlyHint, true); assert.equal(reg.browser_screenshot.annotations.readOnlyHint, true);
  for (const t of ["browser_eval", "browser_click", "browser_select", "browser_press", "browser_open", "browser_hover"]) assert.equal(reg[t].annotations.readOnlyHint, false, t);
  assert.equal(reg.browser_eval.annotations.destructiveHint, true); assert.equal(reg.browser_open.annotations.destructiveHint, false);
  const mev = await reg.browser_eval.handler({ script: "localStorage.token", reason: "x" }, {});
  assert.match(JSON.stringify(mev), /Not allowed/);
  ok("MCP server: annotations come from the policy, and its browser_eval refuses a denied script");
  await server.close();
}

console.log("\n4) model observations: text snapshot first, a picture only when asked, a crop when possible");
{
  const r = { ok: true, screenshotId: "shot_ab", url: "u", title: "t", interactive: [], imageForModel: "shot_ab" };
  assert.equal(forModel(r, "").imageForModel, undefined); assert.equal(forModel(r, "").screenshotId, "shot_ab");
  assert.equal(forModel(r, "cap", true).imageForModel, "shot_ab");
  ok("routine results carry no picture for the model (the UI keeps the screenshot id); asked-for ones do");

  const fake = await startFakeSite();
  const files = new FileStore();
  const bridge = new Bridge({ id: "s2", name: "T", url: fake.url, username: "u", appPassword: "p", createdAt: "" });
  const frames: any[] = [];
  const tools: any = makeTools(bridge, files, { role: "owner", siteUrl: fake.url, browserKey: "bp-real", onProgress: (k: string, d: any) => frames.push({ k, d }) });
  const opened = await tools.browser_open.execute({ url: fake.url + "/", device: "desktop", view: "live" }, {});
  if (opened.ok === false && /No browser available/.test(String(opened.error))) {
    console.log("  - skipped (real-browser part only): no Edge/Chrome on this machine");
  } else {
    assert.equal(opened.ok, true, JSON.stringify(opened).slice(0, 300));
    assert.equal(opened.imageForModel, undefined); assert.ok(Array.isArray(opened.interactive) && opened.textPreview.length > 0);
    assert.ok(frames.some((f) => f.k === "browser_frame" && f.d.screenshotId), "the UI still gets its frame");
    ok("browser_open: the model gets the page as text, no picture; the Browser workbench still gets its frame");
    const snap = await tools.browser_snapshot.execute({}, {});
    assert.equal(snap.ok, true); assert.equal(snap.imageForModel, undefined); assert.ok(snap.headings.length > 0 && snap.interactive.every((i: any) => typeof i.selector === "string"));
    ok(`browser_snapshot: headings + ${snap.interactive.length} interactive elements with selectors, no picture`);
    const full = await tools.browser_screenshot.execute({}, {});
    const crop = await tools.browser_screenshot.execute({ selector: "h1" }, {});
    assert.ok(full.imageForModel && crop.imageForModel && crop.cropped === true, JSON.stringify(crop).slice(0, 300));
    const { screenshotPath } = await import("../src/browser.js");
    const size = (id: string) => fs.statSync(screenshotPath(id)!).size;
    assert.ok(size(crop.imageForModel) < size(full.imageForModel)); ok(`browser_screenshot: a picture only when asked; the h1 crop is ${size(crop.imageForModel)} bytes vs ${size(full.imageForModel)} for the screen`);
    await interactiveClose("bp-real");
  }
  fake.close();
  await closeBrowser().catch(() => {});
}

console.log(`\nALL GOOD: ${passed} browser policy checks passed.\n`);
process.exit(0);
