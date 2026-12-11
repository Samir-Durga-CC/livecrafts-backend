import sharp from "sharp";

/**
 * Make an image smaller for the web: shrink to a maximum width and re-encode (WebP by default).
 *
 * WHY here and not in a shell: the agent used to try cwebp / ImageMagick in the scratch folder, and the hosted backend
 * has neither. sharp ships its own image library (libvips) as an npm package, so this works wherever the backend runs,
 * and needs nothing on the WordPress site.
 */
export type ImageFormat = "webp" | "avif" | "jpeg";
export interface OptimizeOpts { maxWidth?: number; quality?: number; format?: ImageFormat }
export interface Optimized {
  buf: Buffer; mime: string; ext: string;
  before: { bytes: number; width: number; height: number; format: string };
  after: { bytes: number; width: number; height: number };
  /** False when the result was not smaller - the caller should keep the original. */
  smaller: boolean;
}

const MIME: Record<ImageFormat, string> = { webp: "image/webp", avif: "image/avif", jpeg: "image/jpeg" };

export async function optimizeImage(input: Buffer, o: OptimizeOpts = {}): Promise<Optimized> {
  const maxWidth = Math.min(4000, Math.max(64, Math.round(o.maxWidth ?? 1920)));
  const quality = Math.min(95, Math.max(30, Math.round(o.quality ?? 80)));
  const format = o.format ?? "webp";
  // limitInputPixels guards against a decompression bomb (a small file that expands to gigabytes).
  const img = sharp(input, { failOn: "error", limitInputPixels: 80_000_000, animated: false });
  const meta = await img.metadata();
  if (!meta.width || !meta.height) throw new Error("This file is not an image sharp can read.");
  let pipe = img.rotate().resize({ width: maxWidth, withoutEnlargement: true });
  pipe = format === "webp" ? pipe.webp({ quality, effort: 5 }) : format === "avif" ? pipe.avif({ quality: Math.max(30, quality - 25), effort: 4 }) : pipe.jpeg({ quality, mozjpeg: true });
  const { data, info } = await pipe.toBuffer({ resolveWithObject: true });
  return {
    buf: data, mime: MIME[format], ext: format === "jpeg" ? "jpg" : format,
    before: { bytes: input.length, width: meta.width, height: meta.height, format: meta.format ?? "unknown" },
    after: { bytes: data.length, width: info.width, height: info.height },
    smaller: data.length < input.length,
  };
}

/** For uploads: a WebP no wider than 2400 px, or null when that would not help (already small, animated, not an image). */
export async function toWebpQuick(buf: Buffer, mime: string): Promise<Buffer | null> {
  if (!/^image\/(png|jpe?g|bmp|tiff)$/.test(mime)) return null;
  try { const r = await optimizeImage(buf, { maxWidth: 2400, quality: 85 }); return r.smaller ? r.buf : null; }
  catch { return null; }
}

export const kb = (n: number) => n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(2)} MB` : `${Math.round(n / 1024)} KB`;
