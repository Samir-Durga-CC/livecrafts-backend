/**
 * Section primitives: a fixed, tested catalog of page sections. The model never writes layout, CSS or animation code; it
 * picks a section type, a variant and a motion preset, and fills typed slots. render() turns that into WordPress block
 * markup that uses only theme.json presets (tokens.ts), so every page inherits the site's design and passes the linter.
 *
 * Each section's root carries `lc-s-<type>`, so a page check can count sections without a screenshot (checks.ts).
 */
import { z } from "zod";

/* ------------------------------------------------------------------ motion presets (plugin 1.5 motion layer) */
export interface MotionPreset { id: string; label: string; level: "subtle" | "standard" | "expressive"; cls: string; attrs?: Record<string, string>; on: "root" | "items" | "heading" | "media" }
export const MOTION_PRESETS: MotionPreset[] = [
  { id: "none", label: "No motion", level: "subtle", cls: "", on: "root" },
  { id: "fade-up", label: "Fade up", level: "subtle", cls: "lc-reveal", attrs: { "data-lc-from": "up" }, on: "root" },
  { id: "fade", label: "Fade in", level: "subtle", cls: "lc-reveal", attrs: { "data-lc-from": "fade" }, on: "root" },
  { id: "stagger", label: "Items in turn", level: "standard", cls: "lc-stagger", on: "items" },
  { id: "split-heading", label: "Heading words rise", level: "standard", cls: "lc-split-text", on: "heading" },
  { id: "image-reveal", label: "Image wipe", level: "standard", cls: "lc-image-reveal", on: "media" },
  { id: "zoom", label: "Zoom in", level: "standard", cls: "lc-reveal", attrs: { "data-lc-from": "zoom" }, on: "root" },
  { id: "parallax", label: "Parallax media", level: "expressive", cls: "lc-parallax", attrs: { "data-lc-speed": "0.2" }, on: "media" },
  { id: "counter", label: "Numbers count up", level: "standard", cls: "lc-counter", on: "items" },
  { id: "marquee", label: "Scrolling row", level: "expressive", cls: "lc-marquee", attrs: { "data-lc-speed": "30" }, on: "items" },
];
export const presetById = (id?: string) => MOTION_PRESETS.find((p) => p.id === (id ?? "none"));

