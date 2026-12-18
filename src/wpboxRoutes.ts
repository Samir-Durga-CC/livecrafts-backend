import type { RouteContext } from "./adminRoutes.js";
import { isStaff } from "./auth.js";
import { Bridge } from "./bridge.js";
import { secrets } from "./secrets.js";
import { log } from "./usage.js";
import { WpBoxError, wpBoxes, type BoxCreds, type BoxInfo } from "./wpbox/index.js";
import { registerWpSite } from "./wpbox/register.js";
import { wordpressTemplateNow } from "./wpbox/railwayRecipe.js";
import { shellSandboxProvider } from "./shellSandbox/index.js";
import { newSandboxWordPressSite, sandboxWordPressAvailable } from "./wpbox/sandboxSite.js";
import { bakedPlugins } from "./wpbox/plugins.js";
import { templateKey } from "./shellSandbox/provider.js";

/**
 * /wpbox (owners and developers): a ready-made WordPress on this machine, registered as a site the assistant can work in.
 *   GET    /wpbox                 { docker, image, boxes[] }
 *   POST   /wpbox                 { id?, name? }  start (or create) a box, register it as a site, build mode on
 *                                 -> { box, site, links, ms }   (about a second once the image exists; ~40 s the first time)
 *   POST   /wpbox/:id/stop        stop the container (files stay)
 *   POST   /wpbox/:id/admin       { url } one-time wp-admin sign-in link for this box
 *   DELETE /wpbox/:id[?data=1]    remove the container and the site; data=1 also deletes the box's files
 *   GET    /wpbox/page            a one-button page to start a box and open it
 * Railway (a WordPress inside the chat's own sandbox, src/wpbox/sandboxSite.ts):
 *   POST   /wpbox/railway         { name? } a site whose WordPress starts with each OpenCode (sandbox) chat; its address changes every chat
 *   GET    /wpbox/mcp             the MCP servers every website box gives its agent (Elementor, Astra) and whether the
 *                                 sandbox image with them is built
 *   POST   /wpbox/railway/image   builds the sandbox image with WordPress in it (minutes the first time, instant after)
 * Never returns a password.
 */

const inflight = new Map<string, Promise<unknown>>();

const publicBox = (b: BoxInfo) => ({ id: b.id, name: b.name, url: b.url, port: b.port, status: b.status, siteId: b.siteId ?? null, createdAt: b.createdAt });

/** Registers (or refreshes) the box as a Livecrafts site: logins, widget secret, build mode, motion, a deploy pass. */
const registerBox = (c: RouteContext, box: BoxInfo, creds: BoxCreds) =>
  registerWpSite({ sites: c.sites, siteId: box.siteId, name: box.name, url: box.url, user: creds.user, appPassword: creds.appPassword, adminPassword: creds.adminPassword, sandboxId: `box:${box.id}`, prepared: { secret: creds.secret, deployPass: creds.deployPass } })
    .then((r) => { wpBoxes.setSiteId(box.id, r.site.id); return r; });

