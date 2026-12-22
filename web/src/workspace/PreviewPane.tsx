import { useContext } from "react";
import { PreviewSite, needsGuest, guestUrl, openExternal } from "./guest";
import { FramePointer, type AgentFrame } from "./AgentPointer";
import { ConnectionNotice, useOffline } from "./ConnectionNotice";
import { useEffect, useRef, useState } from "react";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { api, fileUrl, previewFrame } from "../api";
import { Icon, Lu } from "../icons";
import { Tip, cx, toast } from "../components/ui";
import type { UploadedFile } from "../types";
import { PageInspector } from "./PageInspector";
import { BrowserTabs } from "./BrowserTabs";
import type { Device, ElementComment } from "./layout";

const WIDTH: Record<Device, number> = { desktop: 1366, tablet: 820, mobile: 390 };
const DEVICE_LABEL: Record<Device, string> = { desktop: "Desktop", tablet: "Tablet", mobile: "Phone" };
const DEVICE_ICON = { desktop: Icon.Monitor, tablet: Icon.Tablet, mobile: Icon.Phone } as const;

const withBust = (url: string, n: number) => { try { const u = new URL(url); u.searchParams.set("lcv", String(n)); return u.href; } catch { return url; } };

/**
 * The site, framed at a real device width and scaled to fit, under one strip of browser controls: back, forward,
 * reload, the address, open in a new tab, Comment, the device and view, the layout and more.
 *
 * Comment mode uses a sandboxed HTML copy. Proposed changes go with the next chat message.
 */
