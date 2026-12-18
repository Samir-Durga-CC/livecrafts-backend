import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lc-skills-"));
process.env.LC_DATA_DIR = path.join(tmp, "data");
const { Skills } = await import("../src/skills.js");
const { handleSkillRoutes, skillRawUrl, fetchSkillText } = await import("../src/skillRoutes.js");
const { houseStyles } = await import("../src/houseStyle.js");
const { boxMcpStatus } = await import("../src/wpboxRoutes.js");

let n = 0, failed = 0;
async function check(name: string, fn: () => unknown | Promise<unknown>) {
  try { await fn(); n++; console.log("  ok -", name); } catch (e) { failed++; console.error("  FAIL -", name, "\n", e); }
}

const MD = (name: string, desc = "Use when testing.") => `---\nname: ${name}\ndescription: "${desc}"\n---\n\n# ${name}\n\nBody.\n`;
const builtInDir = path.join(tmp, "builtin");
fs.mkdirSync(path.join(builtInDir, "core-one"), { recursive: true });
fs.writeFileSync(path.join(builtInDir, "core-one", "SKILL.md"), MD("core-one"));
const sk = new Skills(builtInDir, path.join(tmp, "added"));

await check("the real skills folder has frontend-design and anti-slop, with frontend-design's licence", () => {
  const names = new Skills().list().map((s) => s.name);
  assert.ok(names.includes("frontend-design") && names.includes("anti-slop"));
  assert.ok(fs.existsSync("skills/frontend-design/LICENSE.txt"));
  assert.match(new Skills().load("frontend-design").content, /design lead/);
});

await check("an added skill lists as added with its origin, and loads", () => {
  const s = sk.add(MD("My Skill"), "https://example.com/x/SKILL.md");
  assert.equal(s.name, "my-skill");
  assert.equal(s.source, "added");
  assert.equal(s.origin, "https://example.com/x/SKILL.md");
  assert.deepEqual(sk.list().map((x) => [x.name, x.source]), [["core-one", "built-in"], ["my-skill", "added"]]);
  assert.match(sk.load("my-skill").content, /Body\./);
});

await check("adding refuses: no frontmatter, no description, a built-in name, a duplicate", () => {
  assert.throws(() => sk.add("# just text", "pasted"), /frontmatter/);
  assert.throws(() => sk.add("---\nname: x\n---\nhi", "pasted"), /description/);
  assert.throws(() => sk.add(MD("core-one"), "pasted"), /built-in/);
  assert.throws(() => sk.add(MD("my-skill"), "pasted"), /added already/);
});

await check("a description written as a YAML block (>-) is read whole", () => {
  const s = sk.add("---\nname: block-desc\ndescription: >-\n  Design distinctive pages.\n  Use for redesigns.\nhooks:\n  Stop:\n    - x\n---\n# B\n", "pasted");
  assert.equal(s.description, "Design distinctive pages. Use for redesigns.");
  sk.remove("block-desc");
});

await check("removing: added ones go, built-in ones cannot", () => {
  assert.throws(() => sk.remove("core-one"), /built in/);
  sk.remove("my-skill");
  assert.equal(sk.list().length, 1);
});

await check("the agent's saved skills land in the added folder, not the code's", () => {
  sk.saveDynamic("wp-thing", "Thing", "Dynamic guide", "## Use\nx");
  assert.ok(fs.existsSync(path.join(tmp, "added", "wp-thing", "SKILL.md")));
  assert.equal(sk.list().find((s) => s.name === "wp-thing")?.origin, "agent");
  sk.saveDynamic("wp-thing", "Thing", "Dynamic guide v2", "## Use\ny");  // replaces
  assert.match(sk.load("wp-thing").content, /v2/);
  sk.remove("wp-thing");
});

await check("GitHub links become raw SKILL.md addresses", () => {
  assert.equal(skillRawUrl("https://github.com/anthropics/skills/tree/main/skills/frontend-design").toString(),
    "https://raw.githubusercontent.com/anthropics/skills/main/skills/frontend-design/SKILL.md");
  assert.equal(skillRawUrl("https://github.com/o/r/blob/main/a/SKILL.md").toString(), "https://raw.githubusercontent.com/o/r/main/a/SKILL.md");
  assert.equal(skillRawUrl("https://example.com/s.md").toString(), "https://example.com/s.md");
  assert.throws(() => skillRawUrl("http://example.com/s.md"), /https/);
  assert.throws(() => skillRawUrl("nope"), /web address/);
});

