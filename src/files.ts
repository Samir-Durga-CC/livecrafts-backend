import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { newId } from "./store.js";

export interface FileMeta {
  id: string; filename: string; mime: string; bytes: number; createdAt: string;
  /** "image" goes to the model as a picture; "document" goes to it as the text read out of the file. */
  kind: "image" | "document";
  /** Documents only: how many characters were read, and whether the file was longer than the cap. */
  chars?: number;
  truncated?: boolean;
}

const IMAGE_MIME = /^image\/(png|jpe?g|gif|webp|avif|svg\+xml)$/;
/** Documents whose text we can read: see extractText() in documents.ts. */
const DOC_MIME: Record<string, string> = {
  "application/pdf": ".pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "text/csv": ".txt",
};
/** A document's text is put straight into the conversation, so it has to stay affordable. */
export const MAX_DOC_CHARS = 120_000;

/** Which kind an attachment is, from its mime type and failing that its extension. Null = we cannot read it. */
export function attachmentKind(mime: string, filename = ""): { kind: "image" | "document"; ext?: string } | null {
  if (IMAGE_MIME.test(mime)) return { kind: "image" };
  const byMime = DOC_MIME[String(mime).split(";")[0].trim()];
  if (byMime) return { kind: "document", ext: byMime };
  const ext = path.extname(filename).toLowerCase();
  if ([".pdf", ".docx", ".txt", ".md", ".csv"].includes(ext)) return { kind: "document", ext: ext === ".csv" ? ".txt" : ext };
  return null;
}

/**
 * Files the person attaches in the chat: images, and documents (PDF, Word, text) whose text is read once here
 * and handed to the assistant as part of the message. Kept on disk until the agent uploads them to WordPress.
 */
export class FileStore {
  private dir = path.join(config.dataDir, "uploads");
  constructor() { fs.mkdirSync(this.dir, { recursive: true }); }

  /** `text` is the already-extracted content of a document (the upload route reads it, extraction is async). */
  save(buf: Buffer, filename: string, mime: string, text?: string): FileMeta {
    const what = attachmentKind(mime, filename);
    if (!what) throw new Error("That file cannot be attached. Images (png, jpg, gif, webp, avif, svg) and documents (pdf, docx, txt, md, csv) can.");
    const id = newId("file");
    const clean = path.basename(filename).replace(/[^A-Za-z0-9._-]/g, "_") || (what.kind === "image" ? "image" : "document");
    const meta: FileMeta = { id, filename: clean, mime, bytes: buf.length, createdAt: new Date().toISOString(), kind: what.kind };

    if (what.kind === "document") {
      const full = String(text ?? "");
      const cut = full.slice(0, MAX_DOC_CHARS);
      meta.chars = cut.length;
      meta.truncated = full.length > cut.length;
      fs.writeFileSync(path.join(this.dir, id + ".txt"), cut, "utf8");
    }
    fs.writeFileSync(path.join(this.dir, id + ".bin"), buf);
    fs.writeFileSync(path.join(this.dir, id + ".json"), JSON.stringify(meta));
    return meta;
  }

  /** The text read out of an attached document, or "" for an image / an unknown id. Synchronous on purpose: the
   *  message is built synchronously, and the reading already happened when the file was uploaded. */
  textOf(id: string): string {
    if (!/^file_[a-f0-9]+$/.test(id)) return "";
    try { return fs.readFileSync(path.join(this.dir, id + ".txt"), "utf8"); } catch { return ""; }
  }

  /** The metadata only (no file body). */
  metaOf(id: string): FileMeta | null {
    if (!/^file_[a-f0-9]+$/.test(id)) return null;
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, id + ".json"), "utf8")); } catch { return null; }
  }

  read(id: string): { meta: FileMeta; buf: Buffer } {
    if (!/^file_[a-f0-9]+$/.test(id)) throw new Error("Unknown file id.");
    try {
      return { meta: JSON.parse(fs.readFileSync(path.join(this.dir, id + ".json"), "utf8")), buf: fs.readFileSync(path.join(this.dir, id + ".bin")) };
    } catch { throw new Error("Unknown file id (it may have expired)."); }
  }
}

/** One shared store: the upload route writes through it, the message builder reads through it. */
export const files = new FileStore();