export function PreviewPane({ siteUrl, siteId, pageUrl, reloadKey, agentFrame, navigate, device, onDevice, comments, onComment, onRemoveComment,
  commenting, onCommenting, browserOnly, onToggleBrowserOnly, onPage, onOpenAdmin, onAttachScreenshot, onBrowse }: {
  agentFrame?: AgentFrame;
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
  onAttachScreenshot?: (file: UploadedFile, previewUrl: string) => void;
  /**
   * Open a real browser tab (the Browser tab's live browser): + gives a blank one, ready to type an address, and an
   * address of another website (google.com) opens there - the preview itself only shows this site.
   */
  onBrowse?: (url: string) => void;
}) {
  const site = useContext(PreviewSite);
  const origin = siteUrl ? siteUrl.replace(/\/+$/, "") : "";
  const [tabs, setTabs] = useState([{ id: 1, list: ["/"], at: 0 }]);
  const [active, setActive] = useState(1);
  const nextId = useRef(1);
  const hist = tabs.find((t) => t.id === active) ?? tabs[0];
  const setHist = (update: (h: typeof hist) => { list: string[]; at: number }) =>
    setTabs((all) => all.map((t) => t.id === active ? { ...t, ...update(t) } : t));
  const [fitPanel, setFitPanel] = useState(device === "desktop");
  const [capturing, setCapturing] = useState(false);
  const [hideTabs, setHideTabs] = useState(false);
  const selectTab = (id: number) => {
    setActive(id);
    const selected = tabs.find((t) => t.id === id);
    setDraftPath(selected ? selected.list[selected.at] : "/");
    setStamp(Date.now());
    onCommenting(false);
  };
  const address = useRef<HTMLInputElement>(null);
  const newTab = () => {
    const id = ++nextId.current;
    setTabs((all) => [...all, { id, list: [""], at: 0 }]);
    setHideTabs(false);
    selectTab(id);
    setDraftPath("");
    requestAnimationFrame(() => address.current?.focus());
  };
  const closeTab = (id: number) => {
    const next = tabs.filter((t) => t.id !== id);
    if (!next.length) return;
    if (id === active) selectTab(next[Math.min(next.length - 1, tabs.findIndex((t) => t.id === id))].id);
    setTabs(next);
  };
  const path = hist.list[hist.at] ?? "/";
  const [draftPath, setDraftPath] = useState(path);
  const [stamp, setStamp] = useState(Date.now());
  const [loadedSrc, setLoadedSrc] = useState("");
  const [shot, setShot] = useState<AgentFrame & { src: string }>();
  const [dismissed, setDismissed] = useState("");
  const frameId = path && !commenting && agentFrame?.id !== dismissed ? agentFrame?.id : undefined;
  useEffect(() => {
    if (!frameId || !agentFrame) { setShot(undefined); return; }
    const controller = new AbortController();
    void previewFrame(frameId, controller.signal).then(blob => {
      if (!controller.signal.aborted) setShot({ ...agentFrame, src: URL.createObjectURL(blob) });
    }).catch(() => { if (!controller.signal.aborted) setShot(undefined); });
    return () => controller.abort();
  }, [frameId, agentFrame]);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.src); }, [shot]);
  const [view, setView] = useState<"draft" | "live">(() => (localStorage.getItem("lc_view") as "draft" | "live") || "draft");
  const [token, setToken] = useState<{ value: string; param: string; base?: string; at: number } | null>(null);
  const [tokenErr, setTokenErr] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(600);
  const [boxH, setBoxH] = useState(600);

  const go = (p: string) => {
    // Another website ("google.com", "https://example.org/x"): a real browser tab, when there is one to open.
    if (onBrowse && !p.startsWith("/") && !/^https?:/i.test(p) && /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#].*)?$/.test(p)) { onBrowse(`https://${p}`); return; }
    if (/^https?:/i.test(p)) {
      try {
        const address = new URL(p);
        if (address.origin !== new URL(origin).origin) { if (onBrowse) { onBrowse(address.href); return; } toast.error("Enter an address on this site."); return; }
        const root = new URL(origin).pathname.replace(/\/+$/, "");
        if (root && address.pathname !== root && !address.pathname.startsWith(root + "/")) {
          onBrowse?.(address.href);
          return;
        }
        p = (address.pathname.slice(root.length) || "/") + address.search + address.hash;
      } catch { toast.error("Check the page address."); return; }
    }
    const clean = p.startsWith("/") ? p : "/" + p;
    setDraftPath(clean);
    setHist((h) => (h.list[h.at] === clean ? h : { list: [...h.list.slice(0, h.at + 1), clean], at: h.at + 1 }));
    setStamp(Date.now());
  };
  useEffect(() => { setDraftPath(path); }, [path]);
  // Start on the page the person came from, else the home page; a new site starts a new history.
  useEffect(() => {
    const start = pageUrl && origin && pageUrl.startsWith(origin) ? pageUrl.slice(origin.length) || "/" : "/";
    setTabs([{ id: 1, list: [start], at: 0 }]); setActive(1);
  }, [origin]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!navigate || !origin || !(navigate.url === origin || navigate.url.startsWith(origin + "/") || navigate.url.startsWith(origin + "?") || navigate.url.startsWith(origin + "#"))) return;
    if (needsGuest(site, navigate.url)) setView("draft");
    go(navigate.url);
  }, [navigate, origin]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { try { localStorage.setItem("lc_view", view); } catch { /* ignore */ } }, [view]);
  useEffect(() => {
    if (view !== "draft" || !siteId) return;
    if (token && Date.now() - token.at < 7 * 60_000) return;
    let off = false;
    api.previewToken(siteId).then((t) => { if (!off) { setToken({ value: t.token, param: t.param || "lc_preview", base: t.base, at: Date.now() }); setTokenErr(""); } })
      .catch((e) => { if (!off) { setTokenErr(String(e.message)); setToken(null); } });
    return () => { off = true; };
  }, [view, siteId, stamp, token]);
  const previousReload = useRef(reloadKey);
  useEffect(() => {
    if (previousReload.current === reloadKey) return;
    const timer = setTimeout(() => { previousReload.current = reloadKey; setStamp(Date.now()); }, 450);
    return () => clearTimeout(timer);
  }, [reloadKey]);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => { setBoxW(el.clientWidth); setBoxH(el.clientHeight); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [origin]);

  const requested = origin + path;
  const resolve = !!path && needsGuest(site, requested) && (view === "draft" || path !== "/");
  const key = JSON.stringify([siteId, requested, stamp]);
  const [guest, setGuest] = useState<{ key: string; url?: string }>();
  useEffect(() => {
    if (!resolve || !site) return;
    let active = true;
    void guestUrl(site, requested).then(url => {
      if (active) setGuest({ key, url });
    }, () => { if (active) setGuest({ key }); });
    return () => { active = false; };
  }, [resolve, key]);
  const ready = !resolve || (guest?.key === key && !!guest.url);
  const full = resolve && guest?.key === key && guest.url ? guest.url : requested;
  useEffect(() => {
    if (!origin || !path || !ready) return;
    const address = new URL(resolve ? full : requested);
    address.searchParams.delete("lc_page_view");
    onPage?.(address.href);
  }, [full, ready, resolve]); // eslint-disable-line react-hooks/exhaustive-deps
  const draftReady = ready && (resolve || view === "live" || !siteId || !!token || !!tokenErr);
  const withToken = (u: string) => { if (view !== "draft" || !token) return u; if (token.base) return new URL(token.base + u.slice(origin.length).replace(/^\//, ""), location.origin).href; try { const x = new URL(u); x.searchParams.set(token.param, token.value); return x.href; } catch { return u; } };
  const src = draftReady ? (resolve ? full : withToken(withBust(full, stamp))) : "about:blank";
  const loading = loadedSrc !== src;
  const offline = useOffline();
  const [failedSrc, setFailedSrc] = useState("");
  const wasOffline = useRef(offline);
  useEffect(() => {
    if (wasOffline.current && !offline) setStamp(Date.now());
    wasOffline.current = offline;
  }, [offline]);
  useEffect(() => {
    if (!origin || !path || !draftReady || commenting || offline) return;
    if (loading) {
      const timer = window.setTimeout(() => setFailedSrc(src), 18000);
      return () => clearTimeout(timer);
    }
    // Cross-origin iframe load fires even on network errors. Reuse the
    // inspector's existing page fetch to check reachability.
    const key = `${siteId}|${full}|${view}|${stamp}`;
    if (!siteId || htmlCache.has(key)) return;
    let stale = false;
    void api.previewHtml(siteId, { url: full, view }).then(r => {
      if (!stale) htmlCache.set(key, r.html);
    }).catch(e => {
      if (!stale && (!e.status || e.status >= 500)) setFailedSrc(src);
    });
    return () => { stale = true; };
  }, [src, siteId, full, origin, view, stamp, loading, commenting, offline, draftReady]);

  if (!origin) {
    return <div className="pv2-empty"><span className="viewfinder"><Icon.Eye size={22} /></span><b>No site yet</b><p>Connect a site to see it here.</p></div>;
  }
  const w = fitPanel && device === "desktop" ? Math.max(1, boxW) : WIDTH[device];
  const scale = Math.min(1, Math.max(1, boxW) / w);
  const host = origin.replace(/^https?:\/\//, "");
  const pageComments = comments.filter((c) => c.url === full && c.device === device);
  const back = () => { setHist((h) => ({ ...h, at: Math.max(0, h.at - 1) })); setStamp(Date.now()); };
  const forward = () => { setHist((h) => ({ ...h, at: Math.min(h.list.length - 1, h.at + 1) })); setStamp(Date.now()); };
  const openTab = () => openExternal(site, shot?.url ?? requested);
  const capturePreview = async () => {
    if (!siteId || capturing || !onAttachScreenshot) return;
    setCapturing(true);
    try {
      const r = await api.snapshot(siteId, { url: full, device, view });
      const res = await fetch(await fileUrl(r.screenshotId));
      const blob = await res.blob();
      const f = new File([blob], `preview-${Date.now()}.jpg`, { type: blob.type || "image/jpeg" });
      const uploaded = await api.uploadFile(f);
      onAttachScreenshot(uploaded, URL.createObjectURL(blob));
      toast.success("Screenshot added to chat");
    } catch (e) {
      toast.error((e as Error).message || "Could not capture screenshot");
    } finally {
      setCapturing(false);
    }
  };

  const deviceAndView = (
    <>
      <MenuGroup>
        <MenuGroupLabel>Device</MenuGroupLabel>
        <MenuRadioGroup value={fitPanel && device === "desktop" ? "fit" : device} onValueChange={(v) => {
          setFitPanel(v === "fit"); onDevice(v === "fit" ? "desktop" : v as Device);
        }}>
          <MenuRadioItem value="fit"><Icon.Window size={15} />Fit panel<MenuItemIndicator /></MenuRadioItem>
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
      {site?.kind !== "web" && <MenuItem onSelect={() => { if (onOpenAdmin) onOpenAdmin(); else window.open(origin + "/wp-admin/", "_blank", "noopener"); }}><Icon.External size={15} />Open wp-admin</MenuItem>}
    </>
  );

  return (
    <div className="pv2">
      <div className="bp-chrome">
        {!hideTabs && <BrowserTabs active={String(active)} tabs={tabs.map((t) => ({
          id: String(t.id), title: t.list[t.at] === "/" ? host : t.list[t.at] || "New tab"
        }))} onSelect={(id) => selectTab(Number(id))} onClose={tabs.length > 1 ? (id) => closeTab(Number(id)) : undefined}
          onAdd={newTab} onHide={() => setHideTabs(true)} />}
        <div className="bp-topbar" role="toolbar" aria-label="Browser controls">
          <div className="bp-nav">
            <Tip content="Back"><button type="button" className="ghost-icon xs" aria-label="Back" disabled={hist.at === 0} onClick={back}><Icon.NavBack size={14} /></button></Tip>
            <Tip content="Forward"><button type="button" className="ghost-icon xs" aria-label="Forward" disabled={hist.at >= hist.list.length - 1} onClick={forward}><Lu.ArrowRight size={14} /></button></Tip>
            <Tip content="Reload"><button type="button" className="ghost-icon xs" aria-label="Reload" onClick={() => setStamp(Date.now())}><Lu.RefreshCw size={13} /></button></Tip>
          </div>
          <Tip content={commenting ? "Stop commenting (C)" : "Comment on an element (C)"}>
            <button type="button" className={cx("ghost-icon xs bp-ann-btn", commenting && "on")} aria-pressed={commenting} aria-label="Comment on an element" disabled={!path} onClick={() => onCommenting(!commenting)}>
              <Icon.PickElement size={16} />{pageComments.length > 0 && <span className="strip-count num">{pageComments.length}</span>}
            </button>
          </Tip>
          <form className="bp-addr" onSubmit={(e) => { e.preventDefault(); if (draftPath.trim()) go(draftPath.trim()); }}>
            {path && !shot && <><span className={cx("strip-view", view)} title={tokenErr && view === "draft" ? site?.kind === "web" ? "The draft view is not available; showing the live page" : "Draft view needs Livecrafts 0.10+; showing live page" : view === "draft" ? "Draft view: your unpublished changes" : "Live: what visitors see"}>{view === "draft" ? "Draft" : "Live"}</span>
            <span className="pv2-host-inline mono">{host}</span></>}
            <input ref={address} className="mono" placeholder="Enter a website address" value={shot?.url ?? draftPath} onFocus={e => { if (shot) setDismissed(agentFrame?.id ?? ""); e.currentTarget.select(); }} onChange={(e) => setDraftPath(e.target.value)} spellCheck={false} aria-label="Page address" />
          </form>
          <div className="bp-nav">
            <Tip content="Open in browser"><button type="button" className="ghost-icon xs" aria-label="Open in browser" disabled={!shot && !path} onClick={openTab}><Icon.External size={15} /></button></Tip>
            {onAttachScreenshot && siteId && (
              <Tip content="Add screenshot to chat">
                <button type="button" className="ghost-icon xs" aria-label="Add screenshot to chat" disabled={capturing || !path || !!shot} onClick={() => void capturePreview()}>
                  <Icon.Image size={14} />
                </button>
              </Tip>
            )}
            <Menu>
              <MenuTrigger render={<button type="button" className="ghost-icon xs" aria-label="More options" />}><Icon.More size={14} /></MenuTrigger>
              <MenuContent side="bottom" align="end" sideOffset={6}>
                <MenuItem onSelect={newTab}><Icon.Plus size={15} />{onBrowse ? "New tab" : "New preview tab"}</MenuItem>
                <MenuItem onSelect={() => setHideTabs(!hideTabs)}><Icon.Window size={15} />{hideTabs ? "Show tabs" : "Hide tabs"}</MenuItem>
                {path && <MenuItem onSelect={() => { void navigator.clipboard.writeText(shot?.url ?? full).then(() => toast("Address copied"), () => toast.error("Copy failed")); }}><Icon.Copy size={15} />Copy page address</MenuItem>}
                {path && <MenuItem onSelect={openTab}><Icon.External size={15} />Open in browser</MenuItem>}
                <MenuItem onSelect={onToggleBrowserOnly}><Icon.Sidebar size={15} />{browserOnly ? "Show the chat" : "Browser only"}</MenuItem>
                <MenuSeparator />
                {deviceAndView}
                <MenuSeparator />
                {moreItems}
              </MenuContent>
            </Menu>
          </div>
        </div>
      </div>

      <div className="pv2-stage" ref={box}>
        {shot && <button className="pv-agent-frame" type="button" title="Return to interactive preview" onClick={() => setDismissed(agentFrame?.id ?? "")}>
          <img src={shot.src} alt="Agent browser snapshot" />
          <FramePointer key={shot.id} frame={shot} />
        </button>}
        {!path ? <div className="bp-blank"><b>New tab</b><span>Enter a website address above.</span></div> : !ready ? (
          <div className="bp-blank" role="status">{guest?.key === key ? <>
            <b>Draft preview unavailable</b><span>Open a specific saved page or retry when the draft is ready.</span>
            <button type="button" className="btn sm" onClick={() => setStamp(Date.now())}>Retry</button>
          </> : <span>Checking preview…</span>}</div>
        ) : <>
        {(offline || (!commenting && failedSrc === src)) && <ConnectionNotice
          detail={offline ? "Check your internet connection." : "Couldn’t reach " + host + "."}
          retry={() => setStamp(Date.now())} />}
        {commenting && siteId ? (
          <CommentLayer key={JSON.stringify([siteId, full, device, view, stamp])} siteId={siteId} url={full} device={device} view={view} width={w} height={boxH / scale} scale={scale} stamp={stamp}
            comments={pageComments} onComment={onComment} onDone={() => onCommenting(false)} />
        ) : (
          <>
            <div className="pv2-frame" style={{ width: w, height: boxH / scale, transform: `translateX(-50%) scale(${scale})` }}>
              <iframe src={src} title={`${host} preview`} onLoad={() => {
                setLoadedSrc(src);
                setFailedSrc("");
              }} />
            </div>
          </>
        )}
        </>}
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

  return html ? <PageInspector html={html} url={url} device={device} width={width} height={height} scale={scale}
    comments={comments} onComment={onComment} onDone={onDone} /> :
    <div className="pv2-loading" role="status"><span className="spin" /> Loading element picker…</div>;
}
