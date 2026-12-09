import type { FileStore } from "./files.js";

/**
 * Lightweight Figma REST API reader for design-to-WordPress builds.
 * Requires FIGMA_TOKEN in the environment (Personal Access Token from Figma → Account Settings).
 */

export interface FigmaRef { fileKey: string; nodeId?: string }

export function parseFigmaUrl(raw: string): FigmaRef {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new Error("Provide a valid Figma URL (e.g. https://www.figma.com/design/<key>/...?node-id=1-2)."); }
  if (!/^(www\.)?figma\.com$/i.test(u.hostname)) throw new Error("Only figma.com URLs are supported.");
  const m = u.pathname.match(/^\/(?:file|design|proto|board)\/([A-Za-z0-9]+)/);
  if (!m) throw new Error("Could not find a Figma file key in that URL.");
  const nodeParam = u.searchParams.get("node-id") || u.searchParams.get("node_id");
  const nodeId = nodeParam ? nodeParam.replace(/-/g, ":") : undefined;
  return { fileKey: m[1], nodeId };
}

function rgbToHex(c: any): string | null {
  if (!c || typeof c.r !== "number") return null;
  const h = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 255).toString(16).padStart(2, "0");
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

function summarizeNode(node: any, depth = 0, colors = new Set<string>(), fonts = new Set<string>()): any {
  if (!node || depth > 5) return null;
  for (const f of node.fills ?? []) {
    if (f?.visible !== false && f?.type === "SOLID" && f.color) {
      const hex = rgbToHex(f.color);
      if (hex) colors.add(hex);
    }
  }
  if (node.style?.fontFamily) fonts.add(`${node.style.fontFamily} ${node.style.fontSize ?? ""}px`.trim());
  const out: any = { id: node.id, name: node.name, type: node.type };
  if (typeof node.characters === "string") out.text = node.characters.slice(0, 300);
  if (node.absoluteBoundingBox) out.box = { w: Math.round(node.absoluteBoundingBox.width), h: Math.round(node.absoluteBoundingBox.height) };
  if (Array.isArray(node.children) && node.children.length && depth < 5) {
    out.children = node.children.slice(0, 25).map((c: any) => summarizeNode(c, depth + 1, colors, fonts)).filter(Boolean);
  }
  return out;
}

export async function readFigma(url: string, opts: { token?: string; files?: FileStore; fetchImpl?: typeof fetch } = {}) {
  const token = (opts.token ?? process.env.FIGMA_TOKEN ?? "").trim();
  if (!token) {
    return { ok: false, error: "FIGMA_TOKEN is not configured on the backend. Add a Figma Personal Access Token to .env (FIGMA_TOKEN=...) to read Figma designs." };
  }
  const f = opts.fetchImpl ?? fetch;
  const { fileKey, nodeId } = parseFigmaUrl(url);
  const headers = { "X-Figma-Token": token };

  const apiPath = nodeId
    ? `https://api.figma.com/v1/files/${fileKey}/nodes?ids=${encodeURIComponent(nodeId)}&depth=5`
    : `https://api.figma.com/v1/files/${fileKey}?depth=3`;
  const res = await f(apiPath, { headers, signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw new Error(`Figma API error (HTTP ${res.status}): ${(await res.text().catch(() => "")).slice(0, 200)}`);
  const data: any = await res.json();

  const colors = new Set<string>();
  const fonts = new Set<string>();
  const root = nodeId ? data?.nodes?.[nodeId]?.document : data?.document;
  const tree = root ? summarizeNode(root, 0, colors, fonts) : null;

  let imageForModel: string | undefined;
  if (opts.files && (nodeId || root?.children?.[0]?.id)) {
    const imgId = nodeId ?? root.children[0].id;
    const imgMeta = await f(`https://api.figma.com/v1/images/${fileKey}?ids=${encodeURIComponent(imgId)}&format=png&scale=1`, { headers, signal: AbortSignal.timeout(25_000) }).then((r) => r.ok ? r.json() : null).catch(() => null) as any;
    const imgUrl = imgMeta?.images?.[imgId];
    if (typeof imgUrl === "string") {
      const pngRes = await f(imgUrl, { signal: AbortSignal.timeout(25_000) }).catch(() => null);
      if (pngRes?.ok) {
        const buf = Buffer.from(await pngRes.arrayBuffer());
        const saved = opts.files.save(buf, `figma-${fileKey}-${imgId.replace(/[^a-zA-Z0-9]/g, "-")}.png`, "image/png");
        imageForModel = saved.id;
      }
    }
  }

  return {
    ok: true,
    fileKey,
    nodeId: nodeId ?? null,
    name: data?.name ?? root?.name ?? "Figma Design",
    colors: [...colors].slice(0, 20),
    fonts: [...fonts].slice(0, 15),
    tree,
    ...(imageForModel ? { imageForModel, imageCaption: `Figma render (${data?.name ?? fileKey})` } : {}),
  };
}
