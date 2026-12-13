/**
 * A key gate in front of a self-hosted Steel Browser, so it can be reached through a public tunnel (ngrok) without
 * letting anyone else drive it. Self-hosted Steel checks no key; this does: the Steel-Api-Key header (REST) or the
 * apiKey query parameter (the CDP websocket). It also rewrites Steel's own 127.0.0.1 addresses in its answers to the
 * public address the request came in on, so a backend elsewhere (Hostinger) can connect.
 *
 *   STEEL_GATE_KEY=... node scripts/steel-gate.mjs        (or the key in ~/.config/livecrafts/steel-gate.key)
 *   env: STEEL_UPSTREAM (default http://127.0.0.1:3000), STEEL_GATE_PORT (default 3100), STEEL_GATE_HOST (default 127.0.0.1)
 */
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import crypto from "node:crypto";

const KEY = (process.env.STEEL_GATE_KEY || fs.readFileSync(`${os.homedir()}/.config/livecrafts/steel-gate.key`, "utf8")).trim();
if (KEY.length < 24) throw new Error("The gate key is too short.");
const UP = new URL(process.env.STEEL_UPSTREAM || "http://127.0.0.1:3000");
const PORT = Number(process.env.STEEL_GATE_PORT || 3100);
const LOCAL = [`${UP.hostname}:${UP.port || 80}`, `127.0.0.1:${UP.port || 80}`, `localhost:${UP.port || 80}`, `0.0.0.0:${UP.port || 80}`];

const same = (a) => { const x = Buffer.from(String(a ?? "")), y = Buffer.from(KEY); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function allowed(req) {
  const u = new URL(req.url, "http://x");
  return same(req.headers["steel-api-key"]) || same(u.searchParams.get("apiKey"));
}
function upstreamPath(req) {
  const u = new URL(req.url, "http://x");
  u.searchParams.delete("apiKey");
  return u.pathname + (u.search || "");
}
const publicHost = (req) => String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
const log = (...a) => console.log(new Date().toISOString(), ...a);

const server = http.createServer((req, res) => {
  // For a host's health check (Railway): says only that the gate runs, reaches nothing behind it.
  if (req.method === "GET" && req.url === "/healthz") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("ok"); }
  if (!allowed(req)) { log("refused", req.method, new URL(req.url, "http://x").pathname); res.writeHead(401, { "content-type": "application/json" }); return res.end('{"error":"A valid Steel-Api-Key is required."}'); }
  const headers = { ...req.headers, host: UP.host, "accept-encoding": "identity" };
  delete headers["steel-api-key"];
  const up = http.request({ host: UP.hostname, port: UP.port, method: req.method, path: upstreamPath(req), headers }, (r) => {
    const json = /json/.test(String(r.headers["content-type"] || ""));
    if (!json) { res.writeHead(r.statusCode || 502, r.headers); return r.pipe(res); }
    const chunks = [];
    r.on("data", (c) => chunks.push(c));
    r.on("end", () => {
      const host = publicHost(req);
      let body = Buffer.concat(chunks).toString("utf8");
      for (const l of LOCAL) body = body.split(`ws://${l}`).join(`wss://${host}`).split(`http://${l}`).join(`https://${host}`);
      const h = { ...r.headers, "content-length": Buffer.byteLength(body) };
      delete h["transfer-encoding"];
      res.writeHead(r.statusCode || 502, h);
      res.end(body);
    });
  });
  up.on("error", (e) => { res.writeHead(502, { "content-type": "application/json" }); res.end(JSON.stringify({ error: `Steel is not answering: ${e.message}` })); });
  req.pipe(up);
});

// The CDP websocket: check the key, then join the two sockets.
server.on("upgrade", (req, sock, head) => {
  if (!allowed(req)) { log("refused websocket"); sock.end("HTTP/1.1 401 Unauthorized\r\n\r\n"); return; }
  const up = net.connect(Number(UP.port || 80), UP.hostname, () => {
    const lines = [`${req.method} ${upstreamPath(req)} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      if (/^host$/i.test(k)) lines.push(`Host: ${UP.host}`);
      else if (!/^steel-api-key$/i.test(k)) lines.push(`${k}: ${req.rawHeaders[i + 1]}`);
    }
    up.write(lines.join("\r\n") + "\r\n\r\n");
    if (head?.length) up.write(head);
    sock.pipe(up).pipe(sock);
    log("websocket open");
  });
  const close = () => { sock.destroy(); up.destroy(); };
  up.on("error", close); sock.on("error", close);
});

// 127.0.0.1 on a laptop (ngrok connects locally); a container host sets STEEL_GATE_HOST=0.0.0.0 so its proxy can reach it.
const BIND = process.env.STEEL_GATE_HOST || "127.0.0.1";
server.listen(PORT, BIND, () => log(`steel gate on http://${BIND}:${PORT} -> ${UP.href}`));
