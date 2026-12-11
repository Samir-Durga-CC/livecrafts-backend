import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { config } from "./config.js";
import { assertPublic } from "./net.js";
import { newId } from "./store.js";
import { connector } from "./connector.js";
import { getBrowser, NoLocalBrowserError, scrapeExternalUrl } from "./browser.js";

/**
 * study_reference: read a public web page the way a designer studies a reference, and return a SHORT style profile
 * instead of raw page text - the stack (builder, theme, plugins), the motion setup, the type scale, colours ranked by use,
 * shapes, signature elements, the sections, page weight and problems, plus one image of three scroll positions.
 *
 * purpose "clone" also returns each section's full text and the images, for rebuilding a site the person owns
 * (their own or their client's) with changes. For anyone else's site the agent learns the style only.
 */
export type ReferencePurpose = "style" | "clone";

export interface ReferenceProfile {
  ok: true;
  url: string;
  title: string;
  description: string;
  via: "browser" | "fetch";
  stack: { cms: string; builder: string; theme: string | null; plugins: string[] };
  motion: { libraries: string[]; sliders: string[]; entranceAnimations: number; cssAnimations: number; videos: number; smoothScroll: boolean };
  type: {
    headingFont: string | null; bodyFont: string | null; accentFonts: string[];
    h1: TypeSpec | null; h2: TypeSpec | null; h3: TypeSpec | null; body: TypeSpec | null;
  };
  colors: { background: string | null; text: string | null; accents: string[]; ranked: { hex: string; share: number }[] };
  shape: { radii: string[]; button: Record<string, string> | null; container: number | null; sectionPadding: number | null };
  signatures: string[];
  sections: ReferenceSection[];
  nav: { text: string; href: string }[];
  images?: { src: string; alt: string; width: number; height: number; section: number }[];
  weight: { scripts: number; stylesheets: number; requests: number; transferKB: number | null };
  problems: string[];
  screenshotId?: string;
  note?: string;
}
interface TypeSpec { family: string; size: string; weight: string; transform: string; letterSpacing: string; lineHeight: string }
interface ReferenceSection { index: number; heading: string; text: string; images: number; background: string | null; dark: boolean; height: number }

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
const VIEW = { width: 1440, height: 900 };

