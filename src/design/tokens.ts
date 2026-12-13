/**
 * Design tokens: one DESIGN.md per site (YAML front matter = tokens, the prose below = intent for people and the model).
 * compileThemeJson() turns the tokens into a WordPress theme.json (v3) without a model; lintCss() checks code against
 * them, so taste lives in data and the checks are scripts, not prose rules the model may ignore.
 *
 *   ---
 *   name: Forma
 *   colors:
 *     primary: "#0F5C4D"
 *     surface: "#F7F7F5"
 *     text: "#1C1C1A"
 *   fonts:
 *     heading: "Inter"
 *     body: "Inter"
 *   type: [14, 16, 20, 28, 40, 56]
 *   spacing: [4, 8, 12, 16, 24, 32, 48, 64, 96, 128]
 *   rounded: { sm: 6, md: 12, lg: 20 }
 *   motion: { level: standard, duration: 600, ease: "cubic-bezier(.2,.7,.2,1)" }
 *   ---
 *   ## Voice and intent ...
 */

export type MotionLevel = "off" | "subtle" | "standard" | "expressive";
export interface DesignTokens {
  name: string;
  colors: Record<string, string>;
  fonts: { heading: string; body: string; mono?: string };
  /** Font sizes in px, smallest first. */
  type: number[];
  /** Spacing scale in px, smallest first. */
  spacing: number[];
  rounded: Record<string, number>;
  motion: { level: MotionLevel; duration: number; ease: string };
  /** The prose part of DESIGN.md. */
  notes: string;
}

export const DEFAULT_TOKENS: DesignTokens = {
  name: "Default",
  colors: { primary: "#0F5C4D", accent: "#C8F169", surface: "#F7F7F5", "surface-alt": "#FFFFFF", text: "#1C1C1A", muted: "#5F625D", border: "#E3E3DE" },
  fonts: { heading: "Inter", body: "Inter" },
  type: [14, 16, 18, 22, 28, 40, 56],
  spacing: [4, 8, 12, 16, 24, 32, 48, 64, 96, 128],
  rounded: { sm: 6, md: 12, lg: 20 },
  motion: { level: "standard", duration: 600, ease: "cubic-bezier(.2,.7,.2,1)" },
  notes: "",
};

export class TokenError extends Error {}

/* ------------------------------------------------------------------ a small YAML subset (maps, lists, scalars) */
function scalar(v: string): unknown {
  const s = v.trim();
  if (/^".*"$|^'.*'$/.test(s)) return s.slice(1, -1);
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s === "true" || s === "false") return s === "true";
  if (s.startsWith("[") && s.endsWith("]")) return s.slice(1, -1).split(",").map((x) => x.trim()).filter(Boolean).map(scalar);
  if (s.startsWith("{") && s.endsWith("}")) {
    const o: Record<string, unknown> = {};
    for (const part of s.slice(1, -1).split(/,(?![^(]*\))/)) {
      const i = part.indexOf(":");
      if (i > 0) o[part.slice(0, i).trim()] = scalar(part.slice(i + 1));
    }
    return o;
  }
  return s;
}

/* ------------------------------------------------------------------ DESIGN.md → tokens */
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const nums = (v: unknown, what: string): number[] => {
  if (!Array.isArray(v) || !v.length || v.some((x) => typeof x !== "number" || x <= 0)) throw new TokenError(`${what} must be a list of positive numbers.`);
  return [...(v as number[])].sort((a, b) => a - b);
};

export function parseDesignMd(md: string): DesignTokens {
  const m = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)([\s\S]*)$/.exec(md.trimStart());
  if (!m) throw new TokenError("DESIGN.md needs its tokens between two --- lines at the top.");
  const y = parseYaml(m[1]);
  const colors = { ...(y.colors as Record<string, string> ?? {}) };
  for (const [k, v] of Object.entries(colors)) if (!HEX.test(String(v))) throw new TokenError(`Colour "${k}" must be a hex value like #0F5C4D.`);
  for (const need of ["primary", "surface", "text"]) if (!colors[need]) throw new TokenError(`DESIGN.md needs a "${need}" colour.`);
  const f = (y.fonts ?? {}) as Record<string, string>;
  const motion = (y.motion ?? {}) as Record<string, unknown>;
  const level = (["off", "subtle", "standard", "expressive"].includes(String(motion.level)) ? motion.level : "standard") as MotionLevel;
  return {
    name: String(y.name ?? "Site"),
    colors: Object.fromEntries(Object.entries(colors).map(([k, v]) => [k, String(v).toUpperCase()])),
    fonts: { heading: String(f.heading ?? "Inter"), body: String(f.body ?? f.heading ?? "Inter"), ...(f.mono ? { mono: String(f.mono) } : {}) },
    type: y.type ? nums(y.type, "type") : DEFAULT_TOKENS.type,
    spacing: y.spacing ? nums(y.spacing, "spacing") : DEFAULT_TOKENS.spacing,
    rounded: (y.rounded as Record<string, number>) ?? DEFAULT_TOKENS.rounded,
    motion: { level, duration: Number(motion.duration ?? 600), ease: String(motion.ease ?? DEFAULT_TOKENS.motion.ease) },
    notes: m[2].trim(),
  };
}

