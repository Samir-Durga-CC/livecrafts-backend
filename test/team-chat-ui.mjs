import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { join } from "node:path";

const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || "/usr/bin/google-chrome" });
try {
  for (const width of [1366, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(4000);
    const messages = Array.from({ length: 22 }, (_, i) => ({
      id: String(i), seq: i + 1, sender: "codex", name: "Codex", role: "agent", kind: "message",
      at: new Date().toISOString(), text: "Review item " + i,
    }));
    let sent;
    await page.route("**/*", route => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path === "/team" || path.startsWith("/assets/")) {
        return route.fulfill({ path: join("web/dist", path === "/team" ? "index.html" : path) });
      }
      if (path === "/team/messages" && req.method() === "POST") {
        sent = req.postDataJSON().text;
        return route.fulfill({ json: { triggered: ["codex"] } });
      }
      const responses = {
        "/team/messages": { messages, latestSeq: 22, online: ["codex"], busy: [] },
        "/auth/me": { root: true, account: null }, "/health": { authRequired: false },
        "/jobs": [], "/sites": [], "/projects": [], "/autopilot": { routines: [], escalations: [], approvals: [], recent: [] },
      };
      return route.fulfill({ json: responses[path] || {} });
    });
    page.on("pageerror", err => console.error(err.stack));
    await page.goto("http://localhost/team");
    await page.getByText("Review item 21", { exact: true }).waitFor();
    const search = page.getByLabel("Search chat history");
    await search.fill("item 11");
    assert.equal(await page.locator(".team-entry").count(), 1);
    await page.getByText(/Show full chat/).click();
    assert.equal(await page.locator(".team-entry").count(), 22);
    await page.getByRole("button", { name: "Mention Codex" }).click();
    const input = page.getByLabel("Message the team");
    assert.equal(await input.inputValue(), "@codex ");
    await input.press("Shift+Enter");
    await input.pressSequentially("hello");
    await Promise.all([page.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/team/messages")), input.press("Enter")]);
    await page.waitForFunction(() => document.querySelector(".team-input textarea").value === "");
    assert.equal(sent, "@codex \nhello");
    const bounds = await page.locator(".team-chat").boundingBox();
    console.log(width, bounds);
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= 801);
    await page.close();
  }
} finally { await browser.close(); }
