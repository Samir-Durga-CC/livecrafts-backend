/// <reference lib="dom" />
import type { BrowserContext, Page } from "playwright-core";
import { getBrowser } from "./browser.js";
import { assertPublic } from "./net.js";

// Keep the page's code, forms, cookies and arbitrary attributes off the destination.
// The browser supplies measurements. Only this module emits markup.
const properties = (
  "display position top right bottom left z-index overflow-x overflow-y box-sizing width height min-width max-width min-height max-height aspect-ratio " +
  "padding-top padding-right padding-bottom padding-left margin-top margin-right margin-bottom margin-left " +
  "flex-direction flex-grow flex-shrink flex-basis flex-wrap order justify-content align-items align-self align-content row-gap column-gap grid-template-columns grid-column-start grid-column-end " +
  "background-color background-size background-position background-repeat border-radius border-top border-bottom border-left border-right box-shadow object-fit object-position " +
  "color font-size font-family font-weight font-style line-height letter-spacing text-align text-transform text-decoration-line white-space vertical-align list-style-type " +
  "transform opacity visibility transition-duration transition-property pointer-events cursor"
).split(" ");
const moving = ["transform", "opacity", "color", "background-color", "box-shadow", "border-radius"];
type Styles = Record<string, string>;
type Frame = { offset: number; style: Styles };
type Item = {
  svg?: { tag: string; attrs: Record<string, string> }[];
  pseudo?: { side: string; style: Styles; text: string; bg?: string }[];
  embed?: string;
  video?: string;
  play?: boolean;
  search?: boolean;
  placeholder?: string;
  linked?: number;
  index?: number;
  fade?: boolean;
  menu?: boolean;
  control?: number;
  label?: string;
  tag: string;
  parent: number;
  text?: string;
  style?: Styles;
  src?: string;
  bg?: string;
  alt?: string;
  href?: string;
  id?: string;
  reveal?: string;
  delay?: number;
  track?: boolean;
  slide?: boolean;
  autoplay?: number;
  counter?: number;
  frames?: Frame[];
  duration?: number;
  repeat?: boolean;
  hover?: Styles;
  scroll?: Frame[];
};
export type Capture = {
  fonts?: { family: string; weight: string; style: string; range: string; url: string; bytes?: string }[];
  title: string;
  nodes: Item[];
  tablet: Styles[];
  mobile: Styles[];
  skipped: number;
  triggers: number;
  height: number;
};

/** What the capture is doing right now, for the person watching ("Scrolled 4200 of 10313 px", "Image 12 of 28"). */
export type CloneStage = "open" | "scroll" | "measure" | "motion" | "hover" | "sizes" | "upload" | "save";
export type CloneSection = { heading: string; top: number; height: number };
export type CloneProgress = (p: { stage: CloneStage; done?: number; total?: number; sections?: CloneSection[] }) => void;

/** The page's visible blocks from top to bottom (header, each section, footer), named by their first heading. */
const SECTIONS = `(() => {
  let root = document.body;
  for (let i = 0; i < 6; i++) {
    const kids = [...root.children].filter((e) => e.getBoundingClientRect().height > 40);
    const big = kids.find((e) => e.getBoundingClientRect().height > document.documentElement.scrollHeight * 0.6);
    if (kids.length > 2 || !big) break;
    root = big;
  }
  return [...root.children].map((e) => {
    const r = e.getBoundingClientRect();
    if (r.height < 120 || getComputedStyle(e).display === "none") return null;
    const h = e.querySelector("h1,h2,h3,h4");
    const tag = e.localName;
    const text = (h?.textContent || (tag === "header" ? "Header" : tag === "footer" ? "Footer" : e.textContent || "")).replace(/\\s+/g, " ").trim().slice(0, 80);
    return { heading: text, top: Math.round(r.top + scrollY), height: Math.round(r.height) };
  }).filter(Boolean).slice(0, 30);
})()`;

