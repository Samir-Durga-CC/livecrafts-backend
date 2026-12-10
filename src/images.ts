import { secrets } from "./secrets.js";
import { log } from "./usage.js";

/**
 * Image generation for featured images and other site pictures: OpenAI's image API, with the same key as the OpenAI
 * models. The image comes back as bytes; the caller stores it and uploads it to the Media Library.
 *
 *   LC_IMAGE_MODEL    image model   (default: chosen from the account's own model list, see imageModelFor)
 *   LC_IMAGE_QUALITY  low | medium | high   (default medium - roughly $0.04 for a landscape image)
 */
const API = "https://api.openai.com/v1";

/**
 * Which image model to call. This was hardcoded to gpt-image-1 until OpenAI shut that model down (2026-10-23), and
 * from that day every image request failed with "The model 'gpt-image-1' does not exist" - the name was fine, the
 * model was gone. The account's model list says what it still serves and when each model will stop, so the choice
 * is read from there: LC_IMAGE_MODEL if it is set, otherwise the first of PREFERRED this account has that is not past
 * its shutdown date. A model due to stop within a month is logged, so the next retirement is a warning in the log
 * rather than an outage. The list is read at most every six hours.
 */
const PREFERRED = ["gpt-image-2", "gpt-image-1.5", "gpt-image-1-mini"];
let chosen: { model: string; at: number } | null = null;

export interface ListedModel { id: string; shutdown_date?: string | null }

/** The pick itself, from the account's model list and today's date - kept apart so it can be tested without OpenAI. */
export function chooseImageModel(list: ListedModel[], today: string): ListedModel | undefined {
  const served = list.filter((m) => !(m.shutdown_date && m.shutdown_date <= today));
  // The preferred names first; failing all of them, the newest plain "gpt-image-N" (no -mini, no named variants).
  return PREFERRED.map((id) => served.find((m) => m.id === id)).find(Boolean)
    ?? served.filter((m) => /^gpt-image-\d+(\.\d+)?$/.test(m.id)).sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }))[0];
}

