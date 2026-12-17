// Livecrafts site router: one fixed address per website built in a sandbox.
//
//   https://<this service>/<siteId>/...  ->  the sandbox that runs that site right now
//
// Railway gives every sandbox a new random address, and a site's sandbox stops when nobody uses it. This small
// always-on service owns the address that never changes. For each site it asks the Livecrafts backend where the site
// runs now (GET <BACKEND_URL>/site-router/route/<siteId>, with SITE_ROUTER_SECRET); the backend wakes a sleeping site
// and answers "starting", and this shows a short page that reloads itself until the site is up. The path stays as it
// is (WordPress in the sandbox is served under /<siteId>/), so links, cookies and wp-admin all work.
//
// No dependencies. Env: BACKEND_URL, SITE_ROUTER_SECRET, PORT.
import http from "node:http";
import https from "node:https";

const BACKEND = (process.env.BACKEND_URL || "").replace(/\/+$/, "");
const SECRET = process.env.SITE_ROUTER_SECRET || "";
const PORT = Number(process.env.PORT) || 8080;
if (!BACKEND || !SECRET) { console.error("Set BACKEND_URL and SITE_ROUTER_SECRET."); process.exit(1); }

/** siteId -> where it answers now; a lookup is also a visit (it keeps the sandbox awake), so cache briefly. */
const routes = new Map();
const ROUTE_TTL = 15_000;

async function lookup(id) {
  const hit = routes.get(id);
  if (hit && Date.now() - hit.at < ROUTE_TTL) return hit.r;
  let r;
  try {
    const res = await fetch(`${BACKEND}/site-router/route/${encodeURIComponent(id)}`, { headers: { "x-site-router-secret": SECRET }, signal: AbortSignal.timeout(20_000) });
    const body = await res.json().catch(() => ({}));
    r = res.status === 200 && body.url ? { state: "ready", url: String(body.url).replace(/\/+$/, "") }
      : res.status === 202 ? { state: "starting", name: body.name }
      : res.status === 404 ? { state: "missing" }
      : { state: "error", detail: body.error || `HTTP ${res.status}` };
  } catch (e) { r = { state: "error", detail: e.message }; }
  if (r.state === "ready") routes.set(id, { at: Date.now(), r }); else routes.delete(id);
  return r;
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
function page(res, status, title, text, refresh) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ""}<title>${esc(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 system-ui,sans-serif;background:#f6f6f5;color:#2f3032}
main{max-width:420px;padding:32px;text-align:center}h1{font-size:19px;font-weight:600;margin:0 0 8px}p{margin:0;color:#5c5d5f}
.dot{width:10px;height:10px;border-radius:50%;background:#1f6f5c;display:inline-block;margin-bottom:16px;animation:p 1.2s ease-in-out infinite}
@keyframes p{50%{opacity:.25}}@media (prefers-reduced-motion:reduce){.dot{animation:none}}</style></head>
<body><main>${refresh ? '<span class="dot"></span>' : ""}<h1>${esc(title)}</h1><p>${esc(text)}</p></main></body></html>`;
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...(refresh ? { "retry-after": String(refresh) } : {}) });
  res.end(html);
}

const HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host"]);

function forward(req, res, id, target, retried) {
  const t = new URL(target);
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v;
  const host = req.headers["x-forwarded-host"] || req.headers.host || "";
  headers.host = t.host;
  headers["x-forwarded-host"] = host;
  headers["x-forwarded-proto"] = "https";
  const up = (t.protocol === "http:" ? http : https).request({ hostname: t.hostname, port: t.port || (t.protocol === "http:" ? 80 : 443), path: req.url, method: req.method, headers, timeout: 120_000 }, (r) => {
    // Railway's edge answers 404 "Application not found" for a sandbox that is gone: look again (it may restart).
    if (r.statusCode === 404 && r.headers["x-railway-fallback"] === "true") {
      r.resume(); routes.delete(id);
      return retried ? page(res, 503, "The site is restarting", "Its machine stopped and is starting again. This page reloads by itself.", 5)
        : void route(req, res, id, true);
    }
    const out = {};
    for (const [k, v] of Object.entries(r.headers)) if (!HOP.has(k)) out[k] = v;
    if (typeof out.location === "string" && out.location.startsWith(t.origin)) out.location = `https://${host}${out.location.slice(t.origin.length)}`;
    res.writeHead(r.statusCode || 502, out);
    r.pipe(res);
  });
  up.on("timeout", () => up.destroy(new Error("timed out")));
  up.on("error", (e) => {
    routes.delete(id);
    if (!res.headersSent) page(res, 502, "The site did not answer", `Try again in a moment. (${e.message})`, 5); else res.destroy();
  });
  req.pipe(up);
}

async function route(req, res, id, retried = false) {
  const r = await lookup(id);
  if (r.state === "ready") return forward(req, res, id, r.url, retried);
  const html = req.method === "GET" && String(req.headers.accept || "").includes("text/html");
  if (r.state === "starting") {
    if (html) return page(res, 503, `Starting ${r.name || "the site"}…`, "Its machine was asleep. This takes up to a minute or two; the page reloads by itself.", 5);
    res.writeHead(503, { "retry-after": "10", "content-type": "application/json" }); return res.end(JSON.stringify({ starting: true }));
  }
  if (r.state === "missing") return page(res, 404, "No such website", "This address does not belong to a website built with Livecrafts.");
  return page(res, 502, "Could not reach Livecrafts", `Try again in a moment. (${r.detail})`, 10);
}

http.createServer((req, res) => {
  const path = (req.url || "/").split("?")[0];
  const id = path.split("/")[1] || "";
  if (!id || id === "favicon.ico") { res.writeHead(id ? 404 : 200, { "content-type": "text/plain" }); return res.end(id ? "" : "Livecrafts sites"); }
  if (path === "/healthz") { res.writeHead(200); return res.end("ok"); }
  if (!/^[\w-]+$/.test(id)) return page(res, 404, "No such website", "This address does not belong to a website built with Livecrafts.");
  route(req, res, id).catch((e) => { if (!res.headersSent) page(res, 502, "Something went wrong", e.message, 10); else res.destroy(); });
}).listen(PORT, () => console.log(`site router on :${PORT}, backend ${BACKEND}`));
