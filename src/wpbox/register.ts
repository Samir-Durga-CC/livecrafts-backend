import { Bridge } from "../bridge.js";
import { newId, type JsonStore } from "../store.js";
import { secrets } from "../secrets.js";
import type { Site } from "../types.js";

/** What registering needs from the site's plugin (a real Bridge, or a fake in tests). */
export type BoxBridge = Pick<Bridge, "ping" | "connect" | "request" | "createDeployPass">;

export interface RegisterOptions {
  sites: JsonStore<Site>;
  /** Re-register this site (same id) instead of making a new one. */
  siteId?: string;
  name: string;
  url: string;
  user: string;
  appPassword: string;
  adminPassword: string;
  /** Recorded in site.build.sandboxId: "box:<id>" for a local box, "wprw:<id>" for a Railway sandbox's WordPress. */
  sandboxId: string;
  bridge?: (site: Site) => BoxBridge;
  /** Done inside the box when it started (lc-wp up): build mode and motion are on, and these are ready. Then only the
   *  logins are checked (one call) instead of five calls to the plugin. */
  prepared?: { secret?: string; deployPass?: { token: string; id: number; expires: string } };
}

/**
 * Registers a WordPress box as a Livecrafts site, or refreshes it (new address or logins): checks the logins work, saves
 * the site, fetches the widget secret, turns build mode and motion on, and makes a 7-day deploy pass - or, when the box did
 * that itself at start (`prepared`), only saves what it made. Every step after the first is best effort, reported in `notes`.
 */
export async function registerWpSite(o: RegisterOptions): Promise<{ site: Site; notes: string[] }> {
  const notes: string[] = [];
  const existing = o.siteId ? o.sites.get(o.siteId) : undefined;
  const site: Site = {
    ...(existing ?? {}),
    id: existing?.id ?? o.siteId ?? newId("site"), name: o.name, url: o.url, username: o.user, appPassword: o.appPassword,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    build: existing?.build ?? { sandboxId: o.sandboxId, since: new Date().toISOString() },
  };
  const bridge = (o.bridge ?? ((s: Site) => new Bridge(s)))(site);
  await bridge.ping(); // the plugin answers with these logins, or this throws
  o.sites.put(site);
  if (o.prepared?.secret) {
    secrets.setSiteSecret(site.id, o.prepared.secret);
    const dp = o.prepared.deployPass;
    if (dp && Date.parse(dp.expires) > Date.now()) secrets.setDeployPass(site.id, dp); // a restarted local box keeps its first box.json
    return { site, notes };
  }
  try { secrets.setSiteSecret(site.id, (await bridge.connect()).secret); } catch (e) { notes.push(`Widget secret: ${(e as Error).message}`); }
  try { await bridge.request("POST", "livecrafts/v1/build-mode", { json: { password: o.adminPassword, hours: 720 } }); } catch (e) { notes.push(`Build mode: ${(e as Error).message}`); }
  try { await bridge.request("POST", "livecrafts/v1/motion", { json: { enabled: true, level: "standard", smooth: false } }); } catch { /* optional */ }
  if (!secrets.deployPass(site.id)) {
    try {
      const made = await bridge.createDeployPass(o.adminPassword, "week", "Livecrafts box");
      secrets.setDeployPass(site.id, { token: made.token, id: made.pass.id, expires: made.pass.expires });
    } catch (e) { notes.push(`Deploy pass: ${(e as Error).message}`); }
  }
  return { site, notes };
}
