#!/usr/bin/env node
/**
 * Livecrafts connector - lets a Livecrafts backend on a server use the Claude CLI on YOUR computer.
 *
 *   node livecrafts-connector.mjs --server https://livecrafts.example.com --token lcc_...
 *   node livecrafts-connector.mjs            (later: the server and token are remembered)
 *
 * Needs Node.js 22+ and Claude Code installed and signed in ("claude auth login"). No other install: this one file.
 *
 * It keeps one outbound connection open to the backend (no port is opened on this computer) and, for every agent
 * step the backend sends, runs:
 *
 *   claude --print --tools "" --safe-mode --strict-mcp-config --no-session-persistence ...
 *
 * in an empty folder, with every tool switched off: Claude only ANSWERS - it cannot read or change files, run
 * commands, or use MCP servers on this computer. The backend sends only the model name, the instructions and the
 * conversation; the command line is built here, so the backend cannot make this computer run anything else.
 * The flags are the same as jobArgs() in the backend's src/claudeCli.ts - keep the two in step.
 *
 * Stop it with Ctrl+C. Revoke it from anywhere in Livecrafts: Integrations -> AI models -> Your computer.
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const VERSION = "1.2.0";
const CONFIG = process.env.LC_CONNECTOR_CONFIG || path.join(os.homedir(), ".livecrafts-connector.json");
const MAX_PARALLEL = 3;
const EFFORTS = new Set(["", "low", "medium", "high", "xhigh", "max"]);

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] ?? "" : undefined; };
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);

if (typeof WebSocket === "undefined") {
  console.error(`Node.js ${process.versions.node} is too old: the connector needs Node.js 22 or newer (nodejs.org).`);
  process.exit(1);
}

/* ------------------------------------------------------------------ settings */

let saved = {};
try { saved = JSON.parse(fs.readFileSync(CONFIG, "utf8")); } catch { /* first run */ }
const server = (arg("server") ?? saved.server ?? "").replace(/\/+$/, "");
const token = arg("token") ?? saved.token ?? "";
if (!/^https?:\/\/[^/]+/.test(server) || !/^lcc_[a-f0-9]{48}$/.test(token)) {
  console.error("Start it with the command Livecrafts shows under Integrations -> AI models -> Your computer:\n" +
    "  node livecrafts-connector.mjs --server https://<your backend> --token lcc_...");
  process.exit(1);
}
if (arg("server") || arg("token")) {
  fs.writeFileSync(CONFIG, JSON.stringify({ server, token }, null, 2), { mode: 0o600 });
  log(`Saved to ${CONFIG} - next time just run: node livecrafts-connector.mjs`);
}

/* ------------------------------------------------------------------ the Claude CLI on this computer */

/** Claude Code installs as claude.exe (installer), claude.cmd (npm on Windows, needs cmd.exe) or plain `claude`. */
const asBin = (p) => process.platform === "win32" && /\.(cmd|bat)$/i.test(p)
  ? { cmd: process.env.ComSpec || "cmd.exe", prefix: ["/d", "/s", "/c", p], label: p }
  : { cmd: p, prefix: [], label: p };
const candidates = () => process.env.LC_CLAUDE_BIN
  ? [asBin(process.env.LC_CLAUDE_BIN)]
  : process.platform === "win32"
    ? [asBin("claude.exe"), asBin("claude"), asBin("claude.cmd")]
    : [asBin("claude"), asBin(path.join(os.homedir(), ".local", "bin", "claude")), asBin("/usr/local/bin/claude")];

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "livecrafts-connector-"));
const childEnv = () => ({ ...process.env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });

function exec(bin, args, stdin = "", timeoutMs = 25_000) {
  return new Promise((resolve) => {
    let child, out = "", err = "";
    try { child = spawn(bin.cmd, [...bin.prefix, ...args], { cwd: scratch, windowsHide: true, env: childEnv() }); }
    catch (e) { return resolve({ code: null, out, err: String(e.message) }); }
    const t = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => { clearTimeout(t); resolve({ code: null, out, err: String(e.message) }); });
    child.on("close", (code) => { clearTimeout(t); resolve({ code, out, err }); });
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
  });
}

