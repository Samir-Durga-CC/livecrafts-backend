import crypto from "node:crypto";
import { secrets } from "./secrets.js";
import type { Account } from "./accounts.js";
import type { Site } from "./types.js";
import { wsContext } from "./workspaceContext.js";

/**
 * Who is calling the backend.
 *
 *   admin   - the backend's root key, LC_API_TOKEN (CI, scripts, recovery) - or anyone on localhost while there is
 *             neither a token nor an account (a developer's own machine)
 *   account - someone signed in to the Livecrafts app (accounts.ts): an owner, a developer or a client
 *   widget - the chat inside the WordPress widget, with the signed per-person token the Livecrafts plugin issues
 *            (header X-Livecrafts-Widget). It is checked with that site's secret, which the backend received once
 *            when the site was connected. A widget caller only ever sees its own site.
 */
export interface WidgetUser { id: number; login: string; name: string; edit: boolean; deploy: boolean }
export type Caller =
  | { via: "admin"; workspaceId?: string }
  | { via: "account"; account: Account; workspaceId?: string }
  | { via: "widget"; site: Site; user: WidgetUser; token: string };

const b64url = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
const norm = (u: string) => u.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "").toLowerCase();

/** The site and person a widget token belongs to, or null when it is not valid (wrong signature, expired, unknown site). */
export function verifyWidgetToken(token: string, sites: Site[], now = Date.now()): { site: Site; user: WidgetUser } | null {
  const [payload, sig] = String(token ?? "").split(".");
  if (!payload || !sig) return null;
  let data: any;
  try { data = JSON.parse(b64url(payload).toString("utf8")); } catch { return null; }
  if (!data || (data.k ?? "widget") !== "widget" || !data.uid || !data.exp || data.exp * 1000 < now) return null;
  const site = sites.find((s) => norm(s.url) === norm(String(data.site ?? "")));
  const secret = site ? secrets.siteSecret(site.id) : "";
  if (!site || !secret) return null;
  const expected = crypto.createHmac("sha256", secret).update(payload).digest();
  const given = b64url(sig);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  return { site, user: { id: Number(data.uid), login: String(data.login ?? ""), name: String(data.name ?? ""), edit: !!data.edit, deploy: !!data.deploy } };
}

/** A widget caller may only touch its own site. */
export function canUseSite(caller: Caller, siteId: string) {
  // A website of another workspace does not exist for this caller (workspaces.ts).
  if (caller.via !== "widget" && caller.workspaceId && wsContext.siteWorkspace(siteId) !== caller.workspaceId) return false;
  if (caller.via === "admin") return true;
  if (caller.via === "account") return caller.account.role !== "client" || (caller.account.siteIds ?? []).includes(siteId);
  return caller.site.id === siteId;
}

/** Owners, developers and the root key: the whole app, integrations and the admin panel. */
export const isStaff = (c: Caller) => c.via === "admin" || (c.via === "account" && c.account.role !== "client");
/** Who may manage accounts: owners and the root key. */
export const isOwner = (c: Caller) => c.via === "admin" || (c.via === "account" && c.account.role === "owner");
/** For the history and the logs: who did it. */
export const callerName = (c: Caller) => c.via === "account" ? c.account.email : c.via === "widget" ? `widget:${c.user.login}` : "root";

/** A chat: its website's rule, and a chat over every website (no site) belongs to the workspace it was started in. */
export function canUseJob(caller: Caller, job: { siteId: string; workspaceId?: string }) {
  if (job.siteId) return canUseSite(caller, job.siteId);
  if (caller.via === "widget") return false;
  return !caller.workspaceId || (job.workspaceId ?? "ws_default") === caller.workspaceId;
}

/** A board task or routine: visible through any of its websites, else through the workspace it was made in. */
export function canSeeWork(caller: Caller, work: { workspaceId?: string }, siteIds: string[]) {
  if (siteIds.length) return siteIds.some((id) => canUseSite(caller, id));
  if (caller.via === "widget") return false;
  return !caller.workspaceId || (work.workspaceId ?? "ws_default") === caller.workspaceId;
}
