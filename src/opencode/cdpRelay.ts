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
  url: string; title: string; width: number; height: number; send(msg: object): void; startCast(): void }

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
  l({ type: "state", state: "working", note: "OpenCode's browser" });
  if (r.active) l({ type: "tab", active: "t1", tabs: ["t1"], list: [{ id: "t1", title: r.title, url: r.url }], device: "desktop", width: r.width, height: r.height } as any);
  r.startCast();
}
export const sandboxBrowserActive = (jobId: string) => relays.has(jobId);

/** Pipe one Playwright MCP connection to Steel, watching it for the pane. */
export function relayCdp(client: WebSocket, jobId: string, upstreamUrl: string) {
  const up = new WebSocket(upstreamUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
  const pendingToUp: (string | Buffer)[] = [];
  const own = new Set<number>();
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
    if (typeof m.id === "number" && own.has(m.id)) { own.delete(m.id); return; }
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
