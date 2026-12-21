import { WebSocket } from "ws";
import type { WpMessage } from "../wpadmin.js";
import { assertPublic } from "../net.js";

/**
 * The browser relay for OpenCode in a sandbox. OpenCode's browser is Playwright MCP running in the sandbox; it reaches
 * Chromium on Steel through here (`/sandbox/cdp?token=<chat pass>`), so:
 *
 *   - the Steel key never enters the sandbox (the backend adds it upstream);
 *   - the chat's Browser pane sees what OpenCode does: the relay reads the CDP traffic, so it knows the chat's pages,
 *     starts a screencast on the page being worked on (its own messages, ids out of Playwright's range, answered here
 *     and never passed on), and turns OpenCode's real mouse events into the pane's cursor moves and clicks.
 *
 * Playwright MCP starts with --isolated, so every chat works in a browser context of its own (its own cookies and
 * storage) on the one shared Chromium, like the backend's own chats.
 */

type Listener = (m: WpMessage) => void;
/** One page of the agent's browser, as the pane shows it: "t3", what it shows, and whether the person opened it. */
interface Tab { tab: string; targetId: string; context?: string; url: string; title: string; mine: boolean }
interface Relay { contexts: Set<string>; jobId: string; watchers: Set<Listener>; pageSessions: Set<string>; active: string | null; casting: string | null;
  url: string; title: string; width: number; height: number; send(msg: object): void; startCast(): void;
  /** Sends one of our own commands and waits for its answer (never passed to Playwright). sessionId null: the browser. */
  ask(method: string, params?: object, sessionId?: string | null): Promise<any>;
  /** Every page, by CDP session; tabs the person opens (targets) are theirs. */
  tabs: Map<string, Tab>; seq: number; mineTargets: Set<string>;
  /** Shows this page in the pane (and makes it the one the person's input goes to). */
  select(sid: string | undefined): void }

/** The pane's tab line for this relay. */
const tabMsg = (r: Relay) => {
  const list = [...r.tabs.values()].map((t) => ({ id: t.tab, title: t.title, url: t.url }));
  const active = (r.active && r.tabs.get(r.active)?.tab) || list[0]?.id || "t1";
  return { type: "tab", active, tabs: list.map((t) => t.id), list, device: "desktop", width: r.width, height: r.height } as any as WpMessage;
};
/** Is the page in front the person's to use: a tab they opened, or the agent's page it handed them (request_sign_in)? */
const personHas = (r: Relay) => !!r.active && (!!r.tabs.get(r.active)?.mine || !!handoffs.get(r.jobId)?.person);

const relays = new Map<string, Relay>();
const waiting = new Map<string, Set<Listener>>();
/** Our own message ids start here; Playwright counts up from 1. */
const OWN = 1_900_000_000;
let ownSeq = OWN;

/** Follow a chat's sandbox browser (the Browser pane). Works before the relay exists: it is joined when it connects. */
export function watchSandboxBrowser(jobId: string, l: Listener): () => void {
  const r = relays.get(jobId);
  if (r) { join(r, l); return () => leave(jobId, l); }
  const set = waiting.get(jobId) ?? new Set();
  set.add(l); waiting.set(jobId, set);
  return () => leave(jobId, l);
}
function leave(jobId: string, l: Listener) {
  waiting.get(jobId)?.delete(l);
  const r = relays.get(jobId);
  if (r) r.watchers.delete(l);
}
function join(r: Relay, l: Listener) {
  r.watchers.add(l);
  l({ type: "state", state: "working", note: "The agent's browser" });
  if (r.active) l(tabMsg(r));
  const h = handoffs.get(r.jobId);
  if (h) { l({ type: "state", state: "signed-out", note: h.reason, phase: "Waiting for sign-in…" } as WpMessage); }
  l({ type: "control", by: personHas(r) ? "person" : "assistant" });
  r.startCast();
}

// ---- handing the agent's page to the person (a sign-in, a captcha, a code) -------------------------------------------

/**
 * The agent asked the person to sign in on its page (the request_sign_in tool). While this lasts the Browser pane shows
 * "Sign-in needed": the person takes control, uses the agent's own page (clicks, typing, keys - passwords go to the page
 * only, never to the agent), and "Return to agent" ends it. The agent's call then returns and it carries on, signed in.
 */
