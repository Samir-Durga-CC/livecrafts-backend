/**
 * Design system: DESIGN.md → tokens → theme.json, the token linter, section primitives, page plans (validation, rendering,
 * block round-trip, structure) and the tiered check pipeline with a fake browser.
 */
import { compileThemeJson, contrast, lintCss, lintTokens, parseDesignMd } from "../src/design/tokens.js";
import { catalogText, renderSection, SECTIONS } from "../src/design/sections.js";
import { checkBlocks, checkStructure, renderPlan, validatePlan } from "../src/design/plan.js";
import { runPipeline } from "../src/design/checks.js";

let failed = 0;
const ok = (cond: unknown, what: string) => { console.log(`  ${cond ? "ok " : "FAIL"} ${what}`); if (!cond) failed++; };

const MD = `---
name: Forma
colors:
  primary: "#0F5C4D"
  surface: "#F7F7F5"
  surface-alt: "#FFFFFF"
  text: "#1C1C1A"
  muted: "#5F625D"
fonts:
  heading: "Inter"
  body: "Inter"
type: [14, 16, 18, 22, 28, 40, 56]
spacing:
  - 8
  - 16
  - 24
  - 48
  - 96
rounded: { sm: 6, md: 12, lg: 20 }
motion:
  level: standard
  duration: 600
---
## Voice
Calm, confident, lots of air.
`;

console.log("tokens");
const t = parseDesignMd(MD);
ok(t.name === "Forma" && t.colors.primary === "#0F5C4D", "reads name and colours");
ok(t.spacing.join() === "8,16,24,48,96", "reads a block list");
ok(t.type.length === 7 && t.rounded.md === 12, "reads inline list and map");
ok(t.motion.level === "standard" && t.notes.includes("lots of air"), "reads motion and the prose");
let threw = false; try { parseDesignMd("no front matter"); } catch { threw = true; } ok(threw, "rejects a file without tokens");
threw = false; try { parseDesignMd(`---\ncolors:\n  primary: red\n  surface: "#fff"\n  text: "#000"\n---`); } catch { threw = true; } ok(threw, "rejects a non-hex colour");
const theme: any = compileThemeJson(t);
ok(theme.version === 3 && theme.settings.color.palette.some((p: any) => p.slug === "surface-alt"), "theme.json has the palette");
ok(theme.settings.spacing.spacingSizes.length === 5 && theme.settings.typography.fontSizes.length === 7, "theme.json has spacing and sizes");
ok(theme.settings.color.custom === false && theme.settings.typography.customFontSize === false, "theme.json locks custom values");
ok(contrast("#000000", "#FFFFFF") === 21, "contrast 21:1");
ok(lintTokens(t).filter((i) => i.severity === "error").length === 0, "good tokens pass");
ok(lintTokens({ ...t, colors: { ...t.colors, text: "#BBBBBB" } }).some((i) => i.rule === "contrast"), "grey text on light fails contrast");
const css = ".a{color:#0F5C4D;padding:16px 24px;margin:13px;font-size:15px;font-family:Comic Sans;color:#ff0000 !important}";
const rules = lintCss(css, t).map((i) => i.rule);
ok(rules.includes("spacing-token") && rules.includes("type-token") && rules.includes("font-token") && rules.includes("color-token") && rules.includes("important"), "linter finds off-token values");
ok(lintCss(".a{color:#0f5c4d;padding:16px 24px;font-size:16px}", t).length === 0, "linter passes token values");

console.log("sections");
ok(SECTIONS.length >= 9 && catalogText().split("\n").length >= 10, "catalog of sections and presets");
const hero = renderSection("hero", { title: "Design that sells", lead: "Short and calm.", actions: [{ label: "Start", url: "/start" }] }, "centered", "split-heading");
ok(hero.includes("lc-s-hero") && hero.includes("lc-split-text") && checkBlocks(hero).length === 0, "hero renders valid blocks with motion");
ok(renderSection("hero", { title: "<b>x</b> & y title" }).includes("&lt;b&gt;x&lt;/b&gt; &amp; y"), "text is escaped");
threw = false; try { renderSection("hero", { title: "x" }); } catch { threw = true; } ok(threw, "slot limits are enforced");

