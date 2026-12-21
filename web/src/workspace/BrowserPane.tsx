import { useContext } from "react";
import { PreviewSite, openExternal } from "./guest";
import { AgentPointer } from "./AgentPointer";
import { ConnectionNotice, useOffline } from "./ConnectionNotice";
import { BrowserTabs } from "./BrowserTabs";
import { notify } from "../notify";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CompositionEvent, type FormEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { ApiError, api, type BrowserStatus, type BrowserTab, type BrowserTabInfo } from "../api";
import type { UploadedFile } from "../types";
import { Icon, Lu } from "../icons";
import { Mark } from "../components/shell/Shell";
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
const isClick = (act: Act) => ["click", "dblclick", "save", "check", "select"].includes(act.kind);
interface Act { kind: string; x: number; y: number; w: number; h: number; label: string; tab: BrowserTab; n: number; px?: number; py?: number; dur?: number }
type Out =
  | { type: "control"; on: boolean }
  | { type: "tab"; tab: BrowserTab }
  | { type: "newtab"; url?: string }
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
  // Allow Tab / Shift+Tab inside login forms and pages while the user has control; Ctrl+V arrives as a paste event.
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

/** Convert computed rgb(...) or rgba(...) to #rrggbb for <input type="color">; fallback #000000. */
function toHexColor(c: string): string {
  const m = c.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!m) return /^#[0-9a-f]{6}$/i.test(c) ? c : "#000000";
  return "#" + [m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, "0")).join("");
}

interface InspectedEl {
  tag: string;
  selector: string;
  text: string;
  box: { x: number; y: number; w: number; h: number };
  styles: { color: string; backgroundColor: string; opacity: string; fontFamily: string; fontSize: string; fontWeight: string };
}

interface Annotation {
  id: string;
  n: number;
  el: InspectedEl;
  comment: string;
  edits: Partial<InspectedEl["styles"] & { text: string }>;
}

