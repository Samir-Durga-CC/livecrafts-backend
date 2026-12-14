import { useEffect, useRef, useState } from "react";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { api } from "../api";
import { Icon } from "../icons";
import { Tip, cx, toast } from "../components/ui";
import type { Device, ElementComment } from "./layout";

const WIDTH: Record<Device, number> = { desktop: 1366, tablet: 820, mobile: 390 };
const DEVICE_LABEL: Record<Device, string> = { desktop: "Desktop", tablet: "Tablet", mobile: "Phone" };
const DEVICE_ICON = { desktop: Icon.Monitor, tablet: Icon.Tablet, mobile: Icon.Phone } as const;

const withBust = (url: string, n: number) => { try { const u = new URL(url); u.searchParams.set("lcv", String(n)); return u.href; } catch { return url; } };

/**
 * The site, framed at a real device width and scaled to fit, under one strip of browser controls: back, forward,
 * reload, the address, open in a new tab, Comment, the device and view, the layout and more.
 *
 * Comment mode swaps the live frame for a full-page picture of the same page (the backend's browser takes it, with
 * where every heading, text, button, image and Elementor widget sits). Hovering outlines the element under the
 * pointer; a click numbers it and asks what should change. The comments go with the next message, together.
 */
export function PreviewPane({ siteUrl, siteId, pageUrl, reloadKey, navigate, device, onDevice, comments, onComment, onRemoveComment,
  commenting, onCommenting, browserOnly, onToggleBrowserOnly, onPage, onOpenAdmin }: {
  siteUrl?: string; siteId?: string; pageUrl?: string; reloadKey: number; navigate?: { url: string; n: number };
  device: Device; onDevice: (d: Device) => void;
  comments: ElementComment[];
  onComment: (c: Omit<ElementComment, "n">, n?: number) => void;
  onRemoveComment: (n: number) => void;
  commenting: boolean; onCommenting: (on: boolean) => void;
  browserOnly: boolean; onToggleBrowserOnly: () => void;
  /** The page on screen changed (for the chat's context and the Health tab). */
  onPage?: (url: string) => void;
  onOpenAdmin?: () => void;
}) {
  const origin = siteUrl ? siteUrl.replace(/\/+$/, "") : "";
  const [hist, setHist] = useState<{ list: string[]; at: number }>({ list: ["/"], at: 0 });
  const path = hist.list[hist.at] ?? "/";
  const [draftPath, setDraftPath] = useState(path);
  const [stamp, setStamp] = useState(Date.now());
  const [loading, setLoading] = useState(true);
  const [flash, setFlash] = useState(false);
  const [view, setView] = useState<"draft" | "live">(() => (localStorage.getItem("lc_view") as "draft" | "live") || "draft");
  const [token, setToken] = useState<{ value: string; param: string; at: number } | null>(null);
  const [tokenErr, setTokenErr] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(600);
  const [boxH, setBoxH] = useState(600);

  const go = (p: string) => {
    const clean = p.startsWith("/") ? p : "/" + p;
    setHist((h) => (h.list[h.at] === clean ? h : { list: [...h.list.slice(0, h.at + 1), clean], at: h.at + 1 }));
    setStamp(Date.now());
  };
  useEffect(() => { setDraftPath(path); }, [path]);
  // Start on the page the person came from, else the home page; a new site starts a new history.
  useEffect(() => {
    const start = pageUrl && origin && pageUrl.startsWith(origin) ? pageUrl.slice(origin.length) || "/" : "/";
    setHist({ list: [start], at: 0 });
  }, [origin]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!navigate || !origin || !navigate.url.startsWith(origin)) return;
    go(navigate.url.slice(origin.length) || "/");
  }, [navigate, origin]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { try { localStorage.setItem("lc_view", view); } catch { /* ignore */ } }, [view]);
  useEffect(() => {
    if (view !== "draft" || !siteId) return;
    if (token && Date.now() - token.at < 7 * 60_000) return;
    let off = false;
    api.previewToken(siteId).then((t) => { if (!off) { setToken({ value: t.token, param: t.param || "lc_preview", at: Date.now() }); setTokenErr(""); } })
      .catch((e) => { if (!off) { setTokenErr(String(e.message)); setToken(null); } });
    return () => { off = true; };
  }, [view, siteId, stamp, token]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    setStamp(Date.now()); setFlash(true);
    const t = setTimeout(() => setFlash(false), 2600);
    return () => clearTimeout(t);
  }, [reloadKey]);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => { setBoxW(el.clientWidth); setBoxH(el.clientHeight); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [origin]);

  const full = origin + path;
  useEffect(() => { if (origin) onPage?.(full); }, [full]); // eslint-disable-line react-hooks/exhaustive-deps
  const draftReady = view === "live" || !siteId || !!token || !!tokenErr;
  const withToken = (u: string) => { if (view !== "draft" || !token) return u; try { const x = new URL(u); x.searchParams.set(token.param, token.value); return x.href; } catch { return u; } };
  const src = draftReady ? withToken(withBust(full, stamp)) : "about:blank";
  useEffect(() => { setLoading(true); }, [stamp, device]);

  if (!origin) {
    return <div className="pv2-empty"><span className="viewfinder"><Icon.Eye size={22} /></span><b>No site yet</b><p>Connect a site to see it here.</p></div>;
  }
  const w = WIDTH[device];
  const scale = Math.min(1, boxW / w);
  const DevIcon = DEVICE_ICON[device];
  const host = origin.replace(/^https?:\/\//, "");
  const pageComments = comments.filter((c) => c.url === full && c.device === device);
  const back = () => { setHist((h) => ({ ...h, at: Math.max(0, h.at - 1) })); setStamp(Date.now()); };
  const forward = () => { setHist((h) => ({ ...h, at: Math.min(h.list.length - 1, h.at + 1) })); setStamp(Date.now()); };
  const openTab = () => window.open(src === "about:blank" ? full : src, "_blank", "noopener");
  // A narrow panel keeps only the address; everything else goes into one menu.
  const compact = boxW < 520;

  const deviceAndView = (
    <>
      <MenuGroup>
        <MenuGroupLabel>Device</MenuGroupLabel>
        <MenuRadioGroup value={device} onValueChange={(v) => onDevice(v as Device)}>
          {(Object.keys(WIDTH) as Device[]).map((d) => { const I = DEVICE_ICON[d]; return <MenuRadioItem key={d} value={d}><I size={15} />{DEVICE_LABEL[d]} <span className="menu-aside num">{WIDTH[d]}px</span><MenuItemIndicator /></MenuRadioItem>; })}
        </MenuRadioGroup>
      </MenuGroup>
      <MenuSeparator />
      <MenuGroup>
        <MenuGroupLabel>View</MenuGroupLabel>
        <MenuRadioGroup value={view} onValueChange={(v) => setView(v as "draft" | "live")}>
          <MenuRadioItem value="draft"><Icon.Edit size={15} />Draft, with your changes<MenuItemIndicator /></MenuRadioItem>
          <MenuRadioItem value="live"><Icon.Globe size={15} />Live, what visitors see<MenuItemIndicator /></MenuRadioItem>
        </MenuRadioGroup>
      </MenuGroup>
    </>
  );
  const moreItems = (
    <>
      <MenuItem onSelect={() => { void navigator.clipboard?.writeText(full).then(() => toast("Address copied")); }}><Icon.Copy size={15} />Copy page address</MenuItem>
      <MenuItem onSelect={() => go("/")}><Icon.Home size={15} />Home page</MenuItem>
      <MenuItem onSelect={() => { if (onOpenAdmin) onOpenAdmin(); else window.open(origin + "/wp-admin/", "_blank", "noopener"); }}><Icon.External size={15} />Open wp-admin</MenuItem>
    </>
  );

  const compactStrip = (
        <div className="strip compact" role="toolbar" aria-label="Browser controls">
          <form className="strip-url" onSubmit={(e) => { e.preventDefault(); go(draftPath.trim() || "/"); }}>
            <span className={cx("strip-view", view)} title={view === "draft" ? "Draft view: your unpublished changes" : "Live: what visitors see"}>{view === "draft" ? "Draft" : "Live"}</span>
            <input value={draftPath} onChange={(e) => setDraftPath(e.target.value)} spellCheck={false} aria-label="Page address" />
          </form>
          <Tip content={commenting ? "Stop commenting (C)" : "Comment on an element (C)"}>
            <button type="button" className={cx("strip-btn", commenting && "on")} aria-pressed={commenting} aria-label="Comment on an element" onClick={() => onCommenting(!commenting)}>
              <Icon.Cursor size={16} />{pageComments.length > 0 && <span className="strip-count num">{pageComments.length}</span>}
            </button>
          </Tip>
          <Menu>
            <Tip content="Browser controls menu"><MenuTrigger className="strip-btn" aria-label="Browser controls menu"><Icon.Menu size={17} /></MenuTrigger></Tip>
            <MenuContent side="bottom" align="end" sideOffset={6}>
              <MenuItem disabled={hist.at === 0} onSelect={back}><Icon.ChevronLeft size={15} />Back</MenuItem>
              <MenuItem disabled={hist.at >= hist.list.length - 1} onSelect={forward}><Icon.ChevronRight size={15} />Forward</MenuItem>
              <MenuItem onSelect={() => setStamp(Date.now())}><Icon.Retry size={15} />Reload</MenuItem>
              <MenuItem onSelect={openTab}><Icon.External size={15} />Open in a new tab</MenuItem>
              <MenuItem onSelect={() => onCommenting(!commenting)}><Icon.Cursor size={15} />{commenting ? "Stop commenting" : "Comment on an element"}</MenuItem>
              <MenuItem onSelect={onToggleBrowserOnly}><Icon.Sidebar size={15} />{browserOnly ? "Show the chat" : "Browser only"}</MenuItem>
              <MenuSeparator />
              {deviceAndView}
              <MenuSeparator />
              {moreItems}
            </MenuContent>
          </Menu>
        </div>
  );

  return (
    <div className="pv2">
      {compact ? compactStrip : <div className="strip" role="toolbar" aria-label="Browser controls">
        <Tip content="Back"><button type="button" className="strip-btn" aria-label="Back" disabled={hist.at === 0} onClick={back}><Icon.ChevronLeft size={17} /></button></Tip>
        <Tip content="Forward"><button type="button" className="strip-btn" aria-label="Forward" disabled={hist.at >= hist.list.length - 1} onClick={forward}><Icon.ChevronRight size={17} /></button></Tip>
        <Tip content="Reload"><button type="button" className="strip-btn" aria-label="Reload" onClick={() => setStamp(Date.now())}><Icon.Retry size={15} /></button></Tip>
        <form className="strip-url" onSubmit={(e) => { e.preventDefault(); go(draftPath.trim() || "/"); }}>
          <span className="strip-host" title={view === "draft" ? "Draft view: your unpublished changes" : "Live: what visitors see"}>
            <span className={cx("strip-view", view)}>{view === "draft" ? "Draft" : "Live"}</span>{host}
          </span>
          <input value={draftPath} onChange={(e) => setDraftPath(e.target.value)} spellCheck={false} aria-label="Page address" />
          <Tip content="Open in a new tab"><button type="button" className="strip-in" aria-label="Open in a new tab" onClick={openTab}><Icon.External size={14} /></button></Tip>
        </form>
        <Tip content={commenting ? "Stop commenting (C)" : "Comment on an element (C)"}>
          <button type="button" className={cx("strip-btn", commenting && "on")} aria-pressed={commenting} aria-label="Comment on an element" onClick={() => onCommenting(!commenting)}>
            <Icon.Cursor size={16} />{pageComments.length > 0 && <span className="strip-count num">{pageComments.length}</span>}
          </button>
        </Tip>
        <Menu>
          <Tip content={`${DEVICE_LABEL[device]}, ${view === "draft" ? "draft" : "live"}`}><MenuTrigger className="strip-btn" aria-label="Device and view"><DevIcon size={16} /></MenuTrigger></Tip>
          <MenuContent side="bottom" align="end" sideOffset={6}>{deviceAndView}</MenuContent>
        </Menu>
        <Tip content={browserOnly ? "Show the chat" : "Browser only"}>
          <button type="button" className={cx("strip-btn", browserOnly && "on")} aria-pressed={browserOnly} aria-label={browserOnly ? "Show the chat" : "Browser only"} onClick={onToggleBrowserOnly}><Icon.Sidebar size={16} /></button>
        </Tip>
        <Menu>
          <Tip content="More options"><MenuTrigger className="strip-btn" aria-label="More"><Icon.More size={16} /></MenuTrigger></Tip>
          <MenuContent side="bottom" align="end" sideOffset={6}>{moreItems}</MenuContent>
        </Menu>
      </div>}

      {flash && !commenting && <div className="pv2-flash" role="status"><Icon.Check size={13} /> Change applied, preview reloaded</div>}
      {tokenErr && view === "draft" && !commenting && <div className="pv2-note" role="status"><Icon.Info size={13} /> The draft view needs Livecrafts 0.10 or newer; showing the live page.</div>}

      <div className="pv2-stage" ref={box}>
        {commenting && siteId ? (
          <CommentLayer siteId={siteId} url={full} device={device} view={view} width={w} height={boxH / scale} scale={scale} stamp={stamp}
            comments={pageComments} onComment={onComment} onDone={() => onCommenting(false)} />
        ) : (
          <>
            <div className="pv2-frame" style={{ width: w, height: boxH / scale, transform: `translateX(-50%) scale(${scale})` }}>
              <iframe key={src} src={src} title={`${host} preview`} onLoad={() => {
                setLoading(false);
                if (siteId) {
                  const k = `${siteId}|${full}|${view}|${stamp}`;
                  if (!htmlCache.has(k)) void api.previewHtml(siteId, { url: full, view }).then((r) => htmlCache.set(k, r.html)).catch(() => {});
                }
              }} />
            </div>
            {loading && <div className="pv2-loading" role="status"><span className="spin" /> Loading {host}{path === "/" ? "" : path}</div>}
          </>
        )}
      </div>
    </div>
  );
}

