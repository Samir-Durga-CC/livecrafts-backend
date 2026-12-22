import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { RemoteFiles } from "../src/hostinger.js";

const TYPES: Record<string, string> = { html: "text/html; charset=utf-8", css: "text/css", js: "text/javascript", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", webp: "image/webp", mp4: "video/mp4", ico: "image/x-icon", xml: "application/xml", txt: "text/plain", webmanifest: "application/manifest+json" };

/** A stand-in for a hosted HTML website: a folder served to visitors, and written as a hosting account would. */
export async function startWebFolder(dir: string): Promise<{ url: string; remote: RemoteFiles; close: () => void }> {
  const at = (rel: string) => path.join(dir, rel);
  const isFile = (f: string) => fs.existsSync(f) && fs.statSync(f).isFile();
  const server = http.createServer((q, r) => {
    const p = decodeURIComponent(new URL(q.url!, "http://x").pathname).slice(1);
    const f = p.includes("..") ? undefined : [p || "index.html", p + ".html"].map(at).find(isFile);
    if (!f) return void r.writeHead(404, { "Content-Type": "text/html" }).end("<html><body>Not found</body></html>");
    const size = fs.statSync(f).size, m = /bytes=(\d+)-(\d*)/.exec(String(q.headers.range ?? "")), type = TYPES[f.split(".").pop()!.toLowerCase()] ?? "application/octet-stream";
    const start = m ? Number(m[1]) : 0, end = m?.[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    r.writeHead(m ? 206 : 200, { "Content-Type": type, "Accept-Ranges": "bytes", "Content-Length": end - start + 1, ...(m ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}) });
    fs.createReadStream(f, { start, end }).pipe(r);
  });
  const url = await new Promise<string>((ok) => server.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
  const remote = {
    list: async (d: string) => fs.readdirSync(at(d), { withFileTypes: true }).map((e) => ({ name: e.name, path: (d ? d + "/" : "") + e.name, type: e.isDirectory() ? "directory" : "file", bytes: e.isFile() ? fs.statSync(at(path.join(d, e.name))).size : null })),
    readText: async (rel: string) => { if (!isFile(at(rel))) throw new Error("File not found"); return fs.readFileSync(at(rel), "utf8"); },
    upload: async (rel: string, content: string | Buffer) => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), content); },
  } as unknown as RemoteFiles;
  return { url, remote, close: () => server.close() };
}
