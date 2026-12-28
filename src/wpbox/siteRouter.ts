import crypto from "node:crypto";
import { wsContext } from "../workspaceContext.js";
import type http from "node:http";
import type { JsonStore } from "../store.js";
import type { Site } from "../types.js";
import { secrets } from "../secrets.js";
import { log } from "../usage.js";
import { shellSandboxProvider } from "../shellSandbox/index.js";
import { keepSiteBoxAwake, openSiteBox, siteBoxRoute } from "../opencode/sandboxHost.js";
import { isSandboxWordPressSite, sandboxWordPressFor } from "./sandboxSite.js";

/**
 * The backend side of the site router (router/server.mjs, a small always-on service on Railway).
 *
 * A website built in a sandbox gets ONE address for good: `<siteRouterUrl>/<siteId>`. The router asks here where the
 * site runs now - `GET /site-router/route/<siteId>` with the shared secret - and forwards the visit to that sandbox.
 * If the site's sandbox is asleep, this starts it (from its saved disk) and answers "starting"; the router shows a
 * short "starting your site" page that reloads itself. Every lookup counts as a visit, which keeps the sandbox awake.
 */
export const SITE_ROUTER_PREFIX = "/site-router/route/";

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export async function handleSiteRouterLookup(req: http.IncomingMessage, res: http.ServerResponse, url: URL, sites: JsonStore<Site>) {
  const send = (status: number, body: unknown) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); };
  const secret = secrets.shellSandboxSettings().siteRouterSecret ?? "";
  const given = String(req.headers["x-site-router-secret"] ?? "");
  if (!secret || !given || !sameSecret(secret, given)) return send(401, { error: "Not allowed." });
  if (req.method !== "GET") return send(405, { error: "GET only." });
  const id = decodeURIComponent(url.pathname.slice(SITE_ROUTER_PREFIX.length)).replace(/\/+$/, "");
  const site = /^[\w-]+$/.test(id) ? sites.get(id) : undefined;
  if (!site || !isSandboxWordPressSite(site)) return send(404, { error: "No such website." });
  const now = siteBoxRoute(site.id);
  // Reserved for a chat whose agent has not made it yet: nothing to wake. (While it is being made, its box already
  // answers: the server's own registration comes through this address.)
  if (site.build?.pending && now.state !== "ready") return send(404, { error: "This website is not made yet." });
  if (now.state === "ready") return send(200, { url: now.url });
  if (now.state === "off") {
    const woke = wakeSandboxSite(site, sites, "a visit");
    if (!woke.ok) return send(503, { error: woke.error });
  }
  return send(202, { starting: true, name: site.name });
}

/**
 * Starts a sandbox website's box if it is off (from its saved disk), without waiting: a visit through the router, the
 * person opening it in Livecrafts, or the agent's website tool. A box that is up is only kept awake.
 */
export function wakeSandboxSite(site: Site, sites: JsonStore<Site>, who: string): { ok: true; state: "running" | "starting" } | { ok: false; error: string } {
  if (!isSandboxWordPressSite(site)) return { ok: false, error: "This website does not live in a sandbox." };
  if (site.build?.pending) return { ok: false, error: "This website is not made yet." };
  if (keepSiteBoxAwake(site.id)) return { ok: true, state: siteBoxRoute(site.id).state === "ready" ? "running" : "starting" };
  if (siteBoxRoute(site.id).state === "starting") return { ok: true, state: "starting" };
  // the site's own workspace pays for its sandbox and holds its saved disk
  const provider = wsContext.run(wsContext.siteWorkspace(site.id), () => shellSandboxProvider());
  const wordpress = sandboxWordPressFor(site, sites, (level, message) => log(level === "error" ? "error" : "info", "site box", { site: site.id, message }));
  if (!provider || !wordpress?.keep) return { ok: false, error: "Sandboxes are not set up on this server." };
  log("info", `site box: ${who} wakes the site`, { site: site.id });
  void openSiteBox({ provider, wordpress: wordpress as Parameters<typeof openSiteBox>[0]["wordpress"] })
    .catch((e) => log("error", "site box: could not start", { site: site.id, error: (e as Error).message }));
  return { ok: true, state: "starting" };
}
