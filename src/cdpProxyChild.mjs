// The loopback CDP endpoint Playwright connects to when the browser runs on the person's computer (connector.ts).
//
// It runs as its own plain Node process on purpose. Hostinger runs the backend under LiteSpeed's lsnode, which takes
// over listen() inside the app process (http.Server's AND net.Server's) and binds every server to its own socket, so
// an in-process server never gets a real 127.0.0.1 port. A forked child is not under lsnode and listens normally.
//
// It only speaks WebSocket to Playwright and passes each CDP message to the parent over the IPC channel:
//   child -> parent: {t:"port",port} once, then {t:"open",sid} / {t:"msg",sid,data} / {t:"close",sid}
//   parent -> child: {t:"msg",sid,data} / {t:"close",sid,code?,reason?}
import crypto from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";

const wsMod = await import(pathToFileURL(String(process.env.LC_WS_PATH)).href);
const ws = wsMod.default ?? wsMod;
const WebSocketServer = ws.WebSocketServer ?? ws.Server;
const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
const socks = new Map();
const send = (m) => { try { process.send?.(m); } catch { /* parent gone */ } };

const srv = http.createServer((req, res) => {
  const p = (req.url || "/").split("?")[0].replace(/\/+$/, "") || "/";
  if (p === "/json/version") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      Browser: "Chrome/Livecrafts-Connector",
      "Protocol-Version": "1.3",
      webSocketDebuggerUrl: `ws://127.0.0.1:${srv.address().port}/devtools/browser`,
    }));
    return;
  }
  if (p === "/json/list" || p === "/json") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("[]");
    return;
  }
  res.writeHead(404).end();
});

srv.on("upgrade", (req, socket, head) => {
  wss.handleUpgrade(req, socket, head, (client) => {
    const sid = "cdp_" + crypto.randomBytes(6).toString("hex");
    socks.set(sid, client);
    client.on("message", (raw) => send({ t: "msg", sid, data: String(raw) }));
    client.on("close", () => { if (socks.delete(sid)) send({ t: "close", sid }); });
    client.on("error", () => { /* a close follows */ });
    send({ t: "open", sid });
  });
});

process.on("message", (m) => {
  const client = socks.get(m?.sid);
  if (!client) return;
  if (m.t === "msg" && typeof m.data === "string") { if (client.readyState === 1) client.send(m.data); }
  else if (m.t === "close") {
    socks.delete(m.sid);
    try { client.close(typeof m.code === "number" ? m.code : 1000, String(m.reason ?? "").slice(0, 120)); } catch { /* already closed */ }
  }
});
// The backend restarted or stopped: nothing is left to serve.
process.on("disconnect", () => process.exit(0));

srv.listen(0, "127.0.0.1", () => send({ t: "port", port: srv.address().port }));
