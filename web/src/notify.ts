import { useSyncExternalStore } from "react";

/**
 * Notifications: one list for the whole app, an unread count per section, and a system notification (the operating
 * system's own, like any installed app) when Livecrafts is not the window in front.
 *
 *   notify({ section: "chat", title: "Chat finished", body: "...", url: "/?site=..&job=.." })
 *
 * Kept in localStorage (last 60), so a reload does not lose what happened while the person was away.
 */
export type Section = "chat" | "health" | "changes" | "browser";
export const SECTION_LABEL: Record<Section, string> = { chat: "Chats", health: "Health", changes: "Changes", browser: "Browser" };

export interface Note { id: string; section: Section; title: string; body?: string; url?: string; at: number; read: boolean; tone?: "ok" | "warn" | "error" }

const KEY = "lc_notes", PREF = "lc_notes_desktop", MAX = 60;
let notes: Note[] = (() => { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; } })();
const subs = new Set<() => void>();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(notes)); } catch { /* storage full */ } subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export function useNotes(): Note[] { return useSyncExternalStore(subscribe, () => notes); }
export const unreadBy = (list: Note[], s: Section) => list.filter((n) => !n.read && n.section === s).length;

/** The person is not looking at Livecrafts: another app or tab is in front, or the window is minimised. */
export const away = () => document.hidden || !document.hasFocus();

export const desktopSupported = () => typeof Notification !== "undefined";
export const desktopOn = () => desktopSupported() && Notification.permission === "granted" && localStorage.getItem(PREF) !== "off";
/** Ask the browser for permission (must run from a click). */
export async function enableDesktop(): Promise<boolean> {
  if (!desktopSupported()) return false;
  const p = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  localStorage.setItem(PREF, p === "granted" ? "on" : "off");
  subs.forEach((f) => f());
  return p === "granted";
}
export function disableDesktop() { localStorage.setItem(PREF, "off"); subs.forEach((f) => f()); }

export function notify(n: Omit<Note, "id" | "at" | "read">) {
  const note: Note = { ...n, id: Math.random().toString(36).slice(2), at: Date.now(), read: false };
  notes = [note, ...notes].slice(0, MAX);
  save();
  if (away() && desktopOn()) void showSystem(note);
}

async function showSystem(n: Note) {
  const opts: NotificationOptions = { body: n.body, tag: `${n.section}:${n.title}`, icon: "/icons/icon-192.png", badge: "/icons/icon-192.png", data: { url: n.url ?? "/" } };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) return void (await reg.showNotification(n.title, opts));
  } catch { /* fall back below */ }
  try {
    const w = new Notification(n.title, opts);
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
