import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { Page } from "playwright-core";
import { captureVisible } from "../src/browser.js";
import { sandboxPreview, previewTarget } from "../src/wpbox/draftPreview.js";
import type { Site } from "../src/types.js";

const root = "https://box.example/site_1/";
assert.equal(previewTarget(root, root), 0);
assert.equal(previewTarget(root, root + "?page_id=42&preview=true"), 42);
assert.equal(previewTarget(root, root + "wp-admin/post.php?post=12&action=edit"), 12);
assert.equal(previewTarget(root, root + "?preview_id=8"), 8);
for (const url of ["https://box.example/site_11/?page_id=5", "https://other.example/site_1/?page_id=5",
  root + "?page_id=-3", root + "?page_id=1%20", root + "wp-login.php", root + "about/"])
  assert.equal(previewTarget(root, url), undefined);

const blank = await sharp({ create: { width: 800, height: 500, channels: 3, background: "white" } }).png().toBuffer();
const painted = await sharp(blank).composite([{ input: Buffer.from('<svg width="100" height="50"><rect width="100" height="50"/></svg>') }]).png().toBuffer();
const file = path.join(os.tmpdir(), "lc-guest-shot-" + process.pid + ".png");
const page = { waitForTimeout: async () => {} } as unknown as Page;
try {
  await assert.rejects(captureVisible(async () => blank, file, page), /blank twice/);
  assert.equal(fs.existsSync(file), false);
  let attempts = 0;
  await captureVisible(async () => ++attempts === 1 ? blank : painted, file, page);
  assert.equal(attempts, 2);
  assert.deepEqual(fs.readFileSync(file), painted);
  assert.equal(await sandboxPreview({ id: "production" } as Site, 19), undefined);
  assert.equal(await sandboxPreview({ build: { sandboxId: "wprw:test" } } as Site, -1), undefined);
  console.log("Screenshot retry, blank rejection and preview guards passed");
} finally {
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

const { saveCheckpoint } = await import("../src/opencode/sandboxHost.js");
let saves = 0;
await saveCheckpoint({ saveDisk: async () => { if (++saves === 1) throw new Error("transient outage"); } } as unknown as Parameters<typeof saveCheckpoint>[0], "box", "disk");
assert.equal(saves, 2);
console.log("Checkpoint retry passed");