const htmlCache = new Map<string, string>();

function CommentLayer({ siteId, url, device, view, width, height, scale, stamp, comments, onComment, onDone }: {
  siteId: string; url: string; device: Device; view: "draft" | "live"; width: number; height: number; scale: number; stamp: number;
  comments: ElementComment[]; onComment: (c: Omit<ElementComment, "n">, n?: number) => void; onDone: () => void;
}) {
  const key = `${siteId}|${url}|${view}|${stamp}`;
  const [html, setHtml] = useState(() => htmlCache.get(key) ?? "");
  const [err, setErr] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const cached = htmlCache.get(key);
    if (cached && attempt === 0) { setHtml(cached); setErr(""); return; }
    let off = false;
    setErr("");
    api.previewHtml(siteId, { url, view })
      .then((r) => {
        if (off) return;
        htmlCache.set(key, r.html);
        setHtml(r.html);
      })
      .catch((e) => { if (!off) setErr((e as Error).message); });
    return () => { off = true; };
  }, [key, siteId, url, view, attempt]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onDone(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onDone]);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data;
      if (!d || d.type !== "lc-element-picked") return;
      onComment({
        text: "",
        url,
        device,
        label: String(d.label || "Element"),
        selector: String(d.selector || ""),
        snippet: typeof d.snippet === "string" ? d.snippet : undefined,
        elementor: d.elementor,
        screenshotId: "",
        box: d.box && typeof d.box.x === "number" ? d.box : { x: 0, y: 0, w: 0, h: 0 },
      });
      requestAnimationFrame(() => {
        document.querySelector<HTMLTextAreaElement>(".ws-chat .composer textarea, .ws-float .composer textarea")?.focus();
      });
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [url, device, onComment]);

  if (err) {
    return (
      <div className="pv2-empty" role="alert">
        <span className="viewfinder"><Icon.Alert size={22} /></span>
        <b>Could not open element picker</b>
        <p>{err}</p>
        <div className="row-gap">
          <button type="button" className="btn sm" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
          <button type="button" className="btn ghost sm" onClick={onDone}>Back to the page</button>
        </div>
      </div>
    );
  }

  return (
    <div className="cm">
      <div className="cm-bar" role="status">
        <Icon.Cursor size={14} />
        <span className="grow">{comments.length ? `${comments.length} element${comments.length === 1 ? "" : "s"} added to your message box. Type your request and press Send.` : "Click any element on the page to add it to your message."}</span>
        <button type="button" className="btn sm" onClick={onDone}>Done</button>
      </div>
      <div className="pv2-stage" style={{ flex: 1, position: "relative" }}>
        {html ? (
          <div className="pv2-frame" style={{ width, height, transform: `translateX(-50%) scale(${scale})` }}>
            <iframe key={key} srcDoc={html} title="Comment on page" sandbox="allow-scripts allow-same-origin" />
          </div>
        ) : (
          <div className="pv2-loading" role="status"><span className="spin" /> Loading element picker…</div>
        )}
      </div>
    </div>
  );
}
