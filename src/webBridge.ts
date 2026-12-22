import crypto from "node:crypto";
import path from "node:path";
import { Bridge, BridgeError } from "./bridge.js";
import { config } from "./config.js";
import { hostinger, type RemoteFiles } from "./hostinger.js";
import { assertPublic } from "./net.js";
import { secrets } from "./secrets.js";
import { JsonStore } from "./store.js";
import { log } from "./usage.js";
import { webSiteStore } from "./webSites.js";
import type { Site } from "./types.js";

/**
 * Editing an HTML website (no WordPress, no plugin) with the same promises as a WordPress site: every change is a
 * DRAFT kept here, a person deploys, and every change and every deploy can be undone.
 *
 *  - WebBridge has the methods of Bridge the chat, the Changes panel and the Deploy dialog use, backed by this
 *    backend's data folder instead of the plugin. The WordPress-only ones say so (request() throws).
 *  - A draft file remembers the live file it was made from. Deploy reads the live file again and stops when somebody
 *    changed it in the meantime.
 *  - Deploy uploads over the hosting account, reads each file back, opens the pages, and puts the old files back when
 *    anything fails. A release keeps both versions of every file.
 *  - Only the site's own pages, styles, scripts and pictures: never dotfiles, PHP or anything outside the web folder.
 */

const TEXT_FILE = /\.(html?|css|m?js|json|txt|svg|xml|webmanifest|md|csv|vtt)$/i;
const PICTURE = /\.(png|jpe?g|webp|gif|avif)$/i;
const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  json: "application/json", txt: "text/plain; charset=utf-8", md: "text/plain; charset=utf-8", csv: "text/csv", vtt: "text/vtt", svg: "image/svg+xml", xml: "application/xml", webmanifest: "application/manifest+json",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif",
};
export const mimeOf = (p: string) => MIME[p.split(".").pop()!.toLowerCase()] ?? "application/octet-stream";
const MAX_TEXT = 2_000_000;

type Status = "draft" | "live" | "discarded";
interface WebChange {
  id: number; path: string; op: "edit" | "create" | "upload" | "rollback"; summary: string; status: Status;
  /** What was replaced and by what (op "rollback": the whole file before and after). */
  before: string; after: string;
  /** The text right around an edit, so it can be undone even when the replacement is empty or repeated. */
  pre?: string; post?: string;
  user: string; at: string; updated?: string; ref: string; release: number | null; reverts: number | null;
}
interface DraftMeta { created: boolean; binary: boolean; baseSha: string; sha: string; at: string }
interface ReleaseMeta { id: number; kind: "deploy"; summary: string; at: string; by: string; paths: string[] }
interface Ledger { id: string; seq: number; releaseSeq: number; changes: WebChange[]; drafts: Record<string, DraftMeta>; releases: ReleaseMeta[]; notes: Record<string, { text: string; updated: string }> }
interface FileRecord { id: string; siteId: string; path: string; base: string; content: string }
interface ReleaseRecord { id: string; siteId: string; files: { path: string; created: boolean; binary: boolean; before: string; after: string }[] }

let stores: { ledger: JsonStore<Ledger>; files: JsonStore<FileRecord>; releases: JsonStore<ReleaseRecord> } | null = null;
const db = () => (stores ??= {
  ledger: new JsonStore<Ledger>(path.join(config.dataDir, "web-ledger")),
  files: new JsonStore<FileRecord>(path.join(config.dataDir, "web-drafts")),
  releases: new JsonStore<ReleaseRecord>(path.join(config.dataDir, "web-releases")),
});
const sha = (s: string | Buffer) => crypto.createHash("sha1").update(s).digest("hex");
const fileKey = (siteId: string, rel: string) => `${siteId}-${sha(rel)}`;

export interface WebDeps {
  fetchImpl?: typeof fetch;
  /** Tests only: allow 127.0.0.1. */
  skipHostCheck?: boolean;
  /** Tests: a fake hosting account. null = the site is on no connected hosting. */
  remoteFor?: (site: Site) => RemoteFiles | null;
}
let deps: WebDeps = {};
export const configureWebBridge = (d: WebDeps) => { deps = d; };

