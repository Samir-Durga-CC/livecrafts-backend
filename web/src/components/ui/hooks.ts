import { useEffect, useRef, useState } from "react";

export const reduceMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Tweens from the value on screen to `target` when it changes, so a polled number that moves 47 -> 48 ticks once
 * instead of recounting from zero. Shows the value at once under reduced motion.
 */
export function useTween(target: number, durationMs = 650) {
  const [value, setValue] = useState(() => (reduceMotion() ? target : 0));
  const shown = useRef(value);
  useEffect(() => {
    const from = shown.current;
    if (!Number.isFinite(target) || from === target || reduceMotion()) { shown.current = target; setValue(target); return; }
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / durationMs)); // a frame can be stamped just before start
      const next = from + (target - from) * (1 - Math.pow(1 - t, 4));
      shown.current = next; setValue(next);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, durationMs]);
  return value;
}

/** Whether a media query matches, kept current. */
export function useMediaQuery(query: string) {
  const [match, setMatch] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatch(m.matches);
    on(); m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return match;
}

/** Runs `fn` now and every `ms` while the page is visible (polling stops in a hidden tab). */
export function usePoll(fn: () => void, ms: number, deps: unknown[] = []) {
  const saved = useRef(fn);
  saved.current = fn;
  useEffect(() => {
    let t: number | undefined;
    const run = () => { if (document.visibilityState === "visible") saved.current(); };
    const start = () => { window.clearInterval(t); t = window.setInterval(run, ms); };
    run(); start();
    const vis = () => { if (document.visibilityState === "visible") run(); };
    document.addEventListener("visibilitychange", vis);
    return () => { window.clearInterval(t); document.removeEventListener("visibilitychange", vis); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, ...deps]);
}
