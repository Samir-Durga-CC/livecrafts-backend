// Livecrafts: runs Claude Code inside a site's sandbox and lets the backend follow it.
//
//   POST /run            {bin, args, env, cwd, stdin}  -> {id}       starts one run (a second one stops the first)
//   POST /side           same body, independent of the main run
//   GET  /events/:id?from=N                             -> NDJSON    the run's stdout lines from line N, live, then
//                                                                     {"_bridge":"exit","code":..} when it ends
//   POST /stop/:id                                                    stops it (the whole process group)
//   GET  /health                                                      200
//
// Every request needs "authorization: Bearer <LC_BRIDGE_PASSWORD>". The run does not belong to a connection: Railway's
// edge may cut a long response, and the backend just reads on from the last line it has. No dependencies.
import http from "node:http";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";

const PASSWORD = process.env.LC_BRIDGE_PASSWORD || "";
const PORT = Number(process.env.LC_BRIDGE_PORT) || 4096;
if (!PASSWORD) { console.error("LC_BRIDGE_PASSWORD is not set"); process.exit(1); }

/** id -> { lines, done, code, child, wake:Set } */
const runs = new Map();
const MAX_LINES = 50_000;

function same(a, b) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); }
const send = (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const wake = (r) => { const ws = [...r.wake]; r.wake.clear(); for (const w of ws) w(); };
function stop(r) { if (r && !r.done && r.child?.pid) { try { process.kill(-r.child.pid, "SIGTERM"); } catch {} setTimeout(() => { try { process.kill(-r.child.pid, "SIGKILL"); } catch {} }, 4000).unref(); } }

function start(spec, side) {
  // A new foreground request supersedes only the previous foreground request.
  if (!side) for (const r of runs.values()) if (!r.side) stop(r);
  const id = crypto.randomBytes(8).toString("hex");
  const r = { side, lines: [], done: false, code: null, child: null, wake: new Set() };
  runs.set(id, r);
  const expire = () => setTimeout(() => runs.delete(id), 120_000).unref();
  const push = (s) => { if (r.lines.length < MAX_LINES) r.lines.push(s); wake(r); };
  let child;
  try {
    child = spawn(spec.bin, spec.args ?? [], { cwd: spec.cwd && fs.existsSync(spec.cwd) ? spec.cwd : process.cwd(), env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: process.env.HOME, ...(spec.env ?? {}) }, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  } catch (e) { push(JSON.stringify({ _bridge: "exit", code: -1, error: String(e.message) })); r.done = true; expire(); return id; }
  r.child = child;
  let out = "", err = "";
  child.stdout.on("data", (d) => { out += d; let i; while ((i = out.indexOf("\n")) >= 0) { const l = out.slice(0, i).trim(); out = out.slice(i + 1); if (l) push(l); } });
  child.stderr.on("data", (d) => { err += d; let i; while ((i = err.indexOf("\n")) >= 0) { const l = err.slice(0, i).trim(); err = err.slice(i + 1); if (l) push(JSON.stringify({ _bridge: "stderr", text: l.slice(0, 2000) })); } });
  child.on("error", (e) => push(JSON.stringify({ _bridge: "stderr", text: String(e.message) })));
  child.on("close", (code) => {
    if (out.trim()) push(out.trim());
    if (err.trim()) push(JSON.stringify({ _bridge: "stderr", text: err.trim().slice(0, 2000) }));
    r.code = code; r.done = true; expire(); push(JSON.stringify({ _bridge: "exit", code }));
  });
  child.stdin.on("error", () => {});
  child.stdin.end(spec.stdin ?? "");
  return id;
}

http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://x");
  if (url.pathname === "/health") return send(res, 200, { ok: true });
  const given = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!given || !same(given, PASSWORD)) return send(res, 401, { error: "Not allowed." });

  if (req.method === "POST" && (url.pathname === "/run" || url.pathname === "/side")) {
    if (url.pathname === "/side" && [...runs.values()].filter(r => r.side && !r.done).length >= 3) return send(res, 429, { error: "Too many concurrent questions." });
    let body = "";
    req.on("data", (d) => { body += d; if (body.length > 20e6) req.destroy(); });
    req.on("end", () => { let spec; try { spec = JSON.parse(body); } catch { return send(res, 400, { error: "Bad JSON." }); } send(res, 200, { id: start(spec, url.pathname === "/side") }); });
    return;
  }
  const m = url.pathname.match(/^\/(events|stop)\/([a-f0-9]+)$/);
  const r = m && runs.get(m[2]);
  if (!r) return send(res, 404, { error: "No such run." });
  if (m[1] === "stop") { stop(r); return send(res, 200, { ok: true }); }

  let at = Math.max(0, Number(url.searchParams.get("from")) || 0);
  res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" });
  const ping = setInterval(() => res.write(JSON.stringify({ _bridge: "ping" }) + "\n"), 15_000);
  let closed = false;
  const flush = () => {
    if (closed) return;
    while (at < r.lines.length) res.write(r.lines[at++] + "\n");
    if (r.done) { closed = true; clearInterval(ping); return res.end(); }
    r.wake.add(flush);
  };
  req.on("close", () => { closed = true; clearInterval(ping); r.wake.delete(flush); });
  flush();
}).listen(PORT, "0.0.0.0", () => console.log(`claude bridge on :${PORT}`));