/** Runs inside the page. A plain string, so no bundler helpers leak into the browser. */
const PAGE_PROBE = `(purpose) => {
  const d = document, html = d.documentElement.outerHTML;
  const cs = (e) => getComputedStyle(e);
  const clean = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const fam = (e) => e ? cs(e).fontFamily.split(",")[0].replace(/["']/g, "").trim() : null;
  const spec = (e) => { if (!e) return null; const s = cs(e); return { family: fam(e), size: s.fontSize, weight: s.fontWeight, transform: s.textTransform, letterSpacing: s.letterSpacing, lineHeight: s.lineHeight }; };
  const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const big = (sel) => [...d.querySelectorAll(sel)].filter(visible).sort((a, b) => parseFloat(cs(b).fontSize) - parseFloat(cs(a).fontSize))[0] || null;

  // ---- stack
  const assets = [...new Set((html.match(/wp-content\\/(themes|plugins)\\/[\\w-]+/g) || []))];
  const plugins = assets.filter((a) => a.includes("/plugins/")).map((a) => a.split("/").pop());
  const themes = assets.filter((a) => a.includes("/themes/")).map((a) => a.split("/").pop());
  const has = (re) => re.test(html);
  const builder = d.querySelector("[class*=elementor-]") ? "elementor" : d.querySelector("[class*=et_pb_]") ? "divi" : d.querySelector("[class*=vc_row]") ? "wpbakery"
    : d.querySelector("[class*=wp-block-]") && !themes.length ? "gutenberg" : d.querySelector("[class*=wp-block-]") ? "gutenberg + custom theme" : themes.length ? "custom theme" : "none";
  const cms = /wp-content|wp-includes/.test(html) ? "wordpress" : has(/__NEXT_DATA__|\\/_next\\//) ? "next.js" : has(/data-wf-site|webflow/i) ? "webflow" : has(/framerusercontent|data-framer/i) ? "framer" : has(/cdn\\.shopify/) ? "shopify" : "unknown";

  // ---- motion
  const libs = [];
  if (window.gsap || has(/gsap(\\.min)?\\.js|\\/gsap@/i)) libs.push("GSAP");
  if (window.ScrollTrigger || has(/ScrollTrigger/)) libs.push("ScrollTrigger");
  if (window.Lenis || has(/lenis/i)) libs.push("Lenis");
  if (has(/locomotive-scroll/i)) libs.push("Locomotive Scroll");
  if (has(/data-aos=/)) libs.push("AOS");
  if (has(/wow(\\.min)?\\.js/)) libs.push("WOW.js");
  if (window.THREE || has(/three(\\.module)?(\\.min)?\\.js/)) libs.push("three.js");
  if (has(/lottie/i)) libs.push("Lottie");
  if (has(/framer-motion|motion\\.dev/)) libs.push("Motion");
  const sliders = [has(/swiper/i) && "Swiper", has(/slick/i) && "Slick", has(/revslider|rs-module/i) && "Revolution Slider", has(/owl-carousel/i) && "Owl", has(/splide/i) && "Splide", has(/flickity/i) && "Flickity"].filter(Boolean);
  const all = [...d.body.querySelectorAll("*")].slice(0, 4000);
  let cssAnim = 0; for (const e of all) { if (cs(e).animationName !== "none") cssAnim++; }

  // ---- type
  const h1 = big("h1"), h2 = big("h2"), h3 = big("h3");
  const bodyEl = [...d.querySelectorAll("main p, article p, section p, p")].find((p) => visible(p) && clean(p.textContent).length > 40) || d.querySelector("p");
  const fonts = new Map(); for (const e of d.querySelectorAll("h1,h2,h3,h4,p,a,li,span,button")) { const f = fam(e); if (f) fonts.set(f, (fonts.get(f) || 0) + 1); }
  const SCRIPT = /script|hand|brush|signature|dancing|pacifico|satisfy|vibes|allura|sacramento|caveat|kaushan|lobster|parisienne|playball|yellowtail|marck|cookie|alex brush|amatic|shadows into|homemade|kalam|courgette|great/i;
  const mainFonts = new Set([fam(h1 || h2), fam(bodyEl)].filter(Boolean));
  const accentFonts = [];
  for (const e of all) {
    if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || !visible(e)) continue;
    const f = fam(e), s = cs(e);
    if (!f || mainFonts.has(f) || accentFonts.includes(f)) continue;
    if (SCRIPT.test(f) || s.fontFamily.includes("cursive") || (parseFloat(s.fontSize) >= 28 && clean(e.textContent).length < 40)) accentFonts.push(f);
    if (accentFonts.length >= 3) break;
  }

  // ---- colours (weighted by visible area for backgrounds, by text nodes for text)
  const rgb = (v) => { const m = v && v.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(",").map((x) => parseFloat(x)); if (p.length > 3 && p[3] < 0.5) return null; return "#" + p.slice(0, 3).map((n) => Math.round(n).toString(16).padStart(2, "0")).join(""); };
  const bgArea = new Map(), txt = new Map(), accentUse = new Map();
  const add = (m, k, n) => { if (k) m.set(k, (m.get(k) || 0) + n); };
  for (const e of all) {
    const s = cs(e), r = e.getBoundingClientRect();
    add(bgArea, rgb(s.backgroundColor), Math.min(r.width * r.height, 2e6) / 1e4);
    const own = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join("");
    if (own) add(txt, rgb(s.color), own.length);
    if (/^(A|BUTTON)$/.test(e.tagName) || /btn|button/i.test(String(e.className))) { add(accentUse, rgb(s.backgroundColor), 3); }
    if (/^(H1|H2|H3|SPAN|EM|STRONG)$/.test(e.tagName)) add(accentUse, rgb(s.color), 1);
  }
  const sat = (hex) => { const n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b); return mx === 0 ? 0 : (mx - mn) / mx; };
  const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
  const totalBg = [...bgArea.values()].reduce((a, b) => a + b, 0) || 1;
  const ranked = top(bgArea, 8).map(([hex, v]) => ({ hex, share: Math.round((v / totalBg) * 100) }));
  const accents = top(accentUse, 20).map(([h]) => h).filter((h) => sat(h) > 0.35).slice(0, 4);

  // ---- shape
  const radii = new Map(); for (const e of all) { const r = cs(e).borderRadius; if (r && r !== "0px") add(radii, r, 1); }
  const looksLikeButton = (e) => { const r = e.getBoundingClientRect(), s = cs(e); return r.width >= 80 && r.height >= 30 && clean(e.textContent).length >= 3 && (rgb(s.backgroundColor) || parseFloat(s.borderWidth) > 0); };
  const btn = [...d.querySelectorAll(".elementor-button, .wp-block-button__link, a[class*=btn], a[class*=button], a[class*=cta], .btn, .button")].find((e) => visible(e) && looksLikeButton(e))
    || [...d.querySelectorAll("button, input[type=submit]")].find((e) => visible(e) && looksLikeButton(e));
  const button = btn ? (() => { const s = cs(btn); return { background: rgb(s.backgroundColor) || "transparent", color: rgb(s.color) || "", radius: s.borderRadius, padding: s.padding, font: fam(btn) + " " + s.fontSize + "/" + s.fontWeight, transform: s.textTransform, border: s.borderWidth !== "0px" ? s.borderWidth + " " + (rgb(s.borderColor) || "") : "none" }; })() : null;
  let container = null; for (const e of all) { const s = cs(e); if (s.maxWidth !== "none" && /px$/.test(s.maxWidth)) { const v = parseFloat(s.maxWidth); if (v >= 960 && v <= 1700) { container = v; break; } } }

  // ---- sections: the page's top-level blocks
  const cand = [...d.querySelectorAll("section, .elementor-top-section, .e-con.e-parent, .wp-block-group.alignfull, .wp-block-cover, main > div, header, footer")]
    .filter((e) => visible(e) && e.getBoundingClientRect().height >= 140);
  const tops = cand.filter((e) => !cand.some((o) => o !== e && o.contains(e)));
  const lum = (hex) => { if (!hex) return 1; const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };
  const sectionBg = (e) => { let x = e; while (x && x !== d.body) { const b = rgb(cs(x).backgroundColor); if (b) return b; x = x.parentElement; } return rgb(cs(d.body).backgroundColor); };
  const pads = [];
  const images = [];
  const sections = tops.slice(0, 28).map((e, i) => {
    const s = cs(e); pads.push(parseFloat(s.paddingTop) || 0);
    const imgs = [...e.querySelectorAll("img")].filter((im) => (im.naturalWidth || im.width) > 60);
    if (purpose === "clone") for (const im of imgs.slice(0, 12)) images.push({ src: im.currentSrc || im.src, alt: im.alt || "", width: im.naturalWidth, height: im.naturalHeight, section: i });
    const bgImg = (s.backgroundImage.match(/url\\(["']?([^"')]+)/) || [])[1];
    if (purpose === "clone" && bgImg && !/^data:/.test(bgImg)) images.push({ src: new URL(bgImg, location.href).href, alt: "(background)", width: 0, height: 0, section: i });
    const hd = e.querySelector("h1,h2,h3");
    const t = clean(e.innerText);
    const bg = sectionBg(e);
    return { index: i, heading: clean(hd && hd.textContent).slice(0, 140), text: purpose === "clone" ? t.slice(0, 1500) : t.slice(0, 160), images: imgs.length + (bgImg ? 1 : 0), background: bg, dark: lum(bg) < 0.35, height: Math.round(e.getBoundingClientRect().height) };
  });
  pads.sort((a, b) => a - b);

  // ---- signatures
  const sig = [];
  const heads = [...d.querySelectorAll("h1,h2")].filter(visible);
  if (heads.length && heads.filter((h) => cs(h).textTransform === "uppercase").length / heads.length > 0.5) sig.push("uppercase display headings");
  if (h1 && parseFloat(cs(h1).fontSize) >= 56 || h2 && parseFloat(cs(h2).fontSize) >= 52) sig.push("very large headings (56px+)");
  if (heads.some((h) => [...h.querySelectorAll("span,em,strong,mark")].some((s) => rgb(cs(s).color) && rgb(cs(s).color) !== rgb(cs(h).color)))) sig.push("two-tone headings (an accent-coloured word)");
  if (accentFonts.length) sig.push("handwritten/script accent font: " + accentFonts.join(", "));
  if (all.some((e) => parseFloat(cs(e).webkitTextStrokeWidth || "0") > 0)) sig.push("outline (stroked) text");
  if (all.some((e) => parseFloat(cs(e).fontSize) >= 120 && clean(e.textContent).length > 2 && clean(e.textContent).length < 40)) sig.push("oversized decorative type (120px+)");
  const firstVideo = d.querySelector("video"); if (firstVideo && firstVideo.getBoundingClientRect().top < innerHeight) sig.push("video hero");
  const rounded = [...d.querySelectorAll("img")].filter((im) => visible(im) && parseFloat(cs(im).borderRadius) >= 16).length; if (rounded >= 4) sig.push("rounded images (" + rounded + ")");
  if (sections.filter((s) => s.dark).length >= 2) sig.push("dark sections (" + sections.filter((s) => s.dark).length + " of " + sections.length + ")");
  if (all.some((e) => /clip-path|mask/.test(cs(e).clipPath + cs(e).maskImage) && cs(e).clipPath !== "none")) sig.push("clipped/masked shapes");
  if (d.querySelector("[class*=marquee], marquee")) sig.push("marquee / ticker");
  if (all.some((e) => cs(e).position === "sticky")) sig.push("sticky elements");
  if (all.some((e) => /blur/.test(cs(e).backdropFilter))) sig.push("glass / backdrop blur");

  // ---- weight + problems
  const res = performance.getEntriesByType("resource");
  const nav = performance.getEntriesByType("navigation")[0];
  const transfer = res.reduce((a, r) => a + (r.transferSize || 0), nav ? nav.transferSize || 0 : 0);
  const scripts = d.scripts.length, sheets = d.querySelectorAll("link[rel=stylesheet]").length;
  const problems = [];
  if (!clean(d.title)) problems.push("empty <title>");
  if (!d.querySelector("h1")) problems.push("no H1 on the page");
  if (d.querySelectorAll("h1").length > 1) problems.push(d.querySelectorAll("h1").length + " H1 headings");
  if (!d.querySelector('meta[name="description"]')) problems.push("no meta description");
  if (scripts > 60) problems.push(scripts + " script tags (heavy)");
  const noAlt = [...d.querySelectorAll("img")].filter((im) => visible(im) && !im.alt).length; if (noAlt) problems.push(noAlt + " visible images without alt text");
  const bigImgs = res.filter((r) => r.initiatorType === "img" && r.transferSize > 300000).length; if (bigImgs) problems.push(bigImgs + " images over 300 KB");
  if ([...d.styleSheets].length === 0 || fam(d.body) === "Times New Roman") problems.push("stylesheets did not load (browser default font)");

  return {
    title: clean(d.title), description: (d.querySelector('meta[name="description"]') || {}).content || "",
    stack: { cms, builder, theme: themes[0] || null, plugins: plugins.slice(0, 20) },
    motion: { libraries: libs, sliders, entranceAnimations: d.querySelectorAll('[data-settings*="_animation"], .elementor-invisible, [data-aos], .wow').length, cssAnimations: cssAnim, videos: d.querySelectorAll("video").length, smoothScroll: libs.includes("Lenis") || libs.includes("Locomotive Scroll") },
    type: { headingFont: fam(h1 || h2), bodyFont: fam(bodyEl), accentFonts, h1: spec(h1), h2: spec(h2), h3: spec(h3), body: spec(bodyEl) },
    colors: (() => {
      const background = rgb(cs(d.body).backgroundColor) || (ranked[0] && ranked[0].hex) || "#ffffff";
      const text = (top(txt, 10).find(([h]) => Math.abs(lum(h) - lum(background)) > 0.45) || top(txt, 1)[0] || [null])[0];
      return { background, text, accents: accents.filter((a) => a !== text), ranked };
    })(),
    shape: { radii: top(radii, 4).map(([r]) => r), button, container, sectionPadding: pads.length ? Math.round(pads[Math.floor(pads.length / 2)]) : null },
    signatures: sig, sections,
    nav: [...d.querySelectorAll("header a, nav a")].filter(visible).map((a) => ({ text: clean(a.textContent).slice(0, 40), href: a.href })).filter((l) => l.text).slice(0, 14),
    images: purpose === "clone" ? images.filter((x) => /^https?:/.test(x.src)).slice(0, 60) : undefined,
    weight: { scripts, stylesheets: sheets, requests: res.length + 1, transferKB: transfer ? Math.round(transfer / 1024) : null },
    problems,
  };
}`;