/** The bridge for a site of either kind. */
export const bridgeFor = (site: Site, actorToken?: string): Bridge => (site.kind === "web" ? new WebBridge(site) : new Bridge(site, actorToken));

/** A path inside the web folder. Refuses "..", dotfiles, and anything that is not a page, style, script, text or picture. */
export function webPath(p: string, forWrite = false): string {
  const s = String(p ?? "").trim().replace(/\\/g, "/").replace(/^\.?\/+/, "").split(/[?#]/)[0];
  if (!s || s.length > 300 || s.includes("\0") || /^[a-z]+:/i.test(s) || s.split("/").some((x) => !x || x.startsWith("."))) {
    throw new BridgeError(400, "bad_path", `"${p}" is not a file of this website. Use a path inside its folder, e.g. index.html or css/styles.css.`);
  }
  if (!TEXT_FILE.test(s) && !(PICTURE.test(s) && !forWrite)) throw new BridgeError(400, "bad_path", `Only html, css, js, json, txt, svg and xml files can be ${forWrite ? "changed" : "read"} here, not "${s}".`);
  return s;
}

const notWordPress = () => new BridgeError(400, "not_wordpress", "This is an HTML website, not WordPress: there are no plugins, wp-admin, posts or menus. Change its files instead.");

/** Public files read a moment ago, so a search or a second look does not download the whole site again. */
const liveCache = new Map<string, { at: number; text: string }>();
const hostingTried = new Map<string, number>();
const deploying = new Set<string>();

export class WebBridge extends Bridge {
  constructor(site: Site) { super(site); }

  override async request<T = any>(): Promise<T> { throw notWordPress(); }

  // ---- the ledger
  private ledger(): Ledger {
    const l = db().ledger.get(this.site.id);
    return l ?? { id: this.site.id, seq: 0, releaseSeq: 0, changes: [], drafts: {}, releases: [], notes: {} };
  }
  private save(l: Ledger) { db().ledger.put(l); }
  private draftFile(rel: string) { return db().files.get(fileKey(this.site.id, rel)); }

  /** The website's address without its end slash; files hang under it. */
  private get root() { return this.site.url.replace(/\/+$/, ""); }
  urlOf(rel: string) { return `${this.root}/${rel === "index.html" ? "" : rel.replace(/\/index\.html$/, "/").replace(/\.html$/i, "")}`; }
  /** Which files can answer an address: /privacy = privacy, privacy.html or privacy/index.html. */
  pathsOf(address: string): string[] {
    let u: URL;
    try { u = new URL(address, this.root + "/"); } catch { return []; }
    const base = new URL(this.root + "/");
    if (u.origin !== base.origin || !u.pathname.startsWith(base.pathname)) return [];
    let rel: string;
    try { rel = decodeURIComponent(u.pathname.slice(base.pathname.length)); } catch { return []; }
    if (rel.split("/").some((x) => x.startsWith("."))) return [];
    if (!rel || rel.endsWith("/")) return [rel + "index.html"];
    return [rel, rel + ".html", rel + "/index.html"];
  }
  /** The draft that answers an address, if there is one. */
  draftAt(address: string): { body: Buffer; type: string; path: string } | null {
    const l = this.ledger();
    for (const rel of this.pathsOf(address)) {
      const d = l.drafts[rel], f = d && this.draftFile(rel);
      if (d && f) return { body: Buffer.from(f.content, d.binary ? "base64" : "utf8"), type: mimeOf(rel), path: rel };
    }
    return null;
  }

  // ---- the live files
  /** The files over the hosting account; null when the site is on no connected account. Found by itself the first time. */
  async remote(o: { again?: boolean } = {}): Promise<RemoteFiles | null> {
    if (deps.remoteFor) return deps.remoteFor(this.site);
    if (!secrets.hostingerToken()) return null;
    if (!this.site.hosting && (o.again || Date.now() - (hostingTried.get(this.site.id) ?? 0) > 5 * 60_000)) {
      hostingTried.set(this.site.id, Date.now());
      const p = await hostinger.findPlacement(this.site.url).catch(() => null);
      const w = p && webSiteStore().get(this.site.id);
      if (p && w) { this.site.hosting = p; webSiteStore().put({ ...w, hosting: p }); }
    }
    return this.site.hosting ? hostinger.filesFor(this.site) : null;
  }

  /** A file or page as visitors get it. Redirects are followed only to public hosts. */
  async fetchLive(address: string, headers: Record<string, string> = {}): Promise<Response> {
    let u = new URL(address);
    for (let hop = 0; hop < 5; hop++) {
      if (!deps.skipHostCheck) await assertPublic(u);
      const res = await (deps.fetchImpl ?? fetch)(u, { redirect: "manual", signal: AbortSignal.timeout(20_000), headers: { "User-Agent": "DORA/1.0 (+website editor)", "Cache-Control": "no-cache", ...headers } });
      const to = res.headers.get("location");
      if (res.status < 300 || res.status >= 400 || !to) return res;
      await res.body?.cancel().catch(() => {});
      u = new URL(to, u);
    }
    throw new BridgeError(502, "redirects", "The website redirects too many times.");
  }

  /** The live file's exact text; null = there is no such file. `fresh` never answers from the short cache. */
  private async liveText(rel: string, fresh = true): Promise<string | null> {
    const key = `${this.site.id}|${rel}`, hit = liveCache.get(key);
    if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.text;
    const remote = await this.remote();
    let text: string | null = null, found = false;
    if (remote?.readText) {
      try { text = await remote.readText(rel); found = true; }
      catch (e) { if (!/not.?found|404|does not exist|no such/i.test((e as Error).message)) throw new BridgeError(502, "hosting", `The hosting account could not read ${rel}: ${(e as Error).message}`); return null; }
    }
    if (text === null) {
      // No hosting account (drafts still work), or its answer did not add up: the public file.
      if (found && /\.html?$/i.test(rel)) throw new BridgeError(502, "hosting", `The hosting account did not return ${rel} exactly, so it is not edited.`);
      const res = await this.fetchLive(`${this.root}/${rel}?lcv=${Date.now()}`);
      if (res.status === 404 || res.status === 410) return null;
      if (!res.ok) throw new BridgeError(502, "live", `${rel} answered HTTP ${res.status}.`);
      if (/text\/html/i.test(res.headers.get("content-type") ?? "") && !/\.html?$/i.test(rel)) return null; // a "not found" page
      text = await res.text();
    }
    if (text.length > MAX_TEXT) throw new BridgeError(413, "too_large", `${rel} is too large to edit here.`);
    liveCache.set(key, { at: Date.now(), text });
    return text;
  }

  /** Files of a folder, drafts included. Without the hosting account: the files the home page links to. */
  async listFiles(dir = "") {
    const folder = String(dir ?? "").trim().replace(/\\/g, "/").replace(/^\.?\/*/, "").replace(/\/+$/, "");
    if (folder.split("/").some((x) => x.startsWith("."))) throw new BridgeError(400, "bad_path", "Hidden folders are not listed.");
    const drafts = Object.entries(this.ledger().drafts);
    const remote = await this.remote();
    const rows = new Map<string, { path: string; type: string; bytes: number | null; draft?: "new" | "changed" }>();
    if (remote) {
      for (const f of await remote.list(folder)) if (!f.name.startsWith(".")) rows.set(f.path, { path: f.path, type: f.type, bytes: f.bytes });
    } else {
      const html = (await this.liveText("index.html", false).catch(() => null)) ?? "";
      rows.set("index.html", { path: "index.html", type: "file", bytes: null });
      for (const m of html.matchAll(/(?:src|href)\s*=\s*["']([^"'#]+)["']/gi)) {
        const [rel, page] = this.pathsOf(m[1].replace(/&amp;/g, "&"));
        const p = !rel ? null : /\.[a-z\d]{2,11}$/i.test(rel) ? rel : page ?? rel;
        if (p && (!folder || p.startsWith(folder + "/"))) rows.set(p, { path: p, type: "file", bytes: null });
      }
    }
    for (const [p, d] of drafts) if (!folder || p.startsWith(folder + "/")) rows.set(p, { path: p, type: "file", bytes: rows.get(p)?.bytes ?? null, draft: d.created ? "new" : "changed" });
    return { source: remote ? "hosting" as const : "home page" as const, items: [...rows.values()].sort((a, b) => a.path.localeCompare(b.path)) };
  }

  /** A text file as the draft has it (view "live": as visitors have it). */
  async readFile(p: string, view: "draft" | "live" = "draft", fresh = true): Promise<string> {
    const rel = webPath(p, true);
    const d = view === "draft" ? this.ledger().drafts[rel] : undefined;
    const text = d ? this.draftFile(rel)?.content ?? null : await this.liveText(rel, fresh);
    if (text === null) throw new BridgeError(404, "not_found", `There is no file ${rel} on this website. list_files shows what there is.`);
    return text;
  }

  // ---- changes: every one is a draft
  private view(c: WebChange) {
    return { id: c.id, kind: "file", op: c.op, target: `${c.path}#${c.id}`, path: c.path, object: { label: c.path, url: this.urlOf(c.path) }, summary: c.summary, status: c.status,
      user: { name: c.user }, source: "assistant", at: c.at, updated: c.updated, release: c.release, reverts: c.reverts, ref: c.ref };
  }
  /** Save a file's new draft content with the change that made it. Synchronous on purpose: two chats cannot interleave. */
  private record(l: Ledger, rel: string, content: string, meta: { created: boolean; binary: boolean; base: string }, c: Pick<WebChange, "op" | "summary" | "before" | "after"> & Partial<WebChange>) {
    const at = new Date().toISOString();
    const change: WebChange = { id: ++l.seq, path: rel, status: "draft", user: "DORA assistant", at, ref: "", release: null, reverts: null, ...c };
    l.changes.push(change);
    if (l.changes.length > 2000) l.changes = l.changes.filter((x, i) => x.status === "draft" || i > l.changes.length - 1500);
    db().files.put({ id: fileKey(this.site.id, rel), siteId: this.site.id, path: rel, base: meta.base, content });
    l.drafts[rel] = { created: meta.created, binary: meta.binary, baseSha: sha(meta.base), sha: sha(content), at };
    if (!meta.created && content === meta.base) this.dropDraft(l, rel); // back to what is live
    this.save(l);
    return { ok: true, change: this.view(change), preview: this.urlOf(rel), note: "Saved as a draft: visitors see it only after a person deploys." };
  }
  private dropDraft(l: Ledger, rel: string) {
    delete l.drafts[rel];
    db().files.delete(fileKey(this.site.id, rel));
    // Whatever is still a draft on this file no longer differs from the live site.
    for (const c of l.changes) if (c.path === rel && c.status === "draft") { c.status = "discarded"; c.updated = new Date().toISOString(); }
  }

  /** Replace one exact, unique snippet. */
  async editFile(p: string, find: string, replace: string, o: { summary: string; ref?: string }) {
    const rel = webPath(p, true);
    if (!find) throw new BridgeError(400, "bad_edit", "`find` must be the exact existing text to replace.");
    if (find === replace) return { ok: false, unchanged: true, error: "`replace` is the same as `find`: nothing to change." };
    const live = this.ledger().drafts[rel] ? null : await this.readFile(rel, "live");
    const l = this.ledger(), d = l.drafts[rel], f = d && this.draftFile(rel);
    const base = f ? f.base : live ?? await this.readFile(rel, "live");
    const cur = f ? f.content : base;
    const n = cur.split(find).length - 1;
    if (n === 0) throw new BridgeError(409, "no_match", `That text is not in ${rel} as it is now. Read the part again and copy it exactly (spaces and line breaks matter).`);
    if (n > 1) throw new BridgeError(409, "many_matches", `That text is ${n} times in ${rel}. Include more of the lines around it so it is unique.`);
    const at = cur.indexOf(find), end = at + find.length;
    return this.record(l, rel, cur.slice(0, at) + replace + cur.slice(end), { created: !!d?.created, binary: false, base },
      { op: "edit", summary: o.summary, before: find, after: replace, pre: cur.slice(Math.max(0, at - 80), at), post: cur.slice(end, end + 80), ref: o.ref ?? "" });
  }

  async createFile(p: string, content: string, o: { summary: string; ref?: string }) {
    const rel = webPath(p, true);
    if (content.length > MAX_TEXT) throw new BridgeError(413, "too_large", "That file is too large.");
    if (await this.liveText(rel) !== null || this.ledger().drafts[rel]) throw new BridgeError(409, "exists", `${rel} already exists: use edit_file to change it.`);
    return this.record(this.ledger(), rel, content, { created: true, binary: false, base: "" }, { op: "create", summary: o.summary, before: "", after: content, ref: o.ref ?? "" });
  }

  override async uploadMedia(buf: Buffer, filename: string, mime: string, title?: string, alt?: string): Promise<any> {
    if (!/^image\/(png|jpe?g|webp|gif|avif)$/.test(mime)) throw new BridgeError(415, "not_a_picture", "Only pictures (PNG, JPG, WebP, GIF, AVIF) can be uploaded.");
    const webp = await import("./imageOptimize.js").then((m) => m.toWebpQuick(buf, mime)).catch(() => null);
    if (webp) { buf = webp; mime = "image/webp"; }
    const ext = mime.split("/")[1].replace("jpeg", "jpg");
    const stem = filename.replace(/\.[a-z\d]+$/i, "").toLowerCase().replace(/[^a-z\d]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "image";
    const rel = `assets/uploads/${stem}-${sha(buf).slice(0, 8)}.${ext}`; // the fingerprint keeps a second "hero" from replacing the first
    const r = this.record(this.ledger(), rel, buf.toString("base64"), { created: true, binary: true, base: "" }, { op: "upload", summary: `Add the picture ${rel}`, before: "", after: rel });
    return { id: r.change.id, path: rel, url: `${this.root}/${rel}`, mime, title, alt, change: { ...r.change, object: rel },
      note: `Saved as a draft file. Use it in the page as ${rel} (seen from the site's root folder). It is live after a deploy.` };
  }
  override async mediaInfo(): Promise<any> { throw new BridgeError(400, "no_library", "An HTML website has no Media Library: work from a picture attached in the chat (fileIds)."); }
  override async mediaList(): Promise<any[]> { return []; }

  override async revert(id: number, ref = ""): Promise<any> {
    const c0 = this.ledger().changes.find((x) => x.id === id);
    if (!c0) throw new BridgeError(404, "not_found", "Unknown change.");
    if (c0.status === "discarded") throw new BridgeError(409, "discarded", "This change was already reverted.");
    if (c0.status === "live" && (c0.op === "create" || c0.op === "upload")) {
      throw new BridgeError(409, "cannot_delete", `${c0.path} is on the live server and the hosting connection cannot delete files. Remove the links to it instead, or delete it in the hosting's file manager.`);
    }
    // Everything that waits happens before the ledger is read for writing.
    const live = this.ledger().drafts[c0.path] ? null : await this.readFile(c0.path, "live");
    const l = this.ledger(), c = l.changes.find((x) => x.id === id)!;
    const d = l.drafts[c.path], f = d && this.draftFile(c.path);
    if (c.status === "draft" && (c.op === "create" || c.op === "upload")) {
      this.dropDraft(l, c.path); this.save(l);
      return { ok: true, change: this.view(c), note: `The draft file ${c.path} is gone.` };
    }
    const cur = f?.content ?? live;
    if (cur === null) throw new BridgeError(409, "changed", "The file changed just now. Try again.");
    const back = undo(cur, c);
    if (back === null) throw new BridgeError(409, "overlap", `A later change touches the same part of ${c.path}. Revert that one first.`);
    if (c.status === "draft" && f && d) {
      c.status = "discarded"; c.updated = new Date().toISOString();
      f.content = back; db().files.put(f);
      d.sha = sha(back); d.at = c.updated;
      if (!d.created && back === f.base) this.dropDraft(l, c.path);
      this.save(l);
      return { ok: true, change: this.view(c), note: "The draft was dropped." };
    }
    const r = this.record(l, c.path, back, { created: !!d?.created, binary: false, base: f?.base ?? cur },
      { op: "edit", summary: `Revert: ${c.summary}`.slice(0, 200), before: c.after, after: c.before, pre: c.pre, post: c.post, ref, reverts: c.id });
    return { ...r, note: "The old version is back as a draft. Deploy to put it on the live site." };
  }

  // ---- what the chat and the panels read
  override async ping(): Promise<any> { return { ok: true }; }
  override async changes(q: any = {}): Promise<{ ok: boolean; changes: any[] }> {
    const all = this.ledger().changes.filter((c) => (!q.status || c.status === q.status) && (!q.path || c.path === q.path));
    return { ok: true, changes: all.slice(-(q.limit ?? 50)).reverse().map((c) => this.view(c)) };
  }
  override async change(id: number): Promise<{ ok: boolean; change: any }> {
    const c = this.ledger().changes.find((x) => x.id === id);
    if (!c) throw new BridgeError(404, "not_found", "Unknown change.");
    return { ok: true, change: { ...this.view(c), payload: { before: c.before, after: c.after } } };
  }
  override async status(): Promise<any> {
    const l = this.ledger();
    const objects = Object.keys(l.drafts).map((p) => ({ object: { label: p, url: this.urlOf(p) }, changes: l.changes.filter((c) => c.path === p && c.status === "draft").map((c) => this.view(c)) }));
    return { drafts: { count: objects.reduce((n, o) => n + o.changes.length, 0), objects }, conflicts: [], broken: [], last_release: l.releases.at(-1) ?? null, outside_changes_since_release: [] };
  }
  override async releases(limit = 20): Promise<{ ok: boolean; releases: any[] }> { return { ok: true, releases: this.ledger().releases.slice(-limit).reverse() }; }
  override async notes(): Promise<any> { return { ok: true, site: this.ledger().notes.site ?? null, page: null }; }
  override async setNotes(_post: number | undefined, text: string): Promise<any> {
    const l = this.ledger(); l.notes.site = { text: text.slice(0, 20_000), updated: new Date().toISOString() }; this.save(l);
    return { ok: true, notes: l.notes.site };
  }
  override async previewToken(): Promise<any> { const token = previewPass(this.site.id); return { ok: true, token, param: "lc_preview", base: `${WEB_PREVIEW_PREFIX}${token}/` }; }

  // ---- deploy
  override async deployCheck(): Promise<any> {
    const l = this.ledger();
    const remote = await this.remote();
    const conflicts: { object: string }[] = [];
    const errors: { object: string; error: string }[] = [];
    await Promise.all(Object.entries(l.drafts).filter(([, d]) => !d.binary).map(async ([p, d]) => {
      try { const live = await this.liveText(p); if (d.created ? live !== null && sha(live) !== d.sha : live === null || (sha(live) !== d.baseSha && sha(live) !== d.sha)) conflicts.push({ object: p }); }
      catch (e) { errors.push({ object: p, error: (e as Error).message }); }
    }));
    return { ok: true, items: Object.keys(l.drafts).map((p) => ({ object: p, changes: l.changes.filter((c) => c.path === p && c.status === "draft").map((c) => c.summary) })),
      conflicts, errors, asks_for: "none", hosting: !!remote };
  }

  /** Upload every draft file. All or nothing: a file that cannot be written or a page that breaks puts the old files back. */
  async publish(o: { by: string; notes?: string; force?: boolean }) {
    if (deploying.has(this.site.id)) throw new BridgeError(409, "busy", "A deploy of this website is running right now.");
    deploying.add(this.site.id);
    try {
      const remote = await this.remote();
      if (!remote) throw new BridgeError(409, "no_hosting", "This website's hosting is not connected, so DORA cannot put files on it. Connect the Hostinger account it is on in Settings, then deploy.");
      const start = this.ledger();
      const paths = Object.keys(start.drafts).sort((a, b) => Number(/\.html?$/i.test(a)) - Number(/\.html?$/i.test(b))); // pages last: what they use is there first
      if (!paths.length) throw new BridgeError(409, "nothing", "There are no draft changes to deploy.");
      const included = start.changes.filter((c) => c.status === "draft").map((c) => c.id);
      const check = await this.deployCheck();
      if (check.errors.length) throw new BridgeError(502, "unreadable", check.errors[0].error);
      if (check.conflicts.length && !o.force) throw new BridgeError(409, "conflicts", `Somebody changed ${check.conflicts.map((c: any) => c.object).join(", ")} on the live site since the draft was made.`);

      const files: ReleaseRecord["files"] = [];
      for (const p of paths) {
        const d = start.drafts[p], f = this.draftFile(p);
        if (!f) throw new BridgeError(500, "missing", `The draft of ${p} could not be read.`);
        const live = d.binary ? null : await this.liveText(p);
        files.push({ path: p, created: live === null, binary: d.binary, before: live ?? "", after: f.content });
      }
      const pages = [...new Set([this.homeUrl, ...paths.filter((p) => /\.html?$/i.test(p)).map((p) => this.urlOf(p))])];
      const before = await Promise.all(pages.map((u) => this.health(u)));

      const written: typeof files = [];
      const restore = async () => {
        const stuck: string[] = [];
        for (const f of written.filter((x) => !x.created).reverse()) await remote.upload(f.path, f.before).catch(() => stuck.push(f.path));
        liveCache.clear();
        return stuck.length ? ` These files could NOT be put back: ${stuck.join(", ")}. Check them in the hosting's file manager now.` : " The old files were put back, so visitors see the site as before.";
      };
      try {
        for (const f of files) {
          written.push(f); // before the upload: a half-written file must be put back too
          await remote.upload(f.path, f.binary ? Buffer.from(f.after, "base64") : f.after);
        }
        for (const f of files.filter((x) => !x.binary)) {
          const now = await this.liveText(f.path);
          if (now !== f.after) throw new Error(`${f.path} is not on the server as sent`);
        }
        const after = await Promise.all(pages.map((u) => this.health(u)));
        after.forEach((h, i) => { if (before[i].ok && !h.ok) throw new Error(`${pages[i]} no longer opens properly (${h.reason})`); });
      } catch (e) {
        log("warn", "web deploy undone", { site: this.site.id, by: o.by, error: (e as Error).message });
        throw new BridgeError(502, "deploy_failed", `The deploy failed: ${(e as Error).message}.${await restore()}`);
      }

      const l = this.ledger(); // read again: a chat may have made another draft while the files were uploading
      const id = ++l.releaseSeq, at = new Date().toISOString();
      const summary = o.notes?.trim() || `${included.length} change${included.length === 1 ? "" : "s"} in ${paths.join(", ")}`.slice(0, 300);
      db().releases.put({ id: `${this.site.id}-${id}`, siteId: this.site.id, files });
      l.releases.push({ id, kind: "deploy", summary, at, by: o.by, paths });
      for (const c of l.changes) if (included.includes(c.id) && c.status === "draft") { c.status = "live"; c.release = id; c.updated = at; }
      for (const f of files) {
        const d = l.drafts[f.path], rec = d && this.draftFile(f.path);
        if (!d || !rec) continue;
        if (rec.content === f.after) { delete l.drafts[f.path]; db().files.delete(rec.id); }
        else { db().files.put({ ...rec, base: f.after }); l.drafts[f.path] = { ...d, created: false, baseSha: sha(f.after) }; }
      }
      this.save(l);
      log("info", "web deployed", { site: this.site.id, by: o.by, release: id, files: paths.length });
      return { ok: true, release: id, files: paths, summary };
    } finally { deploying.delete(this.site.id); }
  }

  /** Draft every file of a release back to how it was before that deploy. Nothing goes live until the next deploy. */
  async rollback(release: number, o: { ref?: string }) {
    const rec = db().releases.get(`${this.site.id}-${Number(release)}`);
    if (!rec) throw new BridgeError(404, "not_found", `There is no release #${release}. site_history shows them.`);
    const text = rec.files.filter((f) => !f.created && !f.binary);
    if (!text.length) throw new BridgeError(409, "nothing", "That release only added new files, and the hosting connection cannot delete files.");
    const live = new Map<string, string>();
    for (const f of text) live.set(f.path, await this.readFile(f.path, "live"));
    const l = this.ledger();
    const out: any[] = [];
    for (const f of text) {
      const d = this.draftFile(f.path), base = d?.base ?? live.get(f.path)!, cur = d?.content ?? base;
      if (cur === f.before) continue;
      out.push(this.record(l, f.path, f.before, { created: false, binary: false, base }, { op: "rollback", summary: `Back to ${f.path} before release #${release}`, before: cur, after: f.before, ref: o.ref ?? "" }).change);
    }
    if (!out.length) return { ok: false, unchanged: true, error: "The files are already as they were before that release." };
    return { ok: true, change: out.at(-1), extraChanges: out.slice(0, -1), note: "The older files are drafts now. A person deploys them." };
  }

  private async health(address: string): Promise<{ ok: boolean; reason?: string }> {
    try {
      const u = new URL(address); u.searchParams.set("lcv", String(Date.now()));
      const res = await this.fetchLive(u.href);
      const body = await res.text();
      if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
      return /<\/body>|<\/html>/i.test(body) ? { ok: true } : { ok: false, reason: "the page is cut off" };
    } catch (e) { return { ok: false, reason: (e as Error).message }; }
  }

  /** What the assistant starts every request with. */
  async context(): Promise<string> {
    const s = await this.status();
    const lines = [s.drafts.count ? `Drafts not deployed yet (${s.drafts.count}):` : "No drafts: the preview equals the live site."];
    for (const o of s.drafts.objects.slice(0, 10)) lines.push(`- ${o.object.label}: ${o.changes.slice(-6).map((c: any) => `#${c.id} ${c.summary}`).join("; ")}`);
    if (s.last_release) lines.push(`Last deploy: release #${s.last_release.id} - ${s.last_release.summary} (${s.last_release.by}, ${s.last_release.at})`);
    try {
      const files = await this.listFiles("");
      lines.push(`\nFILES (${files.source === "hosting" ? "the site's folder; list_files opens the folders" : "found from the home page; the hosting is NOT connected, so drafts and previews work but a deploy does not"}):`,
        files.items.slice(0, 80).map((f) => f.path + (f.type === "directory" ? "/" : "") + (f.draft ? ` (${f.draft} draft)` : "")).join(", "));
    } catch (e) { lines.push(`(The file list could not be read: ${(e as Error).message})`); }
    const n = this.ledger().notes.site;
    lines.push(n?.text ? `\nYOUR SITE NOTES:\n${n.text.slice(0, 4000)}` : "\nNo notes yet - write them as you learn the site (write_notes).");
    return lines.join("\n");
  }
}

/** The content with one change taken out again; null when a later change overlaps it. */
function undo(cur: string, c: WebChange): string | null {
  if (c.op === "rollback") return cur === c.after ? c.before : null;
  const pre = c.pre ?? "", post = c.post ?? "";
  for (const [a, b] of [[pre, post], [pre.slice(-20), post.slice(0, 20)], ["", ""]] as const) {
    const hay = a + c.after + b;
    if (!hay || !c.after && !(a && b)) continue;
    const at = cur.indexOf(hay);
    if (at >= 0 && cur.indexOf(hay, at + 1) < 0) return cur.slice(0, at) + a + c.before + b + cur.slice(at + hay.length);
  }
  return null;
}

/** Forget a removed website's drafts, history and releases. */
export function forgetWebSite(siteId: string) {
  db().ledger.delete(siteId);
  for (const s of [db().files, db().releases] as JsonStore<{ id: string; siteId: string }>[]) for (const r of s.list()) if (r.siteId === siteId) s.delete(r.id);
}

// ---- the preview: the site with its drafts, for the app's preview frame
export const WEB_PREVIEW_PREFIX = "/web-preview/";
const PASS_MS = 4 * 60 * 60_000;
let passKey: Buffer | null = null; // made at start: a restart ends open previews, and the app asks for a new pass
const sign = (s: string) => crypto.createHmac("sha256", (passKey ??= crypto.randomBytes(32))).update(s).digest("base64url").slice(0, 32);
function previewPass(siteId: string) { const body = `${siteId}.${(Date.now() + PASS_MS).toString(36)}`; return `${body}.${sign(body)}`; }
/** The site a preview pass opens, or null. View only: it opens nothing else of the API. */
export function previewSiteId(pass: string): string | null {
  const [id, until, sig] = pass.split(".");
  if (!id || !until || !sig) return null;
  const want = Buffer.from(sign(`${id}.${until}`)), got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got) && parseInt(until, 36) > Date.now() ? id : null;
}