interface Handoff { reason: string; person: boolean; done: (r: { done: boolean; url: string; title: string }) => void }
const handoffs = new Map<string, Handoff>();
const emitTo = (jobId: string, m: WpMessage) => {
  const ls = new Set([...(relays.get(jobId)?.watchers ?? []), ...(waiting.get(jobId) ?? [])]);
  for (const l of ls) { try { l(m); } catch { /* a closed pane */ } }
};
export const sandboxHandoffActive = (jobId: string) => handoffs.has(jobId);

/** Waits until the person hands the page back (or the time is up: done false). */
export function requestSandboxSignIn(jobId: string, reason: string, timeoutMs = 10 * 60_000, signal?: AbortSignal): Promise<{ done: boolean; url: string; title: string }> {
  handoffs.get(jobId)?.done({ done: false, url: "", title: "" });
  return new Promise((resolve) => {
    const finish = (res: { done: boolean; url: string; title: string }) => {
      if (handoffs.get(jobId) !== h) return;
      handoffs.delete(jobId); clearTimeout(timer);
      emitTo(jobId, { type: "control", by: "assistant" });
      emitTo(jobId, { type: "state", state: "ready", note: res.done ? "Signed in. The agent carries on." : "The agent carries on.", phase: res.done ? "Signed in · resuming…" : "" } as WpMessage);
      resolve(res);
    };
    const h: Handoff = { reason, person: false, done: finish };
    handoffs.set(jobId, h);
    const timer = setTimeout(() => { const r = relays.get(jobId); finish({ done: false, url: r?.url ?? "", title: r?.title ?? "" }); }, timeoutMs);
    timer.unref?.();
    signal?.addEventListener("abort", () => finish({ done: false, url: "", title: "" }), { once: true });
    emitTo(jobId, { type: "state", state: "signed-out", note: reason, phase: "Waiting for sign-in…" } as WpMessage);
  });
}

/** The person takes the page (on) or gives it back (off: the handoff ends, the agent resumes). */
export function sandboxTakeOver(jobId: string, on: boolean) {
  const h = handoffs.get(jobId);
  if (!h) return;
  if (on) { h.person = true; emitTo(jobId, { type: "control", by: "person" }); return; }
  const r = relays.get(jobId);
  h.done({ done: true, url: r?.url ?? "", title: r?.title ?? "" });
}

