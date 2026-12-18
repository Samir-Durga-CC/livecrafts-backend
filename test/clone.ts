import assert from "node:assert/strict";
import { assetsOf, buildClone, captureReference, compileClone, type Capture } from "../src/clone.js";
import { APPROVAL_REQUIRED, WRITE_TOOLS } from "../src/tools.js";

assert.ok(APPROVAL_REQUIRED.includes("clone_reference_page"));
assert.ok(WRITE_TOOLS.has("clone_reference_page"));
await assert.rejects(
  captureReference("https://example.org", () => false),
  /style mode/,
);
// The whole capture has one hard limit, opening the browser included (it hung for 5 min on staging).
{
  const t = Date.now();
  await assert.rejects(captureReference("https://example.org/", () => true, undefined, undefined, 50), /did not finish loading within/);
  assert.ok(Date.now() - t < 5000, "the limit is kept even while the browser is still opening");
}
const asset = "https://images.example/logo.png";
const nodes: Capture["nodes"] = [
  { parent: -1, tag: "body", style: { display: "block" } },
  { parent: 0, tag: "script", style: { color: "red;}body{display:none", width: "url(https://bad.example)" } },
  { parent: 1, tag: "#", text: "</style><script>alert(1)</script>[unsafe]" },
  {
    parent: 0,
    tag: "a",
    href: "javascript:alert(1)",
    label: '" onclick="run()',
    style: { width: "100%" },
    hover: { opacity: ".5" },
  },
  { parent: 3, tag: "img", src: asset, style: { width: "50%" } },
  { parent: 0, tag: "div", bg: asset, style: {}, reveal: "fadeInUp", delay: 400 },
  { parent: 0, tag: "div", style: {}, track: true, autoplay: 3000 },
  {
    parent: 0,
    tag: "div",
    style: {},
    duration: 500,
    frames: [
      { offset: 0, style: { opacity: "0" } },
      { offset: 1, style: { opacity: "1" } },
    ],
  },
];
const tablet = nodes.map((n) => n.style || {});
const fixture: Capture = {
  title: "Fixture",
  nodes,
  tablet,
  mobile: tablet.map((s, i) => (i === 4 ? { width: "90%" } : s)),
  skipped: 0,
  triggers: 0,
  height: 900,
};
assert.equal(assetsOf(fixture).size, 1);
let uploads = 0;
const { content, report } = await buildClone(fixture, async () => {
  uploads++;
  return "https://local.example/image.webp";
});
assert.equal(uploads, 1);
assert.equal(report.imported, 1);
assert.doesNotMatch(content, /<script|javascript:|\[unsafe\]|" onclick=|bad\.example|images\.example|body\{display:none/);
assert.match(content, /data-delay="400"/);
assert.match(content, /width:90%/);
assert.match(content, /:hover/);
assert.match(content, /@keyframes/);
assert.match(content, /data-lc-track="3000"/);
assert.equal((content.match(/local\.example/g) || []).length, 2);
const failed = await buildClone(fixture, async () => {
  throw Error("failed");
});
assert.deepEqual(failed.report.missing, [asset]);
assert.equal(failed.content, compileClone(fixture, new Map()));
await assert.rejects(buildClone(fixture, async () => asset, AbortSignal.abort()));
console.log("Clone guard, media, motion, responsive styles and sanitization passed.");

const rich: Capture = {
  ...fixture,
  nodes: [
    nodes[0],
    {
      parent: 0,
      tag: "svg",
      style: {},
      svg: [
        { tag: "svg", attrs: { viewBox: "0 0 10 10" } },
        { tag: "path", attrs: { d: "M1 1L2 2", onload: "alert(1)" } },
        { tag: "script", attrs: {} },
      ],
    },
    { parent: 0, tag: "form", search: true, style: {} },
    { parent: 0, tag: "video", video: "https://images.example/hero.mp4", play: true, style: {} },
    { parent: 0, tag: "iframe", embed: "https://www.youtube-nocookie.com/embed/demo", style: {} },
    { parent: 0, tag: "iframe", embed: "https://bad.example/track", style: {} },
    { parent: 0, tag: "h2", style: {} },
    { parent: 6, tag: "#", text: "Native title" },
  ],
};
const markup = compileClone(rich, new Map());
assert.match(markup, /<path d="M1 1L2 2"/);
assert.match(markup, /role="search" method="get"/);
assert.match(markup, /muted autoplay loop playsinline/);
assert.match(markup, /data-lc-field="0000007"/);
assert.match(markup, /sandbox="allow-scripts allow-presentation"/);
assert.doesNotMatch(markup, /bad\.example|onload|<script/);

const { createLivecraftsMcpServer } = await import("../src/mcpServer.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { server } = createLivecraftsMcpServer({
  id: "test",
  name: "Test",
  url: "https://example.test",
  username: "u",
  appPassword: "p",
  createdAt: "",
});
const client = new Client({ name: "clone-test", version: "1" });
const [a, b] = InMemoryTransport.createLinkedPair();
try {
  await server.connect(a);
  await client.connect(b);
  assert.ok(client.getInstructions()?.includes("clone_reference_page"));
  const { tools } = await client.listTools();
  assert.equal(tools.find((t) => t.name === "clone_reference_page")?.annotations?.readOnlyHint, false);
  const loaded = await client.callTool({ name: "load_skill", arguments: { name: "clone" } });
  assert.ok(!loaded.isError && JSON.stringify(loaded.content).includes("clone_reference_page"));
} finally {
  await client.close();
  await server.close();
}
console.log("Editable fields, safe embeds, capture time limit and MCP clone skill passed.");
// The time-limit check above started a browser in the background (closed with its page): do not wait for it.
process.exit(0);