/* ------------------------------------------------------------------ slot types */
const text = (max: number, min = 1) => z.string().trim().min(min).max(max);
const link = z.object({ label: text(28), url: z.string().trim().regex(/^(https?:\/\/|\/|#|mailto:|tel:)/, "a link must start with https://, /, # , mailto: or tel:") });
const image = z.object({ url: z.string().trim().url(), alt: text(140) });

export interface SectionDef<S extends z.ZodTypeAny = z.ZodTypeAny> {
  type: string;
  label: string;
  /** One line for the model's catalog (kept short: the catalog goes into a cached prompt). */
  use: string;
  variants: string[];
  motions: string[];
  slots: S;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each entry types its own slots
  render: (s: any, variant: string, m: MotionCtx) => string;
}

/* ------------------------------------------------------------------ block markup helpers */
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const attrJson = (o: Record<string, unknown>) => (Object.keys(o).length ? " " + JSON.stringify(o).replace(/--/g, "\\u002d\\u002d") : "");
const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");
const sp = (n: number) => `var:preset|spacing|${n}`;
const spv = (n: number) => `var(--wp--preset--spacing--${n})`;

export interface MotionCtx { root: string; items: string; heading: string; media: string; dataAttrs: string }
function motionCtx(presetId?: string): MotionCtx {
  const p = presetById(presetId) ?? MOTION_PRESETS[0];
  const ctx: MotionCtx = { root: "", items: "", heading: "", media: "", dataAttrs: "" };
  if (p.cls) ctx[p.on] = p.cls;
  // Data attributes go on the element with the class; blocks keep them in the HTML only (they are not block attributes).
  ctx.dataAttrs = Object.entries(p.attrs ?? {}).map(([k, v]) => ` ${k}="${esc(v)}"`).join("");
  return ctx;
}

function group(cls: string, inner: string, opts: { bg?: string; pad?: number; layout?: "constrained" | "flex"; align?: "full" | "wide"; data?: string } = {}) {
  const attrs: Record<string, unknown> = { className: cls };
  if (opts.align) attrs.align = opts.align;
  if (opts.bg) attrs.backgroundColor = opts.bg;
  if (opts.pad) attrs.style = { spacing: { padding: { top: sp(opts.pad), bottom: sp(opts.pad) } } };
  attrs.layout = { type: opts.layout ?? "constrained" };
  const classes = cx("wp-block-group", opts.align && `align${opts.align}`, cls, opts.bg && `has-${opts.bg}-background-color has-background`);
  const style = opts.pad ? ` style="padding-top:${spv(opts.pad)};padding-bottom:${spv(opts.pad)}"` : "";
  return `<!-- wp:group${attrJson(attrs)} -->\n<div class="${classes}"${style}${opts.data ?? ""}>${inner}</div>\n<!-- /wp:group -->`;
}
const heading = (t: string, level = 2, cls = "", size?: string, align?: "center") => {
  const attrs: Record<string, unknown> = {};
  if (level !== 2) attrs.level = level;
  if (align) attrs.textAlign = align;
  if (size) attrs.fontSize = size;
  if (cls) attrs.className = cls;
  const classes = cx("wp-block-heading", align && `has-text-align-${align}`, size && `has-${size}-font-size`, cls);
  return `<!-- wp:heading${attrJson(attrs)} -->\n<h${level} class="${classes}">${esc(t)}</h${level}>\n<!-- /wp:heading -->`;
};
const para = (t: string, opts: { color?: string; size?: string; align?: "center" } = {}) => {
  const attrs: Record<string, unknown> = {};
  if (opts.align) attrs.align = opts.align;
  if (opts.color) attrs.textColor = opts.color;
  if (opts.size) attrs.fontSize = opts.size;
  const classes = cx(opts.align && `has-text-align-${opts.align}`, opts.color && `has-${opts.color}-color has-text-color`, opts.size && `has-${opts.size}-font-size`);
  return `<!-- wp:paragraph${attrJson(attrs)} -->\n<p${classes ? ` class="${classes}"` : ""}>${esc(t)}</p>\n<!-- /wp:paragraph -->`;
};
const buttons = (links: { label: string; url: string }[], center = false) => {
  if (!links.length) return "";
  const b = links.map((l, i) => {
    const outline = i > 0;
    const a: Record<string, unknown> = outline ? { className: "is-style-outline" } : {};
    return `<!-- wp:button${attrJson(a)} -->\n<div class="${cx("wp-block-button", outline && "is-style-outline")}"><a class="wp-block-button__link wp-element-button" href="${esc(l.url)}">${esc(l.label)}</a></div>\n<!-- /wp:button -->`;
  }).join("\n");
  const attrs = center ? { layout: { type: "flex", justifyContent: "center" } } : {};
  return `<!-- wp:buttons${attrJson(attrs)} -->\n<div class="wp-block-buttons">${b}</div>\n<!-- /wp:buttons -->`;
};
const img = (i: { url: string; alt: string }, cls = "", data = "") => {
  const attrs: Record<string, unknown> = { sizeSlug: "large" };
  if (cls) attrs.className = cls;
  return `<!-- wp:image${attrJson(attrs)} -->\n<figure class="${cx("wp-block-image size-large", cls)}"${data}><img src="${esc(i.url)}" alt="${esc(i.alt)}" loading="lazy" decoding="async"/></figure>\n<!-- /wp:image -->`;
};
const columns = (cols: string[], cls = "", data = "") => {
  const attrs: Record<string, unknown> = cls ? { className: cls } : {};
  const inner = cols.map((c) => `<!-- wp:column -->\n<div class="wp-block-column">${c}</div>\n<!-- /wp:column -->`).join("\n");
  return `<!-- wp:columns${attrJson(attrs)} -->\n<div class="${cx("wp-block-columns", cls)}"${data}>${inner}</div>\n<!-- /wp:columns -->`;
};
/** The motion class and data attributes for one target ("" when the preset is not on that target). */
const mo = (m: MotionCtx, on: keyof Omit<MotionCtx, "dataAttrs">) => (m[on] ? { cls: m[on], data: m.dataAttrs } : { cls: "", data: "" });

/* ------------------------------------------------------------------ the catalog */
const hero = z.object({ eyebrow: text(40).optional(), title: text(80, 6), lead: text(220).optional(), actions: z.array(link).max(2).default([]), media: image.optional() });
const features = z.object({ title: text(70), lead: text(200).optional(), items: z.array(z.object({ title: text(48), body: text(180) })).min(2).max(6) });
const stats = z.object({ title: text(70).optional(), items: z.array(z.object({ value: z.string().trim().regex(/^[\d.,+%$€£kKmM× ]{1,10}$/, "a stat is a short number like 98% or 2.4k"), label: text(40) })).min(2).max(4) });
const testimonial = z.object({ quote: text(320, 20), name: text(60), role: text(80).optional(), photo: image.optional() });
const logos = z.object({ title: text(60).optional(), items: z.array(image).min(3).max(10) });
const faq = z.object({ title: text(70), items: z.array(z.object({ q: text(140), a: text(600) })).min(2).max(8) });
const pricing = z.object({ title: text(70), lead: text(200).optional(), plans: z.array(z.object({ name: text(30), price: text(20), note: text(60).optional(), features: z.array(text(70)).min(1).max(8), action: link, featured: z.boolean().optional() })).min(1).max(3) });
const cta = z.object({ title: text(80, 6), lead: text(200).optional(), actions: z.array(link).min(1).max(2) });
const mediaText = z.object({ title: text(70), body: text(500), media: image, action: link.optional() });

export const SECTIONS: SectionDef[] = [
  {
    type: "hero", label: "Hero", use: "first section: one clear promise, one main action", variants: ["centered", "split"], motions: ["none", "fade-up", "split-heading", "image-reveal", "parallax"], slots: hero,
    render: (s: z.infer<typeof hero>, v, m) => {
      const h = mo(m, "heading"), md = mo(m, "media");
      const copy = [s.eyebrow ? para(s.eyebrow, { color: "primary", size: "sm", align: v === "centered" ? "center" : undefined }) : "", heading(s.title, 1, h.cls, "6xl" , v === "centered" ? "center" : undefined),
        s.lead ? para(s.lead, { color: "muted", size: "lg", align: v === "centered" ? "center" : undefined }) : "", buttons(s.actions, v === "centered")].filter(Boolean).join("\n");
      const inner = v === "split" && s.media ? columns([copy, img(s.media, md.cls, md.data)], "are-vertically-aligned-center") : copy + (s.media ? "\n" + img(s.media, md.cls, md.data) : "");
      return group(cx("lc-s-hero", m.root), inner, { pad: 90, align: "full", data: m.root ? m.dataAttrs : "" });
    },
  },
  {
    type: "features", label: "Features", use: "2–6 benefits, short title + one sentence each", variants: ["grid", "list"], motions: ["none", "fade-up", "stagger"], slots: features,
    render: (s: z.infer<typeof features>, v, m) => {
      const it = mo(m, "items");
      const cards = s.items.map((i) => group("lc-card", heading(i.title, 3, "", "lg") + "\n" + para(i.body, { color: "muted" }), { pad: 50 }));
      const grid = v === "list" ? group(cx("lc-list", it.cls), cards.join("\n"), { data: it.data }) : columns(cards, it.cls, it.data);
      return group(cx("lc-s-features", m.root), [heading(s.title, 2, "", "4xl"), s.lead ? para(s.lead, { color: "muted", size: "lg" }) : "", grid].filter(Boolean).join("\n"), { pad: 80, align: "full", data: m.root ? m.dataAttrs : "" });
    },
  },
  {
    type: "stats", label: "Stats", use: "2–4 proof numbers", variants: ["row"], motions: ["none", "fade-up", "counter", "stagger"], slots: stats,
    render: (s: z.infer<typeof stats>, _v, m) => {
      const it = mo(m, "items");
      const cols = s.items.map((i) => heading(i.value, 3, it.cls === "lc-counter" ? "lc-counter" : "", "5xl") + "\n" + para(i.label, { color: "muted" }));
      return group(cx("lc-s-stats", m.root), [s.title ? heading(s.title, 2, "", "3xl") : "", columns(cols, it.cls === "lc-stagger" ? "lc-stagger" : "", it.cls === "lc-stagger" ? it.data : "")].filter(Boolean).join("\n"), { pad: 70, align: "full", bg: "surface-alt" });
    },
  },
  {
    type: "media-text", label: "Media + text", use: "explain one idea next to an image", variants: ["image-left", "image-right"], motions: ["none", "fade-up", "image-reveal", "parallax"], slots: mediaText,
    render: (s: z.infer<typeof mediaText>, v, m) => {
      const md = mo(m, "media");
      const copy = [heading(s.title, 2, "", "4xl"), para(s.body, { color: "muted" }), s.action ? buttons([s.action]) : ""].filter(Boolean).join("\n");
      const cols = v === "image-right" ? [copy, img(s.media, md.cls, md.data)] : [img(s.media, md.cls, md.data), copy];
      return group(cx("lc-s-media-text", m.root), columns(cols, "are-vertically-aligned-center"), { pad: 80, align: "full", data: m.root ? m.dataAttrs : "" });
    },
  },
  {
    type: "testimonial", label: "Testimonial", use: "one strong customer quote", variants: ["centered"], motions: ["none", "fade-up", "fade"], slots: testimonial,
    render: (s: z.infer<typeof testimonial>, _v, m) =>
      group(cx("lc-s-testimonial", m.root), [s.photo ? img(s.photo, "is-style-rounded lc-avatar") : "", para(`“${s.quote}”`, { size: "2xl", align: "center" }), para(s.role ? `${s.name} · ${s.role}` : s.name, { color: "muted", size: "sm", align: "center" })].filter(Boolean).join("\n"), { pad: 80, align: "full", data: m.root ? m.dataAttrs : "" }),
  },
  {
    type: "logos", label: "Logo row", use: "3–10 client or partner logos", variants: ["row", "marquee"], motions: ["none", "fade", "marquee"], slots: logos,
    render: (s: z.infer<typeof logos>, v, m) => {
      const marquee = v === "marquee" || m.items === "lc-marquee";
      const row = group(cx("lc-logos", marquee && "lc-marquee"), s.items.map((i) => img(i, "lc-logo")).join("\n"), { layout: "flex", data: marquee ? ` data-lc-speed="30"` : "" });
      return group(cx("lc-s-logos", m.root), [s.title ? para(s.title, { color: "muted", size: "sm", align: "center" }) : "", row].filter(Boolean).join("\n"), { pad: 50, align: "full" });
    },
  },
  {
    type: "faq", label: "FAQ", use: "2–8 questions with short answers", variants: ["accordion"], motions: ["none", "fade-up"], slots: faq,
    render: (s: z.infer<typeof faq>, _v, m) => {
      const items = s.items.map((i) => `<!-- wp:details -->\n<details class="wp-block-details"><summary>${esc(i.q)}</summary>${para(i.a, { color: "muted" })}</details>\n<!-- /wp:details -->`).join("\n");
      return group(cx("lc-s-faq", m.root), heading(s.title, 2, "", "4xl") + "\n" + items, { pad: 80, align: "full", data: m.root ? m.dataAttrs : "" });
    },
  },
  {
    type: "pricing", label: "Pricing", use: "1–3 plans, one featured", variants: ["cards"], motions: ["none", "fade-up", "stagger"], slots: pricing,
    render: (s: z.infer<typeof pricing>, _v, m) => {
      const it = mo(m, "items");
      const cards = s.plans.map((p) => group(cx("lc-card lc-plan", p.featured && "is-featured"), [heading(p.name, 3, "", "lg"), heading(p.price, 4, "", "4xl"), p.note ? para(p.note, { color: "muted", size: "sm" }) : "",
        `<!-- wp:list -->\n<ul class="wp-block-list">${p.features.map((f) => `<!-- wp:list-item -->\n<li>${esc(f)}</li>\n<!-- /wp:list-item -->`).join("\n")}</ul>\n<!-- /wp:list -->`, buttons([p.action])].filter(Boolean).join("\n"), { pad: 50, bg: p.featured ? "surface-alt" : undefined }));
      return group(cx("lc-s-pricing", m.root), [heading(s.title, 2, "", "4xl", "center"), s.lead ? para(s.lead, { color: "muted", align: "center" }) : "", columns(cards, it.cls, it.data)].filter(Boolean).join("\n"), { pad: 80, align: "full" });
    },
  },
  {
    type: "cta", label: "Call to action", use: "closing section: one action", variants: ["band", "centered"], motions: ["none", "fade-up", "zoom"], slots: cta,
    render: (s: z.infer<typeof cta>, v, m) =>
      group(cx("lc-s-cta", m.root), [heading(s.title, 2, "", "4xl", "center"), s.lead ? para(s.lead, { size: "lg", align: "center" }) : "", buttons(s.actions, true)].filter(Boolean).join("\n"), { pad: 90, align: "full", bg: v === "band" ? "primary" : undefined, data: m.root ? m.dataAttrs : "" }),
  },
];
export const sectionByType = (t: string) => SECTIONS.find((s) => s.type === t);

/** The compact catalog for the model's (cached) prompt: one line per section. */
export function catalogText(): string {
  return SECTIONS.map((s) => `- ${s.type} (${s.variants.join("|")}; motion ${s.motions.join("|")}): ${s.use}`).join("\n") +
    "\nMotion presets: " + MOTION_PRESETS.map((p) => `${p.id} (${p.level})`).join(", ");
}

export function renderSection(type: string, slots: unknown, variant?: string, motion?: string): string {
  const def = sectionByType(type);
  if (!def) throw new Error(`Unknown section "${type}".`);
  const v = variant && def.variants.includes(variant) ? variant : def.variants[0];
  return def.render(def.slots.parse(slots), v, motionCtx(def.motions.includes(motion ?? "") ? motion : "none"));
}