/** An address the person typed: "google.com" becomes https://google.com; only public http(s) websites. */
async function publicUrl(raw: string): Promise<string | null> {
  const t = raw.trim();
  if (!t || t === "about:blank") return "about:blank";
  let u: URL;
  try { u = new URL(/^[a-z][\w+.-]*:\/\//i.test(t) ? t : `https://${t}`); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  try { await assertPublic(u); } catch { return null; }
  return u.href;
}

/** The pane's tab line and address bar on the agent's browser: what the person can do there. */
export const SANDBOX_PANE_TYPES = new Set(["tab", "newtab", "closetab", "goto", "nav", "mouse", "key", "text", "control"]);

/**
 * What the person does in the pane while it shows the agent's browser (server.ts watchBrowser):
 *   tab: show that page; newtab: a tab of their own (blank, or at an address) in the same browser - the agent sees it
 *   too (browser_tabs); goto: in their own tab it goes there, on one of the agent's pages it opens a new tab instead
 *   (never pulls the agent's page away); closetab: their own tabs; nav / mouse / keys: their own tabs, or the agent's
 *   page while it is handed to them (request_sign_in); control: the sign-in handoff.
 */
export async function sandboxPane(jobId: string, m: any): Promise<void> {
  const r = relays.get(jobId);
  if (!r) return;
  const sidOf = (tab: unknown) => [...r.tabs.entries()].find(([, t]) => t.tab === tab)?.[0];
  if (m.type === "control") { if (handoffs.has(jobId)) sandboxTakeOver(jobId, m.on === true); return; }
  if (m.type === "tab") { r.select(sidOf(m.tab)); return; }
  if (m.type === "newtab" || (m.type === "goto" && !personHas(r))) {
    const url = await publicUrl(typeof m.url === "string" ? m.url : "");
    if (url === null) { emitTo(jobId, { type: "state", state: "ready", note: "That is not a public website address." } as WpMessage); return; }
    if (r.tabs.size >= 10) { emitTo(jobId, { type: "state", state: "ready", note: "10 tabs are open: close one first." } as WpMessage); return; }
    const context = (r.active && r.tabs.get(r.active)?.context) || [...r.tabs.values()][0]?.context;
    const made = await r.ask("Target.createTarget", { url, ...(context ? { browserContextId: context } : {}) }, null);
    const target = String(made?.targetId ?? "");
    const have = [...r.tabs.entries()].find(([, t]) => t.targetId === target);
    if (have) { have[1].mine = true; r.select(have[0]); } else if (target) r.mineTargets.add(target);
    return;
  }
  if (m.type === "goto") {
    const url = await publicUrl(String(m.url ?? ""));
    if (url === null) { emitTo(jobId, { type: "state", state: "ready", note: "That is not a public website address." } as WpMessage); return; }
    await r.ask("Page.navigate", { url });
    return;
  }
  if (m.type === "closetab") {
    const sid = sidOf(m.tab), t = sid ? r.tabs.get(sid) : undefined;
    if (!t?.mine) { emitTo(jobId, { type: "state", state: "ready", note: "That tab is the agent's: it closes its own tabs." } as WpMessage); return; }
    await r.ask("Target.closeTarget", { targetId: t.targetId }, null);
    return;
  }
  await sandboxInput(jobId, m);
}

/** CDP names for the keys the pane sends ("Enter", "Control+a"). */
const KEYS: Record<string, [code: string, vk: number, text?: string]> = {
  Enter: ["Enter", 13, "\r"], Backspace: ["Backspace", 8], Tab: ["Tab", 9], Escape: ["Escape", 27], Delete: ["Delete", 46],
  ArrowLeft: ["ArrowLeft", 37], ArrowUp: ["ArrowUp", 38], ArrowRight: ["ArrowRight", 39], ArrowDown: ["ArrowDown", 40],
  Home: ["Home", 36], End: ["End", 35], PageUp: ["PageUp", 33], PageDown: ["PageDown", 34], " ": ["Space", 32, " "],
};
const MODS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

/** The person's input on the agent's page while they have it (the pane's mouse / key / text / nav messages). */
export async function sandboxInput(jobId: string, m: any): Promise<void> {
  const r = relays.get(jobId);
  if (!r?.active || !personHas(r)) return;
  const x = Math.max(0, Math.min(r.width, Number(m.x) || 0)), y = Math.max(0, Math.min(r.height, Number(m.y) || 0));
  const button = m.button === "right" ? "right" : m.button === "middle" ? "middle" : "left";
  const clickCount = Math.max(1, Math.min(3, Number(m.count) || 1));
  if (m.type === "mouse") {
    if (m.action === "move") await r.ask("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    else if (m.action === "down" || m.action === "up") await r.ask("Input.dispatchMouseEvent", { type: m.action === "down" ? "mousePressed" : "mouseReleased", x, y, button, clickCount });
    else if (m.action === "wheel") await r.ask("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: Number(m.dx) || 0, deltaY: Number(m.dy) || 0 });
  } else if (m.type === "key" && typeof m.key === "string" && m.key.length <= 40) {
    const parts = m.key.split("+");
    const key = parts.pop()!;
    const modifiers = parts.reduce((a: number, p: string) => a | (MODS[p] ?? 0), 0);
    const known = KEYS[key];
    const ch = key.length === 1 ? key : undefined;
    const code = known?.[0] ?? (ch && /[a-z]/i.test(ch) ? `Key${ch.toUpperCase()}` : ch && /\d/.test(ch) ? `Digit${ch}` : key);
    const vk = known?.[1] ?? (ch ? ch.toUpperCase().charCodeAt(0) : 0);
    const text = modifiers & (MODS.Control | MODS.Meta | MODS.Alt) ? undefined : known?.[2] ?? ch;
    await r.ask("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}) });
    await r.ask("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers });
  } else if (m.type === "text" && typeof m.text === "string") {
    await r.ask("Input.insertText", { text: m.text.slice(0, 2000) });
  } else if (m.type === "nav") {
    if (m.action === "reload") await r.ask("Page.reload", {});
    else if (m.action === "back" || m.action === "forward") await r.ask("Runtime.evaluate", { expression: m.action === "back" ? "history.back()" : "history.forward()" });
  }
}
/** Only a managed site's own WordPress login, in an isolated context created by this relay.
 * Redeem the single-use link server-side so it never appears in browser history, frames or tool results. */
export async function signInManagedWordPress(jobId: string, site: import("../types.js").Site,
  issue: (redirect: string) => Promise<{ url: string }>): Promise<string | null> {
  if (!/^(wprw|box):/.test(site.build?.sandboxId ?? "")) return null;
  const r = relays.get(jobId), sid = r?.active;
  if (!r || !sid) return null;
  const tab = r.tabs.get(sid);
  if (!tab || tab.mine || !tab.context || !r.contexts.has(tab.context)) return null;
  const base = new URL(site.url.replace(/\/+$/, "") + "/");
  const login = new URL("wp-login.php", base), admin = new URL("wp-admin/", base);
  const current = new URL(tab.url);
  if (current.origin !== login.origin || current.pathname !== login.pathname) return null;
  const target = new URL(current.searchParams.get("redirect_to") || admin.href, base);
  const safe = target.origin === admin.origin && target.pathname.startsWith(admin.pathname) && !target.username && !target.password;
  const redirect = safe ? "/wp-admin/" + target.pathname.slice(admin.pathname.length) + target.search : "/wp-admin/";
  const link = new URL((await issue(redirect)).url);
  if (link.origin !== login.origin || link.pathname !== login.pathname || !link.searchParams.get("lc_login")) throw Error("Invalid login link");
  const response = await fetch(link, { redirect: "manual", signal: AbortSignal.timeout(12000) });
  const dest = new URL(response.headers.get("location") || "/", base);
  if (response.status !== 302 || dest.origin !== admin.origin || !dest.pathname.startsWith(admin.pathname)) throw Error("Login refused");
  const cookies = response.headers.getSetCookie().flatMap(line => {
    const match = /^(wordpress_(?:sec_|logged_in_)?[a-f0-9]{32})=([^;]+)/i.exec(line);
    if (!match) return [];
    return [{ name: match[1], value: match[2], url: base.href, path: match[1].startsWith("wordpress_logged_in_") ? base.pathname : admin.pathname,
      secure: base.protocol === "https:", httpOnly: true, sameSite: "Lax" }];
  });
  if (!cookies.length || relays.get(jobId) !== r || r.tabs.get(sid) !== tab || tab.url !== current.href) throw Error("Login unavailable");
  await r.ask("Storage.setCookies", { cookies, browserContextId: tab.context }, null);
  const nav = await r.ask("Page.navigate", { url: dest.href }, sid);
  if (nav.errorText) throw Error("Admin navigation failed");
  let retriedEditor = false;
  for (let i = 0; i < 50; i++) {
    if (relays.get(jobId) !== r || r.tabs.get(sid) !== tab) break;
    if (tab.url.startsWith(admin.href)) {
      const opened = new URL(tab.url);
      // A freshly installed Elementor may divert the first editor request to onboarding.
      if (!retriedEditor && dest.pathname === admin.pathname + "post-new.php" &&
          opened.pathname === admin.pathname + "admin.php" && opened.searchParams.get("page") === "elementor-app") {
        retriedEditor = true;
        const retry = await r.ask("Page.navigate", { url: dest.href }, sid);
        if (retry.errorText) throw Error("Editor navigation failed");
      } else if (!retriedEditor || opened.pathname === dest.pathname) return opened.origin + opened.pathname;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error("Admin did not open");
}

export const sandboxBrowserActive = (jobId: string) => relays.has(jobId);

/**
 * A small picture of the page the chat's agent is on right now (PNG), for the chat's step list: every browser step
 * shows what the agent saw after it. Null when the chat has no browser open or the page does not answer in time.
 */
export async function sandboxBrowserShot(jobId: string, scale = 0.5): Promise<{ png: Buffer; url: string; title: string } | null> {
  const r = relays.get(jobId);
  if (!r?.active) return null;
  const shot = await Promise.race([
    r.ask("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: r.width, height: r.height, scale } }).catch(() => null),
    new Promise((res) => setTimeout(() => res(null), 6_000)),
  ]) as { data?: string } | null;
  return shot?.data ? { png: Buffer.from(shot.data, "base64"), url: r.url, title: r.title } : null;
}

/** Pipe one Playwright MCP connection to Steel, watching it for the pane. */
export function relayCdp(client: WebSocket, jobId: string, upstreamUrl: string | WebSocket, draftLink?: (url: string) => Promise<string> | undefined) {
  const up = typeof upstreamUrl === "string" ? new WebSocket(upstreamUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 }) : upstreamUrl;
  const pendingToUp: (string | Buffer)[] = [];
  const own = new Set<number>();
  const answers = new Map<number, (m: any) => void>();
  const contexts = new Set<string>();
  const targetOf = new Map<string, string>(); // sessionId → targetId
  const r: Relay = { contexts,
    jobId, watchers: new Set(), pageSessions: new Set(), active: null, casting: null, url: "", title: "", width: 1280, height: 800,
    send: (msg) => { const s = JSON.stringify(msg); if (up.readyState === WebSocket.OPEN) up.send(s); else pendingToUp.push(s); },
    startCast: () => {
      if (!r.watchers.size || !r.active || r.casting === r.active) return;
      if (r.casting) { const id = ++ownSeq; own.add(id); r.send({ id, sessionId: r.casting, method: "Page.stopScreencast" }); }
      r.casting = r.active;
      const id = ++ownSeq; own.add(id);
      r.send({ id, sessionId: r.active, method: "Page.startScreencast", params: { format: "jpeg", quality: 70, maxWidth: 1600, maxHeight: 1000, everyNthFrame: 1 } });
    },
    ask: (method, params, sessionId) => new Promise((resolve, reject) => {
      const sid = sessionId === undefined ? r.active : sessionId;
      if (sessionId === undefined && !sid) return reject(new Error("no page"));
      const id = ++ownSeq; own.add(id);
      // A cold WordPress editor can take longer than ordinary CDP commands.
      const timer = setTimeout(() => {
        if (answers.delete(id)) reject(new Error(method + " timed out"));
      }, method === "Page.navigate" ? 60_000 : 10_000);
      answers.set(id, (m) => {
        clearTimeout(timer);
        if (m.error) reject(new Error(m.error.message));
        else resolve(m.result);
      });
      r.send({ id, ...(sid ? { sessionId: sid } : {}), method, params });
    }),
    tabs: new Map(), seq: 0, mineTargets: new Set(),
    select: (sid) => { if (sid && r.tabs.has(sid)) { selected = sid; setActive(sid); } },
  };
  relays.get(jobId)?.watchers.forEach((l) => r.watchers.add(l));
  relays.set(jobId, r);
  for (const l of waiting.get(jobId) ?? []) r.watchers.add(l);
  waiting.delete(jobId);
  const emit = (m: WpMessage) => { for (const l of r.watchers) { try { l(m); } catch { /* a closed pane must not stop the work */ } } };
  // A user-selected tab stays visible while the agent works in other tabs.
  let selected: string | undefined;
  const follow = (sid: string) => {
    if (!selected && !personHas(r)) setActive(sid);
  };
  const setActive = (sid: string | undefined) => {
    if (!sid || !r.pageSessions.has(sid) || r.active === sid) return;
    const was = r.active ? personHas(r) : null;
    r.active = sid;
    const t = r.tabs.get(sid);
    if (t) { r.url = t.url; r.title = t.title; }
    emit(tabMsg(r));
    if (was !== personHas(r)) emit({ type: "control", by: personHas(r) ? "person" : "assistant" });
    r.startCast();
  };

  up.on("open", () => { for (const m of pendingToUp.splice(0)) up.send(m); });
  client.on("message", (raw, isBinary) => {
    if (isBinary) return;
    const text = String(raw);
    let m: any; try { m = JSON.parse(text); } catch { return; }
    // Rewrite preview navigations before Chrome can redirect the agent to wp-login.
    if (m.method === "Page.navigate" && typeof m.params?.url === "string") {
      const preview = draftLink?.(m.params.url);
      if (preview) {
        void preview.then(url => {
          if (up.readyState !== WebSocket.OPEN || !r.tabs.has(m.sessionId)) throw Error();
          follow(m.sessionId);
          up.send(JSON.stringify({ ...m, params: { ...m.params, url } }));
        }).catch(() => {
          if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({
            id: m.id, sessionId: m.sessionId, error: { code: -32000, message: "Draft preview unavailable. Check the saved page ID." },
          }));
        });
        return;
      }
    }
    if (m.method === "Input.dispatchMouseEvent" && m.sessionId) {
      follow(m.sessionId);
      const p = m.params ?? {};
      if (p.type === "mousePressed" || p.type === "mouseMoved") {
        emit({ type: "act", kind: p.type === "mousePressed" ? (p.clickCount === 2 ? "dblclick" : "click") : "hover",
          x: p.x - 12, y: p.y - 12, w: 24, h: 24, label: "", tab: r.tabs.get(m.sessionId)?.tab ?? "t1", px: p.x, py: p.y, dur: p.type === "mouseMoved" ? 120 : 0 } as any);
      }
    } else if ((m.method === "Input.insertText" || m.method === "Input.dispatchKeyEvent") && m.sessionId) {
      follow(m.sessionId);
    } else if ((m.method === "Page.navigate" || (m.method === "Page.bringToFront" && r.tabs.get(m.sessionId)?.url !== "about:blank")) && m.sessionId) {
      follow(m.sessionId);
    }
    if (up.readyState === WebSocket.OPEN) up.send(text); else pendingToUp.push(text);
  });
  up.on("message", (raw, isBinary) => {
    const text = String(raw);
    let m: any; try { m = JSON.parse(text); } catch { if (client.readyState === WebSocket.OPEN) client.send(raw, { binary: isBinary }); return; }
    if (typeof m.id === "number" && own.has(m.id)) { own.delete(m.id); const a = answers.get(m.id); if (a) { answers.delete(m.id); a(m); } return; }
    if (m.method === "Page.screencastFrame") {
      const id = ++ownSeq; own.add(id);
      r.send({ id, sessionId: m.sessionId, method: "Page.screencastFrameAck", params: { sessionId: m.params?.sessionId } });
      if (m.sessionId === r.casting) {
        const md = m.params?.metadata ?? {};
        if (md.deviceWidth) { r.width = Math.round(md.deviceWidth); r.height = Math.round(md.deviceHeight); }
        emit({ type: "frame", data: Buffer.from(String(m.params?.data ?? ""), "base64"), width: r.width, height: r.height });
      }
      return; // ours: Playwright did not ask for it
    }
    if (m.result?.browserContextId) contexts.add(m.result.browserContextId);
    if (m.method === "Target.attachedToTarget") {
      const info = m.params?.targetInfo ?? {};
      if (info.type === "page") {
        const sid = m.params.sessionId as string;
        r.pageSessions.add(sid);
        targetOf.set(sid, info.targetId);
        const mine = r.mineTargets.delete(info.targetId);
        r.tabs.set(sid, { tab: `t${++r.seq}`, targetId: info.targetId, context: info.browserContextId, url: info.url ?? "", title: info.title ?? "", mine });
        if (mine) selected = sid;
        if (!r.active || mine) setActive(sid); else emit(tabMsg(r));
      }
    } else if (m.method === "Target.detachedFromTarget") {
      if (selected === m.params?.sessionId) selected = undefined;
      r.pageSessions.delete(m.params?.sessionId);
      r.tabs.delete(m.params?.sessionId);
      if (r.active === m.params?.sessionId) { r.active = null; r.casting = null; setActive([...r.pageSessions].at(-1)); }
      if (r.active) emit(tabMsg(r));
    } else if (m.method === "Page.frameNavigated" || m.method === "Page.navigatedWithinDocument") {
      // Playwright can disable target discovery after attaching. Track top-level redirects and SPA routes too.
      const tab = r.tabs.get(m.sessionId);
      const frame = m.params?.frame;
      const url = frame?.url ?? m.params?.url;
      if (tab && url && (frame ? !frame.parentId : m.params?.frameId === tab.targetId) && tab.url !== url) {
        tab.url = url;
        tab.title = "";
        if (r.active === m.sessionId) {
          r.url = url;
          r.title = "";
          emit({ type: "url", url, title: "", tab: tab.tab });
        }
        emit(tabMsg(r));
      }
    } else if (m.method === "Target.targetInfoChanged") {
      const info = m.params?.targetInfo ?? {};
      const t = [...r.tabs.values()].find((x) => x.targetId === info.targetId);
      if (t && info.url) {
        const titleChanged = t.title !== (info.title ?? "");
        t.url = info.url; t.title = info.title ?? "";
        if (r.active && targetOf.get(r.active) === info.targetId) {
          r.url = t.url; r.title = t.title;
          emit({ type: "url", url: r.url, title: r.title, tab: t.tab } as any);
        }
        if (titleChanged) emit(tabMsg(r));
      }
    }
    if (client.readyState === WebSocket.OPEN) client.send(text);
  });
  const end = () => {
    try { client.close(); } catch { /* gone */ }
    try { up.close(); } catch { /* gone */ }
    if (relays.get(jobId) === r) {
      relays.delete(jobId);
      emit({ type: "state", state: "closed" });
      // Keep the panes: the next connection of this chat (OpenCode reconnects per browser tool session) takes them.
      if (r.watchers.size) waiting.set(jobId, new Set([...(waiting.get(jobId) ?? []), ...r.watchers]));
    }
  };
  client.on("close", end); up.on("close", end);
  client.on("error", end); up.on("error", end);
}
