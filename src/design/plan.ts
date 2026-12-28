import { suggestHero } from "./heroMotion.js";
/**
 * A page plan: the only thing the model writes for a new page. A small JSON object (sections + slot values + motion
 * preset ids), validated here against the catalog and against design rules that keep pages calm (density, rhythm,
 * motion budget). renderPlan() turns a valid plan into block markup; checkBlocks() proves the markup round-trips.
 *
 *   { "title": "Forma studio", "sections": [
 *       { "type": "hero", "variant": "split", "motion": "split-heading", "slots": { "title": "...", "actions": [...] } },
 *       { "type": "features", "motion": "stagger", "slots": { ... } },
 *       { "type": "cta", "slots": { ... } } ] }
 */
import { z } from "zod";
import { presetById, sectionByType, SECTIONS, renderSection } from "./sections.js";
import type { MotionLevel } from "./tokens.js";

export const PagePlan = z.object({
  title: z.string().trim().min(2).max(80),
  slug: z.string().trim().regex(/^[a-z0-9-]{1,60}$/).optional(),
  sections: z.array(z.object({ type: z.string(), variant: z.string().optional(), motion: z.string().optional(), slots: z.record(z.string(), z.unknown()) })).min(1).max(12),
});
export type PagePlan = z.infer<typeof PagePlan>;

export interface PlanIssue { at: string; rule: string; message: string; severity: "error" | "warning" }
export interface PlanResult { ok: boolean; errors: PlanIssue[]; warnings: PlanIssue[] }

/** Rules that keep a page premium and uncluttered. Numbers are starting points; tune them on the golden pages. */
export const RULES = { maxSections: 8, maxMotionMoments: 3, maxExpressive: 1, maxWordsPerSection: 120, maxPageWords: 700 };
const LEVELS: MotionLevel[] = ["off", "subtle", "standard", "expressive"];

const words = (v: unknown): number => typeof v === "string" ? v.split(/\s+/).filter(Boolean).length : Array.isArray(v) ? v.reduce((n: number, x) => n + words(x), 0) : v && typeof v === "object" ? Object.entries(v).reduce((n, [k, x]) => n + (k === "url" ? 0 : words(x)), 0) : 0;

