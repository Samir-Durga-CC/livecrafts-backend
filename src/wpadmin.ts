/// <reference lib="dom" />
import fs from "node:fs";
import path from "node:path";
import type { BrowserContext, CDPSession, ElementHandle, Frame, Page } from "playwright-core";
import { DEVICES, getBrowser, type Device } from "./browser.js";
import { config } from "./config.js";
import { BridgeError, type Bridge } from "./bridge.js";
import { files } from "./files.js";
import { newId } from "./store.js";
import type { Site } from "./types.js";
import { assertPublic } from "./net.js";
import { aimPoint, humanMove, moveDuration, pressMs, type Pt } from "./humanCursor.js";

/**
 * The assistant's own browser in wp-admin, one per chat.
 *
 * It signs in through the Livecrafts plugin (a one-time address, plugin 1.4.0+), then works the way a person does:
 * it reads the screen as a list of controls, each with a short ref ("e12"), and acts on them with real mouse and
 * keyboard input. Before every action it says where it is about to act, so the browser pane can move a cursor there
 * and label it ("Clicking Publish"), and it waits a moment so the person sees it happen.
 *
 * Saving is separate on purpose. act() refuses every button that writes to the site (Publish, Update, Save, Delete,
 * Activate ...); only save() presses those, and the assistant's tool for it asks the person first (agent.ts).
 *
 * Nothing here ever shows, logs or returns the sign-in address: it is a password that works once.
 */

/** A browser tab: "admin" (wp-admin), "preview" (the assistant's page checks) or "t<n>" (any other tab). */
export type WpTab = string;
export interface TabInfo { id: WpTab; title: string; url: string }
export type ActKind = "click" | "dblclick" | "hover" | "type" | "press" | "select" | "check" | "scroll" | "drag" | "paste" | "upload" | "save" | "open";
export type WpEvent =
  | { type: "act"; kind: ActKind; x: number; y: number; w: number; h: number; label: string; tab: WpTab;
      /** Where the pointer lands and how long it takes to get there (ms): the pane draws the same move. */
      px?: number; py?: number; dur?: number }
  | { type: "url"; url: string; title: string; tab: WpTab }
  | { type: "tab"; active: WpTab; tabs: WpTab[]; list: TabInfo[]; device: Device; width: number; height: number }
  | { type: "control"; by: "assistant" | "person" }
  | { type: "state"; state: "starting" | "ready" | "working" | "idle" | "closed" | "signed-out"; note?: string; phase?: string };
export type WpMessage = WpEvent | { type: "frame"; data: Buffer; width: number; height: number };
type Listener = (m: WpMessage) => void;
/** One browser pane following a chat's browser. `leave` takes it off whatever it is attached to now. */
interface Watcher { send: Listener; leave: (() => void) | null }

/** One step of wp_admin_act. A flat shape (every field optional) works with every model provider. */
export interface WpAction {
  do: "click" | "dblclick" | "hover" | "type" | "press" | "select" | "check" | "scroll" | "drag" | "paste" | "upload" | "wait";
  ref?: string; to?: string; text?: string; key?: string; option?: string; on?: boolean; clear?: boolean;
  file?: string; ms?: number; dir?: "up" | "down"; amount?: number; label?: string;
}
export type SaveKind = "draft" | "publish" | "update" | "delete" | "settings" | "other";

interface Line { ref: string; line: string }
interface Session {
  jobId: string; site: Site; origin: string;
  ctx: BrowserContext;
  pages: Record<WpTab, Page | null>;
  /** The desktop viewport: the size of the person's pane, so the page fills it like a real browser window. */
  view: { width: number; height: number };
  /** Tab order as the person sees it, and the next id for a new one. */
  order: WpTab[];
  seq: number;
  active: WpTab;
  device: Device;
  /** Which frame each ref lives in (the block editor's canvas is an iframe of its own). */
  frames: Map<string, Frame>;
  /** The last snapshot, ref -> line, so a result can say only what changed. */
  last: Map<string, string>;
  lastKey: string;
  counter: number;
  control: "assistant" | "person";
  released: Promise<void> | null;
  release: (() => void) | null;
  watchers: Set<Watcher>;
  cast: { cdp: CDPSession; page: Page } | null;
  usedAt: number;
  held: boolean;
  queue: Promise<unknown>;
  saving: boolean;
  leaving: boolean;
  /** What a page asked in a confirm()/alert() since the last result (it was answered no). */
  dialogs: string[];
  /** A link tried to leave the site (it was sent back). */
  leftSite: string | null;
  /** Tabs the person took to other websites: they may stay there (the assistant's own actions keep to the site). */
  free: Set<string>;
  /** The last address on the site, per tab (where a link that left the site is sent back to). */
  lastGood: Record<WpTab, string>;
  /** Each tab's page title, for the tab strip. */
  titles: Record<WpTab, string>;
  closed: boolean;
  /** Tabs this session is opening itself (pageFor): the context's "page" event fires before newPage() returns them. */
  opening: number;
  /** True while the browser is paused on a login screen waiting for the person to sign in and auto-resume. */
  awaitingLogin?: boolean;
}

/** Milliseconds the cursor rests on a target before the action, so the person sees it. Tests set 0. */
const pointerMs = () => Number(process.env.LC_WPADMIN_POINTER_MS ?? 260);
/** Most tabs one chat's browser keeps open at once (each is a page in the shared browser). */
const MAX_TABS = 6;
/** Where each page's mouse is, so the next move starts from there (the assistant's moves and the person's). */
const lastPointer = new WeakMap<Page, Pt>();
/** A chat's browser stays open this long after its last use (the person's tabs and sign-ins with it). */
const IDLE_MS = 60 * 60_000;
const HELD_MS = 2 * 60 * 60_000;
const MAX_LINES = 220;
const ADMIN_SIZE = { width: 1280, height: 800 };

/** Fit the browser viewport to the pane's exact aspect ratio (never fixed-size letterboxing). */
function fitViewport(width: number, height: number): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return { ...ADMIN_SIZE };
  if (width >= 1024) {
    return {
      width: Math.round(Math.min(1920, width)),
      height: Math.round(Math.max(480, Math.min(1400, height))),
    };
  }
  // Narrow split pane: keep desktop width >= 1024 so wp-admin stays uncollapsed, scaled to the pane's aspect ratio.
  const scaledH = Math.round(1024 * (height / width));
  return { width: 1024, height: Math.max(520, Math.min(1600, scaledH)) };
}
const NAME_SHIM = "window.__name = window.__name || ((f) => f); 0"; // see browser.ts: tsx wraps inner functions in __name()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A wp-admin address without anything secret or noisy in it (sign-in tokens, nonces, our cache-busters). */
export function cleanAdminUrl(u: string): string {
  try {
    const x = new URL(u);
    for (const k of ["lc_login", "_wpnonce", "lcv", "lc_preview", "preview_nonce"]) x.searchParams.delete(k);
    return x.href;
  } catch { return scrub(u); }
}

