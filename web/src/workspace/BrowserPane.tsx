import { notify } from "../notify";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CompositionEvent, type FormEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ApiError, api, type BrowserStatus, type BrowserTab, type BrowserTabInfo } from "../api";
import { Icon } from "../icons";
import { EmptyState, Skeleton, Tip, cx, reduceMotion, toast } from "../components/ui";
import { curve, type Pt } from "./cursorPath";

/**
 * The assistant's own browser, live: the chat's wp-admin tab (and its preview tab) as the backend's browser shows it.
 * Frames arrive as JPEG over a WebSocket opened with a one-time ticket; events say where the assistant clicks next, so
 * its cursor glides there with a label ("Clicking Publish") before the click happens. "Take control" hands the mouse and
 * keyboard to the person; the assistant's next step waits until they give it back.
 */

type Link = "connecting" | "live" | "lost" | "gone";
type Run = "starting" | "ready" | "working" | "idle" | "closed" | "signed-out";
interface Screen { active: BrowserTab; tabs: BrowserTab[]; list: BrowserTabInfo[]; device: string; width: number; height: number }
/** px/py: where the pointer lands (a natural spot inside the target); dur: how long the backend's mouse takes to get there. */
interface Act { kind: string; x: number; y: number; w: number; h: number; label: string; tab: BrowserTab; n: number; px?: number; py?: number; dur?: number }
type Out =
  | { type: "control"; on: boolean }
  | { type: "tab"; tab: BrowserTab }
  | { type: "newtab" }
  | { type: "closetab"; tab: BrowserTab }
  | { type: "goto"; url: string }
  | { type: "viewport"; width: number; height: number }
  | { type: "nav"; action: "back" | "forward" | "reload" }
  | { type: "mouse"; action: "move" | "down" | "up" | "wheel"; x: number; y: number; button?: string; count?: number; dx?: number; dy?: number }
  | { type: "key"; key: string }
  | { type: "text"; text: string };

const ADMIN: Screen = { active: "admin", tabs: ["admin"], list: [], device: "desktop", width: 1280, height: 800 };
const BUTTONS = ["left", "middle", "right"];
const MODIFIER_KEYS = ["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock", "NumLock", "Dead", "Unidentified", "Process"];
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** A key the person pressed while in control, named the way the backend's keyboard knows it ("Enter", "Control+a"), or text. */
function keyMessage(e: KeyboardEvent): Out | null {
  const k = e.key;
  if (MODIFIER_KEYS.includes(k)) return null;
  const altGr = e.getModifierState?.("AltGraph") ?? false;
  const mods: string[] = [];
  if (e.ctrlKey && !altGr) mods.push("Control");
  if (e.altKey && !altGr) mods.push("Alt");
  if (e.metaKey) mods.push("Meta");
  // Tab keeps moving focus through this app (nobody gets trapped in the picture); Ctrl+V arrives as a paste event.
  if (k === "Tab" && !mods.length) return null;
  if ((k === "v" || k === "V") && (e.ctrlKey || e.metaKey) && !e.altKey) return null;
  const single = [...k].length === 1;
  if (single && !mods.length) return /^[\x20-\x7e]$/.test(k) ? { type: "key", key: k } : { type: "text", text: k };
  if (e.shiftKey && (!single || mods.length)) mods.push("Shift");
  return { type: "key", key: [...mods, k === " " ? "Space" : k].join("+") };
}