await check("fetching: a web page or a 404 is refused with a clear message; the address is checked", async () => {
  const seen: string[] = [];
  const ok = async () => {};
  const f = (async (u: any) => { seen.push(String(u)); return new Response(String(u).includes("page") ? "<!doctype html><html>" : String(u).includes("gone") ? "x" : MD("x"), { status: String(u).includes("gone") ? 404 : 200 }); }) as typeof fetch;
  assert.match((await fetchSkillText("https://example.com/s.md", f, ok)).text, /name: x/);
  await assert.rejects(fetchSkillText("https://example.com/page", f, ok), /web page/);
  await assert.rejects(fetchSkillText("https://example.com/gone", f, ok), /No SKILL\.md/);
  await assert.rejects(fetchSkillText("https://example.com/s.md", f, async () => { throw new Error("private network"); }), /private/);
});

// The routes, with a fake request/response.
async function call(method: string, p: string, body: unknown, role: "owner" | "client" = "owner") {
  let status = 0, out: any = null;
  const c: any = {
    req: { method }, res: {}, url: new URL("http://x" + p), route: `${method} ${p}`,
    caller: { via: "account", account: { role } },
    send: (_r: unknown, s: number, b: unknown) => { status = s; out = b; },
    readJson: async () => body,
  };
  const handled = await handleSkillRoutes(c, { skills: sk, fetchImpl: (async () => new Response(MD("from-link"))) as any, check: async () => {} });
  return { handled, status, out };
}

await check("routes: list, add from a link and pasted, switch off and on, remove", async () => {
  assert.equal((await call("GET", "/other", null)).handled, false);
  let r = await call("GET", "/skills", null, "client");
  assert.equal(r.status, 200);
  assert.deepEqual(r.out.skills.map((s: any) => s.name), ["core-one"]);
  r = await call("POST", "/skills", { url: "https://github.com/o/r/tree/main/x" });
  assert.equal(r.status, 200, JSON.stringify(r.out));
  assert.equal(r.out.added, "from-link");
  assert.equal(r.out.skills.find((s: any) => s.name === "from-link").origin, "https://raw.githubusercontent.com/o/r/main/x/SKILL.md");
  r = await call("POST", "/skills", { text: MD("pasted-one") });
  assert.equal(r.out.skills.find((s: any) => s.name === "pasted-one").origin, "pasted");
  r = await call("POST", "/skills/core-one/switch", { on: false });
  assert.equal(r.out.skills.find((s: any) => s.name === "core-one").on, false);
  assert.ok(houseStyles.settings().disabledSkills.includes("core-one"));
  assert.ok(!sk.catalogue(houseStyles.settings().disabledSkills).includes("core-one"));
  r = await call("POST", "/skills/core-one/switch", { on: true });
  assert.equal(r.out.skills.find((s: any) => s.name === "core-one").on, true);
  r = await call("DELETE", "/skills/pasted-one", null);
  assert.ok(!r.out.skills.some((s: any) => s.name === "pasted-one"));
  r = await call("DELETE", "/skills/core-one", null);
  assert.equal(r.status, 400);
  assert.match(r.out.error, /built in/);
  r = await call("POST", "/skills", {});
  assert.equal(r.status, 400);
});

await check("routes: clients can read but not change skills", async () => {
  const r = await call("POST", "/skills", { text: MD("nope") }, "client");
  assert.equal(r.status, 403);
});

await check("box MCP status: Elementor and Astra with their baked versions, and whether the image is built", async () => {
  const recipe = async () => ({ name: "t", instructions: ["echo"] } as any);
  const built = await boxMcpStatus({ provider: { templateReady: async () => true } as any, recipe });
  assert.equal(built.available, true);
  assert.equal(built.image.ready, true);
  assert.deepEqual(built.servers.map((s) => [s.id, s.version]), [["elementor", "4.4.3"], ["astra", "4.14.5"]]);
  const notYet = await boxMcpStatus({ provider: { templateReady: async () => false } as any, recipe });
  assert.equal(notYet.image.ready, false);
  const none = await boxMcpStatus({ provider: null });
  assert.equal(none.available, false);
});

fs.rmSync(tmp, { recursive: true, force: true });
if (failed) process.exit(1);
console.log(`skills-settings: ${n} checks passed`);
