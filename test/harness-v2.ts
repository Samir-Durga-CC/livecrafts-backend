import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Bridge } from "../src/bridge.js";
import { FileStore } from "../src/files.js";
import { APPROVAL_REQUIRED, makeTools } from "../src/tools.js";
import { parseFigmaUrl, readFigma } from "../src/figma.js";
import { compareRuns, type SpeedRun } from "../src/pagespeed.js";
import { scrapeExternalUrl } from "../src/browser.js";
import { webSearch } from "../src/net.js";
import { createLivecraftsMcpServer } from "../src/mcpServer.js";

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
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

if (failed) process.exit(1);
console.log("all harness-v2 checks passed");
