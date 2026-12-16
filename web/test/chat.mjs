// From web/, run node test/chat.mjs. The browser only sees an in-memory fixture.
import { build } from "esbuild";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";

const bundle = await build({
  stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
    import { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { createAgent } from "@ui-sdk/react/agent";
    import { Transcript } from "./src/components/Messages";
    import { Dictation } from "./src/widget/dictation";
    Dictation.prototype.start = async function() { window.mic = this; this.h.onState("listening"); return true; };
    Dictation.prototype.stop = function() { this.h.onState("off"); };
    import { Composer } from "./src/components/Composer";
    import { PausedBar } from "./src/components/PausedBar";
    import { HistorySearch } from "./src/components/HistorySearch";
    import "./src/theme.css";
    import "./src/styles.css";
    import "./src/phase2.css";
    import "./src/ui.css";
    import "./src/workspace/workspace.css";
    import "./src/shell.css";
    import "./src/chat.css";

    window.agent = createAgent();
    window.sent = [];
    function Chat() {
      const [search, setSearch] = useState("");
      const [status, setStatus] = useState("completed");
      window.setStatus = setStatus;
      const embedded = status === "failed";
      const working = status === "running";
      const [extra,append] = useState([]);
      window.append = append;
      const items = [
        {kind: "user", seq: 1, text: "Check the homepage on mobile.", fileIds: ["image"]},
        status === "failed" ? {kind: "error", seq: 2, text: "Failed to fetch"} :
        {kind: "assistant", seq: 2, text: "The navigation fits at **320 px**. The contact button wraps onto a second line."}, ...extra
      ];
      return <section className={embedded ? "embed w-chat" : "ws-chat"} style={{height:"100dvh", minWidth:0}}>
        <HistorySearch value={search} onChange={setSearch}/>
        <Transcript items={items} status={status} model="Livecrafts" working={working}
          onCopy={async text => { window.copied = text; return true; }}
          onResend={async (text, ids) => {
            if (window.fail) throw Error("Offline");
            window.sent.push([text, ids]);
          }}/>
        <Composer compact={embedded} model="Livecrafts" context={{}} placeholder="Ask for a change" dictate={{}}
          footer={<><button className="cm-pill">Ask each change</button>
            <div className="mode-pick"><button className="model-pill">Livecrafts long model name</button></div>
            <button className="ctx-ring">10%</button></>}
          onStop={working ? () => setStatus("paused") : undefined}
          notice={status === "paused" && <PausedBar kind="note" onContinue={() => setStatus("running")}/>}/>
      </section>;
    }
    createRoot(document.getElementById("root")).render(<Chat/>);
  ` },
  jsx: "automatic", bundle: true, write: false, outdir: "out", define: { "process.env.NODE_ENV": '"production"' },
  external: ["/fonts/*", "/assets/*"],
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  const errors = [];
  page.on("pageerror", (e) => { errors.push(e.message); console.error(e.message); });
  page.setDefaultTimeout(3000);
  await page.route("**/*", (route) => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' })
    : route.abort());
  await page.goto("http://localhost/");
  for (const file of bundle.outputFiles) {
    if (file.path.endsWith(".css")) await page.addStyleTag({ content: file.text });
    if (file.path.endsWith(".js")) await page.addScriptTag({ content: file.text });
  }
  const button = (name) => page.getByRole("button", { name, exact: true });
  const search = page.getByLabel("Search chats");
  await search.fill("mobile");
  assert.ok(await page.evaluate(() => window.agent.snapshot().some(e => e.label === "Search chats")));
  await button("Clear chat search").click();
  assert.equal(await search.inputValue(), "");
  await page.locator(".turn.user").hover();
  await button("Copy message").first().click();
  await button("Copied").waitFor();
  const pill = await page.locator(".copy-pill").boundingBox();
  assert.ok(pill.width > pill.height && pill.height < 32);
  assert.equal(await page.evaluate(() => window.copied), "Check the homepage on mobile.");
  const draft = page.getByLabel("Message", { exact: true });
  await draft.fill("Keep this draft");
  const editor = page.getByRole("textbox", { name: "Edit message" });
  await button("Edit message").click();
  await editor.press("Escape");
  await button("Edit message").click();
  await editor.fill("Check the footer.");
  await page.evaluate(() => window.fail = true);
  await button("Send edit").click();
  assert.equal(await editor.inputValue(), "Check the footer.");
  await page.evaluate(() => window.fail = false);
  await editor.press("Control+Enter");
  await button("Retry").click();
  assert.deepEqual(await page.evaluate(() => window.sent), [
    ["Check the footer.", ["image"]], ["Check the homepage on mobile.", ["image"]],
  ]);
  assert.equal(await draft.inputValue(), "Keep this draft");
  await page.evaluate(() => window.append([
    {kind:"user",seq:3,text:"Check the footer.",fileIds:["image"]},
    {kind:"assistant",seq:4,text:"Footer updated."}
  ]));
  await page.getByText("Footer updated.").waitFor();
  assert.equal(await page.locator(".turn.user").count(),1);
  assert.equal(await page.getByText(/The navigation fits/).count(),0);
  await page.evaluate(() => window.append([]));
  await button("Dictate").click();
  await button("Cancel dictation").waitFor();
  await page.evaluate(() => { window.mic.h.onPartial("test"); window.mic.levelSink(.75); });
  await page.waitForFunction(() => document.querySelector(".dictation-float i:last-child").style.getPropertyValue("--h") === "0.750");
  await button("Cancel dictation").click();
  await page.evaluate(() => window.mic.h.onFinal("late result"));
  assert.equal(await draft.inputValue(), "Keep this draft");
  await button("Dictate").click();
  await page.evaluate(() => window.mic.h.onFinal("accepted words"));
  await button("Accept dictation").click();
  assert.match(await draft.inputValue(),/accepted words/);
  for (const [width, theme, state] of [[320,"light","completed"], [390,"dark","failed"], [900,"light","running"]]) {
    await page.setViewportSize({ width, height: 700 });
    await page.evaluate(([t,s]) => { document.documentElement.dataset.theme = t; window.setStatus(s); }, [theme,state]);
    await page.locator(state === "failed" ? ".err-note" : state === "running" ? ".send.stop" : ".bot-actions").waitFor();
    assert.ok(await page.evaluate(() => [...document.querySelectorAll(".transcript,.c-bar,.c-foot,.ws-chat,.w-chat")].every(el => el.scrollWidth <= el.clientWidth + 1)));
    if (state === "failed") {
      const send = await button("Send").boundingBox();
      assert.ok(send.x > width / 2);
      await page.getByText("Couldn’t connect to Livecrafts.").waitFor();
      await button("Retry").click();
      assert.equal(await page.evaluate(() => window.sent.length), 3);
    }
    if (process.env.CHAT_SCREENSHOTS) await page.screenshot({path: "/tmp/lc-chat-" + width + ".png"});
  }
  assert.equal(await page.locator(".chat-progress").innerText(), "Thinking");
  assert.equal(await page.locator(".chat-motion i").first().evaluate(el => getComputedStyle(el).animationName), "chat-wave");
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await page.locator(".chat-motion i").first().evaluate(el => getComputedStyle(el).animationName), "none");
  await button("Pause work").click();
  assert.equal(await page.locator(".chat-progress").count(), 0);
  assert.equal(await button("Retry").count(), 0);
  await button("Resume").click();
  await button("Pause work").waitFor();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