function usePageVisible() {
  const [visible, setVisible] = useState(() => document.visibilityState !== "hidden");
  useEffect(() => {
    const on = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return visible;
}

function splitUrl(url: string) {
  try { const u = new URL(url); return { host: u.host, path: decodeURI(u.pathname + u.search) }; } catch { return { host: "", path: url }; }
}

export function BrowserPane({ jobId, running, waiting = false, onDriver, idleView }: { jobId: string; running: boolean; waiting?: boolean; /** Who drives the open browser, for the top bar; null when none is open. */ onDriver?: (d: "assistant" | "person" | null) => void; idleView?: ReactNode }) {
  const [link, setLink] = useState<Link>("connecting");
  const [known, setKnown] = useState(false); // the first ticket answered: we know whether there is a browser at all
  const [available, setAvailable] = useState(true);
  const [control, setControl] = useState(false); // this person may take over
  const [open, setOpen] = useState(false);
  const [screen, setScreen] = useState<Screen>(ADMIN);
  const [addr, setAddr] = useState<Record<BrowserTab, { url: string; title: string }>>({});
  const [by, setBy] = useState<"assistant" | "person">("assistant");
  const [run, setRun] = useState<Run>("idle");
  const [signedOut, setSignedOut] = useState(false);
  const [act, setAct] = useState<Act | null>(null);
  const [framed, setFramed] = useState(false);
  const [opening, setOpening] = useState(false);
  const sock = useRef<WebSocket | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const screenEl = useRef<HTMLDivElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null); // takes the person's typing while they are in control
  const takeBtn = useRef<HTMLButtonElement>(null);
  // Where focus goes once the server confirms the switch (the typing field only exists while the person has control).
  const refocus = useRef<"keys" | "take" | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const lastJob = useRef("");
  const visible = usePageVisible();
  const mine = by === "person";
  // Tell the top bar who drives the browser, and that nobody does once it closes or this pane goes away.
  useEffect(() => { onDriver?.(open ? by : null); }, [open, by, onDriver]);
  useEffect(() => () => onDriver?.(null), [onDriver]);

  // Input-to-screen delay: from the person's last press to the next frame that shows it.
  const sentAt = useRef(0);
  const [lag, setLag] = useState<number | null>(null);
  const send = useCallback((m: Out) => {
    const ws = sock.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(m));
      if (m.type !== "control" && m.type !== "viewport" && !(m.type === "mouse" && m.action === "move")) sentAt.current = performance.now();
    }
  }, []);

  // ---- the live line: a ticket over HTTP (it checks who is asking), then the socket; reconnects by itself
  useEffect(() => {
    if (lastJob.current !== jobId) {
      lastJob.current = jobId;
      setKnown(false); setOpen(false); setFramed(false); setAct(null); setBy("assistant"); setRun("idle"); setSignedOut(false);
      setScreen(ADMIN); setAddr({});
    }
    setLink("connecting");
    if (!jobId || !visible) return; // a hidden page stops watching: the backend only streams while someone looks
    let stop = false, timer = 0, tries = 0, drawn = 0;
    let ws: WebSocket | null = null;

    const retry = () => {
      if (stop) return;
      setLink("lost");
      timer = window.setTimeout(() => void connect(), Math.min(10_000, 800 * 2 ** tries++));
    };
    const frame = async (b: Blob) => {
      const n = ++drawn;
      const bmp = await createImageBitmap(b).catch(() => null);
      if (!bmp) return;
      const c = canvas.current;
      if (stop || n !== drawn || !c) { bmp.close(); return; } // a newer frame is already on its way
      if (c.width !== bmp.width || c.height !== bmp.height) { c.width = bmp.width; c.height = bmp.height; }
      c.getContext("2d")?.drawImage(bmp, 0, 0);
      bmp.close();
      setFramed(true);
      if (sentAt.current) { setLag(Math.round(performance.now() - sentAt.current)); sentAt.current = 0; }
    };
    const status = (st: BrowserStatus) => {
      setOpen(st.open);
      if (!st.open) return;
      if (st.control) setBy(st.control);
      if (st.tab && st.url !== undefined) setAddr((a) => ({ ...a, [st.tab!]: { url: st.url ?? "", title: st.title ?? "" } }));
    };
    const event = (m: any) => {
      switch (m?.type) {
        case "tab":
          setScreen({ active: m.active, tabs: m.tabs, list: Array.isArray(m.list) ? m.list : m.tabs.map((id: string) => ({ id, title: "", url: "" })), device: m.device, width: m.width, height: m.height });
          setOpen(true);
          break;
        case "url": {
          setAddr((a) => ({ ...a, [m.tab]: { url: String(m.url ?? ""), title: String(m.title ?? "") } }));
          // Signed in after all (the person did it, or the assistant's next try worked): the warning goes.
          if (m.tab === "admin" && /\/wp-admin\//.test(m.url) && !/wp-login\.php/.test(m.url)) setSignedOut(false);
          break;
        }
        case "control": setBy(m.by === "person" ? "person" : "assistant"); break;
        case "state":
          setRun(m.state);
          if (m.state === "signed-out") { setSignedOut(true); if (m.note === "waiting") notify({ section: "browser", title: "Sign-in needed", body: "Livecrafts is waiting for you to sign in to wp-admin in the Browser tab.", url: `${location.pathname}${location.search.replace(/([?&])tab=[^&]*/, "$1tab=browser")}`, tone: "warn" }); }
          if (m.state === "ready") setSignedOut(false);
          if (m.state === "closed") {
            setOpen(false); setFramed(false); setAct(null); setBy("assistant");
            if (m.note === "deleted") { stop = true; setLink("gone"); ws?.close(); }
          } else setOpen(true);
          break;
        case "act": setAct({
          kind: m.kind, x: m.x, y: m.y, w: m.w, h: m.h, label: String(m.label ?? ""), tab: m.tab, n: performance.now(),
          px: typeof m.px === "number" ? m.px : undefined, py: typeof m.py === "number" ? m.py : undefined,
          dur: typeof m.dur === "number" ? Math.max(0, Math.min(2000, m.dur)) : undefined,
        }); break;
      }
    };
    const connect = async () => {
      try {
        const t = await api.browserTicket(jobId);
        if (stop) return;
        setKnown(true); setAvailable(t.available); setControl(t.control);
        if (!t.available) { setLink("live"); return; }
        status(t.status);
        const proto = location.protocol === "https:" ? "wss" : "ws";
        ws = new WebSocket(`${proto}://${location.host}/jobs/${encodeURIComponent(jobId)}/browser?ticket=${encodeURIComponent(t.ticket)}`);
        ws.binaryType = "blob";
        sock.current = ws;
        ws.onopen = () => { tries = 0; setLink("live"); };
        ws.onmessage = (e) => {
          if (typeof e.data === "string") { try { event(JSON.parse(e.data)); } catch { /* not for us */ } }
          else void frame(e.data as Blob);
        };
        ws.onclose = () => { if (sock.current === ws) sock.current = null; retry(); };
      } catch (e) {
        if (stop) return;
        if (e instanceof ApiError && [401, 403, 404].includes(e.status)) { setKnown(true); setLink("gone"); return; }
        retry();
      }
    };
    void connect();
    return () => {
      stop = true;
      clearTimeout(timer);
      if (ws) { ws.onclose = null; ws.close(); }
      sock.current = null;
    };
  }, [jobId, visible]);

  // ---- fit the page into the pane (never larger than life)
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Like a real browser window: the page takes the pane's size (the server keeps it within a desktop range).
  useEffect(() => {
    if (!box.w || !box.h || link !== "live" || !open) return;
    const t = window.setTimeout(() => send({ type: "viewport", width: box.w, height: box.h }), 250);
    return () => clearTimeout(t);
  }, [box.w, box.h, link, open, send]);
  const fit = box.w && box.h ? Math.min(1, box.w / screen.width, box.h / screen.height) : 0;
  const dw = Math.max(0, Math.round(screen.width * fit)), dh = Math.max(0, Math.round(screen.height * fit));

  // ---- the assistant's cursor: the ring shows the target for a moment, the label a little longer
  const [ring, setRing] = useState(false);
  const [label, setLabel] = useState(false);
  useEffect(() => {
    if (!act) return;
    setRing(true); setLabel(true);
    const a = window.setTimeout(() => setRing(false), 1400);
    const b = window.setTimeout(() => setLabel(false), 3200);
    return () => { clearTimeout(a); clearTimeout(b); };
  }, [act]);
  const here = act && act.tab === screen.active && !mine ? act : null;
  const clickish = !!here && ["click", "dblclick", "save", "check", "select"].includes(here.kind);
  // Where the pointer lands: the spot the backend's mouse goes to (px/py), else the target's middle.
  const cx0 = here ? clamp(here.px ?? here.x + here.w / 2, 6, screen.width - 6) * fit : 0;
  const cy0 = here ? clamp(here.py ?? here.y + here.h / 2, 6, screen.height - 6) * fit : 0;

  // The cursor travels there along a curve, for as long as the real mouse takes (frame by frame, outside React).
  const cursorEl = useRef<HTMLDivElement>(null);
  const cursorAt = useRef<Pt | null>(null);
  useEffect(() => {
    const el = cursorEl.current;
    if (!el) return;
    const to = { x: cx0 || dw / 2, y: cy0 || dh / 2 };
    const put = (p: Pt) => { el.style.transform = `translate(${p.x}px, ${p.y}px)`; cursorAt.current = p; };
    const from = cursorAt.current;
    const ms = here?.dur ?? 520;
    if (!from || !here || ms <= 0 || reduceMotion() || Math.hypot(to.x - from.x, to.y - from.y) < 2) { put(to); return; }
    const path = curve(from, to, (here.n % 1000) / 1000);
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const t = (now - start) / ms;
      put(t >= 1 ? to : path(t));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // here.n changes with every action, even one aimed at the same spot.
  }, [cx0, cy0, dw, dh, here?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const ringBox = here ? {
    left: clamp(here.x, 0, screen.width) * fit - 3, top: clamp(here.y, 0, screen.height) * fit - 3,
    width: (clamp(here.x + here.w, 0, screen.width) - clamp(here.x, 0, screen.width)) * fit + 6,
    height: (clamp(here.y + here.h, 0, screen.height) - clamp(here.y, 0, screen.height)) * fit + 6,
  } : null;

  // ---- the person's own mouse and keys, while they have taken over (page pixels, like the assistant's)
  const pt = useCallback((e: { clientX: number; clientY: number }) => {
    const r = screenEl.current!.getBoundingClientRect();
    return {
      x: Math.round(clamp((e.clientX - r.left) / (r.width || 1), 0, 1) * screen.width),
      y: Math.round(clamp((e.clientY - r.top) / (r.height || 1), 0, 1) * screen.height),
    };
  }, [screen.width, screen.height]);
  const clicks = useRef({ t: 0, x: 0, y: 0, n: 1 });
  const moveAt = useRef<{ x: number; y: number } | null>(null);
  const moveTimer = useRef(0);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!mine) { if (control && open) { e.preventDefault(); takeOver(true); } return; }
    e.preventDefault();
    keys.current?.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = pt(e), c = clicks.current, now = performance.now();
    c.n = now - c.t < 450 && Math.abs(p.x - c.x) < 6 && Math.abs(p.y - c.y) < 6 ? Math.min(3, c.n + 1) : 1;
    c.t = now; c.x = p.x; c.y = p.y;
    send({ type: "mouse", action: "down", ...p, button: BUTTONS[e.button] ?? "left", count: c.n });
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!mine) return;
    send({ type: "mouse", action: "up", ...pt(e), button: BUTTONS[e.button] ?? "left", count: clicks.current.n });
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!mine) return;
    moveAt.current = pt(e);
    if (moveTimer.current) return;
    moveTimer.current = window.setTimeout(() => {
      moveTimer.current = 0;
      if (moveAt.current) send({ type: "mouse", action: "move", ...moveAt.current });
    }, 40);
  };
  useEffect(() => () => clearTimeout(moveTimer.current), []);
  // The wheel scrolls the page in the picture, not this app (a native listener: React's is passive).
  useEffect(() => {
    const el = screenEl.current;
    if (!el || !mine) return;
    let dx = 0, dy = 0, t = 0, at = { x: 0, y: 0 };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
      dx += e.deltaX * unit; dy += e.deltaY * unit; at = pt(e);
      if (!t) t = window.setTimeout(() => { t = 0; send({ type: "mouse", action: "wheel", ...at, dx: Math.round(dx), dy: Math.round(dy) }); dx = 0; dy = 0; }, 50);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => { el.removeEventListener("wheel", onWheel); clearTimeout(t); };
  }, [mine, pt, send]);
  // Keys go as keys (the page sees keydown and keyup); what arrives only as text - a phone keyboard, an IME, dictation -
  // lands in the hidden field and goes as text.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!mine || e.nativeEvent.isComposing || e.key === "Process" || e.key === "Unidentified") return;
    const m = keyMessage(e);
    if (!m) return;
    e.preventDefault();
    send(m);
  };
  const flushText = (el: HTMLTextAreaElement) => {
    if (el.value) send({ type: "text", text: el.value.slice(0, 2000) });
    el.value = "";
  };
  const onInput = (e: FormEvent<HTMLTextAreaElement>) => { if (!(e.nativeEvent as InputEvent).isComposing) flushText(e.currentTarget); };
  const onCompositionEnd = (e: CompositionEvent<HTMLTextAreaElement>) => flushText(e.currentTarget);

  const takeOver = (on: boolean) => {
    refocus.current = on ? "keys" : "take";
    send({ type: "control", on });
  };
  useEffect(() => {
    const want = refocus.current;
    if (want === (mine ? "keys" : "take")) {
      refocus.current = null;
      (mine ? keys.current : takeBtn.current)?.focus({ preventScroll: true });
    }
  }, [mine]);
  const openAdmin = async () => {
    setOpening(true);
    try { await api.openBrowser(jobId); }
    catch (e) { toast.error((e as Error).message); }
    finally { setOpening(false); }
  };

  const page = addr[screen.active] ?? { url: "", title: "" };
  const busy = !mine && (run === "working" || run === "starting" || (running && open && run !== "closed"));
  const canSwitch = control && (mine || !running);
  const [typed, setTyped] = useState<string | null>(null); // the address bar while the person edits it
  // Tab actions as in any browser. While the assistant drives, using them takes control first (the server runs the
  // messages in order, so the action lands after the switch).
  const asPerson = (m: Out) => { if (!control) return; if (!mine) takeOver(true); send(m); };
  const tabTitle = (t: BrowserTabInfo) => {
    const a = addr[t.id];
    const title = a?.title || t.title;
    if (title) return title.replace(/\s+[‹«|-]\s+[^‹«|-]*WordPress\s*$/, "").replace(/\s+[‹«]\s+.*$/, "") || title;
    const { path } = splitUrl(a?.url || t.url);
    return t.id === "admin" ? "wp-admin" : path || "New tab";
  };
  const list = screen.list.length ? screen.list : screen.tabs.map((id) => ({ id, title: "", url: "" }));

  let empty: ReactNode = null;
  if (!jobId) {
    empty = <EmptyState icon={<Icon.Window size={22} />} title="Your assistant's browser"
      description="Ask for something that needs wp-admin, like “Create an About page with our story and team”. The assistant opens a real browser here and you watch every click." />;
  } else if (link === "gone") {
    empty = <EmptyState icon={<Icon.Window size={22} />} title="This browser is not available" description="The chat was deleted, or you are no longer signed in." />;
  } else if (!known) {
    empty = <Skeleton className="bp-skeleton" />;
  } else if (!available) {
    empty = <EmptyState icon={<Icon.Window size={22} />} title="No browser on this server"
      description="This server has no browser of its own. Connect Steel Browser in Settings › Browser, hosting, speed, and the assistant opens one here." />;
  } else if (!open && (opening || run === "starting")) {
    empty = <div className="bp-wait" role="status"><span className="spin" /> Opening the browser…</div>;
  } else if (!open) {
    empty = <EmptyState icon={<Icon.Window size={22} />} title="The browser is closed"
      description="When a request needs it, the assistant opens wp-admin here and works like a person: it scrolls, clicks and types while you watch. Every save asks you first."
      action={control ? <button type="button" className="btn sm" onClick={() => void openAdmin()} disabled={opening}><Icon.Window size={14} /> Open wp-admin</button> : undefined} />;
  }

  if ((!jobId || (!open && !opening && run !== "starting" && known && available && link !== "gone")) && idleView) {
    return <>{idleView}</>;
  }

  return (
    <div className={cx("bp", mine && "bp-mine")}>
      {open && (
        <div className="bp-chrome">
          <div className="bp-strip" aria-label="Browser tabs">
            {list.map((t) => {
              const on = t.id === screen.active;
              return (
                <div key={t.id} className={cx("bp-tab", on && "on")}>
                  <button type="button" className="bp-tab-main" aria-pressed={on} disabled={!canSwitch && !on} title={tabTitle(t)}
                    onClick={() => { if (!on && canSwitch) send({ type: "tab", tab: t.id }); }}>
                    <span className={cx("bp-fav", t.id === "admin" && "wp")} aria-hidden="true">{t.id === "admin" ? "W" : <Icon.Globe size={11} />}</span>
                    <span className="bp-tab-text">{tabTitle(t)}</span>
                  </button>
                  {list.length > 1 && control && (
                    <button type="button" className="bp-tab-x" aria-label={`Close ${tabTitle(t)}`} onClick={() => asPerson({ type: "closetab", tab: t.id })}><Icon.Close size={12} /></button>
                  )}
                </div>
              );
            })}
            {control && <Tip content="New tab"><button type="button" className="bp-newtab" aria-label="New tab" onClick={() => asPerson({ type: "newtab" })}><Icon.Plus size={14} /></button></Tip>}
          </div>
          <div className="bp-bar">
            <div className="bp-nav">
              <Tip content="Back"><button type="button" className="ghost-icon sm" aria-label="Back" disabled={!control} onClick={() => asPerson({ type: "nav", action: "back" })}><Icon.ChevronLeft size={16} /></button></Tip>
              <Tip content="Forward"><button type="button" className="ghost-icon sm" aria-label="Forward" disabled={!control} onClick={() => asPerson({ type: "nav", action: "forward" })}><Icon.ChevronRight size={16} /></button></Tip>
              <Tip content="Reload"><button type="button" className="ghost-icon sm" aria-label="Reload" disabled={!control} onClick={() => asPerson({ type: "nav", action: "reload" })}><Icon.Retry size={14} /></button></Tip>
            </div>
            <form className="bp-addr" onSubmit={(e) => { e.preventDefault(); if (typed && typed.trim()) asPerson({ type: "goto", url: typed.trim() }); setTyped(null); (document.activeElement as HTMLElement | null)?.blur(); }}>
              <Icon.Lock size={12} />
              <input className="mono" aria-label="Address" spellCheck={false} readOnly={!control}
                value={typed ?? page.url} placeholder="Loading…"
                onFocus={(e) => { if (control) { setTyped(page.url); requestAnimationFrame(() => e.target.select()); } }}
                onChange={(e) => setTyped(e.target.value)} onBlur={() => setTyped(null)}
                onKeyDown={(e) => { if (e.key === "Escape") { setTyped(null); e.currentTarget.blur(); } }} />
            </form>
            {screen.device !== "desktop" && <span className="bp-device mono">{screen.width}×{screen.height}</span>}
          </div>
        </div>
      )}
      {open && signedOut && (
        <div className="bp-banner" role="status">
          <Icon.Key size={14} />
          <span><b>Sign-in needed.</b> Click in the page to take control, sign in, then press Return to agent: it carries on from where you left it.</span>
        </div>
      )}

      <div className="bp-stage" ref={stage}>
        <div ref={screenEl} className={cx("bp-screen", mine && "is-mine", !mine && control && open && "can-take")} hidden={!open} style={{ width: dw, height: dh }}
          onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerMove={onPointerMove}
          onContextMenu={(e) => { if (mine) e.preventDefault(); }}>
          <canvas ref={canvas} role="img" aria-label={`Live view: ${page.title || "the assistant's browser"}`} />
          {mine && (
            <textarea ref={keys} className="bp-keys" aria-label="Your typing goes to the page" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
              onKeyDown={onKeyDown} onInput={onInput} onCompositionEnd={onCompositionEnd}
              onPaste={(e) => { const t = e.clipboardData.getData("text/plain"); e.preventDefault(); if (t) send({ type: "text", text: t.slice(0, 2000) }); }} />
          )}
          {ringBox && <div className={cx("bp-ring", ring && "on")} style={ringBox} />}
          {here && clickish && <span key={here.n} className="bp-ripple" style={{ left: cx0, top: cy0 }} aria-hidden="true" />}
          <div ref={cursorEl} className={cx("bp-cursor", (here || (busy && act)) && !mine && "on", cx0 > dw - 190 && "flip")} aria-hidden="true">
            <svg width="20" height="24" viewBox="0 0 18 22"><path d="M2 1.6v17.1l4.5-4.3 3.1 6.5 3-1.4-3.1-6.4h6.3z" fill="#16181b" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" /></svg>
            {here?.label && <span className={cx("bp-label", label && "on")}>Livecrafts · {here.label}</span>}
          </div>
          {open && !framed && <div className="bp-wait" role="status"><span className="spin" /> Loading the page…</div>}
        </div>
        {empty && <div className="bp-empty">{empty}</div>}
      </div>

      {open && (
        <div className="bp-foot" role="status">
          <span className={cx("bp-live", link === "lost" && "lost")}><span className="bp-live-dot" />{link === "lost" ? "Reconnecting…" : <>Live{lag !== null && <> · <span className="num">{lag}</span> ms</>}</>}</span>
          <span className="bp-sep" />
          <span className={cx("bp-who", mine ? "mine" : busy ? "busy" : waiting ? "wait" : "")}>
            {mine ? "You have control · the assistant is paused" : waiting ? "Waiting for your answer in the chat" : busy ? (here && label ? here.label : "The assistant is working") : "Idle"}
          </span>
          <span className="grow" />
          {control && (mine
            ? <Tip content="The assistant reads the page as you left it, then carries on."><button type="button" className="btn sm primary" onClick={() => takeOver(false)}><Icon.Check size={14} /> Return to agent</button></Tip>
            : <>
                <span className="bp-hint">Click anywhere in the page to take control</span>
                <button ref={takeBtn} type="button" className="btn sm" onClick={() => takeOver(true)}><Icon.Cursor size={14} /> Take control</button>
              </>)}
        </div>
      )}
    </div>
  );
}
