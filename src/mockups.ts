import { getBrowser } from "./browser.js";

export const MOCKUP_PRESETS = [
  "card",
  "3col-collage",
  "diagonal-grid",
  "angled-devices",
  "front-devices",
  "mobile-desk",
] as const;

export type MockupPreset = (typeof MOCKUP_PRESETS)[number];

export interface MockupInput {
  buf: Uint8Array | Buffer;
  mime?: string;
}

export interface MockupOptions {
  preset: MockupPreset;
  inputs: MockupInput[];
  title?: string;
  subtitle?: string;
  brandName?: string;
  accent?: string;
}

export interface RenderedMockup {
  buf: Buffer;
  mime: "image/webp";
  ext: ".webp";
  width: number;
  height: number;
  preset: MockupPreset;
}

const PRESET_SIZE: Record<MockupPreset, { width: number; height: number }> = {
  card: { width: 550, height: 630 },
  "3col-collage": { width: 845, height: 700 },
  "diagonal-grid": { width: 845, height: 700 },
  "angled-devices": { width: 845, height: 700 },
  "front-devices": { width: 845, height: 700 },
  "mobile-desk": { width: 845, height: 700 },
};

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]!));
}

function safeHex(c?: string) {
  return c && /^#[0-9a-f]{3,8}$/i.test(c.trim()) ? c.trim() : "#2563eb";
}

function toDataUrls(inputs: MockupInput[]): string[] {
  return inputs.map((inp) => {
    const mime = inp.mime && inp.mime.startsWith("image/") ? inp.mime : "image/png";
    return `data:${mime};base64,${Buffer.from(inp.buf).toString("base64")}`;
  });
}

function pick(urls: string[], i: number) {
  return urls[i % urls.length];
}

function macbookHtml(src: string, cls = "") {
  return `<div class="macbook ${cls}">
    <div class="mac-lid">
      <div class="mac-cam"></div>
      <div class="mac-screen"><img src="${src}" alt="screen"/></div>
    </div>
    <div class="mac-base"><div class="mac-notch"></div></div>
  </div>`;
}

function iphoneHtml(src: string, cls = "") {
  return `<div class="iphone ${cls}">
    <div class="ip-island"></div>
    <div class="ip-screen"><img src="${src}" alt="mobile"/></div>
    <div class="ip-bar"></div>
  </div>`;
}