export async function measurePage(page: Page, progress?: CloneProgress): Promise<Capture> {
  await page.evaluate(() => Promise.race([document.fonts.ready.then(() => true), new Promise((r) => setTimeout(() => r(false), 5000))])).catch(() => {});
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  const scrollEnd = Math.min(height, 36000);
  const sections = progress ? ((await page.evaluate(SECTIONS).catch(() => [])) as CloneSection[]) : [];
  for (let y = 0; y < scrollEnd; y += 650) {
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), y);
    await page.waitForTimeout(140);
    if ((y / 650) % 3 === 0) progress?.({ stage: "scroll", done: Math.min(scrollEnd, y + 900), total: height, ...(y ? {} : { sections }) });
  }
  progress?.({ stage: "measure", done: scrollEnd, total: height });
  await page.waitForTimeout(700);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.waitForTimeout(700);
  const result = await page.evaluate(
    ({ properties, moving }) => {
      const nodes: Item[] = [],
        elements: (HTMLElement | SVGSVGElement | null)[] = [];
      let skipped = 0;
      const visit = (n: Node, parent: number) => {
        if (nodes.length >= 6000) throw Error("Page exceeds 6000 nodes. Rebuild in sections.");
        if (n.nodeType === Node.TEXT_NODE) {
          if (n.textContent) {
            nodes.push({ parent, tag: "#", text: n.textContent.replace(/\s+/g, " ") });
            elements.push(null);
          }
          return;
        }
        if (!(n instanceof HTMLElement || n instanceof SVGSVGElement)) return;
        if (
          n instanceof HTMLFormElement &&
          n.matches("[role=search],.search-form") &&
          n.querySelector("input[name=s],input[type=search]")
        ) {
          const field = n.querySelector<HTMLInputElement>("input[name=s],input[type=search]");
          nodes.push({ parent, tag: "form", search: true, placeholder: field?.placeholder });
          elements.push(n);
          return;
        }
        if (n.matches("script,style,link,noscript,template,meta,source,script *,.swiper-slide-duplicate")) return;
        if (
          n instanceof HTMLIFrameElement &&
          /^https:\/\/(?:www\.)?(?:youtube(?:-nocookie)?\.com\/embed\/|player\.vimeo\.com\/video\/)/.test(n.src)
        ) {
          nodes.push({ parent, tag: "iframe", embed: n.src, label: n.title });
          elements.push(n);
          return;
        }
        if (n.matches("iframe,object,embed,canvas,form,input,select,textarea,audio,dialog")) {
          skipped++;
          return;
        }
        const i = nodes.length,
          item: Item = { parent, tag: n.localName };
        nodes.push(item);
        elements.push(n);
        if (n instanceof SVGSVGElement) {
          const shapes = [...n.querySelectorAll("path,circle,line,polygon,polyline,ellipse,rect")].filter(
            (e) => !e.closest("defs,mask,clipPath"),
          );
          if (!shapes.length || shapes.length > 100) {
            skipped++;
            nodes.pop();
            elements.pop();
            return;
          }
          item.svg = [n, ...shapes].map((e) => {
            const attrs = Object.fromEntries([...e.attributes].map((a) => [a.name, a.value]));
            const cs = getComputedStyle(e);
            for (const key of ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "fill-rule"])
              attrs[key] = cs.getPropertyValue(key);
            return { tag: e.localName, attrs };
          });
          return;
        }
        if (n instanceof HTMLVideoElement) {
          item.video = n.currentSrc || n.src || n.querySelector("source")?.src;
          item.src = n.poster;
          item.play = n.autoplay && (n.muted || n.defaultMuted);
          if (!item.video) skipped++;
        }
        if (n.id) item.id = n.id;
        item.label = n.getAttribute("aria-label") || undefined;
        if (
          n.matches("button,[role=button]") &&
          /hamburger|menu[-_ ]?toggle|mobile[-_ ]?menu|toggle[-_ ]?menu|open[-_ ]?menu/i.test(n.className + " " + item.label)
        )
          item.menu = true;
        if (n.matches(".swiper-button-next,.slick-next")) item.control = 1;
        if (n.matches(".swiper-button-prev,.slick-prev")) item.control = -1;
        if (n instanceof HTMLImageElement) {
          item.src = n.currentSrc || n.dataset.src || (n.getAttribute("src") ? n.src : undefined);
          if (item.src === location.href) item.src = undefined;
          item.alt = n.alt;
        }
        if (n instanceof HTMLAnchorElement && n.hasAttribute("href"))
          item.href = n.getAttribute("href")?.startsWith("#") ? n.hash : n.href;
        for (const side of ["::before", "::after"]) {
          const ps = getComputedStyle(n, side);
          if (ps.display === "none" || ["normal", "none"].includes(ps.content) || !ps.content.startsWith('"')) continue;
          const text = ps.content.slice(1, -1);
          const bg = ps.backgroundImage.match(/url\("([^"]+)"\)/)?.[1];
          if (
            !text &&
            !bg &&
            ps.backgroundColor === "rgba(0, 0, 0, 0)" &&
            ps.borderTopWidth === "0px" &&
            ps.borderLeftWidth === "0px"
          )
            continue;
          (item.pseudo ??= []).push({
            side,
            text,
            bg,
            style: Object.fromEntries(properties.map((k) => [k, ps.getPropertyValue(k)])),
          });
        }
        const bg = getComputedStyle(n).backgroundImage.match(/url\("([^"]+)"\)/);
        if (bg) item.bg = bg[1];
        let settings: any = {};
        try {
          settings = JSON.parse(n.dataset.settings || "{}") || {};
        } catch {}
        item.reveal = settings._animation || settings.animation || n.dataset.aos;
        item.delay = Number(settings._animation_delay || n.dataset.aosDelay || 0);
        if (n.matches(".swiper-wrapper,.slick-track")) {
          item.track = true;
          const swiper = (n.parentElement as any)?.swiper;
          item.autoplay = swiper?.autoplay?.running ? Number(swiper.params?.autoplay?.delay || 0) : 0;
          item.fade = swiper?.params?.effect === "fade";
          const peer = swiper?.thumbs?.swiper?.wrapperEl;
          if (peer instanceof HTMLElement) {
            const key = elements.indexOf(peer);
            if (key >= 0) {
              item.linked = i;
              nodes[key].linked = i;
            }
          }
        }
        if (n.matches(".swiper-slide,.slick-slide")) {
          item.slide = true;
          if (n.dataset.swiperSlideIndex) item.index = Number(n.dataset.swiperSlideIndex);
        }
        if (n.matches(".elementor-counter-number[data-to-value]")) item.counter = Number(n.dataset.toValue);
        const animation = n.getAnimations().find((a) => a instanceof CSSAnimation);
        if (animation?.effect instanceof KeyframeEffect) {
          const timing = animation.effect.getComputedTiming();
          item.duration = Number(timing.duration);
          item.repeat = timing.iterations === Infinity;
          item.frames = animation.effect
            .getKeyframes()
            .slice(0, 40)
            .map((k) => ({
              offset: k.computedOffset,
              style: Object.fromEntries(moving.filter((p) => typeof k[p] === "string").map((p) => [p, String(k[p])])),
            }));
        }
        for (const child of n.childNodes) visit(child, i);
      };
      visit(document.body, -1);
      const w = window as any;
      w.__lcElements = elements;
      w.__lcStyles = () =>
        elements.map((n) => {
          if (!n) return {};
          const cs = getComputedStyle(n),
            typed = n.computedStyleMap();
          return Object.fromEntries(
            properties.map((p) => [
              p,
              /^(width|height|grid-template-columns|margin-.*|top|right|bottom|left|line-height)$/.test(p)
                ? String(typed.get(p) ?? cs.getPropertyValue(p))
                : cs.getPropertyValue(p),
            ]),
          );
        });
      const styles = w.__lcStyles();
      nodes.forEach((n, i) => {
        if (elements[i]) n.style = styles[i];
      });
      const loaded = new Set(performance.getEntriesByType("resource").map((e) => e.name));
      const fonts: NonNullable<Capture["fonts"]> = [];
      for (const sheet of document.styleSheets) {
        try {
          for (const rule of sheet.cssRules) {
            if (!(rule instanceof CSSFontFaceRule)) continue;
            const src = rule.style.getPropertyValue("src").match(/url\(["']?([^"')]+\.woff2(?:\?[^"')]+)?)/i)?.[1];
            if (!src) continue;
            const url = new URL(src, sheet.href || location.href).href;
            if (!loaded.has(url)) continue;
            fonts.push({
              url,
              family: rule.style.fontFamily.replace(/['"]/g, ""),
              weight: rule.style.fontWeight || "400",
              style: rule.style.fontStyle || "normal",
              range: rule.style.getPropertyValue("unicode-range"),
            });
          }
        } catch {
          /* Cross-origin CSS */
        }
      }
      return {
        nodes,
        fonts: fonts.slice(0, 48),
        skipped,
        title: document.title,
        triggers: Number(w.ScrollTrigger?.getAll?.().length || 0),
      };
    },
    { properties, moving },
  );
  const { nodes } = result;
  // Track scroll scrubs at their actual start/end rather than guessing from library names.
  const ranges: [number, number, number[]][] = await page.evaluate(() =>
    ((window as any).ScrollTrigger?.getAll?.() || [])
      .filter((t: any) => t.vars?.scrub)
      .slice(0, 10)
      .map((t: any) => [
        t.start,
        t.end,
        (t.animation?.getChildren?.() || [t.animation])
          .flatMap((a: any) => a?.targets?.() || [])
          .map((e: Element) => (window as any).__lcElements.indexOf(e)),
      ]),
  );
  if (ranges.length) progress?.({ stage: "motion", done: 0, total: ranges.length });
  for (const [start, end, targets] of ranges) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const samples: Styles[][] = [];
    for (let step = 0; step <= 4; step++) {
      await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), start + ((end - start) * step) / 4);
      await page.waitForTimeout(230);
      samples.push(
        await page.evaluate(() =>
          (window as any).__lcElements.map((e: HTMLElement | null) => {
            if (!e) return {};
            const s = getComputedStyle(e);
            return { transform: s.transform, opacity: s.opacity };
          }),
        ),
      );
    }
    nodes.forEach((n, i) => {
      if (!targets.includes(i) || !n.style || n.track || n.frames || n.reveal) return;
      const keys = ["transform", "opacity"].filter((k) => samples.some((s) => s[i][k] !== samples[0][i][k]));
      if (keys.length)
        n.scroll = samples.map((s, j) => ({
          offset: Math.max(0, Math.min(1, (start + ((end - start) * j) / 4) / Math.max(1, height - 900))),
          style: Object.fromEntries(keys.map((k) => [k, s[i][k]])),
        }));
    });
  }
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  const targets: number[] = await page.evaluate(() =>
    (window as any).__lcElements
      .flatMap((e: HTMLElement | null, i: number) =>
        e?.matches("button,a,summary,[role=button]") && e.offsetWidth && getComputedStyle(e).transitionDuration !== "0s"
          ? [i]
          : [],
      )
      .slice(0, 16),
  );
  progress?.({ stage: "hover", done: 0, total: targets.length });
  for (const i of targets) {
    const el = await page.evaluateHandle((i) => (window as any).__lcElements[i] as HTMLElement, i);
    try {
      await el.hover({ timeout: 750 });
      await page.waitForTimeout(220);
      const hover = await el.evaluate(
        (e, keys) => Object.fromEntries(keys.map((k) => [k, getComputedStyle(e).getPropertyValue(k)])),
        moving,
      );
      nodes[i].hover = Object.fromEntries(Object.entries(hover).filter(([k, v]) => nodes[i].style?.[k] !== v));
    } catch {
      /* covered or removed by the page */
    } finally {
      await el.dispose();
    }
  }
  await page.mouse.move(0, 0);
  const resize = async (width: number) => {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await page.waitForTimeout(650);
    return (await page.evaluate(() => (window as any).__lcStyles())) as Styles[];
  };
  progress?.({ stage: "sizes" });
  return { ...result, height, tablet: await resize(820), mobile: await resize(390) };
}

