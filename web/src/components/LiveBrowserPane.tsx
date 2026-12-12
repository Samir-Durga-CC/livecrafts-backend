import { useEffect, useRef, useState } from "react";
import { api, fileUrl } from "../api";
import { Icon } from "../icons";
import type { BrowserFrame } from "../types";
import { Preview } from "./Preview";

export function LiveBrowserPane({
  jobId,
  siteUrl,
  siteId,
  pageUrl,
  reloadKey,
  navigate,
  frames,
  liveSignal,
}: {
  jobId: string;
  siteUrl?: string;
  siteId?: string;
  pageUrl?: string;
  reloadKey: number;
  navigate?: { url: string; n: number };
  frames: BrowserFrame[];
  liveSignal: number;
}) {
  const [subMode, setSubMode] = useState<"live" | "preview">(() => (frames.length ? "live" : "preview"));
  const [selectedIdx, setSelectedIdx] = useState<number>(-1);
  const [imgSrc, setImgSrc] = useState("");
  const [streamSrc, setStreamSrc] = useState("");
  const [streamUrl, setStreamUrl] = useState("");
  const [steelUrl, setSteelUrl] = useState("");
  const [preferSteel, setPreferSteel] = useState(true);
  const [navInput, setNavInput] = useState("");
  const [typeText, setTypeText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [hoverPos, setHoverPos] = useState<{ xPct: number; yPct: number; x: number; y: number } | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  // Switch automatically to the Live browser stream whenever a live action frame arrives.
  useEffect(() => {
    if (liveSignal > 0) {
      setSubMode("live");
      setSelectedIdx(-1);
    }
  }, [liveSignal]);

  const activeFrame = selectedIdx >= 0 && selectedIdx < frames.length ? frames[selectedIdx] : frames.at(-1);

  // Track Steel Live View iframe URL from latest frame or /browser/info.
  useEffect(() => {
    if (activeFrame?.liveViewUrl) {
      setSteelUrl(activeFrame.liveViewUrl);
      return;
    }
    if (!jobId) {
      setSteelUrl("");
      return;
    }
    api.browserInfo(jobId).then((r) => {
      if (r.liveViewUrl) setSteelUrl(r.liveViewUrl);
    }).catch(() => {});
  }, [jobId, activeFrame?.liveViewUrl]);

  // Real-time WebSocket screencast stream (Playwright 1.63 page.screencast ~15fps + cursor/hover animations).
  useEffect(() => {
    setStreamSrc("");
    setStreamUrl("");
    if (!jobId || subMode !== "live") return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}/browser/stream?jobId=${encodeURIComponent(jobId)}`);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === "meta" && msg.liveViewUrl) setSteelUrl(String(msg.liveViewUrl));
        if (msg.type === "frame" && msg.dataBase64) {
          setStreamSrc(`data:image/jpeg;base64,${msg.dataBase64}`);
          if (msg.url) setStreamUrl(String(msg.url));
        }
      } catch { /* ignore malformed frame */ }
    };
    return () => { ws.close(); };
  }, [jobId, subMode]);

  useEffect(() => {
    if (streamUrl && selectedIdx === -1) setNavInput(streamUrl);
    else if (activeFrame?.url) setNavInput(activeFrame.url);
    else if (siteUrl && !navInput) setNavInput(siteUrl.replace(/\/+$/, "") + "/wp-admin/");
  }, [streamUrl, activeFrame?.url, siteUrl, selectedIdx]);

  useEffect(() => {
    if (!activeFrame?.screenshotId) {
      setImgSrc("");
      return;
    }
    let cancelled = false;
    fileUrl(activeFrame.screenshotId)
      .then((u) => { if (!cancelled) setImgSrc(u); })
      .catch(() => { if (!cancelled) setImgSrc(""); });
    return () => { cancelled = true; };
  }, [activeFrame?.screenshotId]);

  const act = async (fn: () => Promise<any>) => {
    if (!jobId || busy) return;
    setBusy(true);
    setErr("");
    try {
      const r = await fn();
      if (r?.liveViewUrl) setSteelUrl(r.liveViewUrl);
      setSelectedIdx(-1);
    } catch (e: any) {
      setErr(String(e?.message ?? e));
    } finally {
      setBusy(false);
    }
  };

  const handleStageClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!jobId || !imgRef.current || busy) return;
    const rect = imgRef.current.getBoundingClientRect();
    const vw = activeFrame?.viewport?.w || 1366;
    const vh = activeFrame?.viewport?.h || 850;
    const x = Math.round(((e.clientX - rect.left) / Math.max(1, rect.width)) * vw);
    const y = Math.round(((e.clientY - rect.top) / Math.max(1, rect.height)) * vh);
    void act(() => api.browserClick(jobId, { x, y }));
  };

  const handleStageMove = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!imgRef.current) return;
    const rect = imgRef.current.getBoundingClientRect();
    const vw = activeFrame?.viewport?.w || 1366;
    const vh = activeFrame?.viewport?.h || 850;
    const xPct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100));
    const yPct = Math.max(0, Math.min(100, ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100));
    setHoverPos({ xPct, yPct, x: Math.round((xPct / 100) * vw), y: Math.round((yPct / 100) * vh) });
  };

  const clickX = activeFrame?.click?.x;
  const clickY = activeFrame?.click?.y;
  const vw = activeFrame?.viewport?.w || 1366;
  const vh = activeFrame?.viewport?.h || 850;
  const hasCoord = typeof clickX === "number" && typeof clickY === "number" && vw > 0 && vh > 0;
  const displaySrc = selectedIdx === -1 && streamSrc ? streamSrc : imgSrc;
  const showSteelIframe = !!(steelUrl && preferSteel && selectedIdx === -1);

  return (
    <div className="lb-root">
      <div className="lb-subbar">
        <div className="lb-pills" role="tablist">
          <button className={subMode === "live" ? "on" : ""} onClick={() => setSubMode("live")}>
            <span className={`lb-dot ${frames.length || streamSrc || steelUrl ? "on" : ""}`} />
            Live Agent Browser
            {frames.length > 0 && <span className="count">{frames.length}</span>}
          </button>
          <button className={subMode === "preview" ? "on" : ""} onClick={() => setSubMode("preview")}>
            <Icon.Eye size={13} /> Site Preview
          </button>
        </div>

        <div className="lb-subactions">
          {steelUrl && subMode === "live" && (
            <button
              className={`lb-mode-pill ${preferSteel ? "on" : ""}`}
              onClick={() => setPreferSteel((v) => !v)}
              title="Toggle between Steel Live Interactive View and Frame Replay"
            >
              {preferSteel ? "Steel Live View" : "Screencast"}
            </button>
          )}
          {siteUrl && jobId && (
            <button
              className="lb-wpbtn"
              disabled={busy}
              title="Open wp-admin in the live interactive browser"
              onClick={() => void act(() => { setSubMode("live"); return api.browserOpen(jobId, `${siteUrl.replace(/\/+$/, "")}/wp-admin/`); })}
            >
              <Icon.External size={12} /> Open wp-admin
            </button>
          )}
        </div>
      </div>

      {subMode === "preview" ? (
        <Preview siteUrl={siteUrl} siteId={siteId} pageUrl={pageUrl} reloadKey={reloadKey} navigate={navigate} />
      ) : (
        <div className="lb-live">
          <div className="pv-bar lb-toolbar">
            <div className="pv-devices">
              {(["desktop", "tablet", "mobile"] as const).map((d) => {
                const I = d === "desktop" ? Icon.Monitor : d === "tablet" ? Icon.Tablet : Icon.Phone;
                return (
                  <button
                    key={d}
                    disabled={!jobId || busy || (!activeFrame && !steelUrl)}
                    className={(activeFrame?.device || (vw <= 450 ? "mobile" : vw <= 900 ? "tablet" : "desktop")) === d ? "on" : ""}
                    title={`Switch viewport to ${d}`}
                    onClick={() => void act(() => api.browserViewport(jobId, d))}
                  >
                    <I size={14} />
                  </button>
                );
              })}
            </div>
            <form
              className="pv-url lb-urlbar"
              onSubmit={(e) => {
                e.preventDefault();
                if (navInput.trim()) void act(() => api.browserOpen(jobId, navInput.trim()));
              }}
            >
              <span className={`lb-sec-dot ${navInput.startsWith("https://") ? "ok" : ""}`} />
              <input
                value={navInput}
                onChange={(e) => setNavInput(e.target.value)}
                placeholder={siteUrl ? `${siteUrl}/wp-admin/` : "https://..."}
                spellCheck={false}
              />
              <button type="submit" className="lb-go" disabled={!jobId || busy || !navInput.trim()} title="Go">
                Go
              </button>
            </form>
            <button
              className="ghost-icon"
              disabled={!jobId || busy || (!activeFrame && !steelUrl)}
              title="Scroll down"
              onClick={() => void act(() => api.browserScroll(jobId, { to: "next" }))}
            >
              <Icon.ChevronDown size={15} />
            </button>
            <button
              className="ghost-icon"
              disabled={!jobId || busy || (!activeFrame && !steelUrl)}
              title="Scroll to top"
              onClick={() => void act(() => api.browserScroll(jobId, { to: "top" }))}
            >
              <Icon.ChevronUp size={15} />
            </button>
          </div>

          {err && <div className="lb-err">{err}</div>}

          <div className="lb-stage">
            {showSteelIframe ? (
              <div className="lb-steel-wrap">
                <iframe
                  src={steelUrl}
                  title="Steel Live Interactive Browser"
                  className="lb-steel-iframe"
                  allow="clipboard-read; clipboard-write"
                />
                {activeFrame?.action && (
                  <div className="lb-action-badge">
                    <span className="lb-dot on" /> {activeFrame.action}{activeFrame.label ? `: ${activeFrame.label.slice(0, 48)}` : ""}
                  </div>
                )}
              </div>
            ) : !activeFrame && !streamSrc ? (
              <div className="rempty">
                <div className="r-big"><Icon.Globe size={22} /></div>
                <strong>Live Agent Browser</strong>
                <p>Ask Livecrafts to open <code>wp-admin</code>, create a post/page, install a plugin, or click “Open wp-admin” above to watch live mouse hovers &amp; clicks in real time.</p>
              </div>
            ) : (
              <div className="lb-canvas" onMouseLeave={() => setHoverPos(null)}>
                {displaySrc ? (
                  <img
                    ref={imgRef}
                    src={displaySrc}
                    alt={activeFrame?.title || activeFrame?.url || "Live Browser"}
                    onClick={handleStageClick}
                    onMouseMove={handleStageMove}
                    className={busy ? "is-busy" : ""}
                    title="Move mouse to inspect coordinates · Click to click live inside the browser"
                  />
                ) : (
                  <div className="shot-ph" style={{ width: "100%", height: "100%" }} />
                )}
                {hoverPos && !busy && (
                  <div
                    className="lb-hover-reticle"
                    style={{ left: `${hoverPos.xPct}%`, top: `${hoverPos.yPct}%` }}
                  >
                    <span className="lb-hover-coords">{hoverPos.x}, {hoverPos.y}</span>
                  </div>
                )}
                {hasCoord && (
                  <div
                    key={`${activeFrame!.seq}-${clickX}-${clickY}`}
                    className={`lb-click-marker ${activeFrame?.action === "hover" ? "is-hover" : ""}`}
                    style={{ left: `${(clickX! / vw) * 100}%`, top: `${(clickY! / vh) * 100}%` }}
                  >
                    <span className="lb-ripple" />
                    <span className="lb-cursor" aria-hidden="true"><svg width="20" height="24" viewBox="0 0 18 22"><path d="M2 1.6v17.1l4.5-4.3 3.1 6.5 3-1.4-3.1-6.4h6.3z" fill="#16181b" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" /></svg></span>
                    {activeFrame?.label && <span className="lb-tag">{activeFrame.action}: {activeFrame.label.slice(0, 36)}</span>}
                  </div>
                )}
                {!hasCoord && activeFrame?.action && (
                  <div className="lb-action-badge">
                    <span className="lb-dot on" /> {activeFrame.action}{activeFrame.label ? `: ${activeFrame.label.slice(0, 48)}` : ""}
                  </div>
                )}
                {busy && <div className="lb-busy"><span className="spin" /> Executing…</div>}
              </div>
            )}
          </div>

          {(activeFrame || streamSrc || steelUrl) && jobId && !showSteelIframe && (
            <form
              className="lb-typebar"
              onSubmit={(e) => {
                e.preventDefault();
                if (!typeText) return;
                const val = typeText;
                setTypeText("");
                void act(() => api.browserType(jobId, val, true));
              }}
            >
              <input
                value={typeText}
                onChange={(e) => setTypeText(e.target.value)}
                placeholder="Click a field above, then type & press Enter (great for wp-admin login)…"
              />
              <button type="submit" className="btn small" disabled={busy || !typeText}>Send keys</button>
            </form>
          )}

          {frames.length > 1 && (
            <div className="lb-film">
              {frames.map((f, idx) => {
                const active = (selectedIdx === -1 && idx === frames.length - 1) || selectedIdx === idx;
                return (
                  <button
                    key={f.seq}
                    className={`lb-step ${active ? "on" : ""}`}
                    onClick={() => setSelectedIdx(idx === frames.length - 1 ? -1 : idx)}
                    title={f.label || f.url}
                  >
                    <span>#{idx + 1}</span>
                    <b>{f.action ?? "view"}</b>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