console.log("plans");
const plan = {
  title: "Forma studio",
  sections: [
    { type: "hero", variant: "split", motion: "image-reveal", slots: { title: "Spaces that work for you", lead: "We design calm offices.", actions: [{ label: "Book a visit", url: "/contact" }], media: { url: "https://example.com/a.jpg", alt: "Office" } } },
    { type: "features", motion: "stagger", slots: { title: "Why Forma", items: [{ title: "Fast", body: "Ready in weeks." }, { title: "Fair", body: "Clear prices." }, { title: "Friendly", body: "One contact." }] } },
    { type: "stats", motion: "counter", slots: { items: [{ value: "120+", label: "Offices" }, { value: "98%", label: "Happy teams" }] } },
    { type: "cta", slots: { title: "Ready to talk?", actions: [{ label: "Contact us", url: "/contact" }] } },
  ],
};
const v = validatePlan(plan);
ok(v.ok && v.warnings.length === 0, `good plan passes (${v.errors.map((e) => e.message).join("; ")})`);
const r = renderPlan(plan as any);
ok(checkBlocks(r.markup).length === 0, "rendered page round-trips");
ok(r.presets.length === 3 && r.sections.join() === "hero,features,stats,cta", "render reports sections and presets");
ok(checkStructure(r.markup, plan).length === 0, "structure check passes on own markup");
ok(checkStructure(r.markup.replace(/lc-s-stats/g, "x"), plan).length === 1, "structure check finds a missing section");
const bad = validatePlan({ ...plan, sections: [...plan.sections, { type: "logos", motion: "marquee", slots: { items: [] } }, { type: "hero", slots: { title: "Another hero" } }, { type: "carousel", slots: {} }] });
const br = bad.errors.map((e) => e.rule);
ok(!bad.ok && br.includes("catalog") && br.includes("slot") && br.includes("order") && br.includes("motion-budget"), "bad plan: unknown section, bad slots, two heroes, too much motion");
ok(validatePlan(plan, { motionLevel: "subtle" }).errors.some((e) => e.rule === "motion-level"), "site motion level is enforced");
ok(checkBlocks("<!-- wp:group -->x<!-- wp:paragraph --><!-- /wp:group -->").length > 0, "broken nesting is caught");

console.log("pipeline");
const good = { load: async () => ({ status: 200, html: r.markup, consoleErrors: [] }), evaluate: async (_u: string, _w: number, s: string) => (s.includes("getAnimations") ? { animations: 0, motionElements: 3, endless: 0 } : []) };
const p1 = await runPipeline(good, { url: "https://x", plan, motionExpected: true });
ok(p1.passed && p1.modelImages === 0, `clean page passes without images (${p1.summary})`);
const p2 = await runPipeline({ ...good, load: async () => ({ status: 200, html: "There has been a critical error", consoleErrors: [] }) }, { url: "https://x", plan });
ok(!p2.passed && p2.stoppedAt === "T0 health" && p2.tiers.length === 1, "stops at T0 on a PHP error");
const p3 = await runPipeline({ ...good, evaluate: async (_u, w, s) => (s.includes("getAnimations") ? { animations: 0, motionElements: 1, endless: 0 } : w === 375 ? [{ rule: "overflow-x", message: "sideways" }] : []) }, { url: "https://x", plan });
ok(!p3.passed && p3.stoppedAt === "T2 layout" && p3.summary.includes("@375"), "layout problem at phone width stops at T2");
let crops = 0;
const p4 = await runPipeline({ ...good, diff: async (_u, w) => (w === 1280 ? [{ x: 0, y: 0, w: 300, h: 200 }] : []), judgeCrop: async () => { crops++; return "ok"; } }, { url: "https://x", plan });
ok(p4.passed && crops === 1 && p4.modelImages === 1, "only changed crops go to the vision model");

console.log(failed ? `\n${failed} FAILED` : "\nall design checks passed");
process.exit(failed ? 1 : 0);
