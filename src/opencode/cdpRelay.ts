import { WebSocket } from "ws";
import type { WpMessage } from "../wpadmin.js";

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
interface Relay { jobId: string; watchers: Set<Listener>; pageSessions: Set<string>; active: string | null; casting: string | null;
  url: string; title: string; width: number; height: number; send(msg: object): void; startCast(): void;
  /** Sends one of our own commands and waits for its answer (never passed to Playwright). */
  ask(method: string, params?: object): Promise<any> }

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
  if (r.active) l({ type: "tab", active: "t1", tabs: ["t1"], list: [{ id: "t1", title: r.title, url: r.url }], device: "desktop", width: r.width, height: r.height } as any);
  const h = handoffs.get(r.jobId);
  if (h) { l({ type: "state", state: "signed-out", note: h.reason, phase: "Waiting for sign-in…" } as WpMessage); l({ type: "control", by: h.person ? "person" : "assistant" }); }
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

/** CDP names for the keys the pane sends ("Enter", "Control+a"). */
const KEYS: Record<string, [code: string, vk: number, text?: string]> = {
  Enter: ["Enter", 13, "\r"], Backspace: ["Backspace", 8], Tab: ["Tab", 9], Escape: ["Escape", 27], Delete: ["Delete", 46],
  ArrowLeft: ["ArrowLeft", 37], ArrowUp: ["ArrowUp", 38], ArrowRight: ["ArrowRight", 39], ArrowDown: ["ArrowDown", 40],
  Home: ["Home", 36], End: ["End", 35], PageUp: ["PageUp", 33], PageDown: ["PageDown", 34], " ": ["Space", 32, " "],
};
const MODS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

/** The person's input on the agent's page while they have it (the pane's mouse / key / text / nav messages). */
export async function sandboxInput(jobId: string, m: any): Promise<void> {
  const h = handoffs.get(jobId), r = relays.get(jobId);
  if (!h?.person || !r?.active) return;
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
export function relayCdp(client: WebSocket, jobId: string, upstreamUrl: string) {
  const up = new WebSocket(upstreamUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
  const pendingToUp: (string | Buffer)[] = [];
  const own = new Set<number>();
  const answers = new Map<number, (m: any) => void>();
  const contexts = new Set<string>();
  const targetOf = new Map<string, string>(); // sessionId → targetId
  const r: Relay = {
    jobId, watchers: new Set(), pageSessions: new Set(), active: null, casting: null, url: "", title: "", width: 1280, height: 800,
    send: (msg) => { const s = JSON.stringify(msg); if (up.readyState === WebSocket.OPEN) up.send(s); else pendingToUp.push(s); },
    startCast: () => {
      if (!r.watchers.size || !r.active || r.casting === r.active) return;
      if (r.casting) { const id = ++ownSeq; own.add(id); r.send({ id, sessionId: r.casting, method: "Page.stopScreencast" }); }
      r.casting = r.active;
      const id = ++ownSeq; own.add(id);
      r.send({ id, sessionId: r.active, method: "Page.startScreencast", params: { format: "jpeg", quality: 70, maxWidth: 1600, maxHeight: 1000, everyNthFrame: 1 } });
    },
    ask: (method, params) => new Promise((resolve, reject) => {
      if (!r.active) return reject(new Error("no page"));
      const id = ++ownSeq; own.add(id);
      answers.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      setTimeout(() => { if (answers.delete(id)) reject(new Error("timed out")); }, 10_000);
      r.send({ id, sessionId: r.active, method, params });
    }),
  };
  relays.get(jobId)?.watchers.forEach((l) => r.watchers.add(l));
  relays.set(jobId, r);
  for (const l of waiting.get(jobId) ?? []) r.watchers.add(l);
  waiting.delete(jobId);
  const emit = (m: WpMessage) => { for (const l of r.watchers) { try { l(m); } catch { /* a closed pane must not stop the work */ } } };
  const setActive = (sid: string | undefined) => {
    if (!sid || !r.pageSessions.has(sid) || r.active === sid) return;
    r.active = sid;
    emit({ type: "tab", active: "t1", tabs: ["t1"], list: [{ id: "t1", title: r.title, url: r.url }], device: "desktop", width: r.width, height: r.height } as any);
    r.startCast();
  };

  up.on("open", () => { for (const m of pendingToUp.splice(0)) up.send(m); });
  client.on("message", (raw, isBinary) => {
    if (isBinary) return;
    const text = String(raw);
    let m: any; try { m = JSON.parse(text); } catch { return; }
    if (m.method === "Input.dispatchMouseEvent" && m.sessionId) {
      setActive(m.sessionId);
      const p = m.params ?? {};
      if (p.type === "mousePressed" || p.type === "mouseMoved") {
        emit({ type: "act", kind: p.type === "mousePressed" ? (p.clickCount === 2 ? "dblclick" : "click") : "hover",
          x: p.x - 12, y: p.y - 12, w: 24, h: 24, label: "", tab: "t1", px: p.x, py: p.y, dur: p.type === "mouseMoved" ? 120 : 0 } as any);
      }
    } else if ((m.method === "Input.insertText" || m.method === "Input.dispatchKeyEvent") && m.sessionId) {
      setActive(m.sessionId);
    } else if ((m.method === "Page.navigate" || m.method === "Page.bringToFront") && m.sessionId) {
      setActive(m.sessionId);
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
        r.pageSessions.add(m.params.sessionId);
        targetOf.set(m.params.sessionId, info.targetId);
        if (!r.active) { r.url = info.url ?? ""; r.title = info.title ?? ""; setActive(m.params.sessionId); }
      }
    } else if (m.method === "Target.detachedFromTarget") {
      r.pageSessions.delete(m.params?.sessionId);
      if (r.active === m.params?.sessionId) { r.active = null; r.casting = null; setActive([...r.pageSessions].at(-1)); }
    } else if (m.method === "Target.targetInfoChanged") {
      const info = m.params?.targetInfo ?? {};
      if (r.active && targetOf.get(r.active) === info.targetId && info.url) {
        r.url = info.url; r.title = info.title ?? "";
        emit({ type: "url", url: r.url, title: r.title, tab: "t1" } as any);
      }
    }
    if (client.readyState === WebSocket.OPEN) client.send(text);
  });
  const end = () => {
    try { client.close(); } catch { /* gone */ }
    try { up.close(); } catch { /* gone */ }
    if (relays.get(jobId) === r) {
      relays.delete(jobId);
      emit({ type: "state", state: "idle" });
      // Keep the panes: the next connection of this chat (OpenCode reconnects per browser tool session) takes them.
      if (r.watchers.size) waiting.set(jobId, new Set([...(waiting.get(jobId) ?? []), ...r.watchers]));
    }
  };
  client.on("close", end); up.on("close", end);
  client.on("error", end); up.on("error", end);
}
