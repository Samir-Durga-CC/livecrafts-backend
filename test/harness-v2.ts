import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Bridge } from "../src/bridge.js";
import { FileStore } from "../src/files.js";
import { APPROVAL_REQUIRED, makeTools } from "../src/tools.js";
import { SiteFiles } from "../src/sitefiles.js";
import { renderStudioMockup } from "../src/mockups.js";
import { parseFigmaUrl, readFigma } from "../src/figma.js";
import { compareRuns, type SpeedRun } from "../src/pagespeed.js";
import { closeBrowser, scrapeExternalUrl } from "../src/browser.js";
import { JobRunner } from "../src/jobs.js";
import { createApp } from "../src/server.js";
import { JsonStore } from "../src/store.js";
import { webSearch } from "../src/net.js";
import { createLivecraftsMcpServer } from "../src/mcpServer.js";
import { config } from "../src/config.js";

/**
 * Harness v2 checks: role-gated full access, plugin lifecycle approvals, Figma URL reader,
 * PageSpeed Before/After comparison, and SSRF protection on external URL scraping.
 */
let failed = 0;
const check = async (name: string, fn: () => Promise<void> | void) => {
  try { await fn(); console.log(`  ok  ${name}`); } catch (e) { failed++; console.error(`  FAIL ${name}: ${(e as Error).message}`); }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-harness-v2-"));
try {
  const files = new FileStore();
  const bridge = new Bridge({ id: "s1", name: "Test", url: "https://example.test", username: "u", appPassword: "p", createdAt: "" });
  const fakeSf: any = { list: async () => [], read: async () => "", edit: async () => ({}), create: async () => ({}), restore: async () => ({}) };

  await check("client role hides full-access plugin, file write, and run_ability tools", () => {
    const names = Object.keys(makeTools(bridge, files, { role: "client", siteFiles: fakeSf, allowThemeWrites: true }));
    for (const blocked of ["install_plugin", "activate_plugin", "deactivate_plugin", "update_plugin", "rollback_plugin", "edit_file", "create_file", "restore_file", "run_ability", "wp_option_get", "wp_option_set", "wp_rest_read", "wp_rest_write", "wp_cli", "browser_open", "browser_click", "browser_fill", "browser_eval"]) {
      assert.ok(!names.includes(blocked), `client should not see ${blocked}`);
    }
    assert.ok(names.includes("list_plugins"));
    assert.ok(names.includes("fetch_url"));
    assert.ok(names.includes("web_search"));
    assert.ok(names.includes("read_figma"));
    assert.ok(names.includes("read_document"));
  });

  await check("owner and developer roles receive full-access tools", () => {
    for (const role of ["owner", "developer"] as const) {
      const names = Object.keys(makeTools(bridge, files, { role, siteFiles: fakeSf, allowThemeWrites: true }));
      for (const expected of ["install_plugin", "activate_plugin", "deactivate_plugin", "update_plugin", "rollback_plugin", "edit_file", "run_ability", "wp_option_get", "wp_option_set", "wp_rest_read", "wp_rest_write", "wp_cli", "browser_open", "browser_click", "browser_fill", "browser_eval", "web_search"]) {
        assert.ok(names.includes(expected), `${role} should see ${expected}`);
      }
    }
  });

  await check("plugin lifecycle and universal write tools require approval", () => {
    for (const t of ["install_plugin", "activate_plugin", "deactivate_plugin", "wp_option_set", "wp_rest_write", "wp_cli", "browser_click", "browser_fill"]) {
      assert.ok((APPROVAL_REQUIRED as readonly string[]).includes(t));
    }
  });

  await check("browser input and browser_eval are writes: approval, ordering, no read-only label", () => {
    const tools: any = makeTools(bridge, files, { role: "owner" });
    for (const t of ["browser_click", "browser_fill", "browser_select", "browser_press", "browser_eval"]) {
      assert.ok((APPROVAL_REQUIRED as readonly string[]).includes(t), `${t} must require approval`);
      assert.ok(tools[t].inputSchema.safeParse({ selector: "#a", value: "x", key: "Enter", script: "1" }).success === false, `${t} must ask for a reason`);
    }
    assert.ok(!/read-only JavaScript/i.test(tools.browser_eval.description) && /NOT read-only/.test(tools.browser_eval.description), "browser_eval must not be described as read-only");
    for (const t of ["browser_open", "browser_hover", "browser_scroll", "browser_viewport", "browser_close"]) assert.ok(!(APPROVAL_REQUIRED as readonly string[]).includes(t), `${t} only looks`);
  });

  await check("MCP server: approval tools carry readOnlyHint false (browser_eval/select/press included)", async () => {
    const { server } = createLivecraftsMcpServer({ id: "s1", name: "Test", url: "https://example.test", username: "u", appPassword: "p", createdAt: "" }, {});
    const reg = (server as any)._registeredTools as Record<string, any>;
    for (const t of ["browser_eval", "browser_select", "browser_press", "browser_click", "wp_rest_write"]) {
      assert.ok(reg[t], `${t} registered`); assert.equal(reg[t].annotations?.readOnlyHint, false, `${t} readOnlyHint`);
    }
    assert.equal(reg.browser_open.annotations?.readOnlyHint, false); // navigation runs page scripts: not read-only either
    assert.equal(reg.browser_snapshot.annotations?.readOnlyHint, true);
    await server.close();
  });

  await check("webSearch parses results cleanly", async () => {
    const html = `<div class="result__body"><a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fwordpress.org%2Fplugins%2F">WordPress Plugins</a><a class="result__snippet">Browse plugins</a></div>`;
    const r = await webSearch("wordpress plugins", 5, async () => new Response(html, { status: 200 }));
    assert.equal(r.results.length, 1);
    assert.equal(r.results[0].url, "https://wordpress.org/plugins/");
    assert.equal(r.results[0].title, "WordPress Plugins");
  });

  await check("createLivecraftsMcpServer registers WordPress and universal tools", async () => {
    const { server, registeredNames } = createLivecraftsMcpServer({ id: "s1", name: "Test", url: "https://example.test", username: "u", appPassword: "p", createdAt: "" }, { allowThemeWrites: true });
    assert.ok(registeredNames.includes("make_change"));
    assert.ok(registeredNames.includes("wp_rest_write"));
    assert.ok(registeredNames.includes("wp_cli"));
    assert.ok(registeredNames.includes("browser_open"));
    assert.ok(registeredNames.includes("install_plugin"));
    assert.ok(!registeredNames.includes("ask_person"));
    await server.close();
  });

  await check("parseFigmaUrl extracts fileKey and nodeId", () => {
    const a = parseFigmaUrl("https://www.figma.com/design/abc123XYZ/Landing-Page?node-id=12-34");
    assert.equal(a.fileKey, "abc123XYZ");
    assert.equal(a.nodeId, "12:34");
    assert.throws(() => parseFigmaUrl("https://evil.test/design/abc"), /figma\.com/);
  });

  await check("readFigma returns clear message without token and parses response with token", async () => {
    const old = process.env.FIGMA_TOKEN;
    delete process.env.FIGMA_TOKEN;
    const missing = await readFigma("https://www.figma.com/design/abc123/App?node-id=1-2", { token: "" });
    assert.equal(missing.ok, false);
    if (old) process.env.FIGMA_TOKEN = old;

    const fakeFetch: any = async (url: string) => {
      if (url.includes("/files/")) {
        return new Response(JSON.stringify({
          name: "Hero File",
          nodes: {
            "1:2": {
              document: {
                id: "1:2", name: "Hero", type: "FRAME",
                fills: [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }],
                children: [{ id: "1:3", name: "Title", type: "TEXT", characters: "Build faster", style: { fontFamily: "Inter", fontSize: 48 } }],
              },
            },
          },
        }), { status: 200 });
      }
      if (url.includes("/images/")) return new Response(JSON.stringify({ images: {} }), { status: 200 });
      return new Response("not found", { status: 404 });
    };
    const ok: any = await readFigma("https://www.figma.com/design/abc123/App?node-id=1-2", { token: "figd_test", fetchImpl: fakeFetch });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.colors, ["#ff0000"]);
    assert.deepEqual(ok.fonts, ["Inter 48px"]);
    assert.equal(ok.tree.children[0].text, "Build faster");
  });

  await check("compareRuns computes Before vs. After deltas and resolved fixes", () => {
    const base: SpeedRun = {
      id: "speed_1", siteId: "s1", url: "https://example.test", devices: ["mobile"], status: "done", source: "local", startedAt: "",
      reports: [{
        device: "mobile", url: "https://example.test", finalUrl: "https://example.test", lighthouseVersion: "12.0", source: "local", fetchedAt: "",
        scores: { performance: 58, accessibility: 82, bestPractices: 90, seo: 85 },
        field: { scope: null, metrics: [] },
        lab: [{ id: "largest-contentful-paint", name: "LCP", hint: "", display: "4.2 s", value: 4200, rating: "poor" }],
        fixes: [
          { id: "uses-optimized-images", category: "performance", title: "Optimize images", detail: "", assistant: true, savingsMs: 1200, savingsBytes: 0, savingsCls: 0, prompt: "", items: [] },
          { id: "render-blocking-resources", category: "performance", title: "Render blocking", detail: "", assistant: false, savingsMs: 500, savingsBytes: 0, savingsCls: 0, prompt: "", items: [] },
        ],
        warnings: [],
      }],
    };
    const after: SpeedRun = {
      ...base, id: "speed_2",
      reports: [{
        ...base.reports[0],
        scores: { performance: 88, accessibility: 95, bestPractices: 90, seo: 92 },
        lab: [{ id: "largest-contentful-paint", name: "LCP", hint: "", display: "1.9 s", value: 1900, rating: "good" }],
        fixes: [{ id: "render-blocking-resources", category: "performance", title: "Render blocking", detail: "", assistant: false, savingsMs: 500, savingsBytes: 0, savingsCls: 0, prompt: "", items: [] }],
      }],
    };
    const cmp = compareRuns(base, after);
    assert.equal(cmp.devices[0].scores!.performance.delta, 30);
    assert.equal(cmp.devices[0].metrics![0].deltaMs, -2300);
    assert.deepEqual(cmp.devices[0].resolvedFixes!.map((f) => f.id), ["uses-optimized-images"]);
  });

  await check("scrapeExternalUrl blocks private/loopback addresses", async () => {
    await assert.rejects(() => scrapeExternalUrl("http://127.0.0.1:8080/wp-admin"), /private|internal/i);
  });

  await check("browser_scroll, browser_viewport, upload_screenshot & create_mockup registered", () => {
    const names = Object.keys(makeTools(bridge, files, { role: "owner", siteFiles: fakeSf, allowThemeWrites: true }));
    for (const expected of ["browser_scroll", "browser_viewport", "upload_screenshot", "create_mockup"]) {
      assert.ok(names.includes(expected), `should register ${expected}`);
    }
    for (const reqApproval of ["upload_screenshot", "create_mockup", "hostinger_execute", "run_command"]) {
      assert.ok((APPROVAL_REQUIRED as readonly string[]).includes(reqApproval), `${reqApproval} must require approval`);
    }
  });

  await check("owner fullAccess unlocks hostinger_execute & run_command while blocking developer/client", () => {
    const fakeHg: any = { isReadOnly: async () => true, execute: async () => ({}), search: async () => "" };
    const devNames = Object.keys(makeTools(bridge, files, { role: "developer", siteFiles: fakeSf, hostinger: fakeHg, fullAccess: true, allowCli: true }));
    const clientNames = Object.keys(makeTools(bridge, files, { role: "client", siteFiles: fakeSf, hostinger: fakeHg, fullAccess: true, allowCli: true }));
    const ownerDefault = Object.keys(makeTools(bridge, files, { role: "owner", siteFiles: fakeSf, hostinger: fakeHg, fullAccess: false, allowCli: false }));
    const ownerFull = Object.keys(makeTools(bridge, files, { role: "owner", siteFiles: fakeSf, hostinger: fakeHg, fullAccess: true, allowCli: true }));

    for (const blocked of ["hostinger_execute", "run_command"]) {
      assert.ok(!devNames.includes(blocked), `developer must not see ${blocked}`);
      assert.ok(!clientNames.includes(blocked), `client must not see ${blocked}`);
      assert.ok(!ownerDefault.includes(blocked), `owner without fullAccess must not see ${blocked}`);
      assert.ok(ownerFull.includes(blocked), `owner with fullAccess/allowCli must see ${blocked}`);
    }
  });

  await check("SiteFiles enforces theme-only by default and unlocks plugin/functions in fullAccess", async () => {
    const store: Record<string, string> = {
      "wp-content/themes/demo/functions.php": "<?php\n// theme functions\n",
      "wp-content/plugins/custom/custom.php": "<?php\n// plugin file\n",
    };
    const fakeRemote: any = {
      list: async () => [],
      readViaApi: async (p: string) => {
        if (!(p in store)) throw new Error("missing");
        return store[p];
      },
      readExact: async (p: string) => (p in store ? { content: store[p], sha1: "abc" } : null),
      write: async (p: string, content: string) => { store[p] = content; return { change: { id: 1 } }; },
      upload: async (p: string, content: string) => { store[p] = content; },
    };
    const restricted = new SiteFiles({ siteId: "s1", siteUrl: "https://example.test", remote: fakeRemote });
    await assert.rejects(() => restricted.edit("wp-content/themes/demo/functions.php", "// theme functions", "// updated", []), /functions\.php/i);
    await assert.rejects(() => restricted.edit("wp-content/plugins/custom/custom.php", "// plugin file", "// updated", []), /theme files/i);

    const unlocked = new SiteFiles({
      siteId: "s1", siteUrl: "https://example.test", remote: fakeRemote, fullAccess: true,
      fetchImpl: async () => new Response("<html><body>Live ok</body></html>", { status: 200, headers: { "content-type": "text/html" } }),
    });
    const res1 = await unlocked.edit("wp-content/plugins/custom/custom.php", "// plugin file", "// updated plugin", "https://example.test/");
    assert.equal(res1.ok, true);
    assert.ok(store["wp-content/plugins/custom/custom.php"].includes("// updated plugin"));
    const res2 = await unlocked.edit("wp-content/themes/demo/functions.php", "// theme functions", "// updated fn", "https://example.test/");
    assert.equal(res2.ok, true);
    assert.ok(store["wp-content/themes/demo/functions.php"].includes("// updated fn"));
  });

  await check("renderStudioMockup produces WebP bytes at exact preset sizes (550x630 and 845x700)", async () => {
    const png1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const parseWebpSize = (buf: Buffer) => {
      assert.equal(buf.subarray(0, 4).toString("ascii"), "RIFF");
      assert.equal(buf.subarray(8, 12).toString("ascii"), "WEBP");
      const chunk = buf.subarray(12, 16).toString("ascii");
      if (chunk === "VP8X") {
        const w = 1 + buf.readUIntLE(24, 3);
        const h = 1 + buf.readUIntLE(27, 3);
        return { w, h };
      }
      if (chunk === "VP8 ") {
        const w = buf.readUInt16LE(26) & 0x3fff;
        const h = buf.readUInt16LE(28) & 0x3fff;
        return { w, h };
      }
      if (chunk === "VP8L") {
        const b = buf.readUInt32LE(21);
        return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 };
      }
      throw new Error(`Unexpected WebP chunk ${chunk}`);
    };
    const card = await renderStudioMockup({ preset: "card", inputs: [{ buf: png1x1, mime: "image/png" }], title: "Test App" });
    assert.equal(card.width, 550);
    assert.equal(card.height, 630);
    assert.deepEqual(parseWebpSize(card.buf), { w: 550, h: 630 });

    const angled = await renderStudioMockup({ preset: "angled-devices", inputs: [{ buf: png1x1, mime: "image/png" }, { buf: png1x1, mime: "image/png" }] });
    assert.equal(angled.width, 845);
    assert.equal(angled.height, 700);
    assert.deepEqual(parseWebpSize(angled.buf), { w: 845, h: 700 });
    await closeBrowser();
  });

  await check("spawn_subagent and parallel_subagents are registered for owner/developer and hidden for client", () => {
    const ownerTools = Object.keys(makeTools(bridge, files, { role: "owner", siteFiles: fakeSf }));
    const clientTools = Object.keys(makeTools(bridge, files, { role: "client", siteFiles: fakeSf }));
    assert.ok(ownerTools.includes("spawn_subagent"));
    assert.ok(ownerTools.includes("parallel_subagents"));
    assert.ok(!clientTools.includes("spawn_subagent"));
    assert.ok(!clientTools.includes("parallel_subagents"));
  });

  await check("HTTP /mcp/:siteId & /background-tasks endpoints respond cleanly", async () => {
    const siteStore = new JsonStore<any>(path.join(dir, "sites"));
    const jobStore = new JsonStore<any>(path.join(dir, "jobs"));
    siteStore.put({ id: "s_mcp", name: "MCP Site", url: "https://example.test", username: "u", appPassword: "p", createdAt: new Date().toISOString() });
    const runner = new JobRunner(jobStore, siteStore, (() => ({} as any)) as any);
    const app = createApp(runner, siteStore, files, { speed: null as any });
    // Minimal speed stub if needed for background-tasks
    await new Promise<void>((res) => app.listen(0, "127.0.0.1", () => res()));
    const addr = app.address() as any;
    const base = `http://127.0.0.1:${addr.port}`;
    try {
      const mcpRes = await fetch(`${base}/mcp/s_mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } } }),
      });
      assert.equal(mcpRes.status, 200);
      const mcpJson: any = await mcpRes.json();
      assert.equal(mcpJson?.result?.serverInfo?.name, "livecrafts");

      const bgRes = await fetch(`${base}/background-tasks`);
      assert.equal(bgRes.status, 200);
      const bgJson: any = await bgRes.json();
      assert.ok(Array.isArray(bgJson.jobs));

      const prevDir = config.dataDir;
      config.dataDir = dir;
      try {
        const putRes = await fetch(`${base}/integrations/full-access`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: true }),
        });
        assert.equal(putRes.status, 200);
        const putJson: any = await putRes.json();
        assert.equal(putJson.enabled, true);

        const healthRes = await fetch(`${base}/health`);
        const healthJson: any = await healthRes.json();
        assert.equal(healthJson.fullAccess, true);

        const mcpPut = await fetch(`${base}/integrations/mcp`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: "figma_test", name: "Figma Test", transport: "http", url: "https://mcp.figma.com/mcp", enabled: false }),
        });
        assert.equal(mcpPut.status, 200);
        const mcpGet = await fetch(`${base}/integrations/mcp`);
        const mcpList: any = await mcpGet.json();
        assert.ok(mcpList.servers.some((x: any) => x.id === "figma_test"));
        assert.ok(Array.isArray(mcpList.presets) && mcpList.presets.length >= 5);

        const vPut = await fetch(`${base}/integrations/voice`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sttProvider: "groq", ttsSpeed: 1.2 }),
        });
        assert.equal(vPut.status, 200);

        const imgPut = await fetch(`${base}/integrations/image`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: "gemini", quality: "high" }),
        });
        assert.equal(imgPut.status, 200);

        const figPut = await fetch(`${base}/integrations/figma`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ trialLimit: 5, cacheTtlMinutes: 20 }),
        });
        assert.equal(figPut.status, 200);

        const steelPut = await fetch(`${base}/integrations/steel`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ apiUrl: "http://127.0.0.1:3999" }),
        });
        assert.equal(steelPut.status, 200);
      } finally {
        config.dataDir = prevDir;
      }
    } finally {
      await new Promise<void>((res) => app.close(() => res()));
    }
  });

  await check("browser_hover/select/press, wp-woocommerce skill & dynamic skill save work", async () => {
    const ownerTools = Object.keys(makeTools(bridge, files, { role: "owner", siteFiles: fakeSf, skills: new (await import("../src/skills.js")).Skills(dir) }));
    assert.ok(ownerTools.includes("browser_hover"));
    assert.ok(ownerTools.includes("browser_select"));
    assert.ok(ownerTools.includes("browser_press"));

    const { Skills } = await import("../src/skills.js");
    const defaultSkills = new Skills().list().map((s) => s.name);
    assert.ok(defaultSkills.includes("wp-woocommerce"));
    assert.ok(defaultSkills.includes("wp-seo-and-ops"));

    const tempSkills = new Skills(path.join(dir, "dyn-skills"));
    tempSkills.saveDynamic("wp-test-plugin", "Test Plugin", "Dynamic guide", "## Usage\nCall wp_rest_read.");
    assert.match(tempSkills.load("wp-test-plugin").content, /Dynamic guide|Test Plugin/);
  });
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

if (failed) process.exit(1);
console.log("all harness-v2 checks passed");