export function validatePlan(input: unknown, opts: { motionLevel?: MotionLevel } = {}): PlanResult {
  const errors: PlanIssue[] = [], warnings: PlanIssue[] = [];
  const parsed = PagePlan.safeParse(input);
  if (!parsed.success) {
    for (const i of parsed.error.issues) errors.push({ at: i.path.join(".") || "plan", rule: "shape", message: i.message, severity: "error" });
    return { ok: false, errors, warnings };
  }
  const plan = parsed.data;
  const level = opts.motionLevel ?? "standard";
  let moments = 0, expressive = 0, pageWords = 0;
  plan.sections.forEach((s, i) => {
    const at = `sections.${i}(${s.type})`;
    const def = sectionByType(s.type);
    if (!def) { errors.push({ at, rule: "catalog", message: `Unknown section "${s.type}". Use one of: ${SECTIONS.map((d) => d.type).join(", ")}.`, severity: "error" }); return; }
    if (s.variant && !def.variants.includes(s.variant)) errors.push({ at, rule: "variant", message: `"${s.variant}" is not a variant of ${s.type} (${def.variants.join(", ")}).`, severity: "error" });
    const r = def.slots.safeParse(s.slots);
    if (!r.success) for (const iss of r.error.issues) errors.push({ at: `${at}.slots.${iss.path.join(".")}`, rule: "slot", message: iss.message, severity: "error" });
    const w = words(s.slots); pageWords += w;
    if (w > RULES.maxWordsPerSection) warnings.push({ at, rule: "density", message: `${w} words; keep a section under ${RULES.maxWordsPerSection} so it breathes.`, severity: "warning" });
    const m = s.motion ?? "none";
    const preset = presetById(m);
    if (!preset) errors.push({ at, rule: "motion", message: `Unknown motion preset "${m}".`, severity: "error" });
    else if (!def.motions.includes(m)) errors.push({ at, rule: "motion", message: `${s.type} does not support "${m}" (${def.motions.join(", ")}).`, severity: "error" });
    else if (m !== "none") {
      moments++;
      if (s.type === "hero" && preset.on === "media" && !s.slots.media) {
        const fallback = suggestHero(String(s.slots.title ?? ""), false, level);
        errors.push({ at, rule: "motion-target", message: `"${m}" needs hero media. Supply slots.media or use ${fallback.variant} with ${fallback.motion}.`, severity: "error" });
      }
      if (preset.level === "expressive") expressive++;
      if (level === "off") errors.push({ at, rule: "motion-level", message: "Motion is off for this site.", severity: "error" });
      else if (LEVELS.indexOf(preset.level) > LEVELS.indexOf(level)) errors.push({ at, rule: "motion-level", message: `"${m}" is ${preset.level}; this site allows up to ${level}.`, severity: "error" });
    }
    if (i > 0 && plan.sections[i - 1].type === s.type) warnings.push({ at, rule: "rhythm", message: `Two ${s.type} sections in a row; merge them or put another section between.`, severity: "warning" });
  });
  const types = plan.sections.map((s) => s.type);
  if (types[0] !== "hero") warnings.push({ at: "sections.0", rule: "order", message: "A page usually opens with a hero.", severity: "warning" });
  if (types.filter((t) => t === "hero").length > 1) errors.push({ at: "sections", rule: "order", message: "Only one hero per page.", severity: "error" });
  if (plan.sections.length > RULES.maxSections) warnings.push({ at: "sections", rule: "density", message: `${plan.sections.length} sections; premium pages rarely need more than ${RULES.maxSections}.`, severity: "warning" });
  if (moments > RULES.maxMotionMoments) errors.push({ at: "sections", rule: "motion-budget", message: `${moments} animated sections; pick at most ${RULES.maxMotionMoments} signature moments.`, severity: "error" });
  if (expressive > RULES.maxExpressive) errors.push({ at: "sections", rule: "motion-budget", message: `${expressive} expressive effects; use at most ${RULES.maxExpressive}.`, severity: "error" });
  if (pageWords > RULES.maxPageWords) warnings.push({ at: "plan", rule: "density", message: `${pageWords} words on the page; aim for under ${RULES.maxPageWords}.`, severity: "warning" });
  return { ok: errors.length === 0, errors, warnings };
}

export interface Rendered { markup: string; sections: string[]; presets: string[] }
export function renderPlan(plan: PagePlan): Rendered {
  const parts = plan.sections.map((s) => renderSection(s.type, s.slots, s.variant, s.motion));
  return { markup: parts.join("\n\n"), sections: plan.sections.map((s) => s.type), presets: [...new Set(plan.sections.map((s) => s.motion ?? "none").filter((m) => m !== "none"))] };
}

/** Proves block markup is well formed: every block comment opens and closes in order and its attributes are JSON. */
export function checkBlocks(markup: string): PlanIssue[] {
  const out: PlanIssue[] = [];
  const stack: string[] = [];
  for (const m of markup.matchAll(/<!--\s+(\/)?wp:([a-z0-9/-]+)(\s+(\{[\s\S]*?\}))?\s+(\/)?-->/g)) {
    const [, closing, name, , json, self] = m;
    if (json) { try { JSON.parse(json); } catch { out.push({ at: name, rule: "block-attrs", message: `Attributes of ${name} are not valid JSON.`, severity: "error" }); } }
    if (self) continue;
    if (!closing) stack.push(name);
    else if (stack.pop() !== name) { out.push({ at: name, rule: "block-nesting", message: `Block ${name} closes out of order.`, severity: "error" }); break; }
  }
  if (stack.length) out.push({ at: stack.join(" > "), rule: "block-nesting", message: `Unclosed blocks: ${stack.join(", ")}.`, severity: "error" });
  return out;
}

/** Tier 1 without a browser: does the HTML the site serves contain the planned sections, in order? */
export function checkStructure(html: string, plan: Pick<PagePlan, "sections">): PlanIssue[] {
  const found = [...html.matchAll(/\blc-s-([a-z-]+)\b/g)].map((m) => m[1]);
  const seen: string[] = [];
  for (const t of found) if (seen[seen.length - 1] !== t) seen.push(t);
  const want = plan.sections.map((s) => s.type);
  if (want.join(",") === seen.join(",")) return [];
  return [{ at: "page", rule: "structure", message: `The page shows sections [${seen.join(", ") || "none"}], the plan has [${want.join(", ")}].`, severity: "error" }];
}