let bin = null;
async function claudeStatus() {
  const s = { installed: false, loggedIn: false };
  bin = null;
  for (const b of candidates()) {
    const v = await exec(b, ["--version"]);
    if (v.code === 0 && /\d+\.\d+/.test(v.out)) { bin = b; s.installed = true; s.version = v.out.trim().split("\n")[0].slice(0, 60); break; }
  }
  if (!bin) { s.error = "Claude Code was not found on this computer."; s.fix = "Install Claude Code (claude.com/claude-code), then restart the connector."; return s; }
  const a = await exec(bin, ["auth", "status"]);
  try { const o = JSON.parse(a.out.slice(a.out.indexOf("{"))); s.loggedIn = !!o.loggedIn; if (o.authMethod && o.authMethod !== "none") s.authMethod = o.authMethod; } catch { /* older CLI */ }
  if (!s.loggedIn && process.env.ANTHROPIC_API_KEY) { s.loggedIn = true; s.authMethod = "apiKey"; }
  if (!s.loggedIn) { s.error = "Claude Code is installed but not signed in."; s.fix = 'Run "claude auth login" on this computer, then restart the connector.'; }
  return s;
}

let codexBin = null;
async function codexStatus() {
  const s = { installed: false, loggedIn: false };
  codexBin = null;
  const list = process.platform === "win32"
    ? [asBin("codex.exe"), asBin("codex"), asBin("codex.cmd")]
    : [asBin("codex"), asBin(path.join(os.homedir(), ".local", "bin", "codex")), asBin("/usr/local/bin/codex")];
  for (const b of list) {
    const v = await exec(b, ["--version"]);
    if (v.code === 0 && /\d+\.\d+/.test(v.out)) { codexBin = b; s.installed = true; s.version = v.out.trim().split("\n").pop().slice(0, 60); break; }
  }
  if (!codexBin) { s.error = "Codex CLI was not found on this computer."; s.fix = 'Install with "npm install -g @openai/codex", then restart the connector.'; return s; }
  const a = await exec(codexBin, ["login", "status"]);
  s.loggedIn = a.code === 0;
  if (s.loggedIn) {
    try {
      const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
      const cache = JSON.parse(await fs.promises.readFile(path.join(home, "models_cache.json"), "utf8"));
      s.models = cache.models.filter(m => m?.visibility === "list" && typeof m.slug === "string" && /^[\w.-]{1,80}$/.test(m.slug))
        .map(m => m.slug).slice(0, 64);
    } catch { /* use the CLI default */ }
  }
  if (!s.loggedIn) { s.error = "Codex CLI is installed but not signed in."; s.fix = 'Run "codex login" on this computer, then restart the connector.'; }
  return s;
}

/** The command line - built HERE from plain fields, never taken from the backend. Same flags as jobArgs(). */
function argsFor(job, systemFile) {
  return [
    "--print",
    "--model", job.model,
    "--system-prompt-file", systemFile,
    "--tools", "",
    "--safe-mode",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--permission-prompts", "none",
    ...(job.effort ? ["--effort", job.effort] : []),
    "--input-format", "stream-json",
    "--output-format", "stream-json", "--verbose",
    ...(job.stream ? ["--include-partial-messages"] : []),
  ];
}

/* ------------------------------------------------------------------ the connection */

const running = new Map();
let ws = null, hello = null, backoff = 1000, stopping = false;

function send(o) { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); }

function codexArgsFor(job) {
  const args = ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "-s", "read-only"];
  if (job.model && job.model !== "default") args.push("-m", job.model);
  args.push("-");
  return args;
}

