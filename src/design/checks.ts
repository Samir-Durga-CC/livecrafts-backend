/**
 * Checking work cheaply, from cheapest to dearest; stop at the first tier that settles the question. Only tier 5 and 6
 * send pictures to a model, and then only crops of what changed.
 *
 *   T0 health     HTTP status, PHP fatals, console errors                      (no model)
 *   T1 structure  planned sections present, in order (plan.ts checkStructure)  (no model)
 *   T2 layout     probe script at 4 widths: overflow, overlap, tap targets, alt text, heading order, contrast,
 *                 font sizes off the scale                                     (no model, returns violations only)
 *   T3 motion     document.getAnimations(), reduced-motion honoured             (no model)
 *   T4 pixels     pixel diff before/after → changed boxes                       (no model)
 *   T5 crops      a cheap vision model looks at the changed crops only          (small model, ~200 tokens a crop)
 *   T6 sign-off   a strong model, rarely                                        (only when T5 is unsure)
 *
 * The browser and the models are injected (CheckDeps), so the pipeline runs in tests with fakes.
 */
import type { PagePlan, PlanIssue } from "./plan.js";
import { checkStructure } from "./plan.js";

export const WIDTHS = [375, 768, 1280, 1920];

export interface Violation { tier: string; rule: string; message: string; at?: string; width?: number }
export interface TierResult { tier: string; passed: boolean; skipped?: string; violations: Violation[]; ms: number }
export interface PipelineResult { passed: boolean; stoppedAt?: string; tiers: TierResult[]; modelImages: number; summary: string }

export interface Box { x: number; y: number; w: number; h: number }
export interface CheckDeps {
  /** T0: fetch the page; status, body, console errors, PHP fatal text if any. */
  load(url: string): Promise<{ status: number; html: string; consoleErrors: string[] }>;
  /** T2/T3: run a script in the page at a width and return its JSON result. */
  evaluate?(url: string, width: number, script: string, opts?: { reducedMotion?: boolean }): Promise<unknown>;
  /** T4: changed boxes between the last good capture and now (odiff/pixelmatch); [] when nothing changed. */
  diff?(url: string, width: number): Promise<Box[]>;
  /** T5: a cheap vision model judges one crop against the intent; "unsure" escalates to T6. */
  judgeCrop?(url: string, width: number, box: Box, intent: string): Promise<"ok" | "bad" | "unsure">;
  /** T6: a strong model's sign-off on the page. */
  signOff?(url: string, intent: string): Promise<{ ok: boolean; note: string }>;
}

/**
 * The layout probe, run inside the page. It returns only problems (a short JSON list), never the DOM, so a check
 * costs tens of tokens instead of a screenshot's ~1.7k. `sizes` = allowed font sizes in px (from the tokens).
 */
