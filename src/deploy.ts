import { Bridge, BridgeError } from "./bridge.js";
import { secrets } from "./secrets.js";
import { log } from "./usage.js";
import type { Site } from "./types.js";
import { WebBridge } from "./webBridge.js";

/**
 * Deploying drafts to the live site, from the app's Deploy dialog and from the assistant (deploy_site).
 *
 *   - A person deploys with their WordPress / deploy password: it goes to the plugin and is never stored.
 *   - In the same dialog they can give the assistant a DEPLOY PASS (until tonight / 7 days). The plugin makes it and
 *     keeps only its hash; this backend keeps the pass in secrets.json, next to the site secret. It is never put in a
 *     prompt, a tool result, an event or a log - the model only learns that a pass exists and until when.
 *   - Every deploy with a pass is marked in the site's release notes and access log (plugin), and in this backend's log.
 */
export interface DeployRequest { password?: string; keepPass?: "today" | "week" | null; notes?: string; force?: boolean; by: string }

export async function deploySite(site: Site, r: DeployRequest) {
  // An HTML website has no password of its own: being signed in here as an owner or developer is the authority.
  if (site.kind === "web") return new WebBridge(site).publish({ by: r.by, notes: r.notes, force: r.force });
  const b = new Bridge(site);
  let auth: { password?: string; pass?: string };
  if (r.password && r.keepPass) {
    const made = await b.createDeployPass(r.password, r.keepPass, `Livecrafts app (${r.by})`);
    secrets.setDeployPass(site.id, { token: made.token, id: made.pass.id, expires: made.pass.expires });
    log("info", "deploy pass created", { site: site.id, pass: made.pass.id, until: made.pass.expires, by: r.by });
    auth = { pass: made.token };
  } else if (r.password) {
    auth = { password: r.password };
  } else {
    const p = secrets.deployPass(site.id);
    if (!p) throw new BridgeError(403, "livecrafts_needs_password", "Deploying needs your password: there is no deploy pass for this site.");
    auth = { pass: p.token };
  }
  try {
    const out = await b.deploy(auth, r.notes ?? "", !!r.force);
    log("info", "deployed", { site: site.id, by: r.by, withPass: !!auth.pass, release: out?.release ?? out?.id ?? null });
    return out;
  } catch (e) {
    // The plugin refused the pass (ended, revoked, password changed): forget it, so the next deploy asks the person.
    if (auth.pass && e instanceof BridgeError && e.code === "livecrafts_bad_pass") secrets.setDeployPass(site.id, null);
    throw e;
  }
}

/** What the Deploy dialog shows: the drafts that would go live, and the assistant's pass for this site. */
export async function deployState(site: Site) {
  if (site.kind === "web") return { check: await new WebBridge(site).deployCheck(), passesSupported: false, pass: null, history: [] };
  const b = new Bridge(site);
  const [check, passes] = await Promise.all([b.deployCheck(), b.deployPasses().catch(() => null)]);
  const mine = secrets.deployPass(site.id);
  const live = mine && passes?.passes.find((p) => p.id === mine.id);
  if (mine && passes && (!live || live.state !== "active")) secrets.setDeployPass(site.id, null); // ended on the site
  return {
    check,
    /** false = the site's plugin is older than 1.4: deploy works with a password, without passes. */
    passesSupported: !!passes,
    pass: live && live.state === "active" ? live : null,
    history: passes?.passes.slice(0, 10) ?? [],
  };
}

export async function revokeDeployPass(site: Site) {
  const mine = secrets.deployPass(site.id);
  secrets.setDeployPass(site.id, null);
  if (mine) await new Bridge(site).revokeDeployPass(mine.id).catch(() => null);
  return deployState(site);
}

/** For the assistant: is there a pass, and until when? (Never the pass itself.) */
export function passInfo(siteId: string) {
  const p = secrets.deployPass(siteId);
  return p ? { id: p.id, until: p.expires } : null;
}