export async function handleWpboxRoutes(c: RouteContext): Promise<boolean> {
  const { res, url, route, caller, send, readJson } = c;
  if (!/^\/wpbox(\/|$)/.test(url.pathname)) return false;
  if (!isStaff(caller)) return send(res, 403, { error: "WordPress boxes are for owners and developers." }), true;

  if (route === "GET /wpbox/page") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(PAGE);
    return true;
  }

  if (route === "GET /wpbox/mcp") return send(res, 200, await boxMcpStatus()), true;

  if (route === "GET /wpbox") {
    const [docker, boxes] = await Promise.all([wpBoxes.ready(), wpBoxes.list()]);
    let image = { tag: "", built: false };
    if (docker.ok) { const tag = wpBoxes.imageTag(); image = { tag, built: await wpBoxes.imageBuilt(tag) }; }
    return send(res, 200, { docker, image, boxes: boxes.map(publicBox) }), true;
  }

  try {
    if (route === "POST /wpbox") {
      const b = await readJson(c.req).catch(() => ({}));
      const id = b.id ? String(b.id) : undefined;
      const key = id ?? "new";
      if (id && inflight.has(key)) return send(res, 409, { error: "This box is already starting." }), true;
      const job = (async () => {
        const started = await wpBoxes.start({ id, name: b.name ? String(b.name) : undefined, onLog: (line) => log("info", `wpbox: ${line}`) });
        const t = Date.now();
        const { site, notes } = await registerBox(c, started.box, started.creds);
        log("info", "wpbox ready", { box: started.box.id, site: site.id, url: started.box.url, ms: Date.now() - t + started.ms.total });
        return { started, site, notes, registerMs: Date.now() - t };
      })();
      if (id) inflight.set(key, job);
      let out;
      try { out = await job; } finally { inflight.delete(key); }
      const box = (await wpBoxes.info(out.started.box.id))!;
      return send(res, 200, {
        box: publicBox(box),
        site: { id: out.site.id, name: out.site.name, url: out.site.url },
        links: { site: box.url, admin: `${box.url}/wp-admin/` },
        notes: out.notes,
        ms: { image: out.started.ms.image, boot: out.started.ms.boot, register: out.registerMs },
      }), true;
    }

    if (route === "POST /wpbox/railway") {
      if (!shellSandboxProvider()) return send(res, 400, { error: "Railway sandboxes are not set up here: save a Railway token and environment (Settings, or LC_RAILWAY_TOKEN and LC_RAILWAY_ENVIRONMENT_ID)." }), true;
      const b = await readJson(c.req).catch(() => ({}));
      const site = newSandboxWordPressSite(c.sites, String(b.name ?? "") || "WordPress sandbox");
      return send(res, 201, { site: { id: site.id, name: site.name }, note: "Its WordPress starts with each OpenCode (sandbox) chat on this site and gets a new address every time; the site shows offline in between." }), true;
    }
    if (route === "POST /wpbox/railway/image") {
      const p = shellSandboxProvider();
      if (!p) return send(res, 400, { error: "Railway sandboxes are not set up here." }), true;
      const t = Date.now();
      const recipe = await wordpressTemplateNow();
      const key = await p.ensureTemplate(recipe, (line) => log("info", `wpbox image: ${line}`));
      return send(res, 200, { image: key, plugin: recipe.instructions.find((i) => i.includes("# livecrafts "))?.split("# livecrafts ")[1] ?? null, seconds: Math.round((Date.now() - t) / 1000) }), true;
    }

    const m = url.pathname.match(/^\/wpbox\/([a-z0-9-]+)(?:\/(stop|admin))?$/);
    if (m) {
      const [, id, action] = m;
      const box = await wpBoxes.info(id);
      if (!box) return send(res, 404, { error: "Unknown box." }), true;
      if (c.req.method === "POST" && action === "stop") { await wpBoxes.stop(id); return send(res, 200, { ok: true }), true; }
      if (c.req.method === "POST" && action === "admin") {
        const site = box.siteId ? c.sites.get(box.siteId) : undefined;
        if (!site) return send(res, 409, { error: "Start the box first." }), true;
        const r = await new Bridge(site).adminLogin({ redirect: "/wp-admin/", actor: "box", job: "box" });
        return send(res, 200, { url: r.url }), true;
      }
      if (c.req.method === "DELETE" && !action) {
        if (box.siteId) { c.sites.delete(box.siteId); secrets.setSiteSecret(box.siteId, null); secrets.setDeployPass(box.siteId, null); }
        await wpBoxes.remove(id, url.searchParams.get("data") === "1");
        return send(res, 200, { ok: true }), true;
      }
    }
  } catch (e) {
    const status = e instanceof WpBoxError ? 400 : 500;
    log("warn", "wpbox failed", { route, error: (e as Error).message });
    return send(res, status, { error: (e as Error).message }), true;
  }
  return false;
}

const PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>WordPress in a second</title>
<style>
 body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 20px;color:#1d2327}
 button,a.btn{font:inherit;padding:10px 16px;border-radius:8px;border:1px solid #1d2327;background:#1d2327;color:#fff;cursor:pointer;text-decoration:none;display:inline-block}
 a.btn.alt,button.alt{background:#fff;color:#1d2327}
 .card{border:1px solid #dcdcde;border-radius:10px;padding:16px;margin:16px 0}
 .row{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px} small{color:#646970} .err{color:#b32d2e}
</style>
<h1>WordPress in a second</h1>
<p>Starts a WordPress on this computer, connects it to Livecrafts and turns build mode on. Then open Livecrafts, pick the site, and tell the assistant what to change.</p>
<p><button id="go">Start WordPress</button> <small id="msg"></small></p>
<div id="boxes"></div>
<script>
const $=s=>document.querySelector(s), msg=$('#msg');
async function api(p,o){const r=await fetch(p,o);const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||('HTTP '+r.status));return j}
async function load(){
  const j=await api('/wpbox');
  if(!j.docker.ok){msg.innerHTML='<span class="err">'+j.docker.error+'</span>';}
  $('#boxes').innerHTML=j.boxes.map(b=>'<div class="card"><b>'+b.name+'</b> <small>'+b.status+'</small><br><small>'+b.url+'</small><div class="row">'
   +(b.status==='running'?'<a class="btn" target="_blank" href="'+b.url+'/">Open the site</a><button class="alt" onclick="admin(\\''+b.id+'\\')">Open wp-admin</button><a class="btn alt" href="/">Open Livecrafts</a><button class="alt" onclick="stop(\\''+b.id+'\\')">Stop</button>'
     :'<button onclick="start(\\''+b.id+'\\')">Start again</button>')
   +'<button class="alt" onclick="del(\\''+b.id+'\\')">Delete</button></div></div>').join('')||'<small>No box yet.</small>';
}
async function start(id){const t=Date.now();msg.textContent='Starting...';$('#go').disabled=true;
  try{const j=await api('/wpbox',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(id?{id}:{})});msg.textContent='Ready in '+((j.ms.boot+j.ms.register)/1000).toFixed(1)+' s'+(j.ms.image>2000?' (plus '+(j.ms.image/1000).toFixed(0)+' s to prepare the image, once)':'');}
  catch(e){msg.innerHTML='<span class="err">'+e.message+'</span>'}
  $('#go').disabled=false;load()}
async function stop(id){await api('/wpbox/'+id+'/stop',{method:'POST'});load()}
async function del(id){if(!confirm('Delete this WordPress and its site in Livecrafts? Its files stay unless you delete the folder.'))return;await api('/wpbox/'+id,{method:'DELETE'});load()}
async function admin(id){try{const j=await api('/wpbox/'+id+'/admin',{method:'POST'});window.open(j.url,'_blank')}catch(e){msg.innerHTML='<span class="err">'+e.message+'</span>'}}
$('#go').onclick=()=>start();load();
</script>`;

/** The MCP servers baked into every website box (lc-wp-mcp), for Settings › MCP servers. */
export async function boxMcpStatus(o: { provider?: ReturnType<typeof shellSandboxProvider>; recipe?: () => ReturnType<typeof wordpressTemplateNow> } = {}) {
  const baked = bakedPlugins();
  const version = (slug: string) => baked.find((p) => p.slug === slug)?.version ?? null;
  const p = o.provider === undefined ? shellSandboxProvider() : o.provider;
  let image: { name: string | null; ready: boolean | null; error?: string } = { name: null, ready: null };
  if (p) {
    try {
      const recipe = await (o.recipe ?? wordpressTemplateNow)();
      image = { name: templateKey(recipe), ready: p.templateReady ? await p.templateReady(recipe) : null };
    } catch (e) { image = { name: null, ready: null, error: (e as Error).message.slice(0, 200) }; }
  }
  const available = !!p && (o.provider !== undefined || sandboxWordPressAvailable());
  return {
    available,
    image,
    servers: [
      { id: "elementor", name: "Elementor", version: version("elementor"), tools: 36, transport: "stdio (lc-wp-mcp elementor)",
        does: "Builds and edits page bodies: sections, widgets, layouts, page settings, publish." },
      { id: "astra", name: "Astra theme", version: version("astra"), tools: 74, transport: "stdio (lc-wp-mcp astra)",
        does: "Site-wide colours, fonts, buttons, header and footer builder, site title and logo, per-page layout." },
    ],
    agents: ["Claude Code", "OpenCode"],
  };
}