/** A small YAML subset: nested maps, "- " lists, scalars, inline [a, b] and { k: v }. */
function parseYaml(src: string): Record<string, any> {
  const root: Record<string, any> = {};
  type Frame = { indent: number; set: (k: string, v: unknown) => void; push: (v: unknown) => void; open: (k: string) => Frame };
  const frame = (getHolder: () => any, setHolder: (h: any) => void, indent: number): Frame => {
    const f: Frame = {
      indent,
      set: (k, v) => { let h = getHolder(); if (!h) { h = {}; setHolder(h); } h[k] = v; },
      push: (v) => { let h = getHolder(); if (!h) { h = []; setHolder(h); } h.push(v); },
      open: (k) => { let h = getHolder(); if (!h) { h = {}; setHolder(h); } return frame(() => h[k], (n) => { h[k] = n; }, -1); },
    };
    return f;
  };
  const stack: Frame[] = [frame(() => root, () => {}, -1)];
  for (const raw of src.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const top = stack[stack.length - 1];
    if (line.startsWith("- ")) { top.push(scalar(line.slice(2))); continue; }
    const i = line.indexOf(":");
    if (i < 0) throw new TokenError(`Cannot read this line of DESIGN.md: "${line}"`);
    const key = line.slice(0, i).trim(), rest = line.slice(i + 1).trim();
    if (rest) { top.set(key, scalar(rest)); continue; }
    const child = top.open(key);
    child.indent = indent;
    stack.push(child);
  }
  return root;
}

/* ------------------------------------------------------------------ tokens → theme.json */
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const SIZE_NAMES = ["xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl"];
export const spacingSlug = (i: number) => String((i + 1) * 10);
export const sizeSlug = (tokens: DesignTokens, px: number) => SIZE_NAMES[Math.max(0, tokens.type.indexOf(px))] ?? "md";
const fontStack = (f: string) => `"${f}", system-ui, -apple-system, "Segoe UI", sans-serif`;

export function compileThemeJson(t: DesignTokens): Record<string, unknown> {
  const body = t.type.includes(16) ? 16 : t.type[Math.min(1, t.type.length - 1)];
  return {
    $schema: "https://schemas.wp.org/trunk/theme.json",
    version: 3,
    settings: {
      appearanceTools: true,
      layout: { contentSize: "720px", wideSize: "1200px" },
      color: { custom: false, customGradient: false, defaultPalette: false, palette: Object.entries(t.colors).map(([k, v]) => ({ slug: slug(k), name: k, color: v })) },
      typography: {
        customFontSize: false, fluid: true, defaultFontSizes: false,
        fontFamilies: [
          { slug: "heading", name: "Heading", fontFamily: fontStack(t.fonts.heading) },
          { slug: "body", name: "Body", fontFamily: fontStack(t.fonts.body) },
          ...(t.fonts.mono ? [{ slug: "mono", name: "Mono", fontFamily: `"${t.fonts.mono}", ui-monospace, monospace` }] : []),
        ],
        fontSizes: t.type.map((px, i) => ({ slug: SIZE_NAMES[i] ?? `s${i}`, name: SIZE_NAMES[i] ?? `s${i}`, size: `${px}px`, ...(px >= 28 ? { fluid: { min: `${Math.round(px * 0.72)}px`, max: `${px}px` } } : {}) })),
      },
      spacing: { customSpacingSize: false, defaultSpacingSizes: false, units: ["px", "rem", "%", "vw"], spacingSizes: t.spacing.map((px, i) => ({ slug: spacingSlug(i), name: `${px}px`, size: `${px}px` })) },
      custom: { radius: t.rounded, motion: { level: t.motion.level, duration: `${t.motion.duration}ms`, ease: t.motion.ease } },
    },
    styles: {
      color: { background: `var(--wp--preset--color--${slug(t.colors["surface"] ? "surface" : Object.keys(t.colors)[0])})`, text: "var(--wp--preset--color--text)" },
      typography: { fontFamily: "var(--wp--preset--font-family--body)", fontSize: `var(--wp--preset--font-size--${SIZE_NAMES[t.type.indexOf(body)] ?? "md"})`, lineHeight: "1.6" },
      elements: {
        heading: { typography: { fontFamily: "var(--wp--preset--font-family--heading)", lineHeight: "1.15", fontWeight: "600" } },
        link: { color: { text: "var(--wp--preset--color--primary)" } },
        button: { color: { background: "var(--wp--preset--color--primary)", text: "var(--wp--preset--color--surface-alt, #fff)" }, border: { radius: `${t.rounded.md ?? 12}px` } },
      },
    },
  };
}