export const LAYOUT_PROBE = `(sizes) => {
  const out = [];
  const W = document.documentElement.clientWidth;
  const vis = (el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
  const where = (el) => (el.id ? '#' + el.id : el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : ''));
  if (document.documentElement.scrollWidth > W + 1) out.push({ rule: 'overflow-x', message: 'The page scrolls sideways (' + document.documentElement.scrollWidth + 'px > ' + W + 'px).' });
  for (const el of document.querySelectorAll('body *')) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > W + 1 && getComputedStyle(el).position !== 'fixed' && !el.closest('.lc-marquee')) { out.push({ rule: 'overflow', message: 'Sticks out ' + Math.round(r.right - W) + 'px to the right.', at: where(el) }); if (out.length > 40) break; }
  }
  for (const img of document.querySelectorAll('img')) if (!img.hasAttribute('alt')) out.push({ rule: 'alt', message: 'Image without alt text.', at: img.src.slice(-60) });
  for (const a of document.querySelectorAll('a, button, [role=button], input, select, textarea')) {
    if (!vis(a)) continue; const r = a.getBoundingClientRect();
    if (W < 800 && (r.height < 24 || r.width < 24)) out.push({ rule: 'tap-target', message: 'Tap target ' + Math.round(r.width) + '×' + Math.round(r.height) + 'px (min 24).', at: where(a) });
  }
  let last = 0; let h1 = 0;
  for (const h of document.querySelectorAll('h1,h2,h3,h4,h5,h6')) { const n = +h.tagName[1]; if (n === 1) h1++; if (last && n > last + 1) out.push({ rule: 'heading-order', message: 'h' + last + ' is followed by h' + n + '.', at: where(h) }); last = n; }
  if (h1 !== 1) out.push({ rule: 'h1', message: h1 + ' h1 headings (want 1).' });
  const lum = (c) => { const m = c.match(/\\d+(\\.\\d+)?/g); if (!m) return null; const [r, g, b] = m.slice(0, 3).map((v) => { v = v / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return { l: 0.2126 * r + 0.7152 * g + 0.0722 * b, a: m[3] === undefined ? 1 : +m[3] }; };
  const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const b = lum(getComputedStyle(e).backgroundColor); if (b && b.a > 0.5) return b.l; } return 1; };
  const seen = new Set();
  for (const el of document.querySelectorAll('p, li, a, h1, h2, h3, h4, span, button')) {
    if (!vis(el) || !el.textContent.trim() || seen.size > 300) continue; seen.add(el);
    const s = getComputedStyle(el); const fg = lum(s.color); if (!fg) continue;
    const bg = bgOf(el); const [x, y] = [fg.l, bg].sort((p, q) => q - p); const ratio = (x + 0.05) / (y + 0.05);
    const px = parseFloat(s.fontSize); const large = px >= 24 || (px >= 18.66 && +s.fontWeight >= 700);
    if (ratio < (large ? 3 : 4.5)) out.push({ rule: 'contrast', message: 'Contrast ' + ratio.toFixed(2) + ':1 at ' + px + 'px.', at: where(el) });
    if (sizes && sizes.length && !el.closest('.wp-block-code') && !sizes.some((z) => Math.abs(z - px) < 0.6) && px > 0 && !el.closest('[class*="fluid"]')) out.push({ rule: 'type-scale', message: px + 'px is off the type scale.', at: where(el) });
  }
  const uniq = new Map(); for (const v of out) { const k = v.rule + (v.at || ''); if (!uniq.has(k)) uniq.set(k, v); }
  return [...uniq.values()].slice(0, 30);
}`;

/** The motion probe: are there animations, do they stop when the visitor asks for reduced motion? */
export const MOTION_PROBE = `() => {
  const anims = document.getAnimations ? document.getAnimations() : [];
  const lc = document.querySelectorAll('[class*="lc-reveal"],[class*="lc-stagger"],[class*="lc-split-text"],[class*="lc-parallax"],[class*="lc-marquee"],[class*="lc-counter"],[class*="lc-image-reveal"]').length;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const long = anims.filter((a) => { const t = a.effect && a.effect.getTiming ? a.effect.getTiming() : {}; return t.iterations === Infinity && !(a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('.lc-marquee')); }).length;
  return { animations: anims.length, motionElements: lc, reduced, endless: long };
}`;

const now = () => Date.now();
const tier = async (name: string, fn: () => Promise<Violation[] | { skipped: string }>): Promise<TierResult> => {
  const t = now();
  try {
    const r = await fn();
    if (!Array.isArray(r)) return { tier: name, passed: true, skipped: r.skipped, violations: [], ms: now() - t };
    return { tier: name, passed: r.length === 0, violations: r, ms: now() - t };
  } catch (e) {
    return { tier: name, passed: false, violations: [{ tier: name, rule: "error", message: (e as Error).message.slice(0, 300) }], ms: now() - t };
  }
};

export interface PipelineInput { url: string; plan?: Pick<PagePlan, "sections">; typeScale?: number[]; intent?: string; widths?: number[]; motionExpected?: boolean; maxTier?: number }

