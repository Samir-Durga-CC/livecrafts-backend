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
  const [navInput, setNavInput] = useState("");
  const [typeText, setTypeText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const imgRef = useRef<HTMLImageElement>(null);

  // Switch automatically to the Live Playwright stream whenever a live action frame arrives.
  useEffect(() => {
    if (liveSignal > 0) {
      setSubMode("live");
      setSelectedIdx(-1);
    }
  }, [liveSignal]);

  // Keep selected index synced to newest frame when following live (-1).
  const activeFrame = selectedIdx >= 0 && selectedIdx < frames.length ? frames[selectedIdx] : frames.at(-1);

  useEffect(() => {
    if (activeFrame?.url) setNavInput(activeFrame.url);
    else if (siteUrl && !navInput) setNavInput(siteUrl.replace(/\/+$/, "") + "/wp-admin/");
  }, [activeFrame?.url, siteUrl]);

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
      await fn();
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

  const clickX = activeFrame?.click?.x;
  const clickY = activeFrame?.click?.y;
  const vw = activeFrame?.viewport?.w || 1366;
  const vh = activeFrame?.viewport?.h || 850;
  const hasCoord = typeof clickX === "number" && typeof clickY === "number" && vw > 0 && vh > 0;

  return (
    <div className="lb-root">
      <div className="lb-subbar">
        <div className="lb-pills" role="tablist">
          <button className={subMode === "live" ? "on" : ""} onClick={() => setSubMode("live")}>
            <span className={`lb-dot ${frames.length ? "on" : ""}`} /> Live Agent Browser {frames.length > 0 && <span className="count">{frames.length}</span>}
          </button>
          <button className={subMode === "preview" ? "on" : ""} onClick={() => setSubMode("preview")}>
            <Icon.Eye size={13} /> Site Preview
          </button>
        </div>
        {siteUrl && jobId && (
          <button
            className="lb-wpbtn"
            disabled={busy}
            title="Open wp-admin in the live interactive Playwright browser"
            onClick={() => void act(() => { setSubMode("live"); return api.browserOpen(jobId, `${siteUrl.replace(/\/+$/, "")}/wp-admin/`); })}
          >
            <Icon.External size={12} /> Open wp-admin
          </button>
        )}
      </div>

      {subMode === "preview" ? (
        <Preview siteUrl={siteUrl} siteId={siteId} pageUrl={pageUrl} reloadKey={reloadKey} navigate={navigate} />
      ) : (
        <div className="lb-live">
          <div className="pv-bar">
            <div className="pv-devices">
              {(["desktop", "tablet", "mobile"] as const).map((d) => {
                const I = d === "desktop" ? Icon.Monitor : d === "tablet" ? Icon.Tablet : Icon.Phone;
                return (
                  <button
                    key={d}
                    disabled={!jobId || busy || !activeFrame}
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
              className="pv-url"
              onSubmit={(e) => {
                e.preventDefault();
                if (navInput.trim()) void act(() => api.browserOpen(jobId, navInput.trim()));
              }}
            >
              <input
                value={navInput}
                onChange={(e) => setNavInput(e.target.value)}
                placeholder={siteUrl ? `${siteUrl}/wp-admin/` : "https://..."}
                spellCheck={false}
              />
            </form>
            <button
              className="ghost-icon"
              disabled={!jobId || busy || !activeFrame}
              title="Scroll down"
              onClick={() => void act(() => api.browserScroll(jobId, { to: "next" }))}
            >
              <Icon.ChevronDown size={15} />
            </button>
            <button
              className="ghost-icon"
              disabled={!jobId || busy || !activeFrame}
              title="Scroll to top"
              onClick={() => void act(() => api.browserScroll(jobId, { to: "top" }))}
            >
              <Icon.ChevronUp size={15} />
            </button>
          </div>

          {err && <div className="lb-err">{err}</div>}

          <div className="lb-stage">
            {!activeFrame ? (
              <div className="rempty">
                <div className="r-big"><Icon.Globe size={22} /></div>
                <strong>Live Playwright Browser</strong>
                <p>Ask Livecrafts to open <code>wp-admin</code>, create a post visually, or click “Open wp-admin” above to watch live clicks and navigation here.</p>
              </div>
            ) : (
              <div className="lb-canvas">
                {imgSrc ? (
                  <img
                    ref={imgRef}
                    src={imgSrc}
                    alt={activeFrame.title || activeFrame.url}
                    onClick={handleStageClick}
                    className={busy ? "is-busy" : ""}
                    title="Click anywhere on the viewport to click live in Playwright"
                  />
                ) : (
                  <div className="shot-ph" style={{ width: "100%", height: "100%" }} />
                )}
                {hasCoord && (
                  <div
                    key={`${activeFrame.seq}-${clickX}-${clickY}`}
                    className="lb-click-marker"
                    style={{ left: `${(clickX! / vw) * 100}%`, top: `${(clickY! / vh) * 100}%` }}
                  >
                    <span className="lb-ripple" />
                    <span className="lb-cursor"><Icon.Cursor size={14} /></span>
                    {activeFrame.label && <span className="lb-tag">{activeFrame.action}: {activeFrame.label.slice(0, 36)}</span>}
                  </div>
                )}
                {!hasCoord && activeFrame.action && (
                  <div className="lb-action-badge">
                    <span className="lb-dot on" /> {activeFrame.action}{activeFrame.label ? `: ${activeFrame.label.slice(0, 48)}` : ""}
                  </div>
                )}
                {busy && <div className="lb-busy"><span className="spin" /> Executing…</div>}
              </div>
            )}
          </div>

          {activeFrame && jobId && (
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
