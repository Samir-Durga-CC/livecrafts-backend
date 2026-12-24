import { useEffect, useLayoutEffect, useState } from "react";

/* The left edge of DORA's drawer and a site's side panel: drag it (or focus it and use the arrow keys) to make the
   chat column wider or narrower. The width is one CSS variable, `--chat-w`, read by central.css for the panel and for
   the space the page leaves beside it; remembered in this browser. */

const KEY = "lc_chat_w";
const MIN = 380;
const DEFAULT = 440;
const EDGE = 8; // the panel's right edge is the sheet's, 8px from the window
const maxWidth = () => Math.max(MIN, Math.min(820, window.innerWidth - 560));
const clamp = (px: number) => Math.round(Math.max(MIN, Math.min(maxWidth(), px)));
const root = () => document.documentElement;

export function ChatResize() {
  const [w, setW] = useState(() => clamp(Number(localStorage.getItem(KEY)) || DEFAULT));
  useLayoutEffect(() => { root().style.setProperty("--chat-w", `${w}px`); }, [w]);
  useEffect(() => {
    const fit = () => setW((v) => clamp(v));
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  const save = (px: number) => { const v = clamp(px); setW(v); try { localStorage.setItem(KEY, String(v)); } catch { /* private mode */ } };
  const at = (x: number) => window.innerWidth - EDGE - x;
  const end = () => { delete root().dataset.chatResizing; };
  return (
    <div className="chat-resize" role="separator" aria-orientation="vertical" aria-label="Resize the chat"
      aria-valuemin={MIN} aria-valuemax={maxWidth()} aria-valuenow={w} tabIndex={0} title="Drag to resize, double-click to reset"
      onPointerDown={(e) => { if (e.button !== 0) return; e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); root().dataset.chatResizing = ""; }}
      onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setW(clamp(at(e.clientX))); }}
      onPointerUp={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) save(at(e.clientX)); end(); }}
      onLostPointerCapture={end}
      onDoubleClick={() => save(DEFAULT)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 60 : 20;
        const next = ({ ArrowLeft: w + step, ArrowRight: w - step, Home: maxWidth(), End: MIN } as Record<string, number>)[e.key];
        if (next !== undefined) { e.preventDefault(); save(next); }
      }}>
      <span aria-hidden="true" />
    </div>
  );
}
