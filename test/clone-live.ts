// Explicit network test. The bridge is isolated and never writes to a connected site.
// Run with node --import tsx test/clone-live.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "livecraft-clone-"));
process.env.LC_DATA_DIR = dir;
const { makeTools } = await import("../src/tools.js");
const { getBrowser, closeBrowser } = await import("../src/browser.js");
const url = "https://www.smartlaboratories.co.in/staging-smartlaboratories/";
console.log("Local fixture directory", dir);
let count = 0;
const bridge = {
  homeUrl: "https://example.org",
  async uploadMedia(bytes: Buffer) {
    const name = count++ + ".webp";
    await sharp(bytes).webp().toFile(path.join(dir, name));
    return { url: this.homeUrl + "/" + name };
  },
  async createPage({ content, type, clone_reference }: { content: string; type: string; clone_reference: boolean }) {
    assert.equal(clone_reference, true);
    assert.equal(type, "page");
    fs.writeFileSync(path.join(dir, "local.html"), content);
    return { ok: true, id: 1 };
  },
};
try {
  const tools = makeTools(bridge as any, {} as any);
  const result = await (tools.clone_reference_page as any).execute({ url, reason: "Local capture test" }, {});
  assert.ok(result.ok, result.error);
  console.log(result.report);
  assert.ok(result.report.imported > 0 && result.report.tracks > 0);
  const browser = await getBrowser();
  const page = await browser.newPage();
  await page.route("**/*", (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    return /^\d+\.webp$/.test(name) ? route.fulfill({ path: path.join(dir, name) }) : route.abort();
  });
  const content = fs.readFileSync(path.join(dir, "local.html"), "utf8");
  await page.setContent("<!doctype html><style>body{margin:0}</style>" + content);
  await page.addScriptTag({ path: "../livecrafts-plugin/livecrafts/assets/clone.js" });
  for (const width of [1440, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(dir, width + ".png"), fullPage: true });
    const stats = await page.evaluate(() => ({
      width: document.body.scrollWidth,
      height: document.body.scrollHeight,
      broken: [...document.images].filter((img) => !img.naturalWidth).length,
    }));
    console.log(width, stats);
    assert.equal(stats.broken, 0);
    assert.ok(stats.width <= width);
  }
  await page.locator("[data-lc-menu]:visible").first().click({ timeout: 4000 });
  await page.getByRole("button", { name: "Close menu" }).first().click({ timeout: 4000 });
  assert.equal(result.report.missing.length, 0);
  assert.equal(result.report.linkedVideos, 2);
  assert.ok(result.report.inlineGraphics > 0);
  assert.equal(await page.locator('form[role="search"][method="get"]').count(), 1);
  const track = page.locator("[data-lc-linked]:not([data-lc-fade]):visible").first();
  const info = page.locator("[data-lc-fade] [data-lc-slide]:not([inert])").first();
  await track.focus();
  await track.evaluate((el) => {
    el.scrollLeft = 0;
  });
  await page.waitForTimeout(300);
  const previous = await info.textContent();
  await track.press("ArrowRight", { timeout: 4000 });
  await page.waitForTimeout(700);
  assert.ok(await track.evaluate((e) => e.scrollLeft > 0));
  assert.notEqual(await info.textContent(), previous);
} finally {
  await closeBrowser();
}
