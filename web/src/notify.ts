import { useSyncExternalStore } from "react";
import { toast } from "./components/ui";

/**
 * Notifications: one list for the whole app, an unread count per section, an in-app toast when Livecrafts is in
 * front, and a system notification (the operating system's own, like any installed app) when Livecrafts is in the
 * background or another app is in front.
 *
 *   notify({ section: "chat", title: "Chat finished", body: "...", url: "/?site=..&job=.." })
 *
 * Kept in localStorage (last 60), so a reload does not lose what happened while the person was away.
 */
export type Section = "failure" | "chat" | "autopilot" | "escalation" | "health" | "changes" | "browser";
export const SECTION_LABEL: Record<Section, string> = {
  failure: "Failures",
  chat: "Chats",
  autopilot: "Automation",
  escalation: "Escalations",
  health: "Health",
  changes: "Changes",
  browser: "Browser",
};

export interface Note {
  id: string;
  key?: string;
  siteId?: string;
  section: Section;
  title: string;
  body?: string;
  url?: string;
  at: number;
  read: boolean;
  tone?: "ok" | "warn" | "error";
}

const KEY = "lc_notes", PREF = "lc_notes_desktop", MUTED_ALL = "lc_notes_muted", MUTED_SITES = "lc_notes_muted_sites", MAX = 60;
let notes: Note[] = (() => { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; } })();
const subs = new Set<() => void>();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(notes)); } catch { /* storage full */ } subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export const isNotificationsMuted = () => localStorage.getItem(MUTED_ALL) === "on";
export function setNotificationsMuted(muted: boolean) {
  localStorage.setItem(MUTED_ALL, muted ? "on" : "off");
  subs.forEach((f) => f());
}
export function mutedSites(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(MUTED_SITES) || "[]");
    return Array.isArray(raw) ? raw.map(String) : [];
  } catch { return []; }
}
export const isSiteMuted = (siteId: string) => mutedSites().includes(siteId);
export function setSiteMuted(siteId: string, muted: boolean) {
  const cur = new Set(mutedSites());
  if (muted) cur.add(siteId); else cur.delete(siteId);
  localStorage.setItem(MUTED_SITES, JSON.stringify([...cur]));
  subs.forEach((f) => f());
}
export function setAllSitesMuted(siteIds: string[], muted: boolean) {
  localStorage.setItem(MUTED_SITES, JSON.stringify(muted ? [...new Set(siteIds)] : []));
  subs.forEach((f) => f());
}
let prefSnap = { mutedAll: isNotificationsMuted(), mutedSites: mutedSites(), desktop: false };
const getPrefSnap = () => {
  const mutedAll = isNotificationsMuted();
  const ms = mutedSites();
  const desktop = desktopOn();
  if (prefSnap.mutedAll !== mutedAll || prefSnap.desktop !== desktop || prefSnap.mutedSites.join(",") !== ms.join(",")) {
    prefSnap = { mutedAll, mutedSites: ms, desktop };
  }
  return prefSnap;
};
export function useNotificationPrefs() { return useSyncExternalStore(subscribe, getPrefSnap); }

export function useNotes(): Note[] { return useSyncExternalStore(subscribe, () => notes); }
export const unreadBy = (list: Note[], s: Section) => list.filter((n) => !n.read && n.section === s).length;

/** The person is not looking at Livecrafts: another app or tab is in front, or the window is minimised. */
export const away = () => document.hidden || !document.hasFocus();

export const desktopSupported = () => typeof Notification !== "undefined";
export const desktopOn = () => desktopSupported() && Notification.permission === "granted" && localStorage.getItem(PREF) !== "off";
export const desktopPromptNeeded = () => desktopSupported() && Notification.permission === "default" && localStorage.getItem(PREF) !== "off";
/** Ask the browser for permission (must run from a click). */
export async function enableDesktop(): Promise<boolean> {
  if (!desktopSupported()) return false;
  const p = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  localStorage.setItem(PREF, p === "granted" ? "on" : "off");
  subs.forEach((f) => f());
  return p === "granted";
}
export function disableDesktop() { localStorage.setItem(PREF, "off"); subs.forEach((f) => f()); }

const seenKeys = new Set<string>();

export function notify(n: Omit<Note, "id" | "at" | "read">) {
  if (isNotificationsMuted()) return;
  if (n.siteId && isSiteMuted(n.siteId)) return;
  if (n.key) {
    if (seenKeys.has(n.key)) return;
    seenKeys.add(n.key);
  }
  const note: Note = { ...n, id: Math.random().toString(36).slice(2), at: Date.now(), read: false };
  notes = [note, ...notes].slice(0, MAX);
  save();
  if (away()) {
    if (desktopOn()) void showSystem(note);
  } else {
    const fn = n.tone === "error" ? toast.error : n.tone === "warn" ? toast.warning : n.tone === "ok" ? toast.success : toast;
    fn(n.title, n.body ? { description: n.body } : undefined);
  }
}

async function showSystem(n: Note) {
  const opts: NotificationOptions = { body: n.body, tag: n.key ?? `${n.section}:${n.title}`, icon: "/icons/icon-192.png?v=lc2", badge: "/icons/icon-192.png?v=lc2", data: { url: n.url ?? "/" } };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg?.active) return void (await reg.showNotification("DORA · " + n.title, opts));
  } catch { /* fall back below */ }
  try {
    const w = new Notification("DORA · " + n.title, opts);
    w.onclick = () => { window.focus(); if (n.url && n.url !== location.pathname + location.search) location.assign(n.url); w.close(); };
  } catch { /* blocked */ }
}

export function markRead(section?: Section) {
  if (!notes.some((n) => !n.read && (!section || n.section === section))) return;
  notes = notes.map((n) => (!section || n.section === section ? { ...n, read: true } : n));
  save();
}
export function clearNotes() { notes = []; save(); }

/** Installable app + notifications from the installed app. Network only: it caches nothing. */
export function registerServiceWorker(onOpen: (url: string) => void) {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  void navigator.serviceWorker.register("/sw.js").catch(() => {});
  navigator.serviceWorker.addEventListener("message", (e) => { if (e.data?.type === "lc-open" && typeof e.data.url === "string") onOpen(e.data.url); });
}