/** Error text from the browser can quote an address: never let a sign-in token through. */
export function scrub(text: string): string {
  return String(text ?? "").replace(/(lc_login=)[^&\s"'<>]+/gi, "$1…").replace(/(_wpnonce=)[^&\s"'<>]+/gi, "$1…");
}

/**
 * Buttons that write to the site. Matched on the accessible name, on the editors' own save buttons (so it works in
 * every admin language), on submit buttons of a POST form, and on links that carry a WordPress action (trash, delete,
 * activate ...). Removing a block or a field inside an editor is not a save - it only changes the screen until
 * something is saved - so "Delete" / "Remove" alone are not in the list.
 */
const SAVE_NAME = /^(publish|update|save( draft| changes| as draft)?|schedule|submit( for review)?|activate|deactivate|install( now)?|update now|import|upgrade|empty trash|delete permanently|move to trash|trash|switch to draft)\b/i;
const SAVE_HREF = /[?&]action=(trash|delete|untrash|activate|deactivate|delete-selected|upgrade-plugin|install-plugin|update-selected|spam|unspam|approve|unapprove|lock|unlock)\b/i;
const SAVE_CLASS = ".editor-post-publish-button, .editor-post-publish-panel__toggle, .editor-post-publish-button__button, .editor-post-save-draft, .editor-post-switch-to-draft, .editor-post-trash, .editor-entities-saved-states__save-button, #publish, #save-post, #elementor-panel-saver-button-publish, #elementor-panel-saver-button-save-options, .submitdelete";
interface ElInfo { name: string; role: string; tag: string; type: string; postForm: boolean; href: string; password: boolean; fileInput: boolean; editable: boolean; saveClass: boolean }
export function saveLike(i: Pick<ElInfo, "name" | "tag" | "type" | "postForm" | "href"> & { saveClass?: boolean }): boolean {
  if (i.saveClass) return true;
  if (SAVE_NAME.test(i.name.trim())) return true;
  if (i.postForm && (i.type === "submit" || i.type === "image" || (i.tag === "button" && (i.type === "" || i.type === "submit")))) return true;
  return !!i.href && SAVE_HREF.test(i.href);
}
/** A draft save: "Save draft" (block editor), "Save Draft" (classic, Elementor). Never "Switch to draft" (that unpublishes). */
export const isDraftButton = (name: string) => /\bsave (as )?draft\b/i.test(name) && !/switch/i.test(name);

/** wp-admin screens the assistant never opens: code goes through the file tools, which keep a history and restore. */
const BLOCKED_SCREENS = /^(theme-editor|plugin-editor|file-editor)\.php/i;

/** What the assistant is told after the person returns the browser: re-read, keep their edits. */
const HANDED_BACK = "The person took control of the browser and has returned it. Nothing more was done. The page below is how they left it: keep their edits, and plan the remaining steps again from this page (element refs may have changed).";

class WpAdminManager {
  private sessions = new Map<string, Promise<Session>>();
  private timer: NodeJS.Timeout | null = null;
  /** Panes watching a chat whose browser is not open (yet, or any more): they join it when it opens. */
  private waiting = new Map<string, Set<Watcher>>();
  /** Chats whose browser closed while a save waited for approval: the save then says its unsaved screen is gone. */
  private expired = new Set<string>();
  /** Preferred viewport per job reported by the UI pane, so new browsers open at the pane's dynamic size. */
  private preferredViews = new Map<string, { width: number; height: number }>();

  setPreferredView(jobId: string, width: number, height: number) {
    if (width > 0 && height > 0) this.preferredViews.set(jobId, fitViewport(width, height));
  }

  has(jobId: string) { return this.sessions.has(jobId); }

  /**
   * The person opens the chat's browser themselves (the Browser pane, before or after the assistant used it): the
   * site's home page, signed in to wp-admin like the assistant's. Then they browse wherever they like.
   */
  async openForPerson(jobId: string, site: Site, bridge: Bridge) {
    if (this.sessions.has(jobId)) return;
    await this.open(jobId, site, { bridge, actor: "person", url: site.url.replace(/\/+$/, "") + "/", tab: "preview" });
  }

  /** A personal tab does not need WordPress credentials. Keep the site available in the first tab. */
  async startPersonTab(jobId: string, site: Site, url?: string) {
    const s = await this.session(jobId, site);
    await this.takeOver(jobId, true);
    if (!this.tabs(s).length) {
      const preview = await this.pageFor(s, "preview");
      void preview.goto(this.base(s) + "/", { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
    }
    // Without WordPress the site itself is the first tab: no empty one in front of it.
    if (url || site.kind !== "web") await this.personTab(jobId, { type: "newtab", url });
    this.emit(s, { type: "state", state: "ready" });
  }

  /** What the pane shows before it is connected. */
  async status(jobId: string) {
    const p = this.sessions.get(jobId);
    const s = p ? await p.catch(() => null) : null;
    if (!s || s.closed) return { open: false as const };
    const page = s.pages[s.active];
    return { open: true as const, tab: s.active, tabs: this.tabs(s), url: page ? cleanAdminUrl(page.url()) : "", title: page ? await page.title().catch(() => "") : "", control: s.control, ...this.size(s, s.active) };
  }

  /**
   * Open a wp-admin screen (path, relative to /wp-admin/) or a page of the site (url), in the wp-admin tab or the
   * preview tab. Signs in first when this chat has no browser yet.
   */
  async open(jobId: string, site: Site, a: { bridge: Bridge; actor: string; path?: string; url?: string; tab?: WpTab; device?: Device; discard?: boolean; look?: boolean; abortSignal?: AbortSignal }) {
    let tab: WpTab = a.tab ?? (a.url && !a.path ? "preview" : "admin");
    const target = this.target(site, a.path, a.url);
    const fresh = !this.sessions.has(jobId);
    const s = await this.session(jobId, site);
    return this.queued(s, async () => {
      if (a.abortSignal?.aborted) throw new Error("Stopped");
      let note: string | undefined;
      // Tabs like a person's browser: "new" opens another one; t3, t4 ... are tabs opened earlier (listed in `tabs`).
      if (tab === "new") {
        if (this.tabs(s).length >= MAX_TABS) return { ok: false, error: `${MAX_TABS} tabs are open. Reuse one (tab: ${this.tabs(s).join(", ")}).`, tabs: this.tabList(s) };
        tab = `t${++s.seq}`;
      } else if (tab !== "admin" && tab !== "preview" && !s.pages[tab]) {
        return { ok: false, error: `There is no tab "${tab}". Open tabs: ${this.tabs(s).join(", ") || "none"}; or tab: "new".`, tabs: this.tabList(s) };
      }
      if (fresh) note = await this.signIn(s, a.bridge, a.actor, tab === "admin" ? target : `${this.base(s)}/wp-admin/`);
      const page = await this.pageFor(s, tab);
      if (tab !== "admin" && (a.device || tab === "preview")) await this.setDevice(s, a.device ?? "desktop");
      this.switchTo(s, tab);
      this.emitAct(s, "open", null, `Opening ${shortPath(target, s.site.url)}`);
      if (!(fresh && tab === "admin" && sameAddress(page.url(), target))) {
        const err = await this.go(s, page, target, !!a.discard);
        if (err) return { ok: false, error: err };
      }
      // Signed out (the cookie ran out, or the first sign-in did not work): try the plugin's sign-in once more.
      if (isLoginScreen(page.url()) && !fresh) {
        const again = await this.signIn(s, a.bridge, a.actor, tab === "admin" ? target : `${this.base(s)}/wp-admin/`);
        if (!again && tab === "preview") await this.go(s, page, target, true);
        note = again;
      }
      if (isLoginScreen(page.url()) || await this.isLoginPage(page)) {
        // Someone watches the browser: pause right here for them to sign in in this tab, then carry on by itself.
        const watched = s.watchers.size > 0;
        s.awaitingLogin = true;
        this.emit(s, { type: "state", state: "signed-out", note: watched ? "waiting" : note, phase: "Waiting for sign-in…" });
        if (watched && await this.waitForSignIn(s, page, a.abortSignal)) {
          s.awaitingLogin = false;
          this.emit(s, { type: "state", state: "ready", note: "Signed in. The assistant carries on.", phase: "Signed in · resuming…" });
          if (!sameAddress(page.url(), target)) {
            const err = await this.go(s, page, target, true);
            if (err) return { ok: false, error: err };
          }
          note = "The person signed in in the browser; you are on the screen you asked for. Carry on.";
        } else {
          note = note ?? "WordPress shows its sign-in form: the assistant is not signed in. Never type a password - ask the person to click in the browser (or press Take control), sign in, and press Return to agent; then open the screen again.";
        }
      }
      const snap = await this.snapshot(s, true);
      return { ok: true, tab, tabs: this.tabList(s), device: tab === "admin" ? "desktop" : s.device, ...snap, ...this.notes(s), ...(a.look ? await this.look(s) : {}), note };
    });
  }

  /** Run up to 20 steps in order; stops at the first one that cannot be done. */
  async act(jobId: string, actions: WpAction[], look = false, abortSignal?: AbortSignal) {
    const s = await this.existing(jobId);
    const here = this.activePage(s)?.url() ?? "";
    if (!this.onSite(s, here)) {
      return { ok: false, error: `The tab in front shows ${hostOf(here)}, which the person opened: you act only on ${new URL(s.origin).host}. Switch to one of its tabs or open a screen of the site first.`, tabs: this.tabList(s) };
    }
    return this.queued(s, async () => {
      const done: string[] = [];
      for (let i = 0; i < actions.length; i++) {
        if (abortSignal?.aborted) throw new Error("Stopped");
        if (await this.waitForControl(s, abortSignal)) {
          // The person used the browser: their edits win. Stop here and hand back the page as they left it.
          await this.settle(this.activePage(s));
          const snap = await this.snapshot(s, false);
          return { ok: false, done, pausedAt: i + 1, error: HANDED_BACK, ...snap, ...this.notes(s), ...(look ? await this.look(s) : {}) };
        }
        try {
          done.push(await this.step(s, actions[i]));
        } catch (e) {
          await this.settle(this.activePage(s));
          const snap = await this.snapshot(s, false);
          return { ok: false, done, failedAt: i + 1, error: scrub((e as Error).message.split("\n")[0]), ...snap, ...this.notes(s), ...(look ? await this.look(s) : {}) };
        }
      }
      await this.settle(this.activePage(s));
      const snap = await this.snapshot(s, false);
      return { ok: true, done, ...snap, ...this.notes(s), ...(look ? await this.look(s) : {}) };
    });
  }

  /**
   * Press the one button that saves (publish, update, save a draft, save settings, delete ...), complete WordPress's
   * own confirmation (the block editor's "Are you ready to publish?" panel, a confirm() box), and wait until the save
   * is proven: the editor's own save state, or a new success notice.
   */
  async save(jobId: string, a: { ref: string; kind: SaveKind; summary: string }) {
    const s = await this.existing(jobId);
    return this.queued(s, async () => {
      if (await this.waitForControl(s)) {
        await this.settle(this.activePage(s));
        const snap = await this.snapshot(s, false);
        return { ok: false, error: `${HANDED_BACK} Then call wp_admin_save again if the page still needs saving.`, ...snap };
      }
      const { el, page } = await this.resolve(s, a.ref);
      this.showPage(s, page);
      const info = await this.info(el);
      if (a.kind === "draft" && !isDraftButton(info.name)) {
        return { ok: false, error: `"${info.name || a.ref}" does not save a draft. Call wp_admin_save again with the kind it really is (publish, update, settings ...): the person is asked first.` };
      }
      const before = await this.readNotices(page);
      let navigated = false;
      const onNav = (f: Frame) => { if (f === page.mainFrame()) navigated = true; };
      page.on("framenavigated", onNav);
      s.saving = true;
      try {
        const isConfirm = await el.evaluate((e: Element) => !!e.closest(".editor-post-publish-panel__header-publish-button")).catch(() => false);
        await this.point(s, el, "save", `${verbFor(a.kind)}: ${info.name || "the change"}`);
        await el.click({ timeout: 10_000 });
        // The block editor asks once more before a first publish ("Are you ready to publish?").
        const confirm = isConfirm ? null : await this.waitFor(async () => {
          const b = page.locator(".editor-post-publish-panel__header-publish-button button").first();
          return (await b.isVisible().catch(() => false)) ? b : null;
        }, 2500);
        if (confirm) {
          if (a.kind !== "publish") {
            await this.settle(page);
            const snap = await this.snapshot(s, false);
            return { ok: false, error: "This publishes the page for the first time, and WordPress asks to confirm. Tell the person it goes live, then call wp_admin_save on the panel's Publish button with kind publish.", ...snap };
          }
          const h = await confirm.elementHandle().catch(() => null);
          if (h) await this.point(s, h, "save", "Confirming: Publish");
          await confirm.click({ timeout: 10_000 });
        }
        const outcome = await this.outcome(page, before, () => navigated);
        await this.settle(page);
        const snap = await this.snapshot(s, false);
        return { ...outcome, kind: a.kind, summary: a.summary, ...snap, ...this.notes(s) };
      } finally {
        s.saving = false;
        page.off("framenavigated", onNav);
      }
    });
  }

  /** A picture of what the assistant sees right now, for an approval card (PNG in data/screens). */
  async shot(jobId: string): Promise<string | null> {
    const p = this.sessions.get(jobId);
    const s = p ? await p.catch(() => null) : null;
    const page = s && !s.closed ? s.pages[s.active] : null;
    if (!page || page.isClosed()) return null;
    try {
      const dir = path.join(config.dataDir, "screens");
      fs.mkdirSync(dir, { recursive: true });
      const id = newId("shot");
      await page.screenshot({ path: path.join(dir, id + ".png"), timeout: 15_000 });
      return id;
    } catch { return null; }
  }

  /** Keep the browser while the chat waits for an approval (the unsaved editor must still be there). */
  hold(jobId: string, on: boolean) {
    void this.sessions.get(jobId)?.then((s) => { s.held = on; s.usedAt = Date.now(); }, () => {});
  }

  /**
   * Follow the browser: frames while someone watches, and every event. A pane that connects before the chat has
   * opened its browser waits, and joins it when it opens. Returns the unsubscribe function.
   */
  async watch(jobId: string, l: Listener): Promise<() => void> {
    const w: Watcher = { send: l, leave: null };
    const p = this.sessions.get(jobId);
    const s = p ? await p.catch(() => null) : null;
    if (!s || s.closed) {
      l({ type: "state", state: "closed" });
      this.wait(jobId, w);
    } else await this.attach(s, w);
    return () => w.leave?.();
  }

  private wait(jobId: string, w: Watcher) {
    const set = this.waiting.get(jobId) ?? new Set<Watcher>();
    set.add(w);
    this.waiting.set(jobId, set);
    w.leave = () => { set.delete(w); if (!set.size && this.waiting.get(jobId) === set) this.waiting.delete(jobId); };
  }

  private join(s: Session, w: Watcher) {
    s.watchers.add(w);
    w.leave = () => { s.watchers.delete(w); s.usedAt = Date.now(); if (!s.watchers.size) void this.stopCast(s); };
  }

  private async attach(s: Session, w: Watcher) {
    const l = w.send;
    this.join(s, w);
    s.usedAt = Date.now();
    const page = s.pages[s.active];
    l(this.tabMsg(s));
    l({ type: "control", by: s.control });
    if (page && !page.isClosed()) {
      l({ type: "url", url: cleanAdminUrl(page.url()), title: await page.title().catch(() => ""), tab: s.active });
      const first = await page.screenshot({ type: "jpeg", quality: 70, timeout: 10_000 }).catch(() => null);
      if (first) l({ type: "frame", data: first, ...this.size(s, s.active) });
    }
    if (!s.cast) await this.startCast(s).catch(() => {});
  }

  /** "Take control" / "Return to agent". While the person has control, the assistant's next step waits. */
  async takeOver(jobId: string, on: boolean) {
    const s = await this.existing(jobId);
    if (on && s.control !== "person") {
      s.control = "person";
      s.released = new Promise((r) => { s.release = r; });
    } else if (!on && s.control === "person") {
      s.control = "assistant";
      s.release?.();
      s.released = null; s.release = null;
    }
    s.usedAt = Date.now();
    this.emit(s, { type: "control", by: s.control });
  }

  /** The person's own mouse and keys, only while they have taken over. Coordinates are page pixels. */
  async input(jobId: string, m: any) {
    const s = await this.existing(jobId);
    if (s.control !== "person") return;
    const page = s.pages[s.active];
    if (!page || page.isClosed()) return;
    s.usedAt = Date.now();
    const { width, height } = this.size(s, s.active);
    const x = Math.max(0, Math.min(width, Number(m.x) || 0)), y = Math.max(0, Math.min(height, Number(m.y) || 0));
    const button = m.button === "right" ? "right" : m.button === "middle" ? "middle" : "left";
    const clickCount = Math.max(1, Math.min(3, Number(m.count) || 1));
    try {
      if (m.type === "mouse") {
        const prev = lastPointer.get(page);
        const moved = !prev || Math.abs(prev.x - x) > 1 || Math.abs(prev.y - y) > 1;
        lastPointer.set(page, { x, y });
        if (m.action === "move") await page.mouse.move(x, y);
        else if (m.action === "down") { if (moved) await page.mouse.move(x, y); await page.mouse.down({ button, clickCount }); }
        else if (m.action === "up") { if (moved) await page.mouse.move(x, y); await page.mouse.up({ button, clickCount }); }
        else if (m.action === "wheel") { if (moved) await page.mouse.move(x, y); await page.mouse.wheel(Number(m.dx) || 0, Number(m.dy) || 0); }
      } else if (m.type === "key" && typeof m.key === "string" && m.key.length <= 40) {
        await page.keyboard.press(m.key);
      } else if (m.type === "text" && typeof m.text === "string") {
        await page.keyboard.insertText(m.text.slice(0, 2000));
      } else if (m.type === "nav") {
        if (m.action === "back") await page.goBack({ timeout: 20_000 });
        else if (m.action === "forward") await page.goForward({ timeout: 20_000 });
        else if (m.action === "reload") await page.reload({ timeout: 30_000 });
      }
    } catch { /* an unknown key, a navigation that was cancelled: nothing to do */ }
  }

  /**
   * The person's own tab actions, like in any browser: a new (blank) tab, closing a tab, and an address typed in the
   * bar - any public website, not only this site. Only while they have control.
   */
  async personTab(jobId: string, m: { type: string; tab?: string; url?: string }) {
    const s = await this.existing(jobId);
    if (s.control !== "person") return;
    s.usedAt = Date.now();
    if (m.type === "newtab") {
      if (this.tabs(s).length >= MAX_TABS) { this.emit(s, { type: "state", state: "ready", note: `${MAX_TABS} tabs are open: close one first.` } as WpMessage); return; }
      const id = `t${++s.seq}`;
      await this.pageFor(s, id);
      s.free.add(id);
      this.switchTo(s, id);
      // A link from the chat opens straight at its address (a new tab from + stays blank, its address bar ready).
      if (m.url) await this.personTab(jobId, { type: "goto", url: m.url });
    } else if (m.type === "closetab" && typeof m.tab === "string") {
      if (this.tabs(s).length <= 1) return; // a browser keeps one tab
      await s.pages[m.tab]?.close().catch(() => {});
    } else if (m.type === "goto" && typeof m.url === "string") {
      let u: URL;
      // "google.com" is a website; "/about" or "about" a page of this site.
      const domain = !m.url.startsWith("/") && /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#].*)?$/.test(m.url.trim());
      try { u = new URL(/^https?:\/\//i.test(m.url) ? m.url : domain ? `https://${m.url.trim()}` : `${this.base(s)}/${m.url.replace(/^\/+/, "")}`); } catch { return; }
      if (!/^https?:$/.test(u.protocol)) return;
      if (!this.onSite(s, u.href)) {
        // Another website: fine for the person, never the server's own network.
        try { await assertPublic(u); } catch { this.emit(s, { type: "state", state: "ready", note: `${u.host} is not a public website.` } as WpMessage); return; }
        s.free.add(s.active);
      }
      await s.pages[s.active]?.goto(u.href, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {
        this.emit(s, { type: "state", state: "ready", note: `Could not open ${u.host}. Check the address and try again.` });
      });
    }
  }

  /**
   * The pane's size changed: desktop tabs take it (within a desktop range, so wp-admin keeps its desktop layout), and
   * the cast restarts at the new size. Anyone watching may send it; it changes nothing on the site.
   */
  async resize(jobId: string, width: number, height: number) {
    if (width > 0 && height > 0) this.preferredViews.set(jobId, fitViewport(width, height));
    const p = this.sessions.get(jobId);
    const s = p ? await p.catch(() => null) : null;
    if (!s || s.closed) return;
    const next = fitViewport(width, height);
    if (Math.abs(next.width - s.view.width) < 8 && Math.abs(next.height - s.view.height) < 8) return;
    s.view = next;
    for (const t of this.tabs(s)) if (t === "admin" || s.device === "desktop") await s.pages[t]!.setViewportSize(s.view).catch(() => {});
    this.emit(s, this.tabMsg(s));
    if (s.watchers.size) await this.stopCast(s).then(() => this.startCast(s)).catch(() => {});
  }

  /** Show the other tab in the pane (the person's choice; the assistant's next step without a ref uses it too). */
  async showTab(jobId: string, tab: WpTab) {
    const s = await this.existing(jobId);
    if (s.pages[tab]) this.switchTo(s, tab);
  }

  /** Close the chat's browser. Panes that watch it wait for the next one, unless the chat itself is gone (forget). */
  async close(jobId: string, forget = false) {
    const p = this.sessions.get(jobId);
    this.sessions.delete(jobId);
    const s = p ? await p.catch(() => null) : null;
    if (forget) { for (const w of this.waiting.get(jobId) ?? []) { try { w.send({ type: "state", state: "closed", note: "deleted" }); } catch { /* gone */ } } this.waiting.delete(jobId); this.expired.delete(jobId); }
    if (!s || s.closed) return;
    if (s.held && !forget) this.expired.add(jobId);
    s.closed = true;
    s.release?.();
    await this.stopCast(s);
    this.emit(s, { type: "state", state: "closed", ...(forget ? { note: "deleted" } : {}) });
    const watchers = [...s.watchers];
    s.watchers.clear();
    if (!forget) for (const w of watchers) this.wait(jobId, w);
    await s.ctx.close().catch(() => {});
  }

  async closeAll() { for (const id of [...this.sessions.keys()]) await this.close(id); }

  // ------------------------------------------------------------------ internals

  private base(s: Session) { return s.site.url.replace(/\/+$/, ""); }
  private tabs(s: Session): WpTab[] { return s.order.filter((t) => s.pages[t] && !s.pages[t]!.isClosed()); }
  private tabList(s: Session): TabInfo[] {
    return this.tabs(s).map((id) => { const p = s.pages[id]!; return { id, url: cleanAdminUrl(p.url()), title: s.titles[id] ?? "" }; });
  }
  private tabMsg(s: Session): WpMessage {
    return { type: "tab", active: s.active, tabs: this.tabs(s), list: this.tabList(s), device: s.device, ...this.size(s, s.active) };
  }
  private size(s: Session, tab: WpTab): { width: number; height: number } {
    return tab !== "admin" && s.device !== "desktop" ? { ...DEVICES[s.device] } : { ...s.view };
  }

  private emit(s: Session, m: WpMessage) {
    for (const w of s.watchers) { try { w.send(m); } catch { /* a closed socket must not stop the work */ } }
  }

  /** Dialogs the page opened and links that tried to leave the site since the last result. */
  private notes(s: Session) {
    const out: { dialogs?: string[]; leftSite?: string } = {};
    if (s.dialogs.length) out.dialogs = s.dialogs.splice(0).map((d) => `${d} (answered no: only wp_admin_save says yes to WordPress's questions)`);
    if (s.leftSite) { out.leftSite = `A link tried to open ${s.leftSite}; the browser stays on this site, so it went back.`; s.leftSite = null; }
    return out;
  }

  /** Steps of one chat run one after another: two tool calls in the same model step must not click at once. */
  private queued<T>(s: Session, fn: () => Promise<T>): Promise<T> {
    const run = async () => {
      s.usedAt = Date.now();
      this.emit(s, { type: "state", state: "working" });
      try { return await fn(); }
      finally { s.usedAt = Date.now(); if (!s.closed) this.emit(s, { type: "state", state: "idle" }); }
    };
    const p = s.queue.then(run, run);
    s.queue = p.catch(() => {});
    return p;
  }

  private async existing(jobId: string): Promise<Session> {
    const p = this.sessions.get(jobId);
    const s = p ? await p.catch(() => null) : null;
    if (!s || s.closed) {
      throw new Error(this.expired.has(jobId)
        ? "The assistant's browser closed while this save waited for approval (it waits 2 hours), so the unsaved screen is gone. Tell the person, then open the screen again with wp_admin_open, redo the work and ask again."
        : "The assistant's browser is not open in this chat. Open a screen first with wp_admin_open.");
    }
    return s;
  }

  private target(site: Site, p?: string, url?: string): string {
    const base = site.url.replace(/\/+$/, "");
    const origin = new URL(base + "/").origin;
    if (url) {
      const u = new URL(url, base + "/");
      if (u.origin !== origin) throw new Error(`Only pages on ${origin} can be opened.`);
      return cleanAdminUrl(u.href);
    }
    let rest = String(p ?? "").trim();
    if (/^https?:\/\//i.test(rest)) {
      const u = new URL(rest);
      if (u.origin !== origin) throw new Error(`Only pages on ${origin} can be opened.`);
      rest = u.pathname.replace(/^.*?\/wp-admin\/?/, "") + u.search + u.hash;
    }
    rest = rest.replace(/^\/+/, "").replace(/^wp-admin\/?/, "");
    if (/(^|\/)\.\.(\/|$)|\\/.test(rest)) throw new Error("That is not a wp-admin address.");
    if (BLOCKED_SCREENS.test(rest)) throw new Error("The theme and plugin code editors are not used: theme files go through read_file / edit_file, which keep a history and can restore.");
    return new URL(`${base}/wp-admin/${rest}`).href;
  }

  private async session(jobId: string, site: Site): Promise<Session> {
    const existing = this.sessions.get(jobId);
    if (existing) {
      const s = await existing.catch(() => null);
      if (s && !s.closed && s.ctx.browser()?.isConnected() !== false) return s;
      this.sessions.delete(jobId);
    }
    const made = this.create(jobId, site);
    this.sessions.set(jobId, made);
    this.expired.delete(jobId);
    made.catch(() => { if (this.sessions.get(jobId) === made) this.sessions.delete(jobId); });
    this.sweep();
    return made;
  }

  private async create(jobId: string, site: Site): Promise<Session> {
    const b = await getBrowser();
    const origin = new URL(site.url.replace(/\/+$/, "") + "/").origin;
    const initialView = this.preferredViews.get(jobId) ?? { ...ADMIN_SIZE };
    const ctx = await b.newContext({ viewport: initialView, deviceScaleFactor: 1, ignoreHTTPSErrors: true, acceptDownloads: false, userAgent: config.browserUserAgent || undefined });
    await ctx.addInitScript(NAME_SHIM);
    // Routing turns the browser cache off, so it is used only when the host needs its secret header (bot protection).
    if (Object.keys(config.browserHeaders).length) {
      await ctx.route((u) => u.origin === origin, (route) => route.continue({ headers: { ...route.request().headers(), ...config.browserHeaders } }));
    }
    const s: Session = {
      jobId, site, origin, ctx, pages: { admin: null, preview: null }, view: { ...initialView }, order: [], seq: 2, titles: {}, active: "admin", device: "desktop", frames: new Map(), last: new Map(), lastKey: "", counter: 1,
      control: "assistant", released: null, release: null, watchers: new Set(), cast: null, usedAt: Date.now(), held: false, queue: Promise.resolve(),
      saving: false, leaving: false, dialogs: [], leftSite: null, free: new Set(), lastGood: { admin: "", preview: "" }, closed: false, opening: 0,
    };
    // A link that opens a new tab (View Page, Preview in new tab): it gets a tab of its own, like in any browser.
    ctx.on("page", (p) => {
      // Our own tabs: pageFor() is still waiting for newPage() when this fires, so the tab is not registered yet.
      if (s.opening > 0 || Object.values(s.pages).includes(p)) return;
      void (async () => {
        await p.waitForLoadState("domcontentloaded", { timeout: 20_000 }).catch(() => {});
        if (Object.values(s.pages).includes(p)) return;
        const away = !this.onSite(s, p.url());
        if (away && s.control !== "person") { await p.close().catch(() => {}); s.leftSite = hostOf(p.url()); return; }
        const id = `t${++s.seq}`;
        if (away) s.free.add(id);
        this.wire(s, p, id);
        s.pages[id] = p; s.order.push(id);
        await p.setViewportSize(s.device !== "desktop" ? DEVICES[s.device] : s.view).catch(() => {});
        this.switchTo(s, id);
      })();
    });
    // Panes that were already watching this chat join the new browser.
    const waiting = this.waiting.get(jobId);
    this.waiting.delete(jobId);
    for (const w of waiting ?? []) this.join(s, w);
    this.emit(s, { type: "state", state: "starting" });
    return s;
  }

  private onSite(s: Session, u: string) {
    if (!u || /^about:blank/.test(u)) return true;
    try { return new URL(u).origin === s.origin; } catch { return false; }
  }

  private wire(s: Session, p: Page, tab: WpTab) {
    p.on("dialog", (d) => {
      // A confirm() while saving is WordPress asking "are you sure?" about the save that was approved.
      const yes = s.saving || (d.type() === "beforeunload" && s.leaving);
      if (!yes && d.type() !== "beforeunload" && d.message()) s.dialogs.push(`The page asked: "${d.message().slice(0, 160)}"`);
      void (yes ? d.accept() : d.dismiss()).catch(() => {});
    });
    p.on("framenavigated", (f) => {
      if (f !== p.mainFrame()) return;
      const u = p.url();
      // The browser stays on the site: a link to anywhere else is sent back (pictures and scripts from CDNs still load).
      // Not in a tab the person took elsewhere, and not while they drive: then it is their browser.
      if (!this.onSite(s, u) && s.control === "person") s.free.add(tab);
      if (!this.onSite(s, u) && !s.free.has(tab)) {
        s.leftSite = hostOf(u);
        void p.goto(s.lastGood[tab] || `${this.base(s)}/wp-admin/`, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
        return;
      }
      if (!/^about:blank/.test(u)) s.lastGood[tab] = u;
      for (const [ref, fr] of s.frames) if (fr.page() === p && (fr === f || fr.parentFrame() === f || fr.isDetached())) s.frames.delete(ref);
      void p.title().catch(() => "").then((title) => this.emit(s, { type: "url", url: cleanAdminUrl(u), title, tab }));
    });
    p.on("load", () => {
      void (async () => {
        const title = await p.title().catch(() => "");
        const curUrl = p.url();
        s.titles[tab] = title;
        this.emit(s, { type: "url", url: cleanAdminUrl(curUrl), title, tab });
        this.emit(s, this.tabMsg(s));
        // Auto-aware login completion: when the user finishes signing in and leaves the login page, hand control back and resume.
        if (s.awaitingLogin && !isLoginScreen(curUrl) && !(await this.isLoginPage(p))) {
          s.awaitingLogin = false;
          if (s.control === "person") {
            s.control = "assistant";
            s.release?.();
            s.released = null; s.release = null;
            this.emit(s, { type: "control", by: "assistant" });
          }
          this.emit(s, { type: "state", state: "ready", phase: "Signed in · resuming…" });
        }
      })();
    });
    p.on("close", () => {
      if (s.pages[tab] !== p) return;
      s.pages[tab] = null; s.order = s.order.filter((t) => t !== tab); delete s.titles[tab];
      if (s.closed) return;
      if (s.active === tab) { const next = this.tabs(s).at(-1); if (next) this.switchTo(s, next); else this.emit(s, this.tabMsg(s)); }
      else this.emit(s, this.tabMsg(s));
    });
  }

  private async pageFor(s: Session, tab: WpTab): Promise<Page> {
    const have = s.pages[tab];
    if (have && !have.isClosed()) return have;
    s.opening++;
    let p: Page;
    try { p = await s.ctx.newPage(); } finally { s.opening--; }
    this.wire(s, p, tab);
    s.pages[tab] = p;
    if (!s.order.includes(tab)) { if (tab === "admin") s.order.unshift(tab); else s.order.push(tab); }
    await p.setViewportSize(tab !== "admin" && s.device !== "desktop" ? DEVICES[s.device] : s.view).catch(() => {});
    return p;
  }

  private switchTo(s: Session, tab: WpTab) {
    if (!s.pages[tab]) return;
    const changed = s.active !== tab;
    s.active = tab;
    this.emit(s, this.tabMsg(s));
    if (s.watchers.size && (changed || !s.cast)) void this.stopCast(s).then(() => this.startCast(s)).catch(() => {});
  }

  /** Bring the tab a page belongs to to the front, so the person sees where the assistant acts. */
  private showPage(s: Session, page: Page) {
    const tab = Object.keys(s.pages).find((t) => s.pages[t] === page);
    if (tab && s.active !== tab) this.switchTo(s, tab);
  }

  private async setDevice(s: Session, device: Device) {
    s.device = device;
    for (const t of this.tabs(s)) if (t !== "admin") await s.pages[t]!.setViewportSize(device === "desktop" ? s.view : DEVICES[device]).catch(() => {});
  }

  /** Navigate, and turn the browser's own failures into something the assistant can act on. */
  private async go(s: Session, page: Page, url: string, discard: boolean): Promise<string | null> {
    s.leaving = discard;
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await this.settle(page);
      return null;
    } catch (e) {
      const m = String((e as Error).message ?? e);
      if (/ERR_ABORTED|frame was detached|navigation.*(cancel|abort|interrupted)/i.test(m)) return "This screen has changes that are not saved, and WordPress stopped the browser leaving. Save them with wp_admin_save first, or open again with discard: true to leave without saving.";
      return `The page did not open: ${scrub(m.split("\n")[0])}`;
    } finally { s.leaving = false; }
  }

  /** The one-time sign-in address from the plugin. Returns a note for the assistant when it could not sign in. */
  private async signIn(s: Session, bridge: Bridge, actor: string, target: string): Promise<string | undefined> {
    this.emit(s, { type: "state", state: "working", phase: "Checking login…" });
    const page = await this.pageFor(s, "admin");
    const at = target.indexOf("/wp-admin/");
    const rel = (at >= 0 ? target.slice(at) : "/wp-admin/").split("#")[0];
    let url = "";
    try {
      const r = await bridge.adminLogin({ redirect: rel, actor: actor.slice(0, 80), job: s.jobId.slice(0, 40) });
      if (!r?.url || new URL(r.url).origin !== s.origin) throw new Error("The site gave no sign-in address.");
      url = r.url;
    } catch (e) {
      const code = e instanceof BridgeError ? e.code : "";
      const status = e instanceof BridgeError ? e.status : 0;
      await page.goto(`${this.base(s)}/wp-login.php?redirect_to=${encodeURIComponent(target)}`, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => {});
      this.emit(s, { type: "state", state: "signed-out", phase: "Waiting for sign-in…" });
      if (code === "livecrafts_wpadmin_off") return `${scrub((e as Error).message)} Until then, ask the person to press Take control in the browser pane and sign in themselves.`;
      if (status === 404 || code === "rest_no_route") return "This site's Livecrafts plugin is older than 1.4.0, so the assistant cannot sign in by itself. Ask the person to update the plugin, or to press Take control in the browser pane and sign in.";
      return `Signing in did not work (${scrub((e as Error).message)}). Ask the person to press Take control in the browser pane and sign in.`;
    }
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
    } catch {
      return "The sign-in page did not open. Ask the person to press Take control in the browser pane and sign in.";
    } finally { url = ""; }
    if (isLoginScreen(page.url())) return "The site refused the sign-in (the address may have run out). Open the screen again, or ask the person to press Take control and sign in.";
    this.emit(s, { type: "state", state: "ready", phase: "Signed in" });
    return undefined;
  }

  private activePage(s: Session): Page {
    const p = s.pages[s.active] ?? s.pages.admin;
    if (!p || p.isClosed()) throw new Error("The browser tab was closed. Open a screen again with wp_admin_open.");
    return p;
  }

  /** Waits while the person has control. true = they had it and returned it, so the page may have changed. */
  /**
   * The sign-in form is showing and the person watches: wait (up to 10 minutes) until they have signed in - the tab
   * leaves wp-login.php - or have taken control and given it back. The assistant never types into the form.
   */
  static SIGN_IN_WAIT_MS = Number(process.env.LC_WPADMIN_SIGNIN_WAIT_MS ?? 10 * 60_000);
  private async isLoginPage(page: Page): Promise<boolean> {
    if (isLoginScreen(page.url())) return true;
    return page.evaluate(() => !!document.querySelector("#user_login, form[name='loginform'], input[type='password'][name='pwd']")).catch(() => false);
  }
  private async waitForSignIn(s: Session, page: Page, abortSignal?: AbortSignal): Promise<boolean> {
    // Wait briefly (8s) for the person to click Take control; if they don't, return to the AI so the chat never hangs.
    // Once they take control, wait up to SIGN_IN_WAIT_MS and auto-resume as soon as they leave the login page.
    let end = Date.now() + Math.min(WpAdminManager.SIGN_IN_WAIT_MS, 8_000);
    let tookOver = false;
    while (Date.now() < end && !s.closed && !page.isClosed() && !abortSignal?.aborted) {
      if (s.control === "person" && !tookOver) {
        tookOver = true;
        end = Date.now() + WpAdminManager.SIGN_IN_WAIT_MS;
      }
      const onLogin = await this.isLoginPage(page);
      if (!onLogin) {
        await sleep(350);
        if (s.control === "person") {
          s.control = "assistant";
          s.release?.();
          s.released = null; s.release = null;
          this.emit(s, { type: "control", by: "assistant" });
        }
        s.awaitingLogin = false;
        return true;
      }
      if (tookOver && s.control !== "person") return !onLogin;
      await sleep(300);
    }
    return false;
  }

  private async waitForControl(s: Session, abortSignal?: AbortSignal): Promise<boolean> {
    if (s.control !== "person" || !s.released) return false;
    if (abortSignal?.aborted) throw new Error("Stopped");
    const aborted = abortSignal
      ? new Promise<"aborted">((res) => abortSignal.addEventListener("abort", () => res("aborted"), { once: true }))
      : new Promise<"aborted">(() => {});
    const r = await Promise.race([s.released.then(() => "back" as const), aborted, sleep(10 * 60_000).then(() => "timeout" as const)]);
    if (r === "aborted") throw new Error("Stopped");
    if (r === "timeout") throw new Error("The person has had control of the browser for 10 minutes. Ask them to press Return to agent, then continue.");
    return true;
  }

  /** Inspect the DOM element at (x, y) in page pixels for the in-built Comment + Property Inspector popover. */
  async inspectAt(jobId: string, x: number, y: number) {
    const s = await this.existing(jobId);
    const page = s.pages[s.active];
    if (!page || page.isClosed()) throw new Error("No active page");
    const { width, height } = this.size(s, s.active);
    const px = Math.max(0, Math.min(width, Math.round(x)));
    const py = Math.max(0, Math.min(height, Math.round(y)));
    return page.evaluate(({ x: cx, y: cy }) => {
      let el = document.elementFromPoint(cx, cy) as HTMLElement | null;
      let ox = 0, oy = 0;
      while (el && el.tagName === "IFRAME") {
        try {
          const ifr = el as HTMLIFrameElement;
          const r = ifr.getBoundingClientRect();
          const doc = ifr.contentDocument;
          if (!doc) break;
          ox += r.left; oy += r.top;
          const inner = doc.elementFromPoint(cx - ox, cy - oy) as HTMLElement | null;
          if (!inner) break;
          el = inner;
        } catch { break; }
      }
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const cs = (el.ownerDocument?.defaultView || window).getComputedStyle(el);
      const id = el.id ? `#${el.id}` : "";
      const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((c) => `.${c}`).join("") : "";
      const tag = el.tagName.toLowerCase();
      const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200);
      return {
        tag,
        selector: `${tag}${id}${cls}`,
        text,
        box: { x: Math.round(rect.left + ox), y: Math.round(rect.top + oy), w: Math.round(rect.width), h: Math.round(rect.height) },
        styles: {
          color: cs.color,
          backgroundColor: cs.backgroundColor,
          opacity: cs.opacity || "1",
          fontFamily: cs.fontFamily,
          fontSize: cs.fontSize,
          fontWeight: cs.fontWeight,
        },
      };
    }, { x: px, y: py });
  }

  /** Wait until the page has settled after an action (a navigation, an editor update). */
  private async settle(page: Page) {
    await page.waitForLoadState("domcontentloaded", { timeout: 20_000 }).catch(() => {});
    await sleep(120);
  }

  private async waitFor<T>(fn: () => Promise<T | null>, ms: number): Promise<T | null> {
    for (const until = Date.now() + ms; Date.now() < until;) {
      const v = await fn().catch(() => null);
      if (v) return v;
      await sleep(200);
    }
    return null;
  }

  private async resolve(s: Session, ref: string): Promise<{ el: ElementHandle<Element>; frame: Frame; page: Page }> {
    const r = String(ref ?? "").trim();
    const frame = s.frames.get(r);
    const gone = `${r || "(no ref)"} is not on the screen any more. Use a ref from the latest result.`;
    if (!/^e\d+$/.test(r) || !frame || frame.isDetached() || frame.page().isClosed()) throw new Error(gone);
    const h = await frame.evaluateHandle((x: string) => ((window as any).__lcRefs?.get(x) ?? null), r).catch(() => null);
    const el = h?.asElement() as ElementHandle<Element> | null;
    if (!el || !(await el.evaluate((e: Element) => e.isConnected).catch(() => false))) throw new Error(gone);
    return { el, frame, page: frame.page() };
  }

  private info(el: ElementHandle<Element>): Promise<ElInfo> {
    return el.evaluate((e: Element, saveSel: string) => {
      const norm = (x: string | null | undefined) => (x || "").replace(/\s+/g, " ").trim();
      const h = e as HTMLElement & { type?: string; form?: HTMLFormElement | null; value?: string };
      const tag = e.tagName.toLowerCase();
      const type = String(h.type ?? e.getAttribute("type") ?? "").toLowerCase();
      const isField = tag === "textarea" || tag === "select" || (tag === "input" && !["button", "submit", "reset", "image"].includes(type));
      // A field is named by its label, never by what is typed in it.
      const label = e.getAttribute("aria-label") || (isField ? "" : (tag === "input" ? h.value : "") || h.innerText || e.textContent) || e.getAttribute("title") || "";
      const form = (h.form ?? e.closest("form")) as HTMLFormElement | null;
      return {
        name: norm(label).slice(0, 80), role: e.getAttribute("role") || tag, tag, type,
        postForm: !!form && String(form.getAttribute("method") || "get").toLowerCase() === "post",
        href: tag === "a" ? (e as HTMLAnchorElement).href : "",
        password: tag === "input" && type === "password",
        fileInput: tag === "input" && type === "file",
        editable: h.isContentEditable || tag === "textarea" || (tag === "input" && !["checkbox", "radio", "button", "submit", "reset", "image", "file", "range", "color"].includes(type)),
        saveClass: !!e.closest(saveSel),
      };
    }, SAVE_CLASS);
  }

  /**
   * Move to the element like a person (humanCursor.ts): the pane is told where the pointer lands and how long the move
   * takes, and the real mouse travels a curved path to a natural spot inside the element, so hover styles react on the
   * way. Returns that spot, for the click to land exactly there.
   */
  private async point(s: Session, el: ElementHandle<Element>, kind: ActKind, label: string): Promise<{ at: Pt; box: { x: number; y: number; width: number; height: number } } | null> {
    await el.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    const box = await el.boundingBox().catch(() => null);
    const ms = pointerMs();
    const page = this.activePage(s);
    if (!box || box.width < 1 || box.height < 1) {
      this.emitAct(s, kind, box, label);
      if (ms > 0) await sleep(ms);
      return null;
    }
    const size = this.size(s, s.active);
    const from = lastPointer.get(page) ?? { x: size.width / 2, y: size.height / 2 };
    const at = aimPoint(box);
    const dur = moveDuration(from, at, ms);
    this.emitAct(s, kind, box, label, at, dur);
    await humanMove(page.mouse, from, at, dur).catch(() => {});
    lastPointer.set(page, at);
    return { at, box };
  }

  /** Click options that land on the spot point() moved to, with a person's press time. */
  private clickAt(p: { at: Pt; box: { x: number; y: number } } | null) {
    return {
      timeout: 8000,
      ...(p ? { position: { x: p.at.x - p.box.x, y: p.at.y - p.box.y } } : {}),
      ...(pointerMs() > 0 ? { delay: pressMs() } : {}),
    };
  }

  private emitAct(s: Session, kind: ActKind, box: { x: number; y: number; width: number; height: number } | null, label: string, at?: Pt, dur?: number) {
    const size = this.size(s, s.active);
    const b = box ?? { x: size.width / 2, y: size.height / 2, width: 0, height: 0 };
    this.emit(s, {
      type: "act", kind, x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), label: label.slice(0, 80), tab: s.active,
      ...(at ? { px: Math.round(at.x), py: Math.round(at.y) } : {}), dur: dur ?? pointerMs(),
    });
  }

  /** The element a step acts on, with its tab brought to the front. */
  private async element(s: Session, ref: string) {
    const r = await this.resolve(s, ref);
    this.showPage(s, r.page);
    return { ...r, info: await this.info(r.el) };
  }

  private async step(s: Session, a: WpAction): Promise<string> {
    const need = (k: keyof WpAction) => { if (a[k] === undefined || a[k] === "") throw new Error(`"${a.do}" needs ${k}.`); };
    switch (a.do) {
      case "click": case "dblclick": case "hover": {
        need("ref");
        const { el, info: i } = await this.element(s, a.ref!);
        if (a.do !== "hover" && saveLike(i)) throw new Error(`"${i.name || a.ref}" saves to the site. Press it with wp_admin_save (ref ${a.ref}): it asks the person when it has to.`);
        const verb = a.do === "hover" ? "Pointing at" : "Clicking";
        const at = await this.point(s, el, a.do, `${verb} ${i.name || i.role}`);
        const opts = this.clickAt(at);
        if (a.do === "click") await el.click(opts);
        else if (a.do === "dblclick") await el.dblclick(opts);
        else await el.hover({ timeout: 8000, ...(opts.position ? { position: opts.position } : {}) });
        return `${a.do === "hover" ? "pointed at" : a.do === "dblclick" ? "double-clicked" : "clicked"} ${i.name || a.ref}`;
      }
      case "type": {
        need("text");
        const text = String(a.text);
        let name = "the focused field";
        let page = this.activePage(s);
        if (a.ref) {
          const t = await this.element(s, a.ref);
          page = t.page;
          if (t.info.password) throw new Error("That is a password field. Never type passwords: ask the person to press Take control and type it.");
          if (!t.info.editable) throw new Error(`${a.ref} is not a text field. Click it, or type into a field.`);
          name = t.info.name || a.ref;
          await t.el.click(this.clickAt(await this.point(s, t.el, "type", `Typing in ${name}`)));
          if (a.clear) {
            const empty = await t.el.evaluate((e: Element) => (e.tagName === "INPUT" || e.tagName === "TEXTAREA") ? !(e as HTMLInputElement).value : !(e.textContent || "").length);
            if (!empty) {
              if (await t.el.evaluate((e: Element) => (e as HTMLElement).isContentEditable)) {
                // Select the text of this one field (Ctrl+A twice would select every block of the page).
                await t.el.evaluate((e: Element) => { const r = document.createRange(); r.selectNodeContents(e); const sel = getSelection(); sel?.removeAllRanges(); sel?.addRange(r); });
                await page.keyboard.press("Backspace");
              } else await t.el.fill("");
            }
          } else {
            // Add to the end of what is there (a click lands the caret in the middle).
            await t.el.evaluate((e: Element) => {
              if (e.tagName === "INPUT" || e.tagName === "TEXTAREA") { const h = e as HTMLInputElement; try { h.setSelectionRange(h.value.length, h.value.length); } catch { /* number fields */ } return; }
              if ((e as HTMLElement).isContentEditable) { const r = document.createRange(); r.selectNodeContents(e); r.collapse(false); const sel = getSelection(); sel?.removeAllRanges(); sel?.addRange(r); }
            });
          }
        } else this.emitAct(s, "type", null, "Typing");
        if (text.length <= 200) await page.keyboard.type(text, { delay: pointerMs() > 0 ? 12 : 0 });
        else await page.keyboard.insertText(text);
        return `typed ${text.length} characters in ${name}`;
      }
      case "press": {
        need("key");
        const key = String(a.key).trim();
        if (/^(control|meta|controlormeta)\+s$/i.test(key)) throw new Error("Saving goes through wp_admin_save (it asks the person when it has to).");
        const page = this.activePage(s);
        if (/(^|\+)(enter|space| )$/i.test(key)) {
          const f = await this.focused(page);
          if (f && (saveLike(f) || (f.tag === "input" && f.postForm && !["checkbox", "radio", "file", "button", "reset"].includes(f.type))))
            throw new Error("That key would submit the form and save it. Press the form's save button with wp_admin_save instead.");
        }
        this.emitAct(s, "press", null, `Pressing ${key}`);
        await page.keyboard.press(key);
        return `pressed ${key}`;
      }
      case "select": {
        need("ref"); need("option");
        const { el, info: i } = await this.element(s, a.ref!);
        if (i.tag !== "select") throw new Error(`${a.ref} is not a drop-down list: click it, then click the option.`);
        await this.point(s, el, "select", `Choosing ${a.option} in ${i.name || "the list"}`);
        let picked = await el.selectOption({ label: a.option! }, { timeout: 5000 }).catch(() => [] as string[]);
        if (!picked.length) picked = await el.selectOption(a.option!, { timeout: 5000 }).catch(() => [] as string[]);
        if (!picked.length) throw new Error(`"${a.option}" is not one of the options.`);
        return `chose ${a.option} in ${i.name || a.ref}`;
      }
      case "check": {
        need("ref");
        const { el, info: i } = await this.element(s, a.ref!);
        const on = a.on !== false;
        await this.point(s, el, "check", `${on ? "Ticking" : "Unticking"} ${i.name || "the box"}`);
        await el.setChecked(on, { timeout: 8000 });
        return `${on ? "ticked" : "unticked"} ${i.name || a.ref}`;
      }
      case "scroll": {
        if (a.ref) {
          const { el } = await this.element(s, a.ref);
          await el.scrollIntoViewIfNeeded({ timeout: 5000 });
          return `scrolled to ${a.ref}`;
        }
        const page = this.activePage(s);
        const dy = (a.dir === "up" ? -1 : 1) * Math.min(4000, Math.max(100, Number(a.amount) || 600));
        const { width, height } = this.size(s, s.active);
        const cx = Math.round(width / 2), cy = Math.round(height / 2);
        this.emitAct(s, "scroll", { x: cx, y: cy, width: 0, height: 0 }, a.dir === "up" ? "Scrolling up" : "Scrolling down", { x: cx, y: cy }, 180);
        await page.mouse.move(cx, cy);
        const steps = 5;
        const stepDy = dy / steps;
        for (let step = 0; step < steps; step++) {
          await page.mouse.wheel(0, stepDy);
          await sleep(35);
        }
        return `scrolled ${a.dir === "up" ? "up" : "down"}`;
      }
      case "drag": {
        need("ref"); need("to");
        const from = await this.element(s, a.ref!);
        const to = await this.resolve(s, a.to!);
        await this.point(s, from.el, "drag", `Dragging ${from.info.name || "it"}`);
        const fb = await from.el.boundingBox(), tb = await to.el.boundingBox();
        if (!fb || !tb) throw new Error("One of the two elements is not visible.");
        const page = from.page;
        await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2);
        await page.mouse.down();
        await page.mouse.move(fb.x + fb.width / 2 + 8, fb.y + fb.height / 2 + 8, { steps: 4 }); // starts the drag
        this.emitAct(s, "drag", tb, `Dropping ${from.info.name || "it"}`);
        await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 16 });
        await page.mouse.up();
        return `dragged ${from.info.name || a.ref} to ${a.to}`;
      }
      case "paste": {
        need("text");
        let page = this.activePage(s);
        if (a.ref) {
          const t = await this.element(s, a.ref);
          page = t.page;
          await this.point(s, t.el, "paste", a.label ? `Pasting ${a.label}` : "Pasting");
          await t.el.click({ timeout: 8000 });
        } else this.emitAct(s, "paste", null, a.label ? `Pasting ${a.label}` : "Pasting");
        await this.paste(page, String(a.text));
        await sleep(400);
        return `pasted ${a.label ?? `${String(a.text).length} characters`}`;
      }
      case "upload": {
        need("ref"); need("file");
        const f = files.read(String(a.file));
        const payload = { name: f.meta.filename, mimeType: f.meta.mime, buffer: f.buf };
        const t = await this.element(s, a.ref!);
        await this.point(s, t.el, "upload", `Uploading ${f.meta.filename}`);
        if (t.info.fileInput) await t.el.setInputFiles(payload, { timeout: 8000 });
        else {
          const [chooser] = await Promise.all([t.page.waitForEvent("filechooser", { timeout: 8000 }), t.el.click({ timeout: 8000 })]);
          await chooser.setFiles(payload);
        }
        return `uploaded ${f.meta.filename}`;
      }
      case "wait": {
        const page = this.activePage(s);
        if (a.text) {
          const found = await this.waitFor(async () => {
            for (const fr of page.frames()) if (await fr.getByText(String(a.text), { exact: false }).first().isVisible().catch(() => false)) return true;
            return null;
          }, Math.min(30_000, Number(a.ms) || 15_000));
          if (!found) throw new Error(`"${a.text}" did not appear.`);
          return `saw "${a.text}"`;
        }
        const ms = Math.min(8000, Math.max(100, Number(a.ms) || 1000));
        await sleep(ms);
        return `waited ${ms} ms`;
      }
      default:
        throw new Error(`Unknown step "${(a as WpAction).do}".`);
    }
  }

  /**
   * Paste into whatever has the focus, the way the editor receives a real paste: a paste event carrying the text.
   * The block editor turns block markup (<!-- wp:... -->) into real blocks. The computer's own clipboard is never
   * touched (the person may be using it). Plain fields get the text typed in instead.
   */
  private async paste(page: Page, text: string) {
    const frames = [page.mainFrame(), ...page.frames().filter((f) => f !== page.mainFrame())];
    for (const fr of frames) {
      const r = await fr.evaluate((t: string) => {
        if (!document.hasFocus()) return "nofocus";
        const target = document.activeElement as HTMLElement | null;
        if (!target || target === document.body || target.tagName === "IFRAME") return "nofocus";
        if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return "field";
        const dt = new DataTransfer();
        dt.setData("text/plain", t);
        const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
        target.dispatchEvent(ev);
        return ev.defaultPrevented ? "done" : "field";
      }, text).catch(() => "nofocus");
      if (r === "done") return;
      if (r === "field") { await page.keyboard.insertText(text); return; }
    }
    throw new Error("Nothing on the screen has the focus to paste into. Paste with the ref of the place (an empty block, a field).");
  }

  /** The focused control, in whichever frame has the focus. */
  private async focused(page: Page): Promise<(Pick<ElInfo, "name" | "tag" | "type" | "postForm" | "href"> & { saveClass: boolean }) | null> {
    for (const fr of page.frames()) {
      const f = await fr.evaluate((saveSel: string) => {
        if (!document.hasFocus()) return null;
        const e = document.activeElement as HTMLInputElement | null;
        if (!e || e === document.body || e.tagName === "IFRAME") return null;
        const tag = e.tagName.toLowerCase();
        const type = String(e.type || "").toLowerCase();
        const form = e.form ?? e.closest("form");
        const isButton = tag === "button" || tag === "a" || (tag === "input" && ["submit", "button", "image"].includes(type));
        return {
          name: (e.getAttribute("aria-label") || (isButton ? (tag === "input" ? e.value : e.innerText) : "") || "").replace(/\s+/g, " ").trim().slice(0, 60),
          tag, type, href: tag === "a" ? (e as unknown as HTMLAnchorElement).href : "",
          postForm: !!form && String(form.getAttribute("method") || "get").toLowerCase() === "post",
          saveClass: !!e.closest(saveSel),
        };
      }, SAVE_CLASS).catch(() => null);
      if (f) return f;
    }
    return null;
  }

  private readNotices(page: Page): Promise<{ errors: string[]; notices: string[]; link: string }> {
    return page.evaluate(() => {
      const norm = (x: string | null | undefined) => (x || "").replace(/\s+/g, " ").trim();
      const shown = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const pick = (sel: string) => Array.from(document.querySelectorAll(sel)).filter(shown).map((e) => norm((e as HTMLElement).innerText).slice(0, 200)).filter(Boolean);
      const errors = pick(".notice-error, div.error, .components-notice.is-error, .acf-admin-notice.-error, #login_error");
      const notices = pick(".notice:not(.notice-error), div.updated, #message, .components-snackbar, .components-notice:not(.is-error), .post-publish-panel__postpublish-header, .editor-post-publish-panel__postpublish-header");
      const view = Array.from(document.querySelectorAll("a")).find((a) => shown(a) && /^view (page|post|product|\w+)$/i.test(norm(a.textContent)));
      return { errors: errors.slice(0, 4), notices: notices.slice(0, 6), link: view ? (view as HTMLAnchorElement).href : "" };
    }).catch(() => ({ errors: [], notices: [], link: "" }));
  }

  /**
   * Proof that the save happened. The block editor and Elementor say so in their own state (saving, then saved or
   * failed); classic screens reload with a notice. A notice that was already there before the click proves nothing.
   */
  private async outcome(page: Page, before: { errors: string[]; notices: string[] }, navigated: () => boolean) {
    const OK = /(published|updated|saved|scheduled|activated|deactivated|deleted|moved to the trash|draft saved|settings saved|installed|created|submitted|is now live|added)/i;
    const editor = () => page.evaluate(() => {
      const w = window as any;
      const ed = w.wp?.data?.select?.("core/editor");
      if (ed && typeof ed.isSavingPost === "function" && ed.getCurrentPostId?.()) {
        return { kind: "blocks", saving: !!(ed.isSavingPost() || ed.isAutosavingPost?.()), ok: !!ed.didPostSaveRequestSucceed?.(), failed: !!ed.didPostSaveRequestFail?.(), link: String(ed.getPermalink?.() ?? ""), status: String(ed.getEditedPostAttribute?.("status") ?? "") };
      }
      const doc = w.elementor?.documents?.getCurrent?.();
      if (doc?.editor) return { kind: "elementor", saving: !!doc.editor.isSaving, ok: !doc.editor.isChanged, failed: false, link: String(doc.config?.urls?.permalink ?? ""), status: String(doc.config?.status?.value ?? "") };
      return null;
    }).catch(() => null);
    let seenSaving = false;
    const r = await this.waitFor(async () => {
      if (navigated()) await page.waitForLoadState("domcontentloaded", { timeout: 20_000 }).catch(() => {});
      const ed = await editor();
      if (ed?.saving) { seenSaving = true; return null; }
      if (ed && seenSaving) return { ok: !ed.failed && ed.ok, via: ed.kind, link: ed.link, status: ed.status, x: await this.readNotices(page) };
      const x = await this.readNotices(page);
      const fresh = (list: string[], old: string[]) => list.filter((n) => navigated() || !old.includes(n));
      const errs = fresh(x.errors, before.errors);
      if (errs.length) return { ok: false, via: "notice", link: "", status: "", x: { ...x, errors: errs } };
      if (fresh(x.notices, before.notices).some((n) => OK.test(n))) return { ok: true, via: "notice", link: x.link, status: "", x };
      return null;
    }, 30_000);
    const url = cleanAdminUrl(page.url());
    if (!r) return { ok: false, error: "No proof of the save appeared within 30 seconds. Look at the screen (look: true) before telling the person anything was saved.", url };
    if (!r.ok) return { ok: false, error: `WordPress said: ${(r.x.errors.length ? r.x.errors : r.x.notices).join(" / ") || "the save failed"}`, url };
    const link = r.x.link || r.link;
    return { ok: true, notice: r.x.notices.find((n) => OK.test(n)), status: r.status || undefined, link: link ? cleanAdminUrl(link) : undefined, url };
  }

  /** A picture of the screen for the model (and the chat). */
  private async look(s: Session): Promise<{ screenshotId?: string; imageForModel?: string; imageCaption?: string }> {
    const id = await this.shot(s.jobId);
    return id ? { screenshotId: id, imageForModel: id, imageCaption: `The assistant's browser (${s.active === "admin" ? "wp-admin" : `tab ${s.active}, ${s.device}`})` } : {};
  }

  /**
   * The screen as text: headings, notices, then every control with its ref. `full` = all of it; otherwise only
   * what changed since the last look, unless the page itself changed (then all of it again).
   */
  private async snapshot(s: Session, full: boolean): Promise<{ url: string; title: string; page: string }> {
    const page = this.activePage(s);
    const url = cleanAdminUrl(page.url());
    const title = await page.title().catch(() => "");
    const lines: Line[] = [];
    const head: string[] = [];
    let modal: string | null = null;
    const main = page.mainFrame();
    const frames = [main, ...page.frames().filter((f) => f !== main)];
    for (const [ref, f] of s.frames) if (f.page() === page) s.frames.delete(ref);
    for (const fr of frames) {
      const room = MAX_LINES - lines.length;
      if (room <= 0) break;
      if (fr !== main) {
        if (modal) break; // a modal dialog covers the editor canvas
        const fu = fr.url();
        const inSite = fu === "" || /^about:(blank|srcdoc)/.test(fu) || fu.startsWith(`blob:${s.origin}/`) || (() => { try { return new URL(fu).origin === s.origin; } catch { return false; } })();
        if (!inSite) continue;
      }
      await fr.evaluate(NAME_SHIM).catch(() => {});
      const r = await fr.evaluate(snapshotScript, { start: s.counter, max: fr === main ? Math.min(room, 150) : room }).catch(() => null);
      if (!r) continue;
      s.counter = Math.max(s.counter, r.next);
      if (fr === main) { modal = r.modal; head.push(...r.head); }
      else if (r.lines.length) lines.push({ ref: "", line: `[inside ${fr.name() === "editor-canvas" ? "the editor canvas (the page being edited)" : "a frame"}]` });
      for (const l of r.lines) { lines.push(l); s.frames.set(l.ref, fr); }
    }
    const key = `${url.split("#")[0]}|${modal ?? ""}`;
    const now = new Map(lines.filter((l) => l.ref).map((l) => [l.ref, l.line] as const));
    const changed = lines.filter((l) => l.ref && s.last.get(l.ref) !== l.line);
    const gone = [...s.last.keys()].filter((r) => !now.has(r));
    const whole = full || key !== s.lastKey || !s.last.size || changed.length > now.size * 0.6;
    s.last = now; s.lastKey = key;
    const top = [`url: ${shortPath(url, s.site.url)}`, `title: ${title}`, ...(modal ? [`dialog open: ${modal} (only its controls are listed)`] : []), ...head];
    if (whole) return { url, title, page: [...top, ...lines.map((l) => l.line)].join("\n") };
    const body = changed.length || gone.length
      ? [`(only what changed since your last look; ${now.size - changed.length} other controls are as before)`, ...changed.map((l) => `+ ${l.line}`),
        ...(gone.length ? [`- gone: ${gone.slice(0, 15).join(", ")}${gone.length > 15 ? ` and ${gone.length - 15} more` : ""}`] : [])]
      : ["(nothing on the screen changed)"];
    return { url, title, page: [...top, ...body].join("\n") };
  }

  private async startCast(s: Session) {
    const page = s.pages[s.active];
    if (!page || page.isClosed() || s.cast || !s.watchers.size) return;
    const cdp = await s.ctx.newCDPSession(page);
    s.cast = { cdp, page };
    cdp.on("Page.screencastFrame", (f: any) => {
      void cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
      if (s.cast?.cdp !== cdp) return;
      this.emit(s, { type: "frame", data: Buffer.from(f.data, "base64"), ...this.size(s, s.active) });
    });
    const size = this.size(s, s.active);
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 62, maxWidth: size.width, maxHeight: size.height, everyNthFrame: 1 });
  }

  private async stopCast(s: Session) {
    const c = s.cast;
    s.cast = null;
    if (!c) return;
    await c.cdp.send("Page.stopScreencast").catch(() => {});
    await c.cdp.detach().catch(() => {});
  }

  /** Close browsers nobody has used for a while (longer while a chat waits for an approval). */
  private sweep() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void (async () => {
        for (const [id, p] of this.sessions) {
          const s = await p.catch(() => null);
          if (!s) continue;
          const idle = Date.now() - s.usedAt;
          if (idle > (s.held ? HELD_MS : IDLE_MS) && !s.watchers.size) await this.close(id);
        }
        if (!this.sessions.size && this.timer) { clearInterval(this.timer); this.timer = null; }
      })();
    }, 60_000);
    this.timer.unref?.();
  }
}

