import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { geminiImage, imageEditAvailable } from "../src/images.js";
import { closeBrowser } from "../src/browser.js";
import { MOCKUP_PRESETS, renderStudioMockup } from "../src/mockups.js";
import { secrets } from "../src/secrets.js";
import { Bridge } from "../src/bridge.js";
import { resolveMcpSite } from "../src/mcpServer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.IMAGE_LAB_PORT ?? 8791);
const GEMINI_API = "https://generativelanguage.googleapis.com/v1beta";

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on("data", (c) => {
      bytes += c.length;
      if (bytes > 25 * 1024 * 1024) { reject(new Error("Payload too large (max 25 MB)")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); }
      catch { reject(new Error("Invalid JSON body")); }
    });
    req.on("error", reject);
  });
}

function send(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function getGeminiKey(override) {
  return String(override || "").trim() || secrets.providerKey("google") || process.env.GEMINI_API_KEY || "";
}

async function generateGemini(key, model, prompt, inputs) {
  if (!key) throw new Error("Provide GEMINI_API_KEY in .env or paste your key.");
  if (!model || model === "auto") {
    if (key !== secrets.providerKey("google")) process.env.GEMINI_API_KEY = key;
    return geminiImage(prompt, inputs);
  }
  const parts = [{ text: prompt }];
  for (const im of inputs.slice(0, 4)) {
    parts.push({ inline_data: { mime_type: im.mime || "image/png", data: im.buf.toString("base64") } });
  }
  const res = await fetch(`${GEMINI_API}/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ parts }] }),
    signal: AbortSignal.timeout(180_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini (${res.status}) with ${model}: ${data?.error?.message ?? JSON.stringify(data).slice(0, 300)}`);
  const out = data?.candidates?.[0]?.content?.parts ?? [];
  const img = out.find((p) => p?.inlineData?.data || p?.inline_data?.data);
  const text = out.map((p) => p?.text).filter(Boolean).join(" ").slice(0, 500);
  if (!img) throw new Error(`Gemini returned no image.${text ? " It said: " + text : ""}`);
  const inline = img.inlineData ?? img.inline_data;
  return { buf: Buffer.from(inline.data, "base64"), mime: inline.mimeType ?? inline.mime_type ?? "image/png", model, text: text || undefined };
}

async function generateHuggingFace(token, model, prompt) {
  const tok = String(token || process.env.HF_TOKEN || "").trim();
  if (!tok) throw new Error("Provide HF_TOKEN in .env or paste a free Hugging Face token (huggingface.co/settings/tokens).");
  const m = (model || "black-forest-labs/FLUX.1-schnell").trim();
  const urls = [
    `https://router.huggingface.co/hf-inference/models/${m}`,
    `https://api-inference.huggingface.co/models/${m}`,
  ];
  let lastErr = "";
  for (const u of urls) {
    const res = await fetch(u, {
      method: "POST",
      headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json", Accept: "image/png" },
      body: JSON.stringify({ inputs: prompt }),
      signal: AbortSignal.timeout(120_000),
    });
    const ct = res.headers.get("content-type") || "";
    if (res.ok && ct.startsWith("image/")) {
      return { buf: Buffer.from(await res.arrayBuffer()), mime: ct.split(";")[0], model: m };
    }
    const errTxt = await res.text().catch(() => "");
    lastErr = `HTTP ${res.status}: ${errTxt.slice(0, 260)}`;
    if (res.status !== 404 && res.status !== 410) break;
  }
  throw new Error(`Hugging Face failed (${lastErr})`);
}

async function generateCloudflare(accountId, token, model, prompt) {
  const acc = String(accountId || process.env.CLOUDFLARE_ACCOUNT_ID || "").trim();
  const tok = String(token || process.env.CLOUDFLARE_API_TOKEN || "").trim();
  if (!acc || !tok) throw new Error("Provide CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in .env or the form.");
  const m = (model || "@cf/black-forest-labs/flux-1-schnell").trim();
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(acc)}/ai/run/${m}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, ...(m.includes("flux") ? { steps: 4 } : {}) }),
    signal: AbortSignal.timeout(120_000),
  });
  const ct = res.headers.get("content-type") || "";
  if (res.ok && ct.startsWith("image/")) {
    return { buf: Buffer.from(await res.arrayBuffer()), mime: ct.split(";")[0], model: m };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.success === false) {
    throw new Error(`Cloudflare AI (${res.status}): ${JSON.stringify(data?.errors ?? data).slice(0, 300)}`);
  }
  const b64 = data?.result?.image;
  if (!b64) throw new Error("Cloudflare AI returned no image.");
  return { buf: Buffer.from(b64, "base64"), mime: "image/jpeg", model: m };
}