/** Choose the privacy-preserving option on a cookie banner, so it does not cover the screenshots. */
const DECLINE_COOKIES = `(() => {
  const re = /^(reject all|reject|decline|decline all|only necessary|necessary only|use necessary cookies only|deny)$/i;
  const b = [...document.querySelectorAll("button, a[role=button], [role=button]")].find((x) => re.test((x.textContent || "").trim()));
  if (b) { b.click(); return true; } return false;
})()`;

export async function studyReference(url0: string, purpose: ReferencePurpose = "style"): Promise<ReferenceProfile> {
  let u: URL;
  try { u = new URL(url0.trim()); } catch { throw new Error("Give a full address, like https://example.com/."); }
  await assertPublic(u);
  let browser;
  try { browser = await getBrowser(); } catch (e) {
    if (!(e instanceof NoLocalBrowserError)) throw e;
    return studyWithoutBrowser(u, purpose);
  }
  const ctx = await browser.newContext({ viewport: VIEW, userAgent: UA, locale: "en-US" });
  await ctx.addInitScript("window.__name = window.__name || ((f) => f);");
  try {
    const page = await ctx.newPage();
    await page.goto(u.href, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForLoadState("load", { timeout: 12_000 }).catch(() => {});
    await page.evaluate(DECLINE_COOKIES).catch(() => false);
    // Scroll through once: lazy images and scroll-triggered sections load, as they do for a visitor.
    const height = await page.evaluate("document.documentElement.scrollHeight") as number;
    for (let y = 0, i = 0; y < height && i < 30; y += VIEW.height * 0.8, i++) { await page.evaluate(`window.scrollTo(0, ${Math.round(y)})`); await page.waitForTimeout(120); }
    await page.evaluate("window.scrollTo(0, 0)"); await page.waitForTimeout(400);

    const data: any = await page.evaluate(`(${PAGE_PROBE})(${JSON.stringify(purpose)})`);

    // Three moments of the page, small, in one image: the top, a third down, two thirds down.
    const shots: Buffer[] = [];
    for (const f of [0, 0.33, 0.66]) {
      await page.evaluate(`window.scrollTo(0, ${Math.round(Math.max(0, height - VIEW.height) * f)})`);
      await page.waitForTimeout(f ? 650 : 200);
      shots.push(await page.screenshot({ type: "jpeg", quality: 70, timeout: 20_000 }));
    }
    const screenshotId = await stackShots(shots);
    return { ok: true, url: page.url(), via: "browser", ...data, screenshotId };
  } finally { await ctx.close().catch(() => {}); }
}

/** Three 1440x900 screenshots -> one 640px-wide image (three frames under each other with a thin gap). */
async function stackShots(shots: Buffer[]): Promise<string> {
  const W = 640, H = Math.round(640 * VIEW.height / VIEW.width), GAP = 6;
  const frames = await Promise.all(shots.map((s) => sharp(s).resize(W, H, { fit: "cover", position: "top" }).png().toBuffer()));
  const out = await sharp({ create: { width: W, height: H * frames.length + GAP * (frames.length - 1), channels: 3, background: "#d0d0d0" } })
    .composite(frames.map((input, i) => ({ input, top: i * (H + GAP), left: 0 })))
    .png({ compressionLevel: 9 }).toBuffer();
  const dir = path.join(config.dataDir, "screens");
  fs.mkdirSync(dir, { recursive: true });
  const id = newId("shot");
  fs.writeFileSync(path.join(dir, id + ".png"), out);
  return id;
}

/** No browser here (no local Chrome and no Steel): what a plain fetch and the person's computer can tell. */
async function studyWithoutBrowser(u: URL, purpose: ReferencePurpose): Promise<ReferenceProfile> {
  const page: any = connector.hasBrowser() ? await connector.browserCmd("scrapeUrl", { url: u.href }).catch(() => null) : null;
  const basic: any = page ?? await scrapeExternalUrl(u.href).catch(() => ({}));
  const html = await fetch(u.href, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15_000) }).then((r) => r.text()).catch(() => "");
  const assets = [...new Set(html.match(/wp-content\/(themes|plugins)\/[\w-]+/g) ?? [])];
  const has = (re: RegExp) => re.test(html);
  const libs = [has(/gsap/i) && "GSAP", has(/ScrollTrigger/) && "ScrollTrigger", has(/lenis/i) && "Lenis", has(/data-aos=/) && "AOS", has(/lottie/i) && "Lottie", has(/three(\.min)?\.js/) && "three.js"].filter(Boolean) as string[];
  const hex = (v: string) => { const m = v?.match(/rgba?\(([^)]+)\)/); return m ? "#" + m[1].split(",").slice(0, 3).map((n) => Math.round(parseFloat(n)).toString(16).padStart(2, "0")).join("") : v; };
  return {
    ok: true, url: u.href, via: "fetch", title: basic.title ?? "", description: basic.description ?? "",
    stack: { cms: /wp-content/.test(html) ? "wordpress" : "unknown", builder: /elementor/.test(html) ? "elementor" : /et_pb_/.test(html) ? "divi" : /wp-block-/.test(html) ? "gutenberg" : "unknown",
      theme: assets.find((a) => a.includes("/themes/"))?.split("/").pop() ?? null, plugins: assets.filter((a) => a.includes("/plugins/")).map((a) => a.split("/").pop()!) },
    motion: { libraries: libs, sliders: [has(/swiper/i) && "Swiper", has(/slick/i) && "Slick", has(/revslider/i) && "Revolution Slider"].filter(Boolean) as string[], entranceAnimations: (html.match(/_animation|data-aos=/g) ?? []).length, cssAnimations: 0, videos: (html.match(/<video/g) ?? []).length, smoothScroll: libs.includes("Lenis") },
    type: { headingFont: basic.fonts?.[0] ?? null, bodyFont: basic.fonts?.[1] ?? null, accentFonts: [], h1: null, h2: null, h3: null, body: null },
    colors: { background: null, text: null, accents: [], ranked: (basic.colors ?? []).slice(0, 8).map((c: string) => ({ hex: hex(c), share: 0 })) },
    shape: { radii: [], button: null, container: null, sectionPadding: null },
    signatures: [],
    sections: (basic.sections ?? []).map((s: any, i: number) => ({ index: i, heading: s.heading ?? "", text: String(s.textPreview ?? "").slice(0, purpose === "clone" ? 1500 : 160), images: 0, background: null, dark: false, height: 0 })),
    nav: (basic.links ?? []).slice(0, 14),
    weight: { scripts: (html.match(/<script/g) ?? []).length, stylesheets: (html.match(/rel=["']stylesheet/g) ?? []).length, requests: 0, transferKB: Math.round(html.length / 1024) },
    problems: [],
    note: "No browser was available here (Steel or a local Chrome), so this is a lighter reading: no measured type scale, ranked colours, signatures or screenshot.",
  };
}

// ------------------------------------------------------------------------------------------------ style rules

const px = (v?: string | null) => (v ? Math.round(parseFloat(v)) + "px" : "?");
const describe = (t: TypeSpec | null) => (t ? `${t.family} ${px(t.size)}/${t.weight}${t.transform !== "none" ? " " + t.transform : ""}${t.letterSpacing !== "normal" ? ", tracking " + t.letterSpacing : ""}` : "-");

/**
 * Turn one or more profiles into house-style rules the agent follows when it builds: written as rules, short,
 * concrete (exact fonts, colours, sizes), and with the signature moves named. People can edit the result.
 */
export function styleRules(profiles: ReferenceProfile[], name = "House style"): string {
  const lines: string[] = [`# ${name}`, `Learned from: ${profiles.map((p) => p.url).join(", ")}`, ""];
  for (const p of profiles) {
    const host = new URL(p.url).hostname + new URL(p.url).pathname.replace(/\/$/, "");
    lines.push(`## ${p.title || host}`);
    lines.push(`- Type: headings ${describe(p.type.h1 ?? p.type.h2)}; section titles ${describe(p.type.h2)}; body ${describe(p.type.body)}.`);
    if (p.type.accentFonts.length) lines.push(`- Accent font (sparingly, one word over a heading): ${p.type.accentFonts.join(", ")}.`);
    lines.push(`- Colours: background ${p.colors.background ?? "?"}, text ${p.colors.text ?? "?"}, accent ${p.colors.accents.join(" / ") || "?"}. Main surfaces: ${p.colors.ranked.slice(0, 4).map((c) => `${c.hex}${c.share ? " " + c.share + "%" : ""}`).join(", ")}.`);
    const b = p.shape.button;
    lines.push(`- Shape: container ${p.shape.container ? p.shape.container + "px" : "?"}, section padding ~${p.shape.sectionPadding ?? "?"}px, radii ${p.shape.radii.join(", ") || "none"}${b ? `; buttons ${b.background} on ${b.color}, radius ${b.radius}, ${b.transform !== "none" ? b.transform + ", " : ""}${b.font}` : ""}.`);
    if (p.signatures.length) lines.push(`- Signature moves: ${p.signatures.join("; ")}.`);
    lines.push(`- Motion today: ${[...p.motion.libraries, ...p.motion.sliders].join(", ") || "none"}${p.motion.entranceAnimations ? `, ${p.motion.entranceAnimations} entrance animations` : ""}. Rebuild motion with Livecrafts motion classes (lc-reveal, lc-stagger, lc-parallax…), not sliders or heavy libraries.`);
    lines.push(`- Built with: ${p.stack.builder}${p.stack.theme ? ` (theme ${p.stack.theme})` : ""}.`);
    lines.push("");
  }
  lines.push("## Rules");
  lines.push("- One idea per page; 2-3 signature moments; quiet elsewhere.");
  lines.push("- Use the fonts and colours above exactly; never default theme colours or random gradients.");
  lines.push("- Real photos or a consistent generated set; no stock-looking mixes, no emoji icons.");
  lines.push("- No generic hero + three icon cards + testimonials + CTA layout unless the content asks for it.");
  return lines.join("\n");
}

/** What the model gets: the profile without empty noise. */
export function forModel(p: ReferenceProfile) {
  const { screenshotId, ...rest } = p;
  return { ...rest, ...(screenshotId ? { imageForModel: screenshotId, imageCaption: `${p.url}: top, a third down, two thirds down (desktop 1440px)` } : {}) };
}
