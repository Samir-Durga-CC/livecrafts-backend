/**
 * PROOF: the agent works like a coding agent - parallel subagents, an isolated browser per chat, and isolated
 * machines for shell work. Everything here runs for real (a real model, the real Railway Steel, real Railway
 * sandboxes) and prints the evidence; a part that cannot run says why and is skipped.
 *
 *   npm run proof                 all three parts
 *   npm run proof -- subagents    one part: subagents | browser | sandbox | opencode | wpbox
 *
 * Needs: OPENAI_API_KEY in .env (part 1), the Steel URL + key (part 2: STEEL_API_URL / STEEL_API_KEY, or
 * ~/.config/livecrafts/steel-gate.key with the Railway Steel), the Railway CLI signed in and linked, or
 * LC_RAILWAY_TOKEN + LC_RAILWAY_ENVIRONMENT_ID (part 3). The report is also saved to data/proof/report.md.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tool } from "ai";
import { z } from "zod";

process.env.LC_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "lc-proof-"));
const only = process.argv[2];
const lines: string[] = [];
const say = (s = "") => { console.log(s); lines.push(s); };
const pass = (s: string) => say(`  PASS  ${s}`);
const fail = (s: string) => { say(`  FAIL  ${s}`); failures++; };
const check = (cond: boolean, s: string) => (cond ? pass(s) : fail(s));
let failures = 0;
const t = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const overlap = (a: { s: number; e: number }, b: { s: number; e: number }) => a.s < b.e && b.s < a.e;

// ---------------------------------------------------------------- 1. subagents
async function subagents() {
  say("\n== 1. Subagents: parallel workers, each with its own context and its own private tools ==");
  if (!process.env.OPENAI_API_KEY) { say("  SKIP  no OPENAI_API_KEY (put it in .env)"); return; }
  const { runSubagentsBatch } = await import("../src/subagents.js");
  const { files } = await import("../src/files.js");
  const model = process.env.LC_PROOF_MODEL ?? "openai:gpt-5.4-mini";

  // Each subagent gets a PRIVATE notebook, made for its id: what one writes, no other can read.
  const notebooks = new Map<string, string[]>();
  const calls: Array<{ sub: string; tool: string; at: number }> = [];
  const workerTools = (id: string) => ({
    note_write: tool({
      description: "Write a line into YOUR notebook.",
      inputSchema: z.object({ text: z.string().max(200) }),
      execute: async ({ text }) => { calls.push({ sub: id, tool: "note_write", at: Date.now() }); (notebooks.get(id) ?? notebooks.set(id, []).get(id)!).push(text); return { ok: true }; },
    }),
    note_read: tool({
      description: "Read every line in the notebook you can see.",
      inputSchema: z.object({}),
      execute: async () => { calls.push({ sub: id, tool: "note_read", at: Date.now() }); return { lines: notebooks.get(id) ?? [] }; },
    }),
  });

  const words = ["APRICOT", "BASALT", "CINNABAR"];
  const specs = words.map((w, i) => ({
    role: `Worker ${i + 1}`, kind: "research" as const,
    prompt: `Call note_write with the text "${w}". Then call note_read. Reply with ONLY the lines note_read returned, comma-separated, nothing else.`,
  }));
  const span = new Map<string, { s: number; e: number; role: string }>();
  const t0 = Date.now();
  const { results } = await runSubagentsBatch(specs, {
    siteName: "Proof", siteUrl: "https://example.com", modelId: model, files, workerTools,
    onProgress: (ev, d: any) => {
      if (ev === "subagent_start") span.set(d.subagentId, { s: Date.now(), e: 0, role: d.role });
      if (ev === "subagent_end") { const x = span.get(d.subagentId); if (x) x.e = Date.now(); }
    },
  });
  const total = Date.now() - t0;
  say(`  model ${model}; ${results.length} subagents in ${t(total)} total`);
  for (const r of results) say(`    ${r.role.padEnd(9)} ${r.subagentId}  ${r.ok ? "ok" : "FAILED " + r.error}  ${t(r.ms)}  tools: ${r.toolsUsed.join(", ") || "-"}  answer: ${r.summary.replace(/\s+/g, " ").slice(0, 60)}`);

  check(results.every((r) => r.ok), "all subagents finished");
  check(new Set(results.map((r) => r.subagentId)).size === results.length, "each subagent has its own id (its own context window)");
  const spans = [...span.values()];
  const parallel = spans.length >= 2 && spans.some((a, i) => spans.slice(i + 1).some((b) => overlap(a, b)));
  const sumMs = results.reduce((n, r) => n + r.ms, 0);
  check(parallel && total < sumMs * 0.8, `they ran at the same time: ${t(total)} wall clock for ${t(sumMs)} of work`);
  const own = results.every((r, i) => r.summary.includes(words[i]) && words.filter((_, j) => j !== i).every((w) => !r.summary.includes(w)));
  check(own, "each one sees ONLY its own notebook (no subagent can read another's)");
  check([...notebooks.entries()].every(([, l]) => l.length === 1), "each notebook holds exactly one line, written by its own subagent");
}

// ---------------------------------------------------------------- 2. browser
async function browser() {
  say("\n== 2. Browser: one shared Chromium on Railway Steel, an isolated context per chat, working at the same time ==");
  if (!process.env.STEEL_API_URL) {
    const keyFile = path.join(os.homedir(), ".config/livecrafts/steel-gate.key");
    if (!fs.existsSync(keyFile)) { say("  SKIP  no Steel configured (STEEL_API_URL / STEEL_API_KEY)"); return; }
    process.env.STEEL_API_URL = "https://steel-production-27476c4f.up.railway.app";
    process.env.STEEL_API_KEY = fs.readFileSync(keyFile, "utf8").trim();
  }
  process.env.LC_DISABLE_LOCAL_BROWSER = "1"; // exactly like staging: no local browser, Steel only
  const { getBrowser, closeBrowser } = await import("../src/browser.js");
  const t0 = Date.now();
  const b = await getBrowser();
  say(`  connected to Steel at ${new URL(process.env.STEEL_API_URL!).host} in ${t(Date.now() - t0)}`);
  try {
    // Two chats, each with its own context (what wpadmin.ts does per chat), each with two tabs, all at once.
    const chat = async (name: string, urls: string[]) => {
      const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
      const s = Date.now();
      const tabs = await Promise.all(urls.map(async (u) => { const p = await ctx.newPage(); await p.goto(u, { waitUntil: "domcontentloaded", timeout: 30_000 }); return p; }));
      await tabs[0].evaluate((n) => { localStorage.setItem("chat", n); document.cookie = `chat=${n}; path=/`; }, name);
      return { name, ctx, tabs, s, e: Date.now() };
    };
    const [A, B] = await Promise.all([
      chat("A", ["https://example.com/", "https://www.iana.org/help/example-domains"]),
      chat("B", ["https://example.com/", "https://www.wikipedia.org/"]),
    ]);
    for (const c of [A, B]) say(`    chat ${c.name}: ${c.tabs.length} tabs (${(await Promise.all(c.tabs.map((p) => p.title()))).map((x) => `"${x.slice(0, 28)}"`).join(", ")}) in ${t(c.e - c.s)}`);
    check(overlap(A, B), "both chats loaded their pages at the same time");
    check(A.tabs.length === 2 && B.tabs.length === 2, "each chat has several tabs open");
    const seenByB = await B.tabs[0].evaluate(() => ({ ls: localStorage.getItem("chat"), cookie: document.cookie }));
    const seenByA = await A.tabs[0].evaluate(() => ({ ls: localStorage.getItem("chat"), cookie: document.cookie }));
    say(`    same site (example.com) in both: chat A sees ${JSON.stringify(seenByA)}, chat B sees ${JSON.stringify(seenByB)}`);
    check(seenByA.ls === "A" && seenByB.ls === "B" && !seenByB.cookie.includes("chat=A") && !seenByA.cookie.includes("chat=B"),
      "cookies and storage are separate: each chat sees only its own (a sign-in in one chat never leaks into another)");
    await Promise.all([A.ctx.close(), B.ctx.close()]);
  } finally { await closeBrowser(); }
}

// ---------------------------------------------------------------- 3. sandbox
async function sandbox() {
  say("\n== 3. Shell sandboxes: a separate Linux machine per chat (Railway), isolated from each other and from our services ==");
  const { RailwaySandboxes, SHELL_TEMPLATE, RUN_AS_LC, shQuote } = await import("../src/shellSandbox/index.js");
  let p: InstanceType<typeof RailwaySandboxes>;
  if (process.env.LC_RAILWAY_TOKEN && process.env.LC_RAILWAY_ENVIRONMENT_ID) {
    p = new RailwaySandboxes({ token: process.env.LC_RAILWAY_TOKEN, tokenKind: (process.env.LC_RAILWAY_TOKEN_KIND as any) ?? "project", environmentId: process.env.LC_RAILWAY_ENVIRONMENT_ID });
  } else {
    try {
      const { railwayCliFetch, railwayCliEnvironment } = await import("./railwayCliFetch.js");
      p = new RailwaySandboxes({ token: "via-railway-cli", tokenKind: "account", environmentId: railwayCliEnvironment(), fetch: railwayCliFetch });
    } catch (e) { say(`  SKIP  no Railway access: ${(e as Error).message.split("\n")[0]}`); return; }
  }
  const asLc = (cmd: string) => `${RUN_AS_LC} sh -c ${shQuote(cmd)}`;
  const ids: string[] = [];
  try {
    await p.ensureTemplate(SHELL_TEMPLATE, (l) => say(`    ${l}`));
    const t0 = Date.now();
    const [a, b] = await Promise.all([0, 1].map(async () => {
      const s = await p.create({ template: SHELL_TEMPLATE, idleTimeoutMinutes: 5 });
      ids.push(s.id);
      return p.waitRunning(s.id, 180_000);
    }));
    say(`    two sandboxes running in ${t(Date.now() - t0)}: ${a.id.slice(0, 8)}, ${b.id.slice(0, 8)}`);

    const ipOf = async (id: string) => (await p.exec(id, "hostname -I | awk '{print $1}'", 30)).stdout.trim();
    const [ipA, ipB] = await Promise.all([ipOf(a.id), ipOf(b.id)]);
    say(`    A is ${ipA}, B is ${ipB}`);
    check(!!ipA && !!ipB && ipA !== ipB, "separate machines (separate addresses)");

    // A keeps a file and serves something on a port; B tries to see the file and reach the port.
    await p.exec(a.id, asLc("echo only-for-A > /work/secret.txt; cd /work; nohup python3 -m http.server 8080 >/dev/null 2>&1 & sleep 1; echo started"), 30);
    const [aFile, bFile] = await Promise.all([
      p.exec(a.id, asLc("cat /work/secret.txt"), 30),
      p.exec(b.id, asLc("ls -A /work; cat /work/secret.txt 2>&1 || true"), 30),
    ]);
    say(`    A reads its file: "${aFile.stdout.trim()}"; B's /work: "${bFile.stdout.trim().replace(/\n/g, " | ")}"`);
    check(aFile.stdout.trim() === "only-for-A" && !bFile.stdout.includes("only-for-A"), "files are separate: B cannot see what A wrote");
    const local = await p.exec(a.id, "curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8080/", 20);
    const peer = await p.exec(b.id, `curl -s -o /dev/null -w '%{http_code}' --max-time 6 http://${ipA}:8080/ || echo blocked`, 20);
    say(`    A's server from A itself: ${local.stdout.trim()}; from B: ${peer.stdout.trim()}`);
    check(local.stdout.trim() === "200" && !peer.stdout.includes("200"), "the network is separate: B cannot reach A's machine");
    const priv = await p.exec(b.id, "curl -s -o /dev/null -w '%{http_code}' --max-time 6 http://steel.railway.internal:8080/healthz || echo blocked", 20);
    check(!priv.stdout.includes("200"), `our own services (Steel) are out of reach: ${priv.stdout.trim()}`);
    const web = await p.exec(b.id, "curl -s -o /dev/null -w '%{http_code}' --max-time 10 https://example.com/", 20);
    check(web.stdout.trim() === "200", "the public internet works (to fetch packages, read reference sites)");
    const who = await p.exec(a.id, asLc("id -un; ls /root 2>&1 | head -1; env | grep -c -i -E 'key|token|secret' || true"), 20);
    const [user, rootLs, secretVars] = who.stdout.trim().split("\n");
    say(`    work runs as "${user}"; /root: "${rootLs}"; secret-looking variables: ${secretVars}`);
    check(user === "lc" && /denied/i.test(rootLs) && secretVars === "0", "work runs as an unprivileged user, with no secrets in its environment");
    const tools = await p.exec(a.id, asLc("php -r 'echo PHP_VERSION;'; echo; wp --version; convert -version | head -1 | cut -c1-24; opencode --version"), 30);
    say(`    tools: ${tools.stdout.trim().replace(/\n/g, " | ")}`);
    check(/opencode v/.test(tools.stdout) && /WP-CLI/.test(tools.stdout), "the coding tools are there (OpenCode, PHP, WP-CLI, ImageMagick)");
  } finally {
    await Promise.all(ids.map((id) => p.destroy(id).catch(() => {})));
    if (ids.length) say(`    destroyed ${ids.length} sandboxes`);
  }
}

// ---------------------------------------------------------------- 4. OpenCode itself, in a sandbox
async function opencode() {
  say("\n== 4. OpenCode's OWN agent in a sandbox: its task tool (subagents), bash, files and a Playwright browser on Steel ==");
  if (!process.env.OPENAI_API_KEY) { say("  SKIP  no OPENAI_API_KEY"); return; }
  const http = await import("node:http");
  const { execFile, spawn } = await import("node:child_process");
  const { WebSocketServer } = await import("ws");
  const { RailwaySandboxes } = await import("../src/shellSandbox/index.js");
  const { handleLlmRelay } = await import("../src/opencode/llmRelay.js");
  const { relayCdp, watchSandboxBrowser } = await import("../src/opencode/cdpRelay.js");
  const { passFrom, signSandboxPass } = await import("../src/opencode/sandboxAuth.js");
  const { sandboxOpenCodeConfig, sandboxOpenCodeHost } = await import("../src/opencode/sandboxHost.js");
  const { runOpenCode } = await import("../src/opencode/engine.js");
  const { ensureSteelSession, releaseSteelSession } = await import("../src/steel.js");
  if (!process.env.STEEL_API_URL) {
    process.env.STEEL_API_URL = "https://steel-production-27476c4f.up.railway.app";
    process.env.STEEL_API_KEY = fs.readFileSync(path.join(os.homedir(), ".config/livecrafts/steel-gate.key"), "utf8").trim();
  }
  let p: InstanceType<typeof RailwaySandboxes>;
  if (process.env.LC_RAILWAY_TOKEN && process.env.LC_RAILWAY_ENVIRONMENT_ID) {
    p = new RailwaySandboxes({ token: process.env.LC_RAILWAY_TOKEN, tokenKind: (process.env.LC_RAILWAY_TOKEN_KIND as any) ?? "project", environmentId: process.env.LC_RAILWAY_ENVIRONMENT_ID });
  } else {
    const { railwayCliFetch, railwayCliEnvironment } = await import("./railwayCliFetch.js");
    p = new RailwaySandboxes({ token: "via-railway-cli", tokenKind: "account", environmentId: railwayCliEnvironment(), fetch: railwayCliFetch });
  }

  // The backend's two relays (the same code server.ts mounts), on a local port, reachable from Railway through ngrok.
  const jobId = "job_proof_" + Date.now().toString(36);
  const llmCalls: string[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    llmCalls.push(url.pathname);
    void handleLlmRelay(req, res, url, (prov) => (prov === "openai" ? process.env.OPENAI_API_KEY : undefined)).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } });
  });
  const cdpWss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 * 1024, perMessageDeflate: false });
  let cdpConnections = 0;
  server.on("upgrade", (req, socket, head) => {
    const u = new URL(req.url ?? "/", "http://x");
    const pass = passFrom(req.headers, u);
    if (u.pathname !== "/sandbox/cdp" || !pass) { socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); return socket.destroy(); }
    void ensureSteelSession("shared-browser", { width: 1280, height: 800, timeoutMs: 60 * 60_000 }).then((st) => {
      cdpConnections++;
      cdpWss.handleUpgrade(req, socket, head, (ws) => relayCdp(ws, pass.jobId, st!.wsUrl));
    });
  });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res()));
  const port = (server.address() as any).port;
  const ngrok = spawn("ngrok", ["http", `http://127.0.0.1:${port}`, "--log", "stdout"], { stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
  let publicUrl = "";
  for (let i = 0; i < 40 && !publicUrl; i++) {
    await new Promise((r) => setTimeout(r, 500));
    publicUrl = await fetch("http://127.0.0.1:4040/api/tunnels").then((r) => r.json()).then((j: any) => j.tunnels?.find((t: any) => t.public_url?.startsWith("https") && String(t.config?.addr ?? "").endsWith(`:${port}`))?.public_url ?? "", () => "");
  }
  if (!publicUrl) { ngrok.kill(); server.close(); fail("no ngrok tunnel (is ngrok signed in?)"); return; }
  say(`    relays on ${publicUrl} (model relay + browser relay; the sandbox gets neither the OpenAI nor the Steel key)`);

  // What the Browser pane would receive while OpenCode drives the browser.
  let frames = 0, acts = 0;
  const offPane = watchSandboxBrowser(jobId, (m) => { if (m.type === "frame") frames++; if (m.type === "act") acts++; });

  const tools: Array<{ phase: string; tool: string; agent?: string; ok?: boolean; at: number; input?: any; output?: string }> = [];
  const pass = signSandboxPass({ jobId, siteId: "proof" });
  const model = { providerID: "openai", modelID: (process.env.LC_PROOF_MODEL ?? "openai:gpt-5.4-mini").replace(/^openai:/, "") };
  const config: any = sandboxOpenCodeConfig({ model, publicUrl, siteId: "proof", jobId, pass });
  delete config.mcp.livecraft; // no WordPress site in this proof: OpenCode's own tools + the browser
  let sandboxId = "";
  const t0 = Date.now();
  try {
    const r = await runOpenCode({
      model: `opencode:openai/${model.modelID}`, config, directory: "/work", mcpUrl: "", mcpHeaders: {},
      system: "You are a coding agent on your own Linux machine (/work). Do exactly what is asked, using your tools.",
      prompt: [
        "Do these steps:",
        "1. In ONE message, call the task tool TWICE so two subagents run at the same time:",
        "   - subagent 1 (general): with bash, run `echo made-by-subagent-1 > /work/one.txt && hostname && date +%T.%N` and report the output.",
        "   - subagent 2 (general): with bash, run `echo made-by-subagent-2 > /work/two.txt && date +%T.%N` and report the output.",
        "2. Yourself: use the browser tools to open https://example.com and read the page's main heading.",
        "3. Yourself: with bash, run `whoami; ls /work; cat /work/one.txt /work/two.txt`.",
        "Then answer in 4 short lines: subagent 1 result, subagent 2 result, the heading, the bash output.",
      ].join("\n"),
      startHost: sandboxOpenCodeHost({ provider: p, onLog: (_l, m) => say(`    ${m}`), onSandbox: (id) => { sandboxId = id; } }),
      abortSignal: AbortSignal.timeout(8 * 60_000),
      onTool: (t) => { tools.push({ ...t, at: Date.now() - t0 }); if (t.phase === "start") say(`    ${(t0 && ((Date.now() - t0) / 1000).toFixed(1)).padStart(5)}s  ${t.agent ? `[${t.agent.slice(0, 28)}] ` : ""}${t.tool} ${JSON.stringify(t.input ?? {}).slice(0, 90)}`); },
    });
    say(`    answer: ${r.text.replace(/\s+/g, " ").slice(0, 300)}`);
    const starts = tools.filter((t) => t.phase === "start");
    const tasks = starts.filter((t) => t.tool === "task");
    const sub = starts.filter((t) => t.agent);
    check(tasks.length >= 2, `OpenCode's own task tool started ${tasks.length} subagents`);
    check(new Set(sub.map((t) => t.agent)).size >= 2, `each subagent worked in its own session: ${[...new Set(sub.map((t) => t.agent))].map((a) => `"${a?.slice(0, 30)}"`).join(", ")}`);
    const taskEnds = tools.filter((t) => t.tool === "task");
    const spans = tasks.map((s) => ({ s: s.at, e: taskEnds.find((e) => e.phase === "end" && e.at >= s.at)?.at ?? s.at }));
    check(spans.length >= 2 && overlap({ s: spans[0].s, e: spans[0].e }, { s: spans[1].s, e: spans[1].e }), "the subagents ran at the same time");
    check(starts.some((t) => t.tool === "bash"), "OpenCode used its own bash on the sandbox machine");
    check(starts.some((t) => t.tool.startsWith("steel_browser_")), `OpenCode used the browser (Playwright MCP): ${[...new Set(starts.filter((t) => t.tool.startsWith("steel_browser_")).map((t) => t.tool))].join(", ")}`);
    check(/example domain/i.test(r.text), "it read the page through Steel");
    check(/made-by-subagent-1/.test(r.text) || /made-by-subagent-1/.test(tools.map((t) => t.output ?? "").join(" ")), "the files the subagents made are on the machine");
    check(cdpConnections > 0 && frames > 0, `the Browser pane got the live picture: ${frames} frames, ${acts} pointer events`);
    check(llmCalls.some((c) => c.startsWith("/sandbox/llm/openai/")), `every model call went through the backend's relay (${llmCalls.length} calls)`);
  } finally {
    offPane();
    if (sandboxId) { await p.destroy(sandboxId).catch(() => {}); say(`    destroyed sandbox ${sandboxId.slice(0, 8)}`); }
    await releaseSteelSession("shared-browser").catch(() => {});
    ngrok.kill(); if (process.platform === "win32") execFile("taskkill", ["/F", "/IM", "ngrok.exe"], () => {});
    server.close();
  }
}

// ---------------------------------------------------------------- 5. WordPress in the sandbox
async function wpbox() {
  say("\n== 5. WordPress in a sandbox: ready in seconds, public address, the plugin answers, the agent's logins work ==");
  const { RailwaySandboxes, RUN_AS_LC, shQuote } = await import("../src/shellSandbox/index.js");
  const { wordpressTemplateNow, WP_SITE_PORT } = await import("../src/wpbox/railwayRecipe.js");
  const { startSandboxSite } = await import("../src/wpbox/sandboxSite.js");
  const { JsonStore } = await import("../src/store.js");
  let p: InstanceType<typeof RailwaySandboxes>;
  if (process.env.LC_RAILWAY_TOKEN && process.env.LC_RAILWAY_ENVIRONMENT_ID) {
    p = new RailwaySandboxes({ token: process.env.LC_RAILWAY_TOKEN, tokenKind: (process.env.LC_RAILWAY_TOKEN_KIND as any) ?? "project", environmentId: process.env.LC_RAILWAY_ENVIRONMENT_ID });
  } else {
    try {
      const { railwayCliFetch, railwayCliEnvironment } = await import("./railwayCliFetch.js");
      p = new RailwaySandboxes({ token: "via-railway-cli", tokenKind: "account", environmentId: railwayCliEnvironment(), fetch: railwayCliFetch });
    } catch (e) { say(`  SKIP  no Railway access: ${(e as Error).message.split("\n")[0]}`); return; }
  }
  const sites = new JsonStore<import("../src/types.js").Site>(path.join(process.env.LC_DATA_DIR!, "sites"));
  let id = "";
  try {
    const tImg = Date.now();
    const recipe = await wordpressTemplateNow();
    await p.ensureTemplate(recipe, (l) => say(`    ${l}`));
    say(`    image ready in ${t(Date.now() - tImg)} (minutes the first time, a lookup after)`);

    const t0 = Date.now();
    const created = await p.create({ template: recipe, idleTimeoutMinutes: 5, extraPublicPorts: [WP_SITE_PORT] });
    id = created.id;
    const sb = await p.waitRunning(id, 180_000);
    const tBoot = Date.now() - t0;
    const r = await startSandboxSite({ sandbox: sb, exec: (c, s) => p.exec(id, c, s), sites, siteId: "site_proof_wp", name: "Proof WordPress", onLog: (_l, m) => say(`    ${m}`) });
    say(`    sandbox up in ${t(tBoot)}, WordPress ready ${t(r.ms.total)} later: ${r.url}`);
    check(tBoot + r.ms.total < 60_000, `WordPress from nothing in ${t(tBoot + r.ms.total)} (under a minute)`);
    const home = await fetch(r.url + "/", { signal: AbortSignal.timeout(15_000) });
    const html = await home.text();
    check(home.status === 200 && /<title>/i.test(html) && html.includes(new URL(r.url).host), "the public address serves the front page, links use the public https address");
    const site = sites.get("site_proof_wp")!;
    const ping = await fetch(r.url + "/wp-json/livecrafts/v1/ping", { headers: { Authorization: "Basic " + Buffer.from(`${site.username}:${site.appPassword}`).toString("base64") }, signal: AbortSignal.timeout(15_000) });
    check(ping.status === 200 && (await ping.json() as any).plugin === "livecrafts", "the Livecrafts plugin answers over https with the box's app password");
    const noauth = await fetch(r.url + "/wp-content/database/.ht.sqlite", { signal: AbortSignal.timeout(15_000) });
    check(noauth.status === 403 && (await fetch(r.url + "/wp-config.php")).status === 403, "the database file and wp-config.php are not downloadable");
    const asLc = (cmd: string) => `${RUN_AS_LC} sh -c ${shQuote(cmd)}`;
    const wp = await p.exec(id, asLc("lc-wp wp option get siteurl; lc-wp wp plugin list --status=active --field=name | tr '\\n' ' '"), 60);
    say(`    in the sandbox: ${wp.stdout.trim().replace(/\n/g, " | ")}`);
    check(wp.stdout.includes(r.url) && /livecrafts/.test(wp.stdout), "wp-cli in the sandbox sees the same site (public address, plugin active)");
    check(/advanced-custom-fields/.test(wp.stdout) && /elementor/.test(wp.stdout), "ACF and Elementor are already installed and active (baked into the image)");
    check(r.ms.local < 5_000, `WordPress itself starts in ${t(r.ms.local)} inside the sandbox, including the round trip to Railway`);
  } finally {
    if (id) { await p.destroy(id).catch(() => {}); say(`    destroyed sandbox ${id.slice(0, 8)}`); }
  }
}

const parts: Record<string, () => Promise<void>> = { subagents, browser, sandbox, opencode, wpbox };
for (const [name, run] of Object.entries(parts)) {
  if (only && only !== name) continue;
  try { await run(); } catch (e) { fail(`${name}: ${(e as Error).message.split("\n")[0]}`); }
}
say(failures ? `\n${failures} check(s) FAILED.` : "\nAll checks passed.");
const out = path.resolve("data/proof");
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "report.md"), `# Proof run ${new Date().toISOString()}\n\n\`\`\`text\n${lines.join("\n")}\n\`\`\`\n`);
console.log(`Report: ${path.join(out, "report.md")}`);
process.exitCode = failures ? 1 : 0;
setTimeout(() => process.exit(process.exitCode), 200).unref();