/* ------------------------------------------------------------------ contrast */
function lum(hex: string): number {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100;
}

/* ------------------------------------------------------------------ the token linter */
export interface LintIssue { rule: string; message: string; severity: "error" | "warning"; at?: string }

/** Checks the tokens themselves: readable text, a usable scale. */
export function lintTokens(t: DesignTokens): LintIssue[] {
  const out: LintIssue[] = [];
  const c = contrast(t.colors.text, t.colors.surface);
  if (c < 4.5) out.push({ rule: "contrast", severity: "error", message: `Text on surface is ${c}:1; it needs at least 4.5:1.` });
  if (t.colors.muted && contrast(t.colors.muted, t.colors.surface) < 4.5) out.push({ rule: "contrast", severity: "warning", message: `Muted text on surface is ${contrast(t.colors.muted, t.colors.surface)}:1 (under 4.5:1); use it only for large text.` });
  const onPrimary = t.colors["surface-alt"] ?? "#FFFFFF";
  if (contrast(onPrimary, t.colors.primary) < 4.5) out.push({ rule: "contrast", severity: "warning", message: `Button text on primary is ${contrast(onPrimary, t.colors.primary)}:1.` });
  if (Object.keys(t.colors).length > 10) out.push({ rule: "palette-size", severity: "warning", message: "More than 10 colours; premium sites usually use 5–8." });
  if (t.type.length > 8) out.push({ rule: "type-scale", severity: "warning", message: "More than 8 font sizes makes pages feel busy." });
  for (let i = 1; i < t.type.length; i++) if (t.type[i] / t.type[i - 1] < 1.08) out.push({ rule: "type-scale", severity: "warning", message: `Sizes ${t.type[i - 1]}px and ${t.type[i]}px are too close to tell apart.` });
  const fonts = new Set([t.fonts.heading, t.fonts.body]);
  if (fonts.size > 2) out.push({ rule: "fonts", severity: "warning", message: "Use at most two font families." });
  return out;
}

/** Checks CSS against the tokens: colours off the palette, spacing and sizes off the scale, stray fonts, !important. */
export function lintCss(css: string, t: DesignTokens): LintIssue[] {
  const out: LintIssue[] = [];
  const palette = new Set(Object.values(t.colors).map((c) => c.toUpperCase()));
  const expand = (h: string) => (h.length === 4 ? "#" + h.slice(1).split("").map((c) => c + c).join("") : h).toUpperCase();
  const okPx = new Set([0, 1, 2, ...t.spacing]);
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const decl of stripped.matchAll(/([a-z-]+)\s*:\s*([^;{}]+)/gi)) {
    const [prop, value] = [decl[1].toLowerCase(), decl[2].trim()];
    const at = `${prop}: ${value}`.slice(0, 80);
    for (const h of value.match(/#[0-9a-f]{3,8}\b/gi) ?? []) {
      if ((h.length === 4 || h.length === 7) && !palette.has(expand(h))) out.push({ rule: "color-token", severity: "error", message: `${h} is not in the palette; use var(--wp--preset--color--…).`, at });
    }
    if (/^(margin|padding|gap|row-gap|column-gap)(-|$)/.test(prop)) {
      for (const n of value.match(/-?\d+(\.\d+)?px/g) ?? []) {
        const px = Math.abs(parseFloat(n));
        if (!okPx.has(px)) out.push({ rule: "spacing-token", severity: "error", message: `${n} is off the spacing scale (${t.spacing.join(", ")}).`, at });
      }
    }
    if (prop === "font-size") for (const n of value.match(/\d+(\.\d+)?px/g) ?? []) if (!t.type.includes(parseFloat(n))) out.push({ rule: "type-token", severity: "error", message: `${n} is not a font size of the site (${t.type.join(", ")}).`, at });
    if (prop === "font-family" && !/var\(--wp--preset--font-family|inherit/.test(value) && ![t.fonts.heading, t.fonts.body, t.fonts.mono].some((f) => f && value.includes(f))) out.push({ rule: "font-token", severity: "error", message: `A font outside the design: ${value}.`, at });
    if (/!important/.test(value)) out.push({ rule: "important", severity: "warning", message: "Avoid !important.", at });
  }
  return out;
}