export function BrowserPane({ jobId, running, waiting = false, browserActive = false, actionLabel, onDriver, idleView, onAttachScreenshot, onSendAnnotations, openUrl, onOpened }: {
  jobId: string; running: boolean; waiting?: boolean; browserActive?: boolean; actionLabel?: string;
  /** A link to open in a new tab here (a link in the chat); n changes for each click. */
  openUrl?: { url: string; n: number };
  onOpened?: () => void;
  /** Who drives the open browser, for the top bar; null when none is open. */
  onDriver?: (d: "assistant" | "person" | null) => void;
  idleView?: ReactNode;
  onAttachScreenshot?: (file: UploadedFile, previewUrl: string) => void;
  onSendAnnotations?: (message: string) => void;
}) {
  const offline = useOffline();
  const [attempt, setAttempt] = useState(0);
  const [link, setLink] = useState<Link>("connecting");
  const [known, setKnown] = useState(false); // the first ticket answered: we know whether there is a browser at all
  const [available, setAvailable] = useState(true);
  const [control, setControl] = useState(false); // this person may take over
  const [open, setOpen] = useState(false);
  const [screen, setScreen] = useState<Screen>(ADMIN);
  const [addr, setAddr] = useState<Record<BrowserTab, { url: string; title: string }>>({});
  const [by, setBy] = useState<"assistant" | "person">("assistant");
  const [run, setRun] = useState<Run>("idle");
  const [phase, setPhase] = useState("");
  const [signedOut, setSignedOut] = useState(false);
  const [act, setAct] = useState<Act | null>(null);
  const [framed, setFramed] = useState(false);
  const previewSite = useContext(PreviewSite);
  const [opening, setOpening] = useState(false);
  const [hideTabs, setHideTabs] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  const [inspecting, setInspecting] = useState<InspectedEl | null>(null);
  const [propsOpen, setPropsOpen] = useState(false);
  const [annComment, setAnnComment] = useState("");
  const [annEdits, setAnnEdits] = useState({ text: "", color: "", backgroundColor: "", opacity: "1", fontFamily: "", fontSize: "" });
  const inspectionId = useRef(0);
  const [backdrop, setBackdrop] = useState("white");
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [capturing, setCapturing] = useState(false);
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
    let activeTab = "";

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
        case "navigation_error":
          toast.error("Unable to open the browser. Check the browser connection and try again.");
          break;
        case "tab":
          if (!m.tabs?.length) break;
          if (activeTab !== m.active) {
            activeTab = m.active;
            ++drawn;
            setFramed(false);
            const c = canvas.current;
            if (c) c.getContext("2d")?.clearRect(0, 0, c.width, c.height);
          }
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
          if (m.state === "ready" && m.note && !m.phase) toast(String(m.note));
          setRun(m.state);
          setPhase(typeof m.phase === "string" ? m.phase : "");
          if (m.state === "signed-out") { setSignedOut(true); if (m.note === "waiting") notify({ section: "browser", title: "Sign-in needed", body: "Livecrafts is waiting for you to sign in to wp-admin in the Browser tab.", url: `${location.pathname}${location.search.replace(/([?&])tab=[^&]*/, "$1tab=browser")}`, tone: "warn" }); }
          if (m.state === "ready") setSignedOut(false);
          if (m.state === "closed") {
            setOpen(false); setFramed(false); setAct(null); setBy("assistant");
            if (m.note === "deleted") { stop = true; setLink("gone"); ws?.close(); }
          }
          break;
        case "act": {
          const next: Act = {
            kind: m.kind, x: m.x, y: m.y, w: m.w, h: m.h, label: String(m.label ?? ""), tab: m.tab, n: performance.now(),
            px: typeof m.px === "number" ? m.px : undefined, py: typeof m.py === "number" ? m.py : undefined,
            dur: typeof m.dur === "number" ? Math.max(0, Math.min(2000, m.dur)) : undefined,
          };
          setAct(next);
          if (isClick(next)) setPulse(next);
          break;
        }
      }
    };
    const connect = async () => {
      try {
        const curBox = boxRef.current;
        const t = await api.browserTicket(jobId, curBox.w && curBox.h ? { width: curBox.w, height: curBox.h } : undefined);
        if (stop) return;
        setKnown(true); setAvailable(t.available); setControl(t.control);
        if (!t.available) { setLink("live"); return; }
        status(t.status);
        const proto = location.protocol === "https:" ? "wss" : "ws";
        ws = new WebSocket(`${proto}://${location.host}/jobs/${encodeURIComponent(jobId)}/browser?ticket=${encodeURIComponent(t.ticket)}`);
        ws.binaryType = "blob";
        sock.current = ws;
        ws.onopen = () => {
          tries = 0;
          setLink("live");
          const b = boxRef.current;
          if (b.w && b.h) ws?.send(JSON.stringify({ type: "viewport", width: b.w, height: b.h }));
        };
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
  }, [jobId, visible, attempt, offline]);

  // ---- fit the page into the pane dynamically (zero fixed-size letterboxing)
  const [box, setBox] = useState({ w: 0, h: 0 });
  const boxRef = useRef({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const update = () => {
      const next = { w: el.clientWidth, h: el.clientHeight };
      boxRef.current = next;
      setBox(next);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
    // Again once the browser opens: until then the pane may show its idle view, with no stage to measure.
  }, [open]);
  // Like a real browser window: the page takes the pane's exact aspect ratio and size.
  useEffect(() => {
    if (!box.w || !box.h || link !== "live" || !open) return;
    const t = window.setTimeout(() => send({ type: "viewport", width: box.w, height: box.h }), 100);
    return () => clearTimeout(t);
  }, [box.w, box.h, link, open, send]);
  const fit = box.w && box.h ? Math.min(1, box.w / screen.width, box.h / screen.height) : 0;
  const dw = Math.max(0, Math.round(screen.width * fit)), dh = Math.max(0, Math.round(screen.height * fit));

  // ---- the assistant's cursor: fades out when idle or when the person takes control
  const [ring, setRing] = useState(false);
  const [label, setLabel] = useState(false);
  const [cursorOn, setCursorOn] = useState(false);
  const [pulse, setPulse] = useState<Act | null>(null);
  useEffect(() => {
    if (!act) { setCursorOn(false); return; }
    setRing(true); setLabel(true); setCursorOn(true);
    const ms = act.dur ?? 520;
    const a = window.setTimeout(() => setRing(false), ms + 900);
    const b = window.setTimeout(() => setLabel(false), ms + 2400);
    const c = window.setTimeout(() => setCursorOn(false), ms + 1600);
    return () => { clearTimeout(a); clearTimeout(b); clearTimeout(c); };
  }, [act]);
  const here = act && act.tab === screen.active && !mine ? act : null;
  const clickish = here && isClick(here);
  useEffect(() => {
    if (!pulse) return;
    const timer = window.setTimeout(() => setPulse(null), (pulse.dur ?? 520) + 750);
    return () => clearTimeout(timer);
  }, [pulse]);
  const showPointer = !!here && cursorOn;
  const pointerText = (showPointer && here.label) || actionLabel || (clickish ? "Clicking" : "Pointing");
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
    const put = (p: Pt) => {
      el.toggleAttribute("data-flip", p.x > dw / 2);
      el.toggleAttribute("data-above", p.y > dh - 65);
      el.style.setProperty("--pointer-x", p.x + "px");
      el.style.setProperty("--pointer-y", p.y + "px");
      cursorAt.current = p;
    };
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
  const ringBox = showPointer ? {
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
  const takingClick = useRef(false);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const p = pt(e), c = clicks.current, now = performance.now();
    if (annotating) {
      e.preventDefault();
      if (!jobId) return;
      const id = ++inspectionId.current;
      void api.browserInspect(jobId, p.x, p.y).then((r) => {
        if (id !== inspectionId.current) return;
        if (!r?.element) { toast("Select an element inside the page."); return; }
        const el = r.element;
        // Transparent text needs a backing colour to mask the original stream pixels.
        const c = canvas.current;
        const pixel = c?.getContext("2d")?.getImageData(
          clamp(Math.round((el.box.x + 1) * c.width / screen.width), 0, c.width - 1),
          clamp(Math.round((el.box.y + 1) * c.height / screen.height), 0, c.height - 1), 1, 1
        ).data;
        setBackdrop(pixel ? `rgb(${pixel[0]}, ${pixel[1]}, ${pixel[2]})` : "white");
        setInspecting(el);
        setAnnComment("");
        setAnnEdits({
          text: el.text,
          color: el.styles.color,
          backgroundColor: el.styles.backgroundColor,
          opacity: el.styles.opacity || "1",
          fontFamily: el.styles.fontFamily,
          fontSize: el.styles.fontSize,
        });
      }).catch(() => toast.error("Could not inspect this element."));
      return;
    }
    if (!mine) {
      if (control && open) {
        e.preventDefault();
        takingClick.current = true;
        takeOver(true);
        keys.current?.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        c.n = 1; c.t = now; c.x = p.x; c.y = p.y;
        send({ type: "mouse", action: "down", ...p, button: BUTTONS[e.button] ?? "left", count: 1 });
      }
      return;
    }
    e.preventDefault();
    keys.current?.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    c.n = now - c.t < 450 && Math.abs(p.x - c.x) < 6 && Math.abs(p.y - c.y) < 6 ? Math.min(3, c.n + 1) : 1;
    c.t = now; c.x = p.x; c.y = p.y;
    send({ type: "mouse", action: "down", ...p, button: BUTTONS[e.button] ?? "left", count: c.n });
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (annotating || (!mine && !takingClick.current)) return;
    takingClick.current = false;
    send({ type: "mouse", action: "up", ...pt(e), button: BUTTONS[e.button] ?? "left", count: clicks.current.n });
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!mine || annotating) return;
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
    if (!el || !mine || inspecting) return;
    let dx = 0, dy = 0, t = 0, at = { x: 0, y: 0 };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
      dx += e.deltaX * unit; dy += e.deltaY * unit; at = pt(e);
      if (!t) t = window.setTimeout(() => { t = 0; send({ type: "mouse", action: "wheel", ...at, dx: Math.round(dx), dy: Math.round(dy) }); dx = 0; dy = 0; }, 50);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => { el.removeEventListener("wheel", onWheel); clearTimeout(t); };
  }, [mine, pt, send, inspecting]);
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
    try { await api.openBrowser(jobId, undefined, box.w && box.h ? { width: box.w, height: box.h } : undefined); }
    catch (e) { toast.error((e as Error).message); }
    finally { setOpening(false); }
  };

  const captureToChat = async () => {
    const c = canvas.current;
    if (!c || capturing || !onAttachScreenshot) return;
    setCapturing(true);
    try {
      const blob = await new Promise<Blob | null>((res) => c.toBlob(res, "image/png"));
      if (!blob) throw new Error("Could not capture frame");
      const fileObj = new File([blob], `browser-${Date.now()}.png`, { type: "image/png" });
      const uploaded = await api.uploadFile(fileObj);
      onAttachScreenshot(uploaded, URL.createObjectURL(blob));
      toast.success("Screenshot added to chat");
    } catch (e) {
      toast.error((e as Error).message || "Could not capture screenshot");
    } finally {
      setCapturing(false);
    }
  };

  const diffs: Annotation["edits"] = {};
  if (inspecting) {
    const original = { ...inspecting.styles, text: inspecting.text };
    for (const key of Object.keys(annEdits) as (keyof typeof annEdits)[]) {
      if (annEdits[key] !== original[key]) diffs[key] = annEdits[key];
    }
  }
  const cancelAnnotation = () => {
    setInspecting(null);
    setPropsOpen(false);
    setAnnComment("");
  };
  const confirmAnnotation = () => {
    if (!inspecting) return;
    if (!annComment.trim() && !Object.keys(diffs).length) return;
    setAnnotations((prev) => [
      ...prev,
      { id: Math.random().toString(36).slice(2), n: prev.length + 1, el: inspecting, comment: annComment.trim(), edits: diffs },
    ]);
    setInspecting(null);
    setPropsOpen(false);
    setAnnComment("");
  };

  const sendAllAnnotations = () => {
    if (!annotations.length || !onSendAnnotations) return;
    const lines = annotations.map((a) => {
      const parts: string[] = [];
      if (a.comment) parts.push(a.comment);
      if (a.edits.text !== undefined) parts.push(`Text: "${a.el.text}" → "${a.edits.text}"`);
      if (a.edits.color !== undefined) parts.push(`Text color: ${a.edits.color}`);
      if (a.edits.backgroundColor !== undefined) parts.push(`Background: ${a.edits.backgroundColor}`);
      if (a.edits.opacity !== undefined) parts.push(`Opacity: ${a.edits.opacity}`);
      if (a.edits.fontSize !== undefined) parts.push(`Font size: ${a.edits.fontSize}`);
      if (a.edits.fontFamily !== undefined) parts.push(`Font: ${a.edits.fontFamily}`);
      return `${a.n}. [${a.el.selector}] ${parts.join(" | ")}`;
    });
    const urlLine = page.url ? `On ${page.url}:\n` : "";
    onSendAnnotations(`${urlLine}${lines.join("\n")}`);
    setAnnotations([]);
    setAnnotating(false);
    setInspecting(null);
    setPropsOpen(false);
  };

  const page = addr[screen.active] ?? screen.list.find(t => t.id === screen.active) ?? { url: "", title: "" };
  /** A tab with nothing in it yet (a new tab): the Livecrafts new-tab page and an empty address bar. */
  const blankPage = open && (!page.url || page.url === "about:blank");
  useEffect(() => {
    setInspecting(null);
    setPropsOpen(false);
    return () => { inspectionId.current++; };
  }, [jobId, page.url, screen.active, screen.width, screen.height, annotating, open]);
  const selectionTop = (box.h - dh) / 2 + (inspecting?.box.y ?? 0) * fit;
  const selectionBottom = selectionTop + (inspecting?.box.h ?? 0) * fit;
  const popHeight = propsOpen ? 366 : 52;
  const above = box.h - selectionBottom < popHeight + 16 && selectionTop > box.h - selectionBottom;
  // Large containers can occupy the whole viewport. Keep the controls reachable.
  const popOffset = clamp(above ? box.h - selectionTop + 8 : selectionBottom + 8,
    8, Math.max(8, box.h - (propsOpen ? 200 : 64)));
  const busy = !mine && (run === "working" || run === "starting" || (running && open && run !== "closed"));
  const canSwitch = control && (mine || !running);
  const [typed, setTyped] = useState<string | null>(null); // the address bar while the person edits it
  const addrEl = useRef<HTMLInputElement>(null);
  // Tab actions as in any browser. While the assistant drives, using them takes control first (the server runs the
  // messages in order, so the action lands after the switch).
  const asPerson = (m: Out) => { if (!control) return; if (!mine) send({ type: "control", on: true }); send(m); };
  // + : a blank tab, the cursor in the address bar.
  const newTab = () => { asPerson({ type: "newtab" }); setTyped(""); requestAnimationFrame(() => addrEl.current?.focus()); };
  // A link from the chat: a new tab at that address (once per click, as soon as the line is up).
  const opened = useRef(0);
  useEffect(() => {
    if (!openUrl || openUrl.n === opened.current) return;
    if (!jobId || link === "gone" || (link === "live" && (!available || !control))) {
      opened.current = openUrl.n;
      onOpened?.();
      toast.error(!jobId ? "Start a chat to browse external websites." : "Live browser unavailable. Check your browser connection and permissions.");
      return;
    }
    if (link === "lost") {
      opened.current = openUrl.n;
      onOpened?.();
      toast.error("Browser disconnected. Try again after it reconnects.");
      return;
    }
    if (link !== "live") return;
    opened.current = openUrl.n;
    onOpened?.();
    asPerson({ type: "newtab", url: openUrl.url });
    if (!openUrl.url) { setTyped(""); if (open) requestAnimationFrame(() => addrEl.current?.focus()); else focusAddr.current = true; }
  }, [openUrl, link, control, available, jobId]); // eslint-disable-line react-hooks/exhaustive-deps
  // The address bar exists only once the browser shows: focus it then.
  const focusAddr = useRef(false);
  useEffect(() => {
    if (!open || !focusAddr.current) return;
    focusAddr.current = false;
    requestAnimationFrame(() => { setTyped(""); addrEl.current?.focus(); });
  }, [open]);
  const tabTitle = (t: BrowserTabInfo) => {
    const a = addr[t.id];
    const title = a?.title || t.title;
    if (a?.url === "about:blank" || (!a && t.url === "about:blank")) return "New tab";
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
  } else if (!open && (opening || run === "starting" || browserActive)) {
    empty = <div className="bp-wait" role="status"><span className="spin" /> {browserActive && !opening && run !== "starting" ? "Connecting to live browser…" : "Opening the browser…"}</div>;
  } else if (!open) {
    empty = <EmptyState icon={<Icon.Window size={22} />} title="The browser is closed"
      description="When a request needs it, the assistant opens wp-admin here and works like a person: it scrolls, clicks and types while you watch. Every save asks you first."
      action={control ? <button type="button" className="btn sm" onClick={() => void openAdmin()} disabled={opening}><Icon.Window size={14} /> Open wp-admin</button> : undefined} />;
  }

  if ((!jobId || (!open && !opening && run !== "starting")) && idleView) {
    return <>{idleView}</>;
  }

  return (
    <div className={cx("bp", mine && "bp-mine")}>
      {open && (
        <div className="bp-chrome">
          {!hideTabs && <BrowserTabs active={screen.active} tabs={list.map((t) => ({ id: t.id, title: tabTitle(t) }))}
            locked={!canSwitch} onSelect={(tab) => send({ type: "tab", tab })}
            onAdd={control ? newTab : undefined}
            onClose={control ? (tab) => asPerson({ type: "closetab", tab }) : undefined}
            onHide={() => setHideTabs(true)} />}
          <div className="bp-topbar" role="toolbar" aria-label="Browser controls">
            <div className="bp-nav">
              <Tip content="Back"><button type="button" className="ghost-icon xs" aria-label="Back" disabled={!control} onClick={() => asPerson({ type: "nav", action: "back" })}><Icon.NavBack size={14} /></button></Tip>
              <Tip content="Forward"><button type="button" className="ghost-icon xs" aria-label="Forward" disabled={!control} onClick={() => asPerson({ type: "nav", action: "forward" })}><Lu.ArrowRight size={14} /></button></Tip>
              <Tip content="Reload"><button type="button" className="ghost-icon xs" aria-label="Reload" disabled={!control} onClick={() => asPerson({ type: "nav", action: "reload" })}><Lu.RefreshCw size={13} /></button></Tip>
            </div>
            <Tip content={annotating ? "Exit comment mode" : "Comment & edit element properties"}>
              <button type="button" className={cx("ghost-icon xs bp-ann-btn", annotating && "on")} aria-pressed={annotating} aria-label="Comment on page"
                onClick={() => { setAnnotating((v) => !v); setInspecting(null); setPropsOpen(false); }}>
                <Icon.PickElement size={16} />
              </button>
            </Tip>
            <form className="bp-addr" onSubmit={(e) => { e.preventDefault(); if (typed && typed.trim()) asPerson({ type: "goto", url: typed.trim() }); setTyped(null); (document.activeElement as HTMLElement | null)?.blur(); }}>
              <Icon.Lock size={11} />
              <input ref={addrEl} className="mono" aria-label="Address" spellCheck={false} readOnly={!control}
                value={typed ?? (blankPage ? "" : page.url)} placeholder={blankPage ? "Type a website address, like google.com" : "Loading…"}
                onFocus={(e) => { if (control) { setTyped((t) => t ?? (blankPage ? "" : page.url)); requestAnimationFrame(() => e.target.select()); } }}
                onChange={(e) => setTyped(e.target.value)} onBlur={() => setTyped(null)}
                onKeyDown={(e) => { if (e.key === "Escape") { setTyped(null); e.currentTarget.blur(); } }} />
            </form>
            {screen.device !== "desktop" && <span className="bp-device mono">{screen.width}×{screen.height}</span>}
            <div className="bp-nav">
              <Tip content="Open in browser"><button type="button" className="ghost-icon xs" aria-label="Open in browser" disabled={!/^https?:/i.test(page.url)} onClick={() => openExternal(previewSite, page.url)}><Icon.External size={15} /></button></Tip>
              {onAttachScreenshot && (
                <Tip content="Add screenshot to chat">
                  <button type="button" className="ghost-icon xs" aria-label="Add screenshot to chat" disabled={!framed || capturing} onClick={() => void captureToChat()}>
                    <Icon.Image size={14} />
                  </button>
                </Tip>
              )}
              <Menu>
                <MenuTrigger render={<button type="button" className="ghost-icon xs" aria-label="Browser options" />}><Icon.More size={14} /></MenuTrigger>
                <MenuContent align="end" sideOffset={4}>
                  <MenuItem onSelect={() => setHideTabs(!hideTabs)}><Icon.Window size={14} />{hideTabs ? "Show tabs" : "Hide tabs"}</MenuItem>
                  {control && <MenuItem onSelect={newTab}><Icon.Plus size={14} />New tab</MenuItem>}
                  {page.url && <MenuItem onSelect={() => { void navigator.clipboard?.writeText(page.url); toast("Address copied"); }}><Icon.Copy size={14} />Copy page address</MenuItem>}
                  {page.url && <MenuItem onSelect={() => openExternal(previewSite, page.url)}><Icon.External size={14} />Open in new tab</MenuItem>}
                </MenuContent>
              </Menu>
            </div>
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
        {blankPage && (
          <div className="bp-blank">
            <span className="bp-blank-mark" aria-hidden="true"><Mark size={28} /></span>
            <b>New tab</b>
            <span>Type an address in the bar above and press Enter.</span>
            {control && <button type="button" className="btn sm" onClick={() => { setTyped(""); addrEl.current?.focus(); }}>Type an address</button>}
          </div>
        )}
        <div ref={screenEl} className={cx("bp-screen", annotating && "picking", mine && "is-mine", !mine && control && open && "can-take")} hidden={!open} style={{ width: dw, height: dh }}
          onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerMove={onPointerMove}
          onContextMenu={(e) => { if (mine) e.preventDefault(); }}>
          <canvas ref={canvas} role="img" aria-label={`Live view: ${page.title || "the assistant's browser"}`} />
          {mine && (
            <textarea ref={keys} className="bp-keys" aria-label="Your typing goes to the page" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
              onKeyDown={onKeyDown} onInput={onInput} onCompositionEnd={onCompositionEnd}
              onPaste={(e) => { const t = e.clipboardData.getData("text/plain"); e.preventDefault(); if (t) send({ type: "text", text: t.slice(0, 2000) }); }} />
          )}
          {ringBox && <div className={cx("bp-ring", ring && "on")} style={ringBox} />}
          {pulse && !mine && pulse.tab === screen.active && <span key={pulse.n} className="bp-ripple" style={{
            left: (pulse.px ?? pulse.x + pulse.w / 2) * fit, top: (pulse.py ?? pulse.y + pulse.h / 2) * fit,
            animationDelay: `${pulse.dur ?? 520}ms`,
          }} aria-hidden="true" />}
          <div ref={cursorEl} className={cx("bp-cursor", !mine && !annotating && (showPointer || actionLabel) && "on")} aria-hidden="true">
            <AgentPointer text={pointerText} />
          </div>

          {open && link === "lost" && (
            <div className="bp-reconnect-overlay" role="status" aria-live="polite">
              <div className="bp-reconnect-card">
                <span className="bp-reconnect-logo"><Mark /></span>
                <div className="bp-dots" aria-hidden="true"><span /><span /><span /></div>
                <div className="bp-reconnect-text">Waiting for connection…</div>
              </div>
            </div>
          )}
          {annotations.map((a) => (
            <div key={a.id} className="bp-pin-box" style={{ left: a.el.box.x * fit, top: a.el.box.y * fit, width: Math.max(12, a.el.box.w * fit), height: Math.max(12, a.el.box.h * fit) }}>
              <span className="bp-pin-num">{a.n}</span>
            </div>
          ))}
          {inspecting && Object.keys(diffs).length > 0 && (
            <div className="bp-local-proof" style={{ left: inspecting.box.x * fit, top: inspecting.box.y * fit,
              width: inspecting.box.w * fit, height: inspecting.box.h * fit, backgroundColor: backdrop }}>
              <div style={{ transform: `scale(${fit})`, width: inspecting.box.w, minHeight: inspecting.box.h,
                color: annEdits.color, backgroundColor: annEdits.backgroundColor, opacity: annEdits.opacity,
                fontFamily: annEdits.fontFamily, fontWeight: inspecting.styles.fontWeight, fontSize: annEdits.fontSize }}>
                {annEdits.text}
              </div>
            </div>
          )}
          {inspecting && (
            <div className="bp-inspect-box" style={{ left: inspecting.box.x * fit, top: inspecting.box.y * fit, width: Math.max(12, inspecting.box.w * fit), height: Math.max(12, inspecting.box.h * fit) }}>
              <span className="bp-pin-num">+</span>
            </div>
          )}
        </div>
        {inspecting && (
          <div
            className={cx("bp-annotate-pop", propsOpen && "expanded")}
            style={{
              left: clamp((box.w - dw) / 2 + inspecting.box.x * fit, 12, Math.max(12, box.w - (propsOpen ? 352 : 312))),
              top: above ? undefined : popOffset,
              bottom: above ? popOffset : undefined,
              maxHeight: box.h - popOffset - 8,
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="bp-ann-head">
              <button type="button" className={cx("ghost-icon xs", propsOpen && "on")} title="Edit element properties" aria-label="Edit element properties" onClick={() => setPropsOpen((v) => !v)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" /></svg>
              </button>
              <input
                aria-label="Element comment" className="bp-ann-input"
                autoFocus
                value={annComment}
                onChange={(e) => setAnnComment(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); confirmAnnotation(); } else if (e.key === "Escape") cancelAnnotation(); }}
                placeholder={propsOpen ? "Describe these changes…" : "Add a comment…"}
              />
              <button type="button" className="ghost-icon xs" aria-label="Cancel comment" title="Cancel comment" onClick={cancelAnnotation}><Icon.Close size={15} /></button>
              {!propsOpen && (
                <button type="button" className="bp-ann-ok" aria-label="Confirm comment" onClick={confirmAnnotation}><Icon.Check size={13} /></button>
              )}
            </div>
            {propsOpen && (
              <div className="bp-ann-props">
                <div className="bp-ann-tag mono">&lt;{inspecting.tag}&gt; · Local preview</div>
                <label className="bp-prop-row"><span>Text</span><input className="input sm" value={annEdits.text} onChange={(e) => setAnnEdits((p) => ({ ...p, text: e.target.value }))} /></label>
                <label className="bp-prop-row"><span>Text color</span><span className="bp-color-wrap"><input type="color" value={toHexColor(annEdits.color)} onChange={(e) => setAnnEdits((p) => ({ ...p, color: e.target.value }))} /><input className="input sm mono" value={annEdits.color} onChange={(e) => setAnnEdits((p) => ({ ...p, color: e.target.value }))} /></span></label>
                <label className="bp-prop-row"><span>Background</span><span className="bp-color-wrap"><input type="color" value={toHexColor(annEdits.backgroundColor)} onChange={(e) => setAnnEdits((p) => ({ ...p, backgroundColor: e.target.value }))} /><input className="input sm mono" value={annEdits.backgroundColor} onChange={(e) => setAnnEdits((p) => ({ ...p, backgroundColor: e.target.value }))} /></span></label>
                <label className="bp-prop-row"><span>Opacity</span><input className="input sm mono" value={annEdits.opacity} onChange={(e) => setAnnEdits((p) => ({ ...p, opacity: e.target.value }))} /></label>
                <label className="bp-prop-row"><span>Font</span><input className="input sm" value={annEdits.fontFamily} onChange={(e) => setAnnEdits((p) => ({ ...p, fontFamily: e.target.value }))} /></label>
                <label className="bp-prop-row"><span>Font size</span><input className="input sm mono" value={annEdits.fontSize} onChange={(e) => setAnnEdits((p) => ({ ...p, fontSize: e.target.value }))} /></label>
                <div className="bp-ann-foot">
                  <button type="button" className="btn sm ghost" onClick={cancelAnnotation}>Cancel</button>
                  <button type="button" className="bp-ann-ok" aria-label="Confirm changes" onClick={confirmAnnotation}><Icon.Check size={13} /></button>
                </div>
              </div>
            )}
          </div>
        )}
        {(offline || link === "lost" || (open && link === "gone") || page.url.startsWith("chrome-error:")) &&
          <ConnectionNotice detail={offline ? "Check your internet connection." : link === "lost" ? "Reconnecting to the browser…" : "The page is unavailable."}
            retry={() => page.url.startsWith("chrome-error:") && control ? asPerson({ type: "nav", action: "reload" }) : setAttempt(n => n + 1)} />}
        {empty && <div className="bp-empty">{empty}</div>}

        {open && annotating && (
          <div className="bp-pill bp-ann-bar" role="status">
            <span className="bp-live"><Icon.Cursor size={12} /> Annotating{annotations.length > 0 && <span className="num"> · {annotations.length}</span>}</span>
            {annotations.length > 0 && (
              <>
                <span className="bp-sep" />
                <button type="button" className="ghost-icon xs" title="Clear annotations" aria-label="Clear annotations" onClick={() => setAnnotations([])}><Icon.Trash size={13} /></button>
                <button type="button" className="btn xs primary bp-ctrl-btn" onClick={sendAllAnnotations}>Send</button>
              </>
            )}
            <button type="button" className="ghost-icon xs" title="Exit annotate mode" aria-label="Exit annotate mode" onClick={() => { setAnnotating(false); setInspecting(null); setPropsOpen(false); }}><Icon.Close size={13} /></button>
          </div>
        )}

        {open && !annotating && (
          <div className="bp-pill" role="status">
            <span className={cx("bp-live", link === "lost" && "lost")}>
              <span className="bp-live-dot" />
              {link === "lost" ? "Reconnecting…" : <>Live{lag !== null && <> · <span className="num">{lag}</span>ms</>}</>}
            </span>
            <span className="bp-sep" />
            <span className={cx("bp-who", mine ? "mine" : signedOut ? "warn" : busy ? "busy" : waiting ? "wait" : "")}>
              {mine ? "You have control" : signedOut ? (phase || "Sign-in needed") : waiting ? "Waiting in chat" : busy ? (phase || (here && label ? here.label : "Working…")) : (phase || "Idle")}
            </span>
            {control && (
              <>
                <span className="bp-sep" />
                {mine
                  ? <Tip content="The assistant reads the page as you left it, then carries on."><button type="button" className="btn xs primary bp-ctrl-btn" onClick={() => takeOver(false)}><Icon.Check size={12} /> Return to agent</button></Tip>
                  : <button ref={takeBtn} type="button" className="btn xs bp-ctrl-btn" onClick={() => takeOver(true)}><Icon.Cursor size={12} /> Take control</button>}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