function runJob(id, job, timeoutMs) {
  const agent = job?.agent === "codex" ? "codex" : "claude";
  const bad = typeof job?.model !== "string" || !/^[A-Za-z0-9._:[\]-]{1,60}$/.test(job.model) ? "model"
    : !EFFORTS.has(job.effort ?? "") ? "effort"
    : typeof job.system !== "string" || typeof job.stdin !== "string" ? "content" : "";
  if (bad) return send({ type: "exit", id, code: null, error: `The connector refused this step (bad ${bad}).` });
  if (agent === "codex") {
    if (!codexBin || !hello?.agents.codex?.loggedIn) return send({ type: "exit", id, code: null, error: hello?.agents.codex?.error ?? "Codex CLI is not ready on this computer." });
  } else {
    if (!bin || !hello?.agents.claude?.loggedIn) return send({ type: "exit", id, code: null, error: hello?.agents.claude?.error ?? "Claude Code is not ready on this computer." });
  }
  if (running.size >= MAX_PARALLEL) return send({ type: "exit", id, code: null, error: `This computer is already running ${MAX_PARALLEL} steps - try again in a moment.` });

  const systemFile = agent === "claude" ? path.join(scratch, `sys-${crypto.randomBytes(6).toString("hex")}.txt`) : "";
  if (systemFile) fs.writeFileSync(systemFile, job.system, "utf8");
  const target = agent === "codex" ? codexBin : bin;
  const cliArgs = agent === "codex" ? codexArgsFor(job) : argsFor(job, systemFile);
  let child;
  try { child = spawn(target.cmd, [...target.prefix, ...cliArgs], { cwd: scratch, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: childEnv() }); }
  catch (e) { if (systemFile) fs.rmSync(systemFile, { force: true }); return send({ type: "exit", id, code: null, error: String(e.message) }); }

  const started = Date.now();
  const limit = setTimeout(() => { try { child.kill(); } catch {} }, Math.min(Math.max(Number(timeoutMs) || 240_000, 10_000), 15 * 60_000) + 5_000);
  running.set(id, child);
  log(`step ${id.slice(-6)}: ${agent} ${job.model}${job.effort ? " (" + job.effort + ")" : ""} ...`);
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d) => send({ type: "out", id, data: d }));
  child.stderr.on("data", (d) => send({ type: "err", id, data: d.slice(0, 4000) }));
  const done = (code, error) => {
    if (!running.has(id)) return;
    running.delete(id);
    clearTimeout(limit);
    if (systemFile) fs.rmSync(systemFile, { force: true });
    log(`step ${id.slice(-6)}: ${code === 0 ? "done" : "ended (" + (error ?? "exit " + code) + ")"} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    send({ type: "exit", id, code, ...(error ? { error } : {}) });
  };
  child.on("error", (e) => done(null, String(e.message)));
  child.on("close", (code) => done(code));
  child.stdin.on("error", () => {});
  child.stdin.end(agent === "codex" && job.system ? `<system>\n${job.system}\n</system>\n\n${job.stdin}` : job.stdin);
}

  // Remote browser binary discovery for CDP relay when the backend itself (e.g. Hostinger) has no Chrome.
  const noBrowser = process.argv.includes("--no-browser");
  const visibleBrowser = process.argv.includes("--visible");
  const findBrowser = () => {
    if (noBrowser) return "";
    const checks = process.env.LC_BROWSER_PATH ? [process.env.LC_BROWSER_PATH]
      : process.platform === "win32"
        ? [
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
            "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
          ]
        : process.platform === "darwin"
          ? [
              "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
              "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            ]
          : [
              "/usr/bin/google-chrome",
              "/usr/bin/google-chrome-stable",
              "/usr/bin/chromium",
              "/usr/bin/chromium-browser",
              "/usr/bin/microsoft-edge",
            ];
    for (const p of checks) { try { if (fs.existsSync(p)) return p; } catch {} }
    return "";
  };
  const browserPath = findBrowser();
  let chromeChild = null, chromeWsUrl = "", chromeStartP = null, cdpProfile = "";
  let chromeWs = null, chromeWsReadyP = null, cdpSeq = 1;
  const cdpPending = new Map();
  const cdpTargets = new Map(); // sessionKey -> { targetId, sessionId, width, height }

  async function ensureChromeWs() {
    if (!browserPath) throw new Error("No local Chrome/Edge found for remote browser.");
    if (chromeWs && chromeWs.readyState === WebSocket.OPEN) return chromeWs;
    if (chromeWsReadyP) return chromeWsReadyP;
    chromeWsReadyP = (async () => {
      if (!chromeWsUrl || !chromeChild || chromeChild.killed || chromeChild.exitCode !== null) {
        cdpProfile = fs.mkdtempSync(path.join(os.tmpdir(), "lc-cdp-"));
        const args = [
          ...(visibleBrowser ? [] : ["--headless=new"]),
          "--remote-debugging-port=0",
          `--user-data-dir=${cdpProfile}`,
          "--no-first-run",
          "--no-default-browser-check",
          ...(process.platform === "linux" ? ["--no-sandbox"] : []),
        ];
        const ch = spawn(browserPath, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: !visibleBrowser });
        chromeChild = ch;
        chromeWsUrl = await new Promise((res, rej) => {
          let buf = "";
          const timer = setTimeout(() => rej(new Error("Chrome DevTools did not start in time: " + buf.slice(0, 300))), 15_000);
          ch.stderr.on("data", (d) => {
            buf += d;
            const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
            if (m) { clearTimeout(timer); res(m[1]); }
          });
          ch.once("exit", (code) => { clearTimeout(timer); rej(new Error(`Chrome exited early (${code}): ${buf.slice(0, 300)}`)); });
        });
        ch.once("exit", () => {
          chromeWsUrl = ""; chromeChild = null; chromeWs = null; cdpTargets.clear();
          try { fs.rmSync(cdpProfile, { recursive: true, force: true }); } catch {}
        });
      }
      const lws = new WebSocket(chromeWsUrl);
      await new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error("Timed out connecting to Chrome DevTools WebSocket.")), 10_000);
        lws.onopen = () => { clearTimeout(timer); res(); };
        lws.onerror = () => { clearTimeout(timer); rej(new Error("Could not open Chrome DevTools WebSocket.")); };
      });
      lws.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(String(ev.data)); } catch { return; }
        if (m.id && cdpPending.has(m.id)) {
          const p = cdpPending.get(m.id);
          cdpPending.delete(m.id);
          clearTimeout(p.t);
          if (m.error) p.rej(new Error(m.error.message || JSON.stringify(m.error)));
          else p.res(m.result);
        }
      };
      lws.onclose = () => {
        chromeWs = null;
        cdpTargets.clear();
        for (const [mid, p] of cdpPending) { cdpPending.delete(mid); clearTimeout(p.t); p.rej(new Error("Chrome closed.")); }
      };
      chromeWs = lws;
      log(`Browser ready (${path.basename(browserPath)}${visibleBrowser ? ", visible" : ""}).`);
      return lws;
    })().finally(() => { chromeWsReadyP = null; });
    return chromeWsReadyP;
  }

  function cdpCall(method, params = {}, sessionId = undefined, timeoutMs = 20_000) {
    return (async () => {
      const lws = await ensureChromeWs();
      const mid = cdpSeq++;
      return new Promise((res, rej) => {
        const t = setTimeout(() => { cdpPending.delete(mid); rej(new Error(`CDP timeout: ${method}`)); }, timeoutMs);
        cdpPending.set(mid, { res, rej, t });
        lws.send(JSON.stringify({ id: mid, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
    })();
  }

  const DEV_SPEC = { desktop: { width: 1366, height: 850, mobile: false }, tablet: { width: 820, height: 1180, mobile: false }, mobile: { width: 390, height: 844, mobile: false } };

  async function ensurePage(sessionKey, device = "desktop") {
    let tab = cdpTargets.get(sessionKey);
    if (tab) return tab;
    const { targetId } = await cdpCall("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdpCall("Target.attachToTarget", { targetId, flatten: true });
    await cdpCall("Page.enable", {}, sessionId);
    await cdpCall("Runtime.enable", {}, sessionId);
    const sp = DEV_SPEC[device] || DEV_SPEC.desktop;
    await cdpCall("Emulation.setDeviceMetricsOverride", { width: sp.width, height: sp.height, deviceScaleFactor: 1, mobile: sp.mobile }, sessionId);
    tab = { targetId, sessionId, width: sp.width, height: sp.height, device };
    cdpTargets.set(sessionKey, tab);
    return tab;
  }

  async function evalTab(sid, expression) {
    const r = await cdpCall("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sid);
    if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "Script error");
    return r?.result?.value;
  }

  async function snapTab(sid) {
    await evalTab(sid, `(() => { if (!document.getElementById("__lc_no_sb")) { const s = document.createElement("style"); s.id = "__lc_no_sb"; s.textContent = "*{scrollbar-width:none!important}::-webkit-scrollbar{display:none!important}"; (document.head || document.documentElement).appendChild(s); } })()`).catch(() => {});
    const info = await evalTab(sid, `(() => {
      const text = (el) => (el?.textContent ?? "").replace(/\\s+/g, " ").trim();
      const interactive = [...document.querySelectorAll("a[href],button,input,select,textarea")].slice(0, 60).map((el, idx) => ({
        i: idx, tag: el.tagName.toLowerCase(), id: el.id || undefined, name: el.name || undefined, type: el.type || undefined,
        text: (text(el) || el.placeholder || el.value || el.getAttribute("aria-label") || "").slice(0, 80),
      }));
      return {
        title: document.title, url: location.href,
        viewport: { w: window.innerWidth, h: window.innerHeight },
        scrollY: Math.round(window.scrollY), scrollHeight: Math.round(document.documentElement?.scrollHeight ?? 0),
        needsLogin: /wp-login\\.php/i.test(location.href) || !!document.querySelector("#user_login"),
        interactive, textPreview: (document.body?.innerText ?? "").replace(/\\s+/g, " ").trim().slice(0, 3000),
      };
    })()`);
    const { data } = await cdpCall("Page.captureScreenshot", { format: "png" }, sid);
    return { ok: true, pngBase64: data, ...info };
  }

  const FIND_EL_JS = `(sel) => {
    let el = null;
    if (/^text=/i.test(sel)) {
      const q = sel.slice(5).trim().toLowerCase();
      el = [...document.querySelectorAll("a,button,input,label,span,div")].find(n => (n.innerText || n.value || "").toLowerCase().includes(q));
    } else if (/:has-text\\(/i.test(sel)) {
      const m = sel.match(/^(.*?):has-text\\((["'])(.*?)\\2\\)/i);
      const base = m?.[1]?.trim() || "*";
      const q = (m?.[3] || "").toLowerCase();
      el = [...document.querySelectorAll(base)].find(n => (n.innerText || n.textContent || "").toLowerCase().includes(q));
    } else {
      el = document.querySelector(sel);
    }
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), width: Math.round(r.width), height: Math.round(r.height), tag: el.tagName };
  }`;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function handleBrowserCmd(action, params = {}) {
    const key = String(params.sessionKey || "default");
    if (action === "close") {
      const tab = cdpTargets.get(key);
      cdpTargets.delete(key);
      if (tab) await cdpCall("Target.closeTarget", { targetId: tab.targetId }).catch(() => {});
      return { ok: true };
    }
    if (action === "screenshotUrl" || action === "scrapeUrl") {
      const sp = DEV_SPEC[params.device || "desktop"] || DEV_SPEC.desktop;
      const { targetId } = await cdpCall("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await cdpCall("Target.attachToTarget", { targetId, flatten: true });
      try {
        await cdpCall("Page.enable", {}, sessionId);
        await cdpCall("Runtime.enable", {}, sessionId);
        await cdpCall("Emulation.setDeviceMetricsOverride", { width: sp.width, height: sp.height, deviceScaleFactor: 1, mobile: sp.mobile }, sessionId);
        await cdpCall("Page.navigate", { url: String(params.url) }, sessionId);
        await sleep(1600);
        if (action === "screenshotUrl") {
          const snap = await snapTab(sessionId);
          return { ok: true, url: snap.url, device: params.device || "desktop", pngBase64: snap.pngBase64 };
        }
        return await evalTab(sessionId, `(() => {
          const text = (el) => (el?.textContent ?? "").replace(/\\s+/g, " ").trim();
          const headings = [...document.querySelectorAll("h1,h2,h3")].slice(0, 30).map(h => ({ tag: h.tagName.toLowerCase(), text: text(h).slice(0, 140) }));
          const sections = [...document.querySelectorAll("header,nav,main,section,footer")].slice(0, 20).map(s => ({ tag: s.tagName.toLowerCase(), id: s.id || undefined, heading: text(s.querySelector("h1,h2,h3")).slice(0, 100), preview: text(s).slice(0, 280) }));
          const links = [...document.querySelectorAll("a[href]")].slice(0, 40).map(a => ({ text: text(a).slice(0, 60), href: a.href })).filter(x => x.text);
          const bs = getComputedStyle(document.body || document.documentElement);
          return { ok: true, url: location.href, title: document.title, fonts: [bs.fontFamily], colors: [bs.color, bs.backgroundColor], headings, sections, links, text: (document.body?.innerText ?? "").replace(/\\n{3,}/g, "\\n\\n").trim().slice(0, 12000) };
        })()`);
      } finally {
        await cdpCall("Target.closeTarget", { targetId }).catch(() => {});
      }
    }

    const tab = await ensurePage(key, params.device || "desktop");
    const sid = tab.sessionId;
    if (action === "open") {
      if (Array.isArray(params.cookies) && params.cookies.length) {
        // Restore a login saved earlier, so wp-admin opens already signed in.
        await cdpCall("Network.setCookies", { cookies: params.cookies }, sid).catch(() => {});
      }

      await cdpCall("Page.navigate", { url: String(params.url) }, sid);
      await sleep(1200);
      return { ...(await snapTab(sid)), action: "open" };
    }
    if (action === "click") {
      const box = await evalTab(sid, `(${FIND_EL_JS})(${JSON.stringify(String(params.selector))})`);
      if (!box) throw new Error(`Element not found: ${params.selector}`);
      await cdpCall("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y }, sid);
      await cdpCall("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1 }, sid);
      await cdpCall("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: 1 }, sid);
      await sleep(900);
      return { ...(await snapTab(sid)), action: "click", click: { x: box.x, y: box.y, width: box.width, height: box.height, selector: params.selector } };
    }
    if (action === "clickAt") {
      const x = Math.max(0, Math.round(Number(params.x) || 0)), y = Math.max(0, Math.round(Number(params.y) || 0));
      await cdpCall("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, sid);
      await cdpCall("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 }, sid);
      await cdpCall("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 }, sid);
      await sleep(800);
      return { ...(await snapTab(sid)), action: "click", click: { x, y, selector: `point(${x},${y})` } };
    }
    if (action === "fill") {
      const box = await evalTab(sid, `(${FIND_EL_JS})(${JSON.stringify(String(params.selector))})`);
      if (!box) throw new Error(`Input not found: ${params.selector}`);
      await cdpCall("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1 }, sid);
      await cdpCall("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: 1 }, sid);
      await evalTab(sid, `(() => { const el = document.activeElement; if (el && "value" in el) { el.value = ""; el.dispatchEvent(new Event("input", { bubbles: true })); } })()`);
      await cdpCall("Input.insertText", { text: String(params.value ?? "") }, sid);
      if (params.submit) {
        await cdpCall("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, sid);
        await cdpCall("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, sid);
        await sleep(900);
      } else await sleep(300);
      return { ...(await snapTab(sid)), action: "fill", click: { x: box.x, y: box.y, width: box.width, height: box.height, selector: params.selector } };
    }
    if (action === "type") {
      await cdpCall("Input.insertText", { text: String(params.text ?? "") }, sid);
      if (params.submit) {
        await cdpCall("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, sid);
        await cdpCall("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, sid);
        await sleep(800);
      } else await sleep(250);
      return { ...(await snapTab(sid)), action: "fill" };
    }
    if (action === "cookies") {
      // Handing the login back to the backend so it is not typed again next time.
      const got = await cdpCall("Network.getAllCookies", {}, sid);
      return { action: "cookies", cookies: (got?.cookies ?? []).map((c) => ({
        name: c.name, value: c.value, domain: c.domain, path: c.path,
        expires: typeof c.expires === "number" ? c.expires : -1,
        httpOnly: !!c.httpOnly, secure: !!c.secure,
        sameSite: c.sameSite === "Lax" || c.sameSite === "Strict" || c.sameSite === "None" ? c.sameSite : "Lax",
      })) };
    }
    if (action === "press") {
      // Keys the agent needs on a real form: Enter to submit, Tab between fields, Escape to dismiss.
      const KEYS = {
        Enter: { code: "Enter", vk: 13 }, Tab: { code: "Tab", vk: 9 }, Escape: { code: "Escape", vk: 27 },
        Backspace: { code: "Backspace", vk: 8 }, Delete: { code: "Delete", vk: 46 },
        ArrowDown: { code: "ArrowDown", vk: 40 }, ArrowUp: { code: "ArrowUp", vk: 38 },
        ArrowLeft: { code: "ArrowLeft", vk: 37 }, ArrowRight: { code: "ArrowRight", vk: 39 },
      };
      const name = String(params.key ?? "Enter");
      const k = KEYS[name];
      if (!k) throw new Error(`Key not supported: ${name}. Use one of ${Object.keys(KEYS).join(", ")}.`);
      await cdpCall("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: k.code, windowsVirtualKeyCode: k.vk }, sid);
      await cdpCall("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: k.code, windowsVirtualKeyCode: k.vk }, sid);
      await sleep(name === "Enter" ? 900 : 250);
      return { ...(await snapTab(sid)), action: "press" };
    }
    if (action === "select") {
      // A <select> is changed by value, then told so: a real page listens for "change", not for a click.
      const ok = await evalTab(sid, `((o) => {
        const el = document.querySelector(o.selector);
        if (!el || el.tagName !== "SELECT") return false;
        const want = String(o.value);
        const opt = [...el.options].find((x) => x.value === want || x.label === want || x.text.trim() === want);
        if (!opt) return false;
        el.value = opt.value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })(${JSON.stringify({ selector: String(params.selector ?? ""), value: String(params.value ?? "") })})`);
      if (!ok) throw new Error(`Could not set ${params.selector} to "${params.value}" (no such dropdown or option).`);
      await sleep(300);
      return { ...(await snapTab(sid)), action: "select" };
    }
    if (action === "scroll") {
      const scrolled = await evalTab(sid, `((o) => {
        let target = o.selector ? document.querySelector(o.selector) : null;
        if (!target) {
          const docEl = document.scrollingElement;
          target = (docEl && docEl.scrollHeight > window.innerHeight + 20) ? docEl
            : [...document.querySelectorAll("*")].filter(el => /auto|scroll|overlay/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 30)
                .sort((a, b) => (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight))[0] || docEl || document.documentElement;
        }
        const isDoc = !target || target === document.scrollingElement || target === document.documentElement || target === document.body;
        const cur = isDoc ? window.scrollY : target.scrollTop;
        const ch = isDoc ? window.innerHeight : target.clientHeight;
        const maxY = Math.max(0, (isDoc ? document.scrollingElement.scrollHeight : target.scrollHeight) - ch);
        let y = o.to === "top" ? 0 : o.to === "bottom" ? maxY : typeof o.y === "number" ? o.y : typeof o.deltaY === "number" ? cur + o.deltaY : cur + Math.round(ch * 0.85);
        y = Math.max(0, Math.min(maxY, Math.round(y)));
        if (isDoc) window.scrollTo(0, y); else target.scrollTop = y;
        return { target: isDoc ? "window" : target.tagName.toLowerCase(), y, maxScroll: Math.round(maxY), clientHeight: Math.round(ch) };
      })(${JSON.stringify(params)})`);
      await sleep(250);
      return { ...(await snapTab(sid)), scrolled };
    }
    if (action === "viewport") {
      const dev = String(params.device || "desktop");
      const sp = DEV_SPEC[dev] || DEV_SPEC.desktop;
      await cdpCall("Emulation.setDeviceMetricsOverride", { width: sp.width, height: sp.height, deviceScaleFactor: 1, mobile: sp.mobile }, sid);
      tab.width = sp.width; tab.height = sp.height; tab.device = dev;
      await sleep(250);
      return { ...(await snapTab(sid)), device: dev };
    }
    if (action === "screenshot") {
      // Asked-for picture only (routine actions report a text snapshot). With a selector: just that element.
      if (!params.selector) return { ...(await snapTab(sid)), action: "screenshot" };
      const box = await evalTab(sid, `(${FIND_EL_JS})(${JSON.stringify(String(params.selector))})`);
      if (!box) throw new Error(`Element not found: ${params.selector}`);
      const scroll = await evalTab(sid, "({ x: window.scrollX, y: window.scrollY })");
      const clip = { x: Math.max(0, box.x - box.width / 2 + scroll.x), y: Math.max(0, box.y - box.height / 2 + scroll.y), width: Math.max(1, box.width), height: Math.max(1, box.height), scale: 1 };
      const { data } = await cdpCall("Page.captureScreenshot", { format: "png", clip }, sid);
      const url = await evalTab(sid, "location.href");
      return { ok: true, action: "screenshot", url, pngBase64: data, selector: params.selector, cropped: true, box: { x: box.x, y: box.y, width: box.width, height: box.height } };
    }
    if (action === "eval") {
      const result = await evalTab(sid, String(params.script || ""));
      const url = await evalTab(sid, "location.href");
      return { ok: true, url, result };
    }
    throw new Error(`Unknown browser action: ${action}`);
  }

  async function connect() {
    hello = {
      machine: os.hostname(),
      platform: process.platform,
      version: VERSION,
      agents: { claude: await claudeStatus(), codex: await codexStatus() },
      browser: { available: !!browserPath, ...(browserPath ? { path: path.basename(browserPath) } : {}) },
    };
    const c = hello.agents.claude;
    const x = hello.agents.codex;
    log(c.installed ? `Claude Code ${c.version}${c.loggedIn ? ` - signed in (${c.authMethod ?? "subscription"})` : " - NOT signed in"}` : "Claude Code NOT found");
    log(x.installed ? `Codex CLI ${x.version}${x.loggedIn ? " - signed in" : " - NOT signed in"}` : "Codex CLI NOT found");
    if (browserPath) log(`Browser found (${browserPath}) - available for remote wp-admin/page checks.`);
    if (c.fix) log("-> " + c.fix);

    const url = server.replace(/^http/, "ws") + "/connector";
    log(`Connecting to ${server} ...`);
    ws = new WebSocket(url);
    ws.onopen = () => send({ type: "hello", token, hello });
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(String(e.data)); } catch { return; }
      if (m.type === "welcome") { backoff = 1000; log("Connected. Livecrafts can now use Claude" + (browserPath ? " and Chrome" : "") + " on this computer. Leave this window open (Ctrl+C stops)."); }
      else if (m.type === "rejected") { log("Refused: " + m.reason); stopping = true; }
      else if (m.type === "run") runJob(String(m.id), m.job, m.timeoutMs);
      else if (m.type === "cancel") { const ch = running.get(String(m.id)); if (ch) { try { ch.kill(); } catch {} } }
      else if (m.type === "browser_cmd") {
        const bid = String(m.id ?? "");
        handleBrowserCmd(String(m.action ?? ""), m.params ?? {})
          .then((result) => send({ type: "browser_res", id: bid, ok: true, result }))
          .catch((err) => send({ type: "browser_res", id: bid, ok: false, error: String(err?.message ?? err) }));
      }
    };
    ws.onclose = (e) => {
      for (const ch of running.values()) { try { ch.kill(); } catch {} }
      running.clear();
      try { chromeWs?.close(); } catch {}
      cdpTargets.clear();
      if (stopping || e.code === 4003) { log(e.reason || "Disconnected."); process.exit(1); }
      log(`Disconnected${e.reason ? ` (${e.reason})` : ""} - trying again in ${Math.round(backoff / 1000)}s.`);
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 60_000);
    };
    ws.onerror = () => { /* onclose follows */ };
  }

  process.on("SIGINT", () => {
    stopping = true;
    log("Stopping.");
    try { chromeWs?.close(); } catch {}
    try { chromeChild?.kill(); } catch {}
    try { ws?.close(1000, "Stopped on the computer."); } catch {}
    setTimeout(() => process.exit(0), 300);
  });
log(`Livecrafts connector ${VERSION}`);
connect();