function buildHtml(opts: MockupOptions, urls: string[]) {
  const { width, height } = PRESET_SIZE[opts.preset];
  const accent = safeHex(opts.accent);
  const title = esc((opts.title || "Product Showcase").slice(0, 60));
  const subtitle = esc((opts.subtitle || "Web & Mobile Experience").slice(0, 90));
  const brand = esc((opts.brandName || "").slice(0, 32));

  let body = "";
  if (opts.preset === "card") {
    body = `
      <div class="scene scene-card">
        <div class="glow glow-a"></div>
        <div class="glow glow-b"></div>
        <div class="card-stack">
          <div class="card-back"><img src="${pick(urls, 1)}" alt="screen 2"/></div>
          <div class="card-front">
            ${iphoneHtml(pick(urls, 0), "card-phone")}
          </div>
        </div>
        ${brand || opts.title ? `<div class="card-badge"><span class="dot"></span>${brand || title}</div>` : ""}
      </div>`;
  } else if (opts.preset === "3col-collage") {
    body = `
      <div class="scene scene-3col">
        <div class="col col-a">
          <div class="tile"><img src="${pick(urls, 0)}" alt="s1"/></div>
          <div class="tile"><img src="${pick(urls, 1)}" alt="s2"/></div>
        </div>
        <div class="col col-b">
          <div class="tile"><img src="${pick(urls, 2)}" alt="s3"/></div>
          <div class="tile"><img src="${pick(urls, 3)}" alt="s4"/></div>
        </div>
        <div class="col col-c">
          <div class="tile"><img src="${pick(urls, 0)}" alt="s5"/></div>
          <div class="tile"><img src="${pick(urls, 1)}" alt="s6"/></div>
        </div>
      </div>`;
  } else if (opts.preset === "diagonal-grid") {
    body = `
      <div class="scene scene-diag">
        <div class="diag-board">
          <div class="diag-row">${[0, 1, 2].map((i) => `<div class="diag-card"><img src="${pick(urls, i)}" alt="d${i}"/></div>`).join("")}</div>
          <div class="diag-row diag-offset">${[3, 0, 2].map((i) => `<div class="diag-card"><img src="${pick(urls, i)}" alt="e${i}"/></div>`).join("")}</div>
        </div>
      </div>`;
  } else if (opts.preset === "angled-devices") {
    body = `
      <div class="scene scene-angled">
        <div class="glow glow-a"></div>
        <div class="stage-angled">
          <div class="angled-mac">${macbookHtml(pick(urls, 0))}</div>
          <div class="angled-phone">${iphoneHtml(pick(urls, 1))}</div>
        </div>
      </div>`;
  } else if (opts.preset === "front-devices") {
    body = `
      <div class="scene scene-front">
        <div class="glow glow-center"></div>
        <div class="front-header">
          <div class="front-kicker">${brand || "FEATURED WORK"}</div>
          <div class="front-title">${title}</div>
          ${opts.subtitle ? `<div class="front-sub">${subtitle}</div>` : ""}
        </div>
        <div class="front-stage">
          <div class="front-mac">${macbookHtml(pick(urls, 0))}</div>
          <div class="front-phone">${iphoneHtml(pick(urls, 1))}</div>
        </div>
      </div>`;
  } else {
    body = `
      <div class="scene scene-mobile">
        <div class="glow glow-a"></div>
        <div class="glow glow-b"></div>
        <div class="mobile-trio">
          <div class="m-side m-left">${iphoneHtml(pick(urls, 1))}</div>
          <div class="m-center">${iphoneHtml(pick(urls, 0))}</div>
          <div class="m-side m-right">${iphoneHtml(pick(urls, 2))}</div>
        </div>
      </div>`;
  }

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8"/>
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:${width}px;height:${height}px;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",sans-serif;background:#0b1220}
.scene{position:relative;width:100%;height:100%;overflow:hidden;display:flex;align-items:center;justify-content:center;background:radial-gradient(120% 90% at 18% 12%, #1e293b 0%, #0f172a 55%, #070b14 100%)}
.glow{position:absolute;border-radius:999px;filter:blur(70px);opacity:.48;pointer-events:none}
.glow-a{width:340px;height:340px;background:${accent};top:-70px;left:-60px}
.glow-b{width:320px;height:320px;background:#0ea5e9;bottom:-90px;right:-40px;opacity:.32}
.glow-center{width:540px;height:300px;background:${accent};top:40%;left:50%;transform:translate(-50%,-50%);opacity:.34}

.macbook{width:560px;filter:drop-shadow(0 30px 44px rgba(2,6,23,.65))}
.mac-lid{background:#0f172a;border:3px solid #334155;border-radius:16px 16px 4px 4px;padding:12px 12px 14px;position:relative}
.mac-cam{width:6px;height:6px;border-radius:50%;background:#1e293b;margin:0 auto 7px;border:1px solid #475569}
.mac-screen{background:#020617;border-radius:7px;overflow:hidden;aspect-ratio:16/10;display:flex;align-items:flex-start}
.mac-screen img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}
.mac-base{height:16px;background:linear-gradient(180deg,#cbd5e1 0%,#94a3b8 65%,#64748b 100%);border-radius:2px 2px 12px 12px;margin:0 -22px;position:relative}
.mac-notch{width:84px;height:5px;background:#64748b;border-radius:0 0 6px 6px;margin:0 auto}

.iphone{width:196px;background:#0f172a;border:4px solid #334155;border-radius:32px;padding:10px 8px;position:relative;box-shadow:0 28px 50px rgba(2,6,23,.72),inset 0 0 0 1px rgba(255,255,255,.08)}
.ip-island{width:58px;height:14px;background:#020617;border-radius:99px;position:absolute;top:16px;left:50%;transform:translateX(-50%);z-index:3}
.ip-screen{border-radius:22px;overflow:hidden;background:#020617;aspect-ratio:9/19.2}
.ip-screen img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}
.ip-bar{width:62px;height:3px;background:rgba(255,255,255,.35);border-radius:99px;margin:7px auto 0}

/* Preset: card (550x630) */
.scene-card{background:linear-gradient(145deg,#0f172a 0%,#172554 52%,#090d1a 100%)}
.card-stack{position:relative;width:440px;height:500px;display:flex;align-items:center;justify-content:center}
.card-back{position:absolute;left:12px;top:38px;width:300px;height:390px;border-radius:18px;overflow:hidden;border:2px solid rgba(255,255,255,.16);box-shadow:0 24px 48px rgba(0,0,0,.55);transform:rotate(-6deg)}
.card-back img{width:100%;height:100%;object-fit:cover;object-position:top center}
.card-front{position:relative;z-index:2;transform:translate(68px,18px) rotate(4deg)}
.card-phone{width:220px}
.card-badge{position:absolute;left:28px;bottom:24px;z-index:5;background:rgba(15,23,42,.82);border:1px solid rgba(255,255,255,.16);backdrop-filter:blur(10px);color:#f8fafc;padding:9px 14px;border-radius:999px;font-size:13px;font-weight:600;display:flex;align-items:center;gap:8px}
.card-badge .dot{width:8px;height:8px;border-radius:50%;background:${accent}}

/* Preset: 3col-collage */
.scene-3col{background:#f1f5f9;gap:18px;padding:24px}
.col{flex:1;display:flex;flex-direction:column;gap:18px;height:112%}
.col-a{transform:translateY(-28px)}
.col-b{transform:translateY(14px)}
.col-c{transform:translateY(-44px)}
.tile{flex:1;border-radius:14px;overflow:hidden;box-shadow:0 16px 32px rgba(15,23,42,.16);border:1px solid rgba(15,23,42,.08);background:#fff}
.tile img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}

/* Preset: diagonal-grid */
.scene-diag{background:linear-gradient(135deg,#e2e8f0 0%,#f8fafc 100%)}
.diag-board{transform:rotate(-16deg) scale(1.06);display:flex;flex-direction:column;gap:22px}
.diag-row{display:flex;gap:22px}
.diag-offset{transform:translateX(90px)}
.diag-card{width:300px;height:230px;border-radius:16px;overflow:hidden;box-shadow:0 22px 42px rgba(15,23,42,.18);border:1px solid rgba(255,255,255,.8);background:#fff}
.diag-card img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}

/* Preset: angled-devices */
.scene-angled{background:radial-gradient(circle at 22% 20%,#1e3a8a 0%,#0f172a 55%,#020617 100%)}
.stage-angled{position:relative;width:760px;height:520px;display:flex;align-items:center;justify-content:center}
.angled-mac{transform:perspective(1200px) rotateY(-12deg) rotateX(4deg) translateX(-46px)}
.angled-phone{position:absolute;right:34px;bottom:18px;transform:perspective(1000px) rotateY(10deg);z-index:4}

/* Preset: front-devices */
.scene-front{flex-direction:column;justify-content:flex-start;padding-top:42px;background:linear-gradient(180deg,#0f172a 0%,#0b1326 100%)}
.front-header{text-align:center;color:#f8fafc;z-index:2;margin-bottom:26px;padding:0 40px}
.front-kicker{font-size:11px;letter-spacing:.18em;text-transform:uppercase;color:#93c5fd;font-weight:700;margin-bottom:6px}
.front-title{font-size:28px;font-weight:700;letter-spacing:-.02em}
.front-sub{font-size:14px;color:#cbd5e1;margin-top:6px}
.front-stage{position:relative;width:740px;display:flex;justify-content:center;align-items:flex-end;z-index:2}
.front-mac .macbook{width:610px}
.front-phone{position:absolute;right:12px;bottom:-14px;z-index:4}
.front-phone .iphone{width:176px}

/* Preset: mobile-desk */
.scene-mobile{background:linear-gradient(145deg,#090d16 0%,#172554 55%,#0f172a 100%)}
.mobile-trio{display:flex;align-items:center;justify-content:center;gap:28px;z-index:2}
.m-center .iphone{width:230px;transform:translateY(-8px) scale(1.02);z-index:3}
.m-left .iphone{width:190px;transform:rotate(-7deg) translateY(22px);opacity:.95}
.m-right .iphone{width:190px;transform:rotate(7deg) translateY(22px);opacity:.95}
</style>
</head>
<body>${body}</body>
</html>`;
}

/**
 * Render a pixel-sharp studio mockup (.webp) from captured screenshots or images using Chromium + Canvas WebP export.
 */
export async function renderStudioMockup(opts: MockupOptions): Promise<RenderedMockup> {
  if (!opts.inputs?.length) throw new Error("renderStudioMockup requires at least 1 input image.");
  const { width, height } = PRESET_SIZE[opts.preset];
  const urls = toDataUrls(opts.inputs);
  const html = buildHtml(opts, urls);

  const browser = await getBrowser();
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  try {
    const page = await ctx.newPage();
    await page.setContent(html, { waitUntil: "load" });
    await page.evaluate(async () => {
      await Promise.all(
        Array.from(document.images).map((img) =>
          img.complete ? img.decode().catch(() => {}) : new Promise((res) => { img.onload = img.onerror = () => res(undefined); }),
        ),
      );
    });
    await page.waitForTimeout(80);
    const pngBuf = await page.screenshot({ type: "png" });
    const pngDataUrl = `data:image/png;base64,${pngBuf.toString("base64")}`;

    const webpDataUrl = await page.evaluate(
      async ({ src, w, h }) => {
        const img = new Image();
        img.src = src;
        await new Promise((res, rej) => { img.onload = () => res(undefined); img.onerror = rej; });
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const g = canvas.getContext("2d")!;
        g.drawImage(img, 0, 0, w, h);
        return canvas.toDataURL("image/webp", 0.92);
      },
      { src: pngDataUrl, w: width, h: height },
    );

    const b64 = webpDataUrl.replace(/^data:image\/webp;base64,/, "");
    return {
      buf: Buffer.from(b64, "base64"),
      mime: "image/webp",
      ext: ".webp",
      width,
      height,
      preset: opts.preset,
    };
  } finally {
    await ctx.close().catch(() => {});
  }
}