const verbFor = (k: SaveKind) => ({ draft: "Saving the draft", publish: "Publishing", update: "Updating", delete: "Deleting", settings: "Saving", other: "Pressing" } as const)[k] ?? "Pressing";
const isLoginScreen = (u: string) => /\/(wp-login\.php|login|signin)(\?|$)|[?&]reauth=1/i.test(u);
const hostOf = (u: string) => { try { return new URL(u).host; } catch { return "another site"; } };
function sameAddress(a: string, b: string) {
  try { const x = new URL(cleanAdminUrl(a)), y = new URL(b); x.hash = ""; y.hash = ""; return x.href === y.href; } catch { return false; }
}

/** "/wp-admin/post-new.php?post_type=page" for an address on the site, the full address otherwise. */
function shortPath(u: string, siteUrl: string): string {
  const base = siteUrl.replace(/\/+$/, "");
  return u.startsWith(base) ? u.slice(base.length) || "/" : u;
}

/**
 * Runs inside a frame. Lists what a person could act on, each with a ref that stays the same while the element
 * lives (kept in a page-side map, never written into the page: an attribute could end up saved in the content).
 */
function snapshotScript(arg: { start: number; max: number }) {
  const w = window as any;
  w.__lcRefs = w.__lcRefs || new Map();
  w.__lcRefOf = w.__lcRefOf || new WeakMap();
  let next = arg.start;
  const norm = (x: string | null | undefined) => (x || "").replace(/\s+/g, " ").trim();
  const cut = (x: string | null | undefined, n = 80) => { const t = norm(x); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
  const shown = (e: Element) => {
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const c = (e as any).checkVisibility;
    return c ? (e as any).checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true;
  };
  const modals = Array.from(document.querySelectorAll('[aria-modal="true"], .media-modal, dialog[open]')).filter(shown);
  const modalEl = modals.length ? modals[modals.length - 1] : null;
  const root: Element | null = modalEl ?? document.body;
  if (!root) return { lines: [] as Array<{ ref: string; line: string }>, head: [] as string[], modal: null as string | null, next };
  const SEL = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="combobox"], [role="textbox"], [role="treeitem"], [role="slider"], [role="spinbutton"], [contenteditable=""], [contenteditable="true"], [data-block]';
  const PARENT = 'a[href], button, [role="button"], [role="link"], [role="option"], [role="menuitem"], [role="tab"], [role="treeitem"]';
  const EDITABLE = '[contenteditable=""], [contenteditable="true"]';
  const roleOf = (e: Element): string => {
    const r = e.getAttribute("role");
    if (r && r !== "document" && r !== "presentation" && r !== "group") return r;
    const t = e.tagName.toLowerCase();
    if (t === "a") return "link";
    if (t === "button" || t === "summary") return "button";
    if (t === "select") return (e as HTMLSelectElement).multiple ? "listbox" : "select";
    if (t === "textarea") return "textbox";
    if (t === "input") {
      const ty = ((e as HTMLInputElement).type || "text").toLowerCase();
      return ({ checkbox: "checkbox", radio: "radio", button: "button", submit: "button", reset: "button", image: "button", range: "slider", file: "file-input", color: "colour", search: "searchbox", number: "number", password: "password", date: "date", "datetime-local": "date-time", time: "time", email: "email", url: "url" } as Record<string, string>)[ty] ?? "textbox";
    }
    if ((e as HTMLElement).isContentEditable) return "textbox";
    if (e.hasAttribute("data-block")) return "block";
    return t;
  };
  const nameOf = (e: Element): string => {
    const al = e.getAttribute("aria-label");
    if (al) return cut(al);
    const lb = e.getAttribute("aria-labelledby");
    if (lb) { const t = lb.split(/\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" "); if (norm(t)) return cut(t); }
    const id = (e as HTMLElement).id;
    if (id) { const l = document.querySelector(`label[for="${CSS.escape(id)}"]`); if (l && norm(l.textContent)) return cut(l.textContent); }
    const wrap = e.closest("label");
    if (wrap && wrap !== e && norm(wrap.textContent)) return cut(wrap.textContent);
    if (e.tagName === "INPUT" && ["submit", "button", "reset"].includes((e as HTMLInputElement).type)) return cut((e as HTMLInputElement).value);
    const ph = e.getAttribute("placeholder") || e.getAttribute("aria-placeholder") || (e as HTMLElement).dataset?.placeholder;
    if (ph) return cut(ph);
    if (!(e as HTMLElement).isContentEditable && !e.hasAttribute("data-block") && !["INPUT", "TEXTAREA", "SELECT"].includes(e.tagName)) { const t = norm((e as HTMLElement).innerText || e.textContent); if (t) return cut(t); }
    const img = e.querySelector("img[alt]") as HTMLImageElement | null;
    if (img?.alt) return cut(img.alt);
    return cut(e.getAttribute("title") || e.getAttribute("data-type") || "");
  };
  const valueOf = (e: Element, role: string): string => {
    if (role === "password") return (e as HTMLInputElement).value ? "••••" : "";
    if (e.tagName === "SELECT") return cut((e as HTMLSelectElement).selectedOptions?.[0]?.textContent || "");
    if (e.tagName === "INPUT" || e.tagName === "TEXTAREA") {
      const ty = ((e as HTMLInputElement).type || "").toLowerCase();
      if (["checkbox", "radio", "button", "submit", "reset", "image", "file"].includes(ty)) return "";
      return cut((e as HTMLInputElement).value, 60);
    }
    if ((e as HTMLElement).isContentEditable) return cut((e as HTMLElement).innerText, 60);
    return "";
  };
  const hrefOf = (a: HTMLAnchorElement): string => {
    try {
      const u = new URL(a.href, location.href);
      if (u.protocol === "javascript:") return "";
      if (u.hash && u.href.split("#")[0] === location.href.split("#")[0]) return u.hash;
      u.searchParams.delete("_wpnonce");
      const p = u.origin === location.origin ? u.pathname.replace(/^.*?(\/wp-admin\/)/, "$1") + u.search : u.host + u.pathname;
      return p.length > 90 ? p.slice(0, 89) + "…" : p;
    } catch { return ""; }
  };
  const all = Array.from(root.querySelectorAll(SEL));
  const lines: Array<{ ref: string; line: string }> = [];
  const later: Array<{ ref: string; line: string }> = [];
  const vh = innerHeight;
  for (const e of all) {
    if (lines.length >= arg.max) break;
    if (e.closest('#wpadminbar, [data-livecrafts], [aria-hidden="true"], [inert], .screen-reader-text')) continue;
    if (e.closest("#adminmenuwrap") && !e.closest(".wp-has-current-submenu .wp-submenu, li.current")) continue;
    const p = e.parentElement;
    if (p && p.closest(EDITABLE)) continue; // inside a text being edited: the text box itself is listed
    const interactiveParent = p?.closest(PARENT);
    if (interactiveParent && root.contains(interactiveParent) && !e.matches("input, select, textarea")) continue;
    if (!shown(e)) continue;
    const role = roleOf(e);
    // A block whose only content is its own text box: the text box is listed, the wrapper would be noise.
    if (role === "block" && e.querySelector(EDITABLE) && !e.querySelector("[data-block]")) continue;
    let ref = w.__lcRefOf.get(e) as string | undefined;
    if (!ref || w.__lcRefs.get(ref) !== e) { ref = `e${next++}`; w.__lcRefOf.set(e, ref); }
    w.__lcRefs.set(ref, e);
    const name = nameOf(e);
    const value = valueOf(e, role);
    const flags: string[] = [];
    const h = e as HTMLInputElement;
    if (h.disabled || e.getAttribute("aria-disabled") === "true") flags.push("disabled");
    if (h.checked || e.getAttribute("aria-checked") === "true") flags.push("checked");
    if (e.getAttribute("aria-pressed") === "true") flags.push("pressed");
    if (e.getAttribute("aria-selected") === "true" || (e.hasAttribute("data-block") && e.classList.contains("is-selected"))) flags.push("selected");
    const ex = e.getAttribute("aria-expanded");
    if (ex) flags.push(ex === "true" ? "open" : "closed");
    if (e.getAttribute("aria-current") && e.getAttribute("aria-current") !== "false") flags.push("current");
    if (document.activeElement === e) flags.push("focused");
    if (h.required) flags.push("required");
    let extra = "";
    if (e.tagName === "A") { const hr = hrefOf(e as HTMLAnchorElement); if (hr) extra = ` -> ${hr}`; }
    if (e.tagName === "SELECT") {
      const opts = Array.from((e as HTMLSelectElement).options).map((o) => cut(o.textContent, 30)).filter(Boolean);
      extra = ` options: ${opts.slice(0, 12).join(" | ")}${opts.length > 12 ? ` | … (${opts.length})` : ""}`;
    }
    const r = e.getBoundingClientRect();
    const off = r.bottom < 0 ? " (above: scroll up)" : r.top > vh ? " (below: scroll down)" : "";
    const line = `${ref} ${role} ${JSON.stringify(name)}${value ? ` = ${JSON.stringify(value)}` : ""}${flags.length ? ` [${flags.join(", ")}]` : ""}${extra}${off}`;
    (off ? later : lines).push({ ref, line });
  }
  // What is on the screen first; then, up to the limit, what is further up or down the page.
  for (const l of later) { if (lines.length >= arg.max) break; lines.push(l); }
  const head: string[] = [];
  for (const hd of Array.from(root.querySelectorAll("h1, h2")).filter(shown).slice(0, 8)) {
    if (hd.closest("#wpadminbar, [data-livecrafts]") || (hd as HTMLElement).isContentEditable) continue;
    const t = cut((hd as HTMLElement).innerText, 100);
    if (t) head.push(`${hd.tagName === "H1" ? "#" : "##"} ${t}`);
  }
  for (const n of Array.from(document.querySelectorAll('.notice, div.updated, div.error, #message, .components-notice, .components-snackbar, [role="alert"]')).filter(shown).slice(0, 6)) {
    const t = cut((n as HTMLElement).innerText, 160);
    if (t) head.push(`! ${t}`);
  }
  const modal = modalEl ? cut(modalEl.getAttribute("aria-label") || modalEl.querySelector("h1, h2")?.textContent || "a dialog", 60) : null;
  return { lines, head, modal, next };
}