export async function runPipeline(deps: CheckDeps, input: PipelineInput): Promise<PipelineResult> {
  const tiers: TierResult[] = [];
  const widths = input.widths ?? WIDTHS;
  let modelImages = 0;
  const stop = (name: string) => ({ passed: false, stoppedAt: name, tiers, modelImages, summary: summarize(tiers, name) });
  const max = input.maxTier ?? 6;

  let html = "";
  const t0 = await tier("T0 health", async () => {
    const r = await deps.load(input.url);
    html = r.html;
    const v: Violation[] = [];
    if (r.status >= 400) v.push({ tier: "T0", rule: "http", message: `HTTP ${r.status}.` });
    const fatal = /(Fatal error|Parse error|There has been a critical error)/i.exec(r.html);
    if (fatal) v.push({ tier: "T0", rule: "php", message: `PHP error on the page: ${fatal[1]}.` });
    for (const c of r.consoleErrors.slice(0, 5)) v.push({ tier: "T0", rule: "console", message: c.slice(0, 200) });
    return v;
  });
  tiers.push(t0);
  if (!t0.passed) return stop("T0 health");

  if (max >= 1) {
    const t1 = await tier("T1 structure", async () => input.plan ? checkStructure(html, input.plan).map((i: PlanIssue) => ({ tier: "T1", rule: i.rule, message: i.message })) : { skipped: "no plan" });
    tiers.push(t1);
    if (!t1.passed) return stop("T1 structure");
  }

  if (max >= 2) {
    const t2 = await tier("T2 layout", async () => {
      if (!deps.evaluate) return { skipped: "no browser" };
      const out: Violation[] = [];
      for (const w of widths) {
        const v = (await deps.evaluate!(input.url, w, `(${LAYOUT_PROBE})(${JSON.stringify(input.typeScale ?? [])})`)) as { rule: string; message: string; at?: string }[];
        for (const x of v ?? []) out.push({ tier: "T2", width: w, ...x });
      }
      return out;
    });
    tiers.push(t2);
    if (!t2.passed) return stop("T2 layout");
  }

  if (max >= 3) {
    const t3 = await tier("T3 motion", async () => {
      if (!deps.evaluate) return { skipped: "no browser" };
      const normal = (await deps.evaluate!(input.url, 1280, `(${MOTION_PROBE})()`)) as { animations: number; motionElements: number; endless: number };
      const reduced = (await deps.evaluate!(input.url, 1280, `(${MOTION_PROBE})()`, { reducedMotion: true })) as { animations: number };
      const v: Violation[] = [];
      if (input.motionExpected && normal.motionElements === 0) v.push({ tier: "T3", rule: "motion-missing", message: "The plan has motion but the page has no motion classes." });
      if (normal.endless > 0) v.push({ tier: "T3", rule: "motion-endless", message: `${normal.endless} animations loop forever (only marquees may).` });
      if (reduced.animations > 0) v.push({ tier: "T3", rule: "reduced-motion", message: `${reduced.animations} animations still run when the visitor asks for reduced motion.` });
      return v;
    });
    tiers.push(t3);
    if (!t3.passed) return stop("T3 motion");
  }

  // T4–T6: only when there is a previous good capture to compare with.
  if (max >= 4 && deps.diff) {
    const changed: { w: number; box: Box }[] = [];
    const t4 = await tier("T4 pixels", async () => {
      for (const w of widths) for (const box of await deps.diff!(input.url, w)) changed.push({ w, box });
      return { skipped: changed.length ? `${changed.length} changed areas` : "no visual change" };
    });
    tiers.push(t4);
    if (changed.length && max >= 5 && deps.judgeCrop) {
      let unsure = 0;
      const t5 = await tier("T5 crops", async () => {
        const v: Violation[] = [];
        for (const c of changed.slice(0, 8)) {
          modelImages++;
          const verdict = await deps.judgeCrop!(input.url, c.w, c.box, input.intent ?? "the change looks intended and polished");
          if (verdict === "bad") v.push({ tier: "T5", rule: "visual", width: c.w, message: `Changed area at ${c.box.x},${c.box.y} (${c.box.w}×${c.box.h}) looks wrong.` });
          if (verdict === "unsure") unsure++;
        }
        return v;
      });
      tiers.push(t5);
      if (!t5.passed) return stop("T5 crops");
      if (unsure && max >= 6 && deps.signOff) {
        const t6 = await tier("T6 sign-off", async () => {
          modelImages++;
          const r = await deps.signOff!(input.url, input.intent ?? "");
          return r.ok ? [] : [{ tier: "T6", rule: "sign-off", message: r.note }];
        });
        tiers.push(t6);
        if (!t6.passed) return stop("T6 sign-off");
      }
    }
  }
  return { passed: true, tiers, modelImages, summary: summarize(tiers) };
}

function summarize(tiers: TierResult[], failedAt?: string): string {
  if (!failedAt) return `Passed ${tiers.filter((t) => !t.skipped).map((t) => t.tier.split(" ")[0]).join(", ") || "nothing"}${tiers.some((t) => t.skipped) ? ` (skipped: ${tiers.filter((t) => t.skipped).map((t) => `${t.tier.split(" ")[0]} ${t.skipped}`).join("; ")})` : ""}.`;
  const t = tiers[tiers.length - 1];
  return `Failed at ${failedAt}: ${t.violations.slice(0, 5).map((v) => `${v.rule}${v.width ? `@${v.width}` : ""}: ${v.message}`).join(" | ")}`;
}
