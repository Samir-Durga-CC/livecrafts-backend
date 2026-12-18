import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { log } from "./usage.js";

/**
 * The server's own Chrome (LC_BROWSER=server): ONE headless Chrome next to the backend, the way Claude Code or
 * Antigravity run a browser next to their agent. Its control port (Chrome DevTools protocol) listens on 127.0.0.1
 * only, so nothing outside this machine reaches it. Two kinds of users share it, each chat in a browser context of
 * its own (own cookies and storage):
 *
 *   - the backend's own browser tools (getBrowser in browser.ts connects to it);
 *   - the agents in the website boxes (Playwright MCP in a Railway sandbox), through the signed relay
 *     /sandbox/cdp (cdpRelay.ts), which connects here instead of to Steel.
 *
 * If Chrome dies (out of memory, a crash), the next user starts a new one.
 */

export const serverChromeOn = () => process.env.LC_BROWSER === "server";

let starting: Promise<string> | null = null;
let child: ChildProcess | null = null;

/** Chrome's executable: LC_BROWSER_PATH, else the Chromium Playwright installed (the Docker image has it). */
function executable() {
  const own = process.env.LC_BROWSER_PATH;
  if (own) return own;
  const pw = chromium.executablePath();
  if (pw && fs.existsSync(pw)) return pw;
  for (const p of ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"]) if (fs.existsSync(p)) return p;
  throw new Error("No Chrome on this server (set LC_BROWSER_PATH, or install Chromium with `npx playwright install chromium`).");
}

async function start(): Promise<string> {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "lc-chrome-"));
  const args = [
    "--headless=new", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
    `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-dev-shm-usage",
    "--disable-background-networking", "--disable-sync", "--mute-audio", "--hide-scrollbars", "--window-size=1366,850",
    // In a container Chrome runs as root, where its own sandbox cannot start.
    ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    "about:blank",
  ];
  const t0 = Date.now();
  // Its own process group: when the main process dies (out of memory, a crash), its page processes are killed with
  // it instead of staying behind and holding the memory the next Chrome needs.
  const proc = spawn(executable(), args, { stdio: ["ignore", "ignore", "pipe"], detached: true });
  child = proc;
  const ws = await new Promise<string>((resolve, reject) => {
    let err = "";
    const timer = setTimeout(() => { killGroup(proc, "SIGKILL"); reject(new Error(`Chrome did not start within 30s. ${err.slice(-300)}`)); }, 30_000);
    proc.stderr!.on("data", (d) => {
      err += String(d);
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Chrome stopped while starting (code ${code}). ${err.slice(-300)}`)); });
  });
  proc.stderr!.removeAllListeners("data");
  proc.stderr!.resume();
  proc.once("exit", (code, signal) => {
    killGroup(proc, "SIGKILL");
    if (child === proc) { child = null; starting = null; }
    fs.rmSync(profile, { recursive: true, force: true });
    log("warn", "the server's Chrome stopped; the next browser use starts it again", { code, signal });
  });
  log("info", `the server's Chrome is up in ${((Date.now() - t0) / 1000).toFixed(1)}s`, { pid: proc.pid });
  return ws;
}

/** Signal Chrome and every process it started (they share its process group). */
function killGroup(proc: ChildProcess, sig: NodeJS.Signals) {
  try { if (proc.pid) process.kill(-proc.pid, sig); } catch { try { proc.kill(sig); } catch { /* gone */ } }
}

/** The browser-level DevTools address of the server's Chrome (started on first use). */
export function serverChromeEndpoint(): Promise<string> {
  if (!starting) starting = start().catch((e) => { starting = null; child = null; throw e; });
  return starting;
}

/** The running Chrome's process id (tests). */
export const serverChromePid = () => child?.pid;

export function stopServerChrome() {
  const c = child; child = null; starting = null;
  if (!c) return;
  killGroup(c, "SIGTERM");
  setTimeout(() => killGroup(c, "SIGKILL"), 3000).unref();
}
process.once("exit", () => { if (child) killGroup(child, "SIGKILL"); });