export const wpAdmin = new WpAdminManager();

/**
 * Whether this server can run a browser at all (null = not checked yet). Checked once in the background when the
 * server starts; the Hostinger-hosted backend has none, and the assistant is then not given the wp-admin tools.
 */
let browserOk: boolean | null = null;
let failedSteelProbe = false;
let browserErr = "";
let checkedAt = 0;
let checking: Promise<boolean> | null = null;
/**
 * Whether a browser can be had. A "no" is looked at again (in the background, at most every 2 minutes) once someone
 * needs it, so fixing the Steel settings or a Steel outage ending brings the browser back without a restart.
 */
export function browserState(steelConnected = false) {
  // A fresh healthy API probe supersedes a failed startup probe, never a failed Chromium launch.
  if (steelConnected && failedSteelProbe && !checking) markBrowser(true);
  if (browserOk === false && !checking && Date.now() - checkedAt > 120_000) void checkBrowser();
  return browserOk;
}
/** Set the state without starting a browser (Steel answered, or did not). */
export function markBrowser(ok: boolean, why = ""): boolean { failedSteelProbe = !ok; browserOk = ok; browserErr = ok ? "" : why; checkedAt = Date.now(); return ok; }
/** Why the last check found no browser (keys removed), for the settings page. */
export function browserError() { return browserOk === false ? browserErr : ""; }
export function checkBrowser(): Promise<boolean> {
  checking ??= (async () => {
    failedSteelProbe = false;
    try { await getBrowser(); browserOk = true; browserErr = ""; }
    catch (e) { browserOk = false; browserErr = String((e as Error)?.message ?? e).replace(/(apiKey=|api[_-]?key["':\s]+)[^&\s"',)]+/gi, "$1…").slice(0, 300); }
    checkedAt = Date.now();
    checking = null;
    return browserOk!;
  })();
  return checking;
}