async function generatePollinations(model, prompt) {
  const m = (model || "flux").trim();
  const u = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=768&nologo=true&model=${encodeURIComponent(m)}`;
  const res = await fetch(u, { signal: AbortSignal.timeout(90_000) });
  if (!res.ok) throw new Error(`Pollinations failed (HTTP ${res.status}): ${(await res.text().catch(() => "")).slice(0, 200)}`);
  const ct = (res.headers.get("content-type") || "image/jpeg").split(";")[0];
  if (!ct.startsWith("image/")) throw new Error(`Pollinations returned non-image (${ct}).`);
  return { buf: Buffer.from(await res.arrayBuffer()), mime: ct, model: `pollinations/${m}` };
}



const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
  try {
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(fs.readFileSync(path.join(__dirname, "image-lab.html"), "utf8"));
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/status") {
      let siteUrl = "";
      try { siteUrl = resolveMcpSite([]).url; } catch { /* optional */ }
      return send(res, 200, {
        hasGeminiKey: imageEditAvailable(),
        hasHfToken: !!process.env.HF_TOKEN,
        hasCloudflare: !!(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN),
        hasSite: !!siteUrl,
        siteUrl,
      });
    }

    if (req.method === "POST" && url.pathname === "/api/models") {
      const body = await readBody(req);
      const key = getGeminiKey(body.apiKey);
      if (!key) return send(res, 400, { ok: false, error: "No Gemini API key found in .env or input." });
      const r = await fetch(`${GEMINI_API}/models`, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(15_000) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return send(res, r.status, { ok: false, error: data?.error?.message ?? "Failed to list models" });
      const models = (data?.models ?? [])
        .map((m) => ({ name: String(m.name ?? "").replace(/^models\//, ""), displayName: m.displayName, methods: m.supportedGenerationMethods ?? [] }))
        .filter((m) => /image|imagen/i.test(m.name) || m.methods.includes("predict"));
      return send(res, 200, { ok: true, models });
    }

    if (req.method === "POST" && url.pathname === "/api/generate") {
      const body = await readBody(req);
      const provider = String(body.provider || "pollinations");
      const model = String(body.model || "").trim();
      const prompt = String(body.prompt || "").trim();
      if (!prompt && provider !== "mockup") return send(res, 400, { ok: false, error: "Enter a prompt." });
      const inputs = (Array.isArray(body.images) ? body.images : []).slice(0, 6).map((im) => ({
        mime: String(im.mime || "image/png"),
        buf: Buffer.from(String(im.data || ""), "base64"),
      }));

      const t0 = Date.now();
      let out;
      if (provider === "mockup") {
        const clean = model.replace(/-(550x630|845x700)$/, "").replace(/^3col$/, "3col-collage");
        const preset = MOCKUP_PRESETS.includes(clean) ? clean : "angled-devices";
        const r = await renderStudioMockup({ preset, inputs, title: prompt || "Product Showcase" });
        out = { buf: r.buf, mime: r.mime, model: `studio-mockup/${r.preset}` };
      }
      else if (provider === "huggingface") out = await generateHuggingFace(body.apiKey, model, prompt);
      else if (provider === "cloudflare") out = await generateCloudflare(body.cfAccountId, body.apiKey, model, prompt);
      else if (provider === "gemini") out = await generateGemini(getGeminiKey(body.apiKey), model || "auto", prompt, inputs);
      else out = await generatePollinations(model, prompt);

      return send(res, 200, {
        ok: true,
        model: out.model,
        ms: Date.now() - t0,
        mime: out.mime,
        bytes: out.buf.length,
        text: out.text,
        dataUrl: `data:${out.mime};base64,${out.buf.toString("base64")}`,
      });
    }

    if (req.method === "POST" && url.pathname === "/api/upload-wp") {
      const body = await readBody(req);
      const site = resolveMcpSite([]);
      const bridge = new Bridge(site);
      const dataUrl = String(body.dataUrl || "");
      const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (!m) return send(res, 400, { ok: false, error: "Invalid image dataUrl." });
      const buf = Buffer.from(m[2], "base64");
      const ext = m[1].includes("webp") ? "webp" : m[1].includes("jpeg") ? "jpg" : "png";
      const filename = String(body.filename || `image-lab.${ext}`).replace(/[^a-zA-Z0-9._-]/g, "-");
      const up = await bridge.uploadMedia(buf, filename, m[1], String(body.title || "Image Lab Output"), String(body.alt || "Generated image"));
      return send(res, 200, { ok: true, ...up });
    }

    send(res, 404, { ok: false, error: "Not found" });
  } catch (e) {
    send(res, 500, { ok: false, error: String(e?.message ?? e) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Livecrafts Image Lab running at http://127.0.0.1:${PORT}`);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => {
    await closeBrowser().catch(() => {});
    server.close();
    process.exit(0);
  });
}