/** The whole capture (browser, page, scrolling, measuring) never takes longer than this. */
export const CAPTURE_LIMIT_MS = 150_000;

export async function captureReference(url: string, allowed: (url: string) => boolean, signal?: AbortSignal, progress?: CloneProgress, limitMs = CAPTURE_LIMIT_MS) {
  let ctx: BrowserContext | undefined;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stop = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error(`The reference page did not finish loading within ${Math.ceil(limitMs / 1000)}s (the site or the browser is slow). Try again, or study it in style mode instead.`)), limitMs);
    onAbort = () => reject(signal?.reason ?? Error("Stopped."));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  stop.catch(() => {});
  try {
    return await Promise.race([stop, capture(url, allowed, signal, progress, (c) => {
      ctx = c;
      if (finished) throw Error("Stopped."); // the deadline passed while the browser was still opening
    })]);
  } finally {
    finished = true;
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
    // Closing the context also ends whatever step was still hanging inside it.
    await ctx?.close().catch(() => {});
  }
}

async function capture(url: string, allowed: (url: string) => boolean, signal: AbortSignal | undefined, progress: CloneProgress | undefined, got: (c: BrowserContext) => void) {
  const source = new URL(url);
  if (!allowed(source.href))
    throw Error("Use study_reference in style mode and build an original page with similar imagery for this domain.");
  await assertPublic(source);
  const ctx = await (
    await getBrowser()
  ).newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block", acceptDownloads: false });
  try { got(ctx); } catch (e) { await ctx.close().catch(() => {}); throw e; }
  {
    signal?.throwIfAborted();
    await ctx.addInitScript("window.__name = f => f");
    await ctx.routeWebSocket("**/*", (socket) => socket.close());
    const fontBytes = new Map<string, string>();
    await ctx.route("**/*", async (route) => {
      const r = route.request();
      try {
        if (!["GET", "HEAD"].includes(r.method()) || (r.isNavigationRequest() && !allowed(r.url()))) return route.abort();
        await assertPublic(new URL(r.url()));
        const response = await route.fetch({ maxRedirects: 0, timeout: 35000 });
        if (r.resourceType() === "font" && fontBytes.size < 12 && response.ok()) {
          const bytes = await response.body();
          if (bytes.length <= 130000 && bytes.toString("ascii", 0, 4) === "wOF2")
            fontBytes.set(r.url(), bytes.toString("base64"));
        }
        await route.fulfill({ response });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    const page = await ctx.newPage();
    progress?.({ stage: "open" });
    const res = await page.goto(source.href, { waitUntil: "domcontentloaded", timeout: 65000 });
    if (!res?.ok() || !allowed(page.url())) throw Error("Reference unavailable or redirected outside approved domains.");
    await page.waitForLoadState("load", { timeout: 15000 }).catch(() => {});
    const data = await measurePage(page, progress);
    for (const font of data.fonts || []) font.bytes = fontBytes.get(font.url);
    if (!allowed(page.url())) throw Error("Reference changed origin during capture.");
    return data;
  }
}

function inlineSvg(parts: NonNullable<Item["svg"]>) {
  const render = (part: (typeof parts)[number]) =>
    Object.entries(part.attrs)
      .filter(
        ([k, v]) =>
          /^(viewBox|width|height|fill|fill-rule|stroke|stroke-width|stroke-linecap|stroke-linejoin|d|transform|r|cx|cy|rx|ry|x|x1|x2|y|y1|y2|points)$/.test(
            k,
          ) &&
          typeof v === "string" &&
          /^[a-zA-Z0-9 .,%#+()\s-]+$/.test(v) &&
          !/url\s*\(/i.test(v),
      )
      .map(([k, v]) => " " + k + '="' + escape(v) + '"')
      .join("");
  return {
    attrs: render(parts[0]),
    shapes: parts
      .slice(1)
      .filter((p) => /^(path|circle|line|polygon|polyline|ellipse|rect)$/.test(p.tag))
      .map((p) => "<" + p.tag + render(p) + "/>")
      .join(""),
  };
}

const tags = new Set(
  "div header footer nav main article section aside figure figcaption picture img br hr ul ol li h1 h2 h3 h4 h5 h6 p a span button i b em small strong label details summary table thead tbody tr th td blockquote time code pre".split(
    " ",
  ),
);
const escape = (s: string) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("[", "&#91;")
    .replaceAll("]", "&#93;");
function webUrl(s?: string) {
  try {
    const u = new URL(s || "");
    return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.href : "";
  } catch {
    return "";
  }
}
export function assetsOf(c: Capture) {
  const assets = new Map<string, string>();
  for (const n of c.nodes)
    for (const url of [webUrl(n.src), webUrl(n.bg), ...(n.pseudo || []).map((p) => webUrl(p.bg))]) {
      if (url && !assets.has(url)) assets.set(url, String(n.alt || "").slice(0, 200));
    }
  return assets;
}
// No selectors, arbitrary functions, URLs, shortcodes or declarations from the source.
function declaration(key: string, value: string) {
  if (
    !properties.includes(key) ||
    typeof value !== "string" ||
    value.length > 400 ||
    !/^[\w\s,.%"'()+#-]+$/.test(value) ||
    /\b(url|image|expression|var|attr|element|paint|src|image-set)\s*\(/i.test(value)
  )
    return "";
  // Chromium may serialize these alignment keywords to its internal flow-* names.
  return key + ":" + value.replace(/^flow-(start|end)$/, "flex-$1") + ";";
}
const inherited = new Set(
  "color font-size font-family font-weight font-style line-height letter-spacing text-align text-transform white-space visibility pointer-events cursor list-style-type".split(
    " ",
  ),
);
function keyframes(frames: Frame[]) {
  return frames
    .filter((f) => Number.isFinite(f.offset))
    .map((f) => Math.round(f.offset * 10000) / 100 + "%{" + moving.map((k) => declaration(k, f.style[k])).join("") + "}")
    .join("");
}
export function compileClone(c: Capture, media: Map<string, string>) {
  const scope = ".lc-copy",
    rules = new Map<string, string>(),
    animations = new Map<string, string>();
  const root = c.nodes[0].style!;
  const base = {
    ...root,
    display: "block",
    position: "static",
    width: "auto",
    height: "auto",
    opacity: "1",
    transform: "none",
    visibility: "visible",
    "background-color": "transparent",
    "box-shadow": "none",
    "overflow-x": "visible",
    "overflow-y": "visible",
  };
  const children = c.nodes.map(() => [] as number[]);
  c.nodes.forEach((n, i) => {
    if (n.parent >= 0 && n.parent < i) children[n.parent].push(i);
  });
  const rule = (css: string, suffix = "", width = 0) => {
    if (!css) return "";
    const id = "c" + rules.size.toString(36);
    const selector = scope + " ." + id + suffix + "{" + css + "}";
    const key = width ? "@media(max-width:" + width + "px){" + selector + "}" : selector;
    rules.set(id, key);
    return id;
  };
  const cache = new Map<string, string>();
  const intern = (s: string, suffix = "", width = 0) => {
    const key = width + suffix + ":" + s;
    if (!cache.has(key)) cache.set(key, rule(s, suffix, width));
    return cache.get(key)!;
  };
  const anim = (frames: Frame[]) => {
    const css = keyframes(frames);
    if (!animations.has(css)) animations.set(css, "lcc" + animations.size);
    return animations.get(css)!;
  };
  // Overlapping fade slides should not collapse their containing flex column.
  const fadeColumns = new Set(c.nodes.filter((n) => n.fade && n.linked !== undefined).map((n) => c.nodes[n.parent]?.parent));
  const render = (i: number): string => {
    const n = c.nodes[i];
    if (n.tag === "#") return escape(n.text || "");
    const embed =
      n.embed && /^https:\/\/(?:www\.)?(?:youtube(?:-nocookie)?\.com\/embed\/|player\.vimeo\.com\/video\/)/.test(n.embed)
        ? webUrl(n.embed)
        : "";
    const tag = embed ? "iframe" : n.svg ? "svg" : n.search ? "form" : n.video ? "video" : tags.has(n.tag) ? n.tag : "div";
    const classes: string[] = [];
    const url = webUrl(media.get(webUrl(n.src))),
      bg = webUrl(media.get(webUrl(n.bg)));
    let attrs = "",
      inner = "";
    if (embed)
      attrs +=
        ' src="' +
        escape(embed) +
        '" sandbox="allow-scripts allow-presentation" referrerpolicy="no-referrer" loading="lazy" allowfullscreen';
    if (n.svg) {
      const svg = inlineSvg(n.svg);
      attrs = svg.attrs;
      inner = svg.shapes;
    }
    if (n.search) {
      attrs += ' role="search" method="get" action="/"';
      inner =
        '<input type="search" name="s" aria-label="Search" placeholder="' +
        escape(n.placeholder || "Search") +
        '"><button type="submit">Search</button>';
    }
    if (n.video) {
      const video = webUrl(n.video);
      if (video) attrs += ' src="' + escape(video) + '"';
      if (url) attrs += ' poster="' + escape(url) + '"';
      attrs += n.play ? " muted autoplay loop playsinline" : ' controls playsinline preload="metadata"';
    }
    if (n.linked !== undefined) attrs += ' data-lc-linked="' + Number(n.linked) + '"';
    if (n.fade) attrs += ' data-lc-fade=""';
    if (n.index !== undefined) attrs += ' data-lc-index="' + Number(n.index) + '"';
    if (
      (tag === "img" && url) ||
      (/^(h[1-6]|p|a|button|strong|li|span)$/.test(tag) &&
        !n.counter &&
        children[i].length === 1 &&
        c.nodes[children[i][0]].text?.trim())
    )
      attrs += ' data-lc-field="' + (i + 1).toString(16).padStart(7, "0") + '"';
    if (tag === "img") {
      if (!url) return n.src ? escape(n.alt || "") : "";
      attrs += ' src="' + escape(url) + '" alt="' + escape(n.alt || "") + '"';
    }
    if (n.id && /^[\w-]+$/.test(n.id)) attrs += ' id="lcc-' + n.id + '"';
    if (tag === "a") {
      const link = n.href && /^#[\w-]+$/.test(n.href) ? "#lcc-" + n.href.slice(1) : webUrl(n.href);
      if (link) attrs += ' href="' + escape(link) + '"';
    }
    if (n.label) attrs += ' aria-label="' + escape(n.label) + '"';
    if (n.menu) attrs += ' data-lc-menu="" aria-expanded="false"';
    if (
      n.tag === "div" &&
      children[i].length === 1 &&
      /^\d+$/.test(c.nodes[children[i][0]].text || "") &&
      children[n.parent]?.some((sibling) => c.nodes[sibling].control)
    )
      attrs += ' data-lc-page=""';
    if (n.control) attrs += ' data-lc-control="' + Number(n.control) + '"';
    if (tag === "button") attrs += ' type="button"';
    if (n.track) attrs += ' data-lc-track="' + (Number(n.autoplay) || 0) + '"';
    if (n.slide) attrs += ' data-lc-slide=""';
    if (Number.isFinite(n.counter)) attrs += ' data-lc-number="' + Number(n.counter) + '"';
    const desktop = n.style!;
    const css = (s: Styles, prev?: Styles) =>
      properties
        .map((k) => {
          if (n.slide && ["opacity", "transform", "visibility"].includes(k)) return "";
          if (n.track && ["transform", "overflow-x", "overflow-y"].includes(k)) return "";
          const old = prev ? prev[k] : inherited.has(k) ? c.nodes[n.parent]?.style?.[k] : base[k as keyof typeof base];
          if (prev && inherited.has(k) && n.parent >= 0 && s[k] !== (prev === desktop ? c.tablet : c.mobile)[n.parent][k])
            return declaration(k, s[k]);
          return s[k] === old ? "" : declaration(k, s[k]);
        })
        .join("");
    classes.push(intern(css(desktop)));
    if (fadeColumns.has(i)) classes.push(intern("flex-shrink:0;"));
    if (bg) classes.push(intern('background-image:url("' + bg.replace(/[<>()"'\\\[\]]/g, encodeURIComponent) + '");'));
    classes.push(intern(css(c.tablet[i], desktop), "", 1024), intern(css(c.mobile[i], c.tablet[i]), "", 600));
    for (const p of n.pseudo || []) {
      if (n.control && /^(next|prev)$/.test(p.text)) continue;
      const pseudo = { ...p.style };
      if (pseudo.position === "absolute") {
        if (pseudo.left === "0px" && pseudo.right === "0px") pseudo.width = "auto";
        if (pseudo.top === "0px" && pseudo.bottom === "0px") pseudo.height = "auto";
      }
      const img = webUrl(media.get(webUrl(p.bg)));
      const background = img ? 'background-image:url("' + img.replace(/[<>()"'\\\[\]]/g, encodeURIComponent) + '");' : "";
      const content = Array.from(String(p.text).slice(0, 120))
        .map((ch) => "\\" + ch.codePointAt(0)!.toString(16) + " ")
        .join("");
      classes.push(
        intern(
          'content:"' + content + '";' + properties.map((k) => declaration(k, pseudo[k])).join("") + background,
          p.side === "::before" ? "::before" : "::after",
        ),
      );
    }
    if (n.hover) classes.push(intern(moving.map((k) => declaration(k, n.hover![k])).join(""), ":hover"));
    if (n.reveal && typeof n.reveal === "string" && n.reveal !== "none") {
      const from = /up/i.test(n.reveal)
        ? "translateY(36px)"
        : /down/i.test(n.reveal)
          ? "translateY(-36px)"
          : /left/i.test(n.reveal)
            ? "translateX(-36px)"
            : /right/i.test(n.reveal)
              ? "translateX(36px)"
              : /zoom/i.test(n.reveal)
                ? "scale(.8)"
                : "none";
      attrs += ' data-lc-enter="' + from + '" data-delay="' + (Number(n.delay) || 0) + '"';
    } else if (!n.slide && n.frames?.length && n.duration) {
      classes.push(
        intern("animation:" + anim(n.frames) + " " + Number(n.duration) + "ms ease " + (n.repeat ? "infinite" : "both") + ";"),
      );
    } else if (n.scroll && !n.slide) {
      classes.push(intern("animation:" + anim(n.scroll) + " auto linear both;animation-timeline:scroll(root);"));
      if (c.mobile[i].transform === "none" && n.scroll.every((f) => Object.keys(f.style).every((k) => k === "transform")))
        classes.push(intern("animation:none;", "", 600));
    }
    const start = "<" + tag + ' class="' + classes.filter(Boolean).join(" ") + '"' + attrs + ">";
    return /^(img|br|hr)$/.test(tag) ? start : start + inner + children[i].map(render).join("") + "</" + tag + ">";
  };
  const body = render(0);
  const reset = properties
    .map((k) => (inherited.has(k) ? k + ":inherit;" : declaration(k, base[k as keyof typeof base])))
    .join("");
  // Variable fonts commonly repeat identical files for each declared weight.
  const fonts = new Map<string, { family: string; style: string; range: string; weights: number[]; bytes: string }>();
  let total = 0;
  for (const f of c.fonts || []) {
    if (
      !f.bytes ||
      !/^d09GMg[A-Za-z0-9+/=]+$/.test(f.bytes) ||
      !/^[a-z0-9 _-]+$/i.test(f.family) ||
      !/^(normal|italic)$/.test(f.style)
    )
      continue;
    const key = [f.family, f.style, f.range, f.bytes].join("|");
    if (!fonts.has(key)) {
      if (total + f.bytes.length > 400000) continue;
      total += f.bytes.length;
      fonts.set(key, { family: f.family, style: f.style, range: f.range, weights: [], bytes: f.bytes });
    }
    const weights =
      f.weight === "bold"
        ? [700]
        : f.weight
            .split(" ")
            .map(Number)
            .filter((v) => v >= 1 && v <= 1000);
    fonts.get(key)!.weights.push(...(weights.length ? weights : [400]));
  }
  const faces = [...fonts.values()].map((f) => {
    const range = f.range && /^[U+0-9a-f,? -]+$/i.test(f.range) ? "unicode-range:" + f.range + ";" : "";
    const weight = [...new Set([Math.min(...f.weights), Math.max(...f.weights)])].join(" ");
    return (
      '@font-face{font-family:"' +
      f.family +
      '";font-weight:' +
      weight +
      ";font-style:" +
      f.style +
      ";" +
      range +
      "src:url(data:font/woff2;base64," +
      f.bytes +
      ') format("woff2");font-display:swap}'
    );
  });
  const css =
    faces.join("") +
    scope +
    "{width:100%;max-width:none!important;margin:0}" +
    scope +
    " [class]{all:revert;" +
    reset +
    "}" +
    [...animations].map(([css, name]) => "@keyframes " + name + "{" + css + "}").join("") +
    [...rules.values()]
      .sort(
        (a, b) =>
          Number(a.startsWith("@")) - Number(b.startsWith("@")) ||
          Number(b.startsWith("@media(max-width:1024")) - Number(a.startsWith("@media(max-width:1024")),
      )
      .join("") +
    ".lc-copy [data-lc-track]{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none;transform:none}.lc-copy [data-lc-slide]{flex-shrink:0;scroll-snap-align:start}" +
    "@media(prefers-reduced-motion:reduce){.lc-copy *{animation:none!important;transition:none!important}}";
  return "<!-- wp:html -->\n<style>" + css + '</style><div class="lc-copy alignfull">' + body + "</div>\n<!-- /wp:html -->";
}

export async function buildClone(c: Capture, upload: (url: string, alt: string) => Promise<string>, signal?: AbortSignal, progress?: CloneProgress) {
  const queue = [...assetsOf(c)],
    total = queue.length,
    media = new Map<string, string>(),
    missing: string[] = [];
  if (queue.length > 150 || compileClone(c, new Map()).length > 950000)
    throw Error("Too large for one draft. Rebuild section by section.");
  const work = async () => {
    while (queue.length) {
      signal?.throwIfAborted();
      const [url, alt] = queue.shift()!;
      try {
        const saved = webUrl(await upload(url, alt));
        if (!saved) throw Error("No local media URL");
        media.set(url, saved);
      } catch {
        missing.push(url);
      }
      progress?.({ stage: "upload", done: media.size + missing.length, total });
    }
  };
  progress?.({ stage: "upload", done: 0, total });
  await Promise.all(Array.from({ length: 4 }, work));
  signal?.throwIfAborted();
  return {
    content: compileClone(c, media),
    report: {
      imported: media.size,
      supportedEmbeds: c.nodes.filter((n) => n.embed).length,
      linkedVideos: c.nodes.filter((n) => webUrl(n.video)).length,
      inlineGraphics: c.nodes.filter((n) => n.svg).length,
      localSearchForms: c.nodes.filter((n) => n.search).length,
      missing,
      skippedEmbedsFormsAndGraphics: c.skipped,
      detectedScrollTriggers: c.triggers,
      scrollTargets: c.nodes.filter((n) => n.scroll).length,
      entrances: c.nodes.filter((n) => n.reveal).length,
      animations: c.nodes.filter((n) => n.frames?.length).length,
      tracks: c.nodes.filter((n) => n.track).length,
      hovers: c.nodes.filter((n) => n.hover && Object.keys(n.hover).length).length,
      counters: c.nodes.filter((n) => Number.isFinite(n.counter)).length,
    },
  };
}
