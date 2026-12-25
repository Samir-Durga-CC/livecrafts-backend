/**
 * UI PREVIEW - the real backend and web UI with a fake site and a scripted stand-in for the model, to look at the chat's
 * states without any real WordPress site or AI key:
 *   cd web && npx vite build && cd .. && node --import tsx test/preview.ts   ->  http://127.0.0.1:8799
 *
 * Say (in a chat on "Aero (preview)"):
 *   "fail ..."   a task list, then the provider error that killed a real health check (Retry, stopped card)
 *   "clone <url>" the real clone tool on that page, with its live progress card
 *   "slow ..."   a task list, then a 60 s wait (press Pause or Stop: the card must stop spinning)
 *   "steps ..."  a task list ticked off one step at a time, then an answer
 *   anything else: the demo's rules ("change the hero title to Welcome", "what changed?", "revert it")
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.LC_DATA_DIR = process.env.LC_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "lc-preview-"));
process.env.LC_VERIFY_CHANGES = "0";
const { JsonStore } = await import("../src/store.js");
const { FileStore } = await import("../src/files.js");
const { buildAgent } = await import("../src/agent.js");
const { JobRunner } = await import("../src/jobs.js");
const { createApp } = await import("../src/server.js");
const { webSiteStore } = await import("../src/webSites.js");
const { secrets } = await import("../src/secrets.js");
const { mockModel, call, say } = await import("./mockModel.js");
const { startFakeSite } = await import("./fakeSite.js");
const { startWebFolder } = await import("./webFolder.js");

const fake = await startFakeSite();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const textOf = (m: any) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((p: any) => p.text ?? "").join(" "));
const PROVIDER_ERROR = 'Type validation failed: Value: {"type":"error","error":{"message":"No tool output found for function call call_5d25d0b505984707a374fc9835f37257.","type":"invalid_request_error","param":"input","code":"validation_error"}}. Error message: [ { "code": "invalid_union", "errors": [ [ { "code": "invalid_value", "values": [ "response.output_text.delta" ], "path": [ "type" ], "message": "Invalid input: expected \\"response.output_text.delta\\"" } ] ] } ]';
const STEPS = ["Check sandbox environment", "Install WordPress and configure database", "Start and verify WordPress", "Open the website preview"];
const plan = (done: number, intro = "Set up an isolated WordPress sandbox for preview and development.") =>
  call("update_plan", { intro, items: STEPS.map((content, i) => ({ content, status: i < done ? "completed" : i === done ? "in_progress" : "pending" })) });

const model = mockModel(async ({ prompt }: any) => {
  const user = textOf([...prompt].reverse().find((m: any) => m.role === "user"));
  const after = prompt.findLastIndex((m: any) => m.role === "user");
  const ran = prompt.slice(after).filter((m: any) => m.role === "tool").map((m: any) => m.content?.[0]?.toolName);
  const plans = ran.filter((t: string) => t === "update_plan").length;
  const lastTool = [...prompt].reverse().find((m: any) => m.role === "tool")?.content?.[0];
  const out = lastTool?.output?.value ?? lastTool?.output;
  const wanted = user.match(/\bto\s+["“]?(.+?)["”]?\s*$/i)?.[1];

  // A custom routine's run (Automation › New routine › Custom, e.g. the daily blog): writes one post as a draft.
  if (/CUSTOM ROUTINE/.test(user)) {
    const items = (done: number) => ["Find today's AI trend", "Write the post", "Save it as a draft"].map((content, i) => ({ content, status: i < done ? "completed" : i === done ? "in_progress" : "pending" }));
    if (!plans) return call("update_plan", { intro: "Today's post from the routine's instructions.", items: items(0) });
    if (!ran.includes("create_blog_post")) return call("create_blog_post", {
      title: "Small AI models now run on your phone: what it means for your shop",
      excerpt: "This week three phone makers shipped AI that works offline. Here is what changes for a small business, and one way to use it tomorrow.",
      metaDescription: "AI that runs on the phone, without the cloud: what it is, why it matters to small businesses and how to use it this week.",
      content: [
        "<!-- wp:paragraph --><p>This week, three phone makers shipped assistants that run <strong>on the phone itself</strong>, without sending what you type to the cloud.</p><!-- /wp:paragraph -->",
        "<!-- wp:heading --><h2>What it is</h2><!-- /wp:heading -->",
        "<!-- wp:paragraph --><p>A small language model is a compact AI that fits in a phone's memory. It is less clever than the big ones, but it answers instantly and works offline.</p><!-- /wp:paragraph -->",
        "<!-- wp:heading --><h2>Why it matters to you</h2><!-- /wp:heading -->",
        "<!-- wp:list --><ul><li>Customer notes stay on your phone.</li><li>It works in a basement shop with no signal.</li><li>No monthly fee for simple tasks.</li></ul><!-- /wp:list -->",
        "<!-- wp:heading --><h2>Try it this week</h2><!-- /wp:heading -->",
        "<!-- wp:paragraph --><p>Ask it to turn a photo of a handwritten order into a tidy list, then paste the list into your invoice.</p><!-- /wp:paragraph -->",
        "<!-- wp:heading --><h2>Sources</h2><!-- /wp:heading -->",
        "<!-- wp:list --><ul><li><a href=\"https://example.com/phone-ai-launch\">Phone makers ship offline AI</a></li><li><a href=\"https://example.org/small-models\">What small language models can do</a></li></ul><!-- /wp:list -->",
      ].join("\n"),
      categories: ["Performance"], tags: ["speed"], reason: "Today's post",
    });
    if (plans < 2) return call("update_plan", { items: items(3) });
    return say("**Wrote today's post as a draft:** “Small AI models now run on your phone”. I picked it because three phone makers shipped offline AI this week. Sources: two articles, linked at the end of the post.");
  }

  // DORA, the central agent (one conversation over every website): answers from its read tools, hands work out with
  // start_site_threads. Say "what needs me", "automation", "tickets", or an instruction like "update the footer to 2027 on every site".
  if (prompt.some((m: any) => m.role === "system" && String(m.content).includes("DORA's central agent"))) {
    await sleep(600);
    const res = (name: string) => { const t = prompt.slice(after).filter((m: any) => m.role === "tool").flatMap((m: any) => m.content).find((c: any) => c.toolName === name); return t?.output?.value ?? t?.output; };
    if (/footer|banner|every site|all sites|update|change|add /i.test(user) && !/\?\s*$/.test(user.trim())) {
      const r = res("start_site_threads");
      if (!r) return call("start_site_threads", { reason: "Your request, on each website", threads: ["Aero (preview)", "Northwind (preview)", "Old shop (offline preview)"]
        .filter((w) => !new RegExp(`except\\s+${w.split(" ")[0]}`, "i").test(user)).map((website) => ({ website, instruction: user.replace(/\s*(on|to|for)\s+(every|all)\s+(site|website)s?.*$/i, "").trim() })) });
      if (r.ok === false) return say(`Nothing started: ${r.error}`);
      const by = (st: string) => (r.threads ?? []).filter((t: any) => t.state === st).map((t: any) => t.website);
      return say([by("started").length ? `Started on ${by("started").join(" and ")}.` : "", by("queued").length ? `${by("queued").join(", ")} is queued behind a session already working there.` : "",
        by("skipped").length ? `Skipped ${by("skipped").join(", ")}: it does not answer.` : "", "Review each website's changes in its own thread."].filter(Boolean).join(" "));
    }
    if (/automation|routine/i.test(user)) { const r = res("automation_status"); return r ? say(r.count ? r.routines.map((x: any) => `- **${x.routine}**: ${x.schedule}, next ${x.next_run}`).join("\n") : "No Automation routine is set up yet. Add one on the Automation page.") : call("automation_status", {}); }
    if (/ticket|support|jira/i.test(user)) { const r = res("tickets"); return r ? say(r.total ? r.tickets.map((t: any) => `- **${t.key}** ${t.title} (${t.status})`).join("\n") : "No open tickets: Support, escalations and Jira are clear.") : call("tickets", {}); }
    const r = res("list_websites");
    if (!r) return call("list_websites", { include_connection: true });
    const down = r.websites.filter((w: any) => /does not answer/.test(w.connection));
    const busy = r.websites.filter((w: any) => w.sessions.working);
    return say(`You have **${r.count} websites**.${down.length ? ` **${down.map((w: any) => w.name).join(", ")}** does not answer right now.` : " All of them answer."}${busy.length ? ` Work is running on ${busy.map((w: any) => w.name).join(", ")}.` : " Nothing is running."}\n\nTell me what to change and on which websites, and I start a thread on each.`);
  }
  // A thread the central agent handed out: a few steps a couple of seconds apart (to watch the card), then one change.
  if (/Handed to you by DORA's central agent/.test(user)) {
    const HS = ["Find the part to change", "Make the change as a draft", "Check the page"];
    const hstep = (k: number) => call("update_plan", { intro: "Your request on this website", items: HS.map((content, i) => ({ content, status: i < k ? "completed" : i === k ? "in_progress" : "pending" })) });
    if (plans < 2) { await sleep(2500); return hstep(plans); }
    if (!ran.includes("make_change")) return call("make_change", { kind: "acf.field", target: "field_hero_title", value: "Welcome · 2027", reason: "The change DORA handed over (preview)" });
    if (plans === 2) { await sleep(1500); return hstep(2); }
    return say("Done: the change is a **draft** on this website. Press **Deploy** when you are happy with it.");
  }
  // An Automation routine run (its prompt carries the routine checklist): three steps a few seconds apart, a read,
  // one change that waits for approval (routines on "ask"), then a report - enough to see the run page live.
  if (/AMC ROUTINE CHECKLIST/.test(user)) {
    const RS = ["Run the health check", "Update plugins one by one", "Verify and summarize"];
    const step = (n: number) => call("update_plan", { intro: "Weekly maintenance", items: RS.map((content, i) => ({ content, status: i < n ? "completed" : i === n ? "in_progress" : "pending" })) });
    await sleep(2500);
    // a routine named "... early ..." stops after step 2 of 3 (to see "Finished early" on the run page)
    const quits = /\bearly\b/i.test(user);
    if (plans === 0) return step(0);
    if (quits && !ran.includes("get_page_map")) return call("get_page_map", {});
    if (quits && plans === 1) return step(1);
    if (quits) return say("I stopped here: the plugin update step could not continue safely. Nothing was changed.");
    if (!ran.includes("get_page_map")) return call("get_page_map", {});
    if (plans === 1) return step(1);
    // a routine named "... crash test ..." dies in step 2 (to see the red failed step and the action that failed)
    if (/\bcrash test\b/i.test(user)) throw new Error("browserType.connectOverCDP: WebSocket error: wss://steel.example/ 502 Bad Gateway");
    if (!ran.includes("make_change")) return call("make_change", { kind: "acf.field", target: "field_hero_title", value: "Fresh from the weekly check", reason: "Refresh the hero title (routine test change)" });
    if (plans === 2) return step(2);
    if (plans === 3) return step(3);
    return say("**Weekly check finished.**\n\n- Health check: the home page loads, no errors.\n- Updates: the hero title change was approved and saved as a draft.\n- Nothing needs your attention.");
  }
  // An HTML website (PREVIEW_WEB_DIR): "replace <old> with <new>", "deploy", "undo"
  const said = user.trim().split("\n").at(-1)!; // without the page note the app puts first
  const swap = said.match(/^\s*replace\s+(.+?)\s+with\s+([^\n]+)/i);
  if (/Screenshot of /.test(user)) return say("Done. It is a **draft**: the preview shows it, visitors see it after you press **Deploy**.");
  if (swap) return !ran.length ? call("find_text", { text: swap[1] }) : ran.at(-1) === "find_text"
    ? (out?.hits?.length ? call("edit_file", { path: out.hits[0].path, find: swap[1], replace: swap[2], reason: `Change “${swap[1]}” to “${swap[2]}”` }) : say("I did not find that text."))
    : ran.at(-1) === "edit_file" && out?.ok ? call("screenshot_page", {}) : say(out?.ok === false ? `That did not work: ${out.error}` : "Done. It is a **draft**: the preview shows it, visitors see it after you press **Deploy**.");
  if (/^\s*(deploy|put it live)/i.test(said)) return ran.length ? say("Press **Deploy** to put it live.") : call("deploy_site", { reason: "You asked to put the drafts live" });
  if (/^\s*fail\b/i.test(user)) {
    if (!plans) return plan(0);
    throw new Error(PROVIDER_ERROR);
  }
  if (/^\s*slow\b/i.test(user)) {
    if (!plans) return plan(0);
    await sleep(60_000);
    return say("Finished the slow step.");
  }
  if (/^\s*steps\b/i.test(user)) {
    if (plans < STEPS.length + 1) { await sleep(1500); return plan(plans, "Run the four setup steps one by one."); }
    return say("All four steps are done. The preview is ready.");
  }

  // "clone https://..." runs the real clone tool against that page (network), so its live progress card can be seen.
  const cloneUrl = user.match(/^\s*clone\s+(https?:\/\/\S+)/i)?.[1];
  if (cloneUrl && !ran.length) return call("clone_reference_page", { url: cloneUrl, reason: "Preview: clone the reference page" });
  if (cloneUrl && ran.at(-1) === "clone_reference_page") return say(out?.ok === false ? `The clone stopped: ${out.error}` : `Cloned as a draft: ${out?.report?.imported ?? 0} images imported.`);
  if (!ran.length) {
    if (/browser|wp-admin|broser|login|sign\s*in/i.test(user)) {
      if (/login|sign\s*in/i.test(user)) fake.s.wpAdminOff = true;
      else fake.s.wpAdminOff = false;
      return call("wp_admin_open", { path: "options-general.php" });
    }
    if (/what changed|history|status/i.test(user)) return call("site_status", {});
    if (/revert|undo/i.test(user)) return call("site_history", { limit: 5 });
    if (wanted && /heading/i.test(user)) return call("make_change", { kind: "el.setting", target: "abc123:title", value: wanted, reason: `Change the Elementor heading to “${wanted}”` });
    if (wanted && /title/i.test(user)) return call("make_change", { kind: "acf.field", target: "field_hero_title", value: wanted, reason: `Change the hero title to “${wanted}”` });
    return call("get_page_map", {});
  }
  const last = ran.at(-1);
  if (last === "wp_admin_open") {
    if (out?.ok === false) return say(`Could not open wp-admin: ${out.error}`);
    if (/wp-login\.php/i.test(String(out?.url ?? ""))) return say("WordPress is showing the **Sign In** screen in the Browser pane. Click directly in the username field, type, press `Tab`, and sign in.");
    return call("wp_admin_act", { actions: [{ kind: "scroll", dir: "down", amount: 300 }] });
  }
  if (last === "wp_admin_act") return say("Opened `wp-admin` in the live browser and scrolled the page. You can click directly in the Browser pane to interact with it.");
  if (last === "make_change") return say(out?.ok === false ? `The site refused: ${out.error}` : `Done - **${out?.change?.summary}**.\n\nIt is a **draft**: you see it on the site, visitors do not until you press **Deploy**.`);
  if (last === "site_status") return say(`**${out?.draftCount ?? 0} draft change(s)** waiting to be deployed.`);
  if (last === "site_history") { const first = out?.changes?.find((c: any) => c.status !== "discarded"); return first ? call("revert_change", { changeId: first.id, reason: `Revert “${first.summary}”` }) : say("There is nothing to revert."); }
  if (last === "revert_change") return say(out?.ok === false ? `Could not revert: ${out.error}` : `Reverted. ${out?.note ?? ""}`);
  if (last === "get_page_map") return say(`Editable on this page:\n\n${(out?.values ?? []).map((v: any) => `- **${v.label}**: ${v.value}`).join("\n")}\n\nTry *“change the hero title to Welcome”*, *“fail”*, *“slow”* or *“steps”*.`);
  return say("Done.");
}, { delayMs: 20 });

const sites = new JsonStore<any>(path.join(process.env.LC_DATA_DIR!, "sites"));
const jobs = new JsonStore<any>(path.join(process.env.LC_DATA_DIR!, "jobs"));
const files = new FileStore();
if (!sites.get("site_preview")) sites.put({ id: "site_preview", name: "Aero (preview)", url: fake.url, username: "admin", appPassword: "demo demo demo", createdAt: new Date().toISOString() });
else sites.put({ ...sites.get("site_preview"), url: fake.url });
secrets.setSiteSecret("site_preview", fake.s.secret);
// Two more, for the Websites dashboard: a second site on the same fake WordPress, and one nobody can reach.
sites.put({ id: "site_preview2", name: "Northwind (preview)", url: fake.url, username: "admin", appPassword: "demo demo demo", createdAt: new Date().toISOString() });
secrets.setSiteSecret("site_preview2", fake.s.secret);
sites.put({ id: "site_offline", name: "Old shop (offline preview)", url: "http://127.0.0.1:9", username: "admin", appPassword: "demo demo demo", createdAt: new Date().toISOString() });
// An HTML website served from a COPY of its folder: PREVIEW_WEB_DIR=<folder>. A deploy writes into that folder.
const web = process.env.PREVIEW_WEB_DIR ? await startWebFolder(process.env.PREVIEW_WEB_DIR) : null;
if (web) webSiteStore().put({ id: "web_preview", name: process.env.PREVIEW_WEB_NAME ?? "HTML site (preview)", url: web.url, createdAt: new Date().toISOString() });
// The preview's model is the scripted stand-in above: Automation's checks before a run must not ping a real one.
const { autopilot } = await import("../src/autopilot.js");
(autopilot as any).checks = { testModel: async () => ({ ok: true, reply: "ok" }), openBrowser: async () => ({}), sleep: async () => {} };
const runner = new JobRunner(jobs, sites, buildAgent(files, { model, hostinger: null, ...(web ? {} : { browser: null }) }));
const port = Number(process.env.PREVIEW_PORT ?? 8799);
createApp(runner, sites, files, web ? { web: { skipHostCheck: true, remoteFor: () => web.remote } } : {}).listen(port, "127.0.0.1", () => {
  console.log(`\nLivecrafts PREVIEW  →  http://127.0.0.1:${port}\n  data: ${process.env.LC_DATA_DIR}\n  try: "fail" | "slow" | "steps" | "change the hero title to Welcome"\n`);
});