async function imageModelFor(key: string, fetchImpl: typeof fetch): Promise<string> {
  const override = secrets.imageSettings().openaiModel || process.env.LC_IMAGE_MODEL;
  if (override) return override;
  if (chosen && Date.now() - chosen.at < 6 * 3600_000) return chosen.model;
  let model = PREFERRED[0];
  try {
    const res = await fetchImpl(`${API}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
    const list: ListedModel[] = res.ok ? (((await res.json()) as any)?.data ?? []) : [];
    const pick = chooseImageModel(list, new Date().toISOString().slice(0, 10));
    if (pick) {
      model = pick.id;
      const days = pick.shutdown_date ? (Date.parse(pick.shutdown_date) - Date.now()) / 86_400_000 : Infinity;
      if (days < 30) log("warn", "the image model is about to be shut down", { model, shutdown: pick.shutdown_date, override: "set LC_IMAGE_MODEL" });
    }
  } catch { /* the list could not be read: the first preferred model is still the best guess */ }
  chosen = { model, at: Date.now() };
  return model;
}
const quality = () => {
  const q = secrets.imageSettings().quality || process.env.LC_IMAGE_QUALITY || "";
  return ["low", "medium", "high"].includes(q) ? q : "medium";
};

export const IMAGE_SIZES = { landscape: "1536x1024", square: "1024x1024", portrait: "1024x1536" } as const;
export type ImageShape = keyof typeof IMAGE_SIZES;

export function imagesAvailable() { return !!secrets.providerKey("openai"); }

export async function generateImage(prompt: string, shape: ImageShape = "landscape", fetchImpl: typeof fetch = fetch): Promise<{ buf: Buffer; mime: string; model: string; revisedPrompt?: string }> {
  const key = secrets.providerKey("openai");
  if (!key) throw new Error("Generating images needs an OpenAI API key (Integrations → AI models → OpenAI). Upload an image or pick one from the Media Library instead.");
  const model = await imageModelFor(key, fetchImpl);
  const res = await fetchImpl(`${API}/images/generations`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, prompt, size: IMAGE_SIZES[shape], quality: quality(), n: 1 }),
    signal: AbortSignal.timeout(180_000),
  });
  const text = await res.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = undefined; }
  if (!res.ok) {
    if (/does not exist|not found|deprecated|shut ?down/i.test(String(data?.error?.message ?? ""))) chosen = null; // ask the list again next time
    throw new Error(`Image generation failed (${res.status}) with ${model}: ${data?.error?.message ?? text.slice(0, 300)}`);
  }
  const b64 = data?.data?.[0]?.b64_json;
  if (!b64) throw new Error("Image generation returned no image.");
  return { buf: Buffer.from(b64, "base64"), mime: "image/png", model, revisedPrompt: data.data[0].revised_prompt };
}

/* ------------------------------------------------------------------ Gemini: generate AND edit ----------------- */

/**
 * Google's image models take INPUT IMAGES as well as a prompt, which OpenAI's images/generations endpoint here does
 * not. That is the whole reason this path exists: "put this screenshot into a laptop frame" needs the screenshot
 * itself. With no input images it is an ordinary text-to-image call, so one backend serves both.
 *
 *   GEMINI_API_KEY      the key (or Integrations → AI models → Google)
 *   LC_GEMINI_IMAGE_MODEL  override the model
 */
const GEMINI_API = "https://generativelanguage.googleapis.com/v1beta";
/**
 * Image models, best first. Stable names before preview ones: a preview is withdrawn without notice, which is how
 * gpt-image-1 took image generation down for a day. The account's own list decides which of these actually exists
 * (geminiImageModel), so a retired name is skipped instead of failing the step.
 */
// Flash image models FIRST: the Pro ones answered 429 on a real key, because Pro-tier image generation has little
// or no free quota. A picture that arrives beats a better picture that is refused. LC_GEMINI_IMAGE_MODEL overrides.
const GEMINI_IMAGE_MODELS = ["gemini-2.5-flash-image", "gemini-3.1-flash-image", "gemini-3-pro-image", "gemini-3-pro-image-preview"];
let chosenGemini: { model: string; at: number } | null = null;

/** The image models this key can actually serve, newest-preferred first. Asked at most every six hours. */
async function geminiImageModel(key: string, fetchImpl: typeof fetch): Promise<string> {
  const override = secrets.imageSettings().geminiModel || process.env.LC_GEMINI_IMAGE_MODEL;
  if (override) return override;
  if (chosenGemini && Date.now() - chosenGemini.at < 6 * 3600_000) return chosenGemini.model;
  let model = GEMINI_IMAGE_MODELS[0];
  try {
    const res = await fetchImpl(`${GEMINI_API}/models`, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(15_000) });
    if (res.ok) {
      const names: string[] = ((await res.json())?.models ?? []).map((m: any) => String(m.name ?? "").replace(/^models\//, ""));
      const found = GEMINI_IMAGE_MODELS.find((m) => names.includes(m));
      if (found) model = found;
      else {
        // Nothing preferred is served any more: take any image model the account has rather than giving up.
        const any = names.find((n) => /-image(-preview)?$/.test(n));
        if (any) { log("info", "gemini image: using an unlisted image model", { model: any }); model = any; }
      }
    }
  } catch { /* the list is a convenience; fall back to the first preferred name */ }
  chosenGemini = { model, at: Date.now() };
  return model;
}

export function imageEditAvailable() { return !!secrets.providerKey("google"); }

export interface InputImage { buf: Buffer; mime: string }

/**
 * Generate or EDIT an image with Gemini. `inputs` are the pictures to work from (a screenshot, a style reference);
 * an empty list makes it a plain text-to-image call. Returns the first image in the answer.
 */
export async function geminiImage(
  prompt: string,
  inputs: InputImage[] = [],
  fetchImpl: typeof fetch = fetch,
): Promise<{ buf: Buffer; mime: string; model: string; text?: string }> {
  const key = secrets.providerKey("google");
  if (!key) throw new Error("This needs a Google (Gemini) API key: Integrations → AI models → Google, or GEMINI_API_KEY on the backend.");
  const model = await geminiImageModel(key, fetchImpl);

  const parts: any[] = [{ text: prompt }];
  for (const im of inputs.slice(0, 4)) {
    parts.push({ inline_data: { mime_type: im.mime || "image/png", data: im.buf.toString("base64") } });
  }

  const call = async (m: string) => fetchImpl(`${GEMINI_API}/models/${m}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ parts }] }),
    signal: AbortSignal.timeout(180_000),
  });

  let used = model;
  let res = await call(used);
  // A preview model comes and goes; fall back to the stable one rather than failing the whole step.
  if (!res.ok && (res.status === 404 || res.status === 429)) {
    chosenGemini = null; // stale list, or this model has no quota on this key: choose again next time
    const alt = GEMINI_IMAGE_MODELS.find((m) => m !== used);
    if (alt) {
      log("info", "gemini image: model not found, falling back", { from: used, to: alt });
      used = alt;
      res = await call(used);
    }
  }

  const text = await res.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = undefined; }
  if (!res.ok) throw new Error(`Gemini image failed (${res.status}) with ${used}: ${data?.error?.message ?? text.slice(0, 300)}`);

  const out: any[] = data?.candidates?.[0]?.content?.parts ?? [];
  const img = out.find((p) => p?.inlineData?.data || p?.inline_data?.data);
  const said = out.map((p) => p?.text).filter(Boolean).join(" ").slice(0, 500);
  if (!img) {
    const why = data?.candidates?.[0]?.finishReason ? ` (${data.candidates[0].finishReason})` : "";
    throw new Error(`Gemini returned no image${why}.${said ? " It said: " + said : ""}`);
  }
  const inline = img.inlineData ?? img.inline_data;
  return { buf: Buffer.from(inline.data, "base64"), mime: inline.mimeType ?? inline.mime_type ?? "image/png", model: used, text: said || undefined };
}
