import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { bakedPlugins } from "./plugins.js";
import { config } from "../config.js";

/**
 * WordPress boxes: a ready WordPress on this machine in about a second, for the assistant to work in.
 *
 * A box is a Docker container from one image (`docker/wpbox/`): WordPress, SQLite instead of MySQL, the Livecrafts plugin,
 * all installed at build time. Starting a box only copies the template into the box's folder (first start) and serves it
 * with PHP's built-in server on a 127.0.0.1 port. The site's files and database live in `data/wpbox/<id>/site`, so the
 * container is disposable: stop it, remove it, start it again, nothing is lost.
 *
 * The backend registers a box as an ordinary site (wpboxRoutes.ts), so every Livecrafts tool, approval and history
 * works on it unchanged. Docs: docs/sandbox-wordpress-plan.md.
 */

export interface ExecResult { code: number; stdout: string; stderr: string }
export type Exec = (cmd: string, args: string[], opts?: { timeoutMs?: number; cwd?: string }) => Promise<ExecResult>;

export const defaultExec: Exec = (cmd, args, opts = {}) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: opts.timeoutMs ?? 120_000, cwd: opts.cwd, maxBuffer: 32 * 1024 * 1024 }, (err: any, stdout, stderr) => {
    resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? err?.message ?? "") });
  });
});

export interface BoxMeta { id: string; name: string; port: number; createdAt: string; siteId?: string }
export interface BoxInfo extends BoxMeta { url: string; container: string; status: "running" | "stopped" | "missing"; dir: string }
export interface BoxCreds {
  user: string; appPassword: string; adminPassword: string;
  /** Set up inside the box when it started (lc-wp up): the widget secret and a 7-day deploy pass. */
  secret?: string; deployPass?: { token: string; id: number; expires: string };
}

export interface WpBoxOptions {
  dataDir?: string;
  /** The Livecrafts plugin folder (the one with livecrafts.php). Default: ../livecrafts-plugin/livecrafts next to the backend. */
  pluginDir?: string;
  exec?: Exec;
  fetchImpl?: typeof fetch;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOCKER_DIR = path.resolve(HERE, "../../docker/wpbox");
const WP_CLI_URL = "https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar";
const SQLITE_URL = "https://downloads.wordpress.org/plugin/sqlite-database-integration.latest-stable.zip";
export const IMAGE_REPO = "livecrafts-wpbox";
const ID_RE = /^[a-z0-9][a-z0-9-]{1,30}$/;

export class WpBoxError extends Error {}

export class WpBoxes {
  private dataDir: string;
  private pluginDir: string;
  private exec: Exec;
  private f: typeof fetch;
  private building: Promise<string> | null = null;

  constructor(o: WpBoxOptions = {}) {
    this.dataDir = path.join(o.dataDir ?? config.dataDir, "wpbox");
    this.pluginDir = o.pluginDir ?? process.env.LC_PLUGIN_DIR ?? path.resolve(HERE, "../../../livecrafts-plugin/livecrafts");
    this.exec = o.exec ?? defaultExec;
    this.f = o.fetchImpl ?? fetch;
  }

  /** Whether boxes can run here at all (Docker answering, plugin folder present). Never throws. */
  async ready(): Promise<{ ok: boolean; error?: string }> {
    const d = await this.exec("docker", ["version", "--format", "{{.Server.Version}}"], { timeoutMs: 15_000 });
    if (d.code !== 0) return { ok: false, error: "Docker is not running here. Boxes need Docker (start Docker Desktop / the docker service)." };
    if (!fs.existsSync(path.join(this.pluginDir, "livecrafts.php"))) return { ok: false, error: `The Livecrafts plugin folder was not found at ${this.pluginDir} (set LC_PLUGIN_DIR).` };
    return { ok: true };
  }

  // ---- image -------------------------------------------------------------------------------------------------

  /** The image's tag: a hash of everything that goes into it, so a change to the plugin or the recipe is a new image. */
  imageTag(): string {
    const h = crypto.createHash("sha256");
    const walk = (dir: string, prefix: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (e.name === ".git" || e.name === "node_modules") continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, `${prefix}${e.name}/`);
        else { h.update(`${prefix}${e.name}\0`); h.update(fs.readFileSync(p)); }
      }
    };
    walk(DOCKER_DIR, "docker/");
    walk(this.pluginDir, "plugin/");
    return `${IMAGE_REPO}:${h.digest("hex").slice(0, 12)}`;
  }

  async imageBuilt(tag = this.imageTag()) {
    return (await this.exec("docker", ["image", "inspect", tag, "--format", "{{.Id}}"], { timeoutMs: 15_000 })).code === 0;
  }

  private async cached(name: string, url: string, ok: (b: Buffer) => boolean) {
    const dir = path.join(this.dataDir, "cache");
    const file = path.join(dir, name);
    if (fs.existsSync(file) && ok(fs.readFileSync(file))) return file;
    const res = await this.f(url, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new WpBoxError(`Downloading ${name} failed (HTTP ${res.status}).`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (!ok(buf)) throw new WpBoxError(`${name} did not download correctly.`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, buf);
    return file;
  }

  /** Builds the image if it does not exist (about 35 s the first time, instant after). Returns its tag. */
  ensureImage(onLog?: (line: string) => void): Promise<string> {
    if (this.building) return this.building;
    this.building = (async () => {
      const tag = this.imageTag();
      if (await this.imageBuilt(tag)) return tag;
      onLog?.("Building the WordPress box image (once, about a minute)...");
      const wpcli = await this.cached("wp-cli.phar", WP_CLI_URL, (b) => b.length > 1_000_000);
      const sqlite = await this.cached("sqlite.zip", SQLITE_URL, (b) => b.length > 10_000 && b[0] === 0x50 && b[1] === 0x4b);
      const ctx = fs.mkdtempSync(path.join(os.tmpdir(), "lc-wpbox-"));
      try {
        fs.cpSync(DOCKER_DIR, ctx, { recursive: true });
        fs.cpSync(this.pluginDir, path.join(ctx, "plugin"), { recursive: true, filter: (s) => !/[\\/](\.git|node_modules)([\\/]|$)/.test(s) });
        fs.copyFileSync(wpcli, path.join(ctx, "wp-cli.phar"));
        fs.copyFileSync(sqlite, path.join(ctx, "sqlite.zip"));
        fs.mkdirSync(path.join(ctx, "extra-plugins"), { recursive: true });
        for (const p of bakedPlugins()) {
          const zip = await this.cached(`${p.kind === "theme" ? "theme-" : ""}${p.slug}.${p.version}.zip`, p.url, (b) => b.length > 10_000 && b[0] === 0x50 && b[1] === 0x4b);
          fs.copyFileSync(zip, path.join(ctx, "extra-plugins", p.file));
        }
        const r = await this.exec("docker", ["build", "-q", "-t", tag, ctx], { timeoutMs: 600_000 });
        if (r.code !== 0) throw new WpBoxError(`Building the box image failed: ${(r.stderr || r.stdout).slice(-600)}`);
      } finally { fs.rmSync(ctx, { recursive: true, force: true }); }
      onLog?.("Image ready.");
      return tag;
    })().finally(() => { this.building = null; });
    return this.building;
  }

  // ---- boxes -------------------------------------------------------------------------------------------------

  private dir(id: string) { return path.join(this.dataDir, id); }
  private metaFile(id: string) { return path.join(this.dir(id), "box.json"); }
  private containerName(id: string) { return `lcbox-${id}`; }

  private meta(id: string): BoxMeta | null {
    try { return JSON.parse(fs.readFileSync(this.metaFile(id), "utf8")); } catch { return null; }
  }
  private saveMeta(m: BoxMeta) {
    fs.mkdirSync(this.dir(m.id), { recursive: true });
    fs.writeFileSync(this.metaFile(m.id), JSON.stringify(m, null, 2));
  }
  /** Remember which site a box is registered as. */
  setSiteId(id: string, siteId: string) {
    const m = this.meta(id);
    if (m) this.saveMeta({ ...m, siteId });
  }

  private async containerState(id: string): Promise<"running" | "stopped" | "missing"> {
    const r = await this.exec("docker", ["inspect", this.containerName(id), "--format", "{{.State.Running}}"], { timeoutMs: 15_000 });
    if (r.code !== 0) return "missing";
    return r.stdout.trim() === "true" ? "running" : "stopped";
  }

  async info(id: string): Promise<BoxInfo | null> {
    const m = this.meta(id);
    if (!m) return null;
    return { ...m, url: `http://127.0.0.1:${m.port}`, container: this.containerName(id), status: await this.containerState(id), dir: path.join(this.dir(id), "site") };
  }

  async list(): Promise<BoxInfo[]> {
    if (!fs.existsSync(this.dataDir)) return [];
    const out: BoxInfo[] = [];
    for (const e of fs.readdirSync(this.dataDir, { withFileTypes: true })) {
      if (!e.isDirectory() || !ID_RE.test(e.name)) continue;
      const i = await this.info(e.name);
      if (i) out.push(i);
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** The box's logins, read from its own folder. Never sent to the browser. */
  credentials(id: string): BoxCreds {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.dir(id), "state", "box.json"), "utf8"));
      if (j.user && j.appPassword && j.adminPassword) return j;
    } catch { /* below */ }
    throw new WpBoxError("The box has no logins yet (it has not finished its first start).");
  }

  private freePort(prefer?: number): Promise<number> {
    const tryPort = (p: number) => new Promise<number>((resolve, reject) => {
      const s = net.createServer();
      s.once("error", reject);
      s.listen(p, "127.0.0.1", () => { const got = (s.address() as net.AddressInfo).port; s.close(() => resolve(got)); });
    });
    return (prefer ? tryPort(prefer) : Promise.reject()).catch(() => tryPort(0));
  }

  /**
   * Starts a box (creating it when `id` is new) and waits until its first page answers. Safe to call again: a running
   * box is returned as it is; a stopped or missing container is created again on the same folders.
   */
  async start(o: { id?: string; name?: string; onLog?: (line: string) => void } = {}): Promise<{ box: BoxInfo; creds: BoxCreds; ms: { total: number; image: number; boot: number } }> {
    const t0 = Date.now();
    const ready = await this.ready();
    if (!ready.ok) throw new WpBoxError(ready.error!);
    const id = o.id ?? `wp-${crypto.randomBytes(3).toString("hex")}`;
    if (!ID_RE.test(id)) throw new WpBoxError("A box id is 2-31 characters: lower-case letters, digits and dashes.");
    const tag = await this.ensureImage(o.onLog);
    const t1 = Date.now();

    let m = this.meta(id);
    let state = m ? await this.containerState(id) : "missing";
    if (state === "running") {
      const cur = await this.exec("docker", ["inspect", this.containerName(id), "--format", "{{.Config.Image}}"], { timeoutMs: 15_000 });
      if (cur.stdout.trim() !== tag) { await this.exec("docker", ["rm", "-f", this.containerName(id)]); state = "missing"; } // an older image: recreate on the same folders
    }
    if (!m) {
      m = { id, name: (o.name ?? "").trim().slice(0, 60) || "Local WordPress", port: await this.freePort(), createdAt: new Date().toISOString() };
      this.saveMeta(m);
    } else if (o.name?.trim()) {
      m = { ...m, name: o.name.trim().slice(0, 60) };
      this.saveMeta(m);
    }

    if (state !== "running") {
      await this.exec("docker", ["rm", "-f", this.containerName(id)]);
      const port = await this.freePort(m.port);
      if (port !== m.port) { m = { ...m, port }; this.saveMeta(m); }
      const site = path.join(this.dir(id), "site"), st = path.join(this.dir(id), "state");
      fs.mkdirSync(site, { recursive: true }); fs.mkdirSync(st, { recursive: true });
      const uid = typeof process.getuid === "function" ? `${process.getuid()}:${process.getgid!()}` : "";
      const run = await this.exec("docker", [
        "run", "-d", "--name", this.containerName(id), ...(uid ? ["--user", uid] : []),
        "-p", `127.0.0.1:${m.port}:8080`, "-v", `${site}:/site`, "-v", `${st}:/state`,
        "--memory", "1g", "--pids-limit", "512", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--label", "livecrafts.wpbox=1", tag,
      ], { timeoutMs: 60_000 });
      if (run.code !== 0) throw new WpBoxError(`Docker could not start the box: ${(run.stderr || run.stdout).slice(-400)}`);
    }

    const url = `http://127.0.0.1:${m.port}`;
    const until = Date.now() + 90_000;
    for (let wait = 100; ; wait = Math.min(wait + 50, 500)) {
      const ok = await this.f(`${url}/wp-login.php`, { redirect: "manual", signal: AbortSignal.timeout(5_000) }).then((r) => r.status === 200, () => false);
      if (ok) break;
      if (Date.now() > until || (await this.containerState(id)) !== "running") {
        const logs = await this.exec("docker", ["logs", "--tail", "20", this.containerName(id)]);
        throw new WpBoxError(`The box did not come up: ${(logs.stdout + logs.stderr).trim().slice(-500) || "no output"}`);
      }
      await new Promise((r) => setTimeout(r, wait));
    }
    const box = (await this.info(id))!;
    return { box, creds: this.credentials(id), ms: { total: Date.now() - t0, image: t1 - t0, boot: Date.now() - t1 } };
  }

  async stop(id: string) {
    if (!this.meta(id)) throw new WpBoxError("Unknown box.");
    await this.exec("docker", ["stop", "-t", "2", this.containerName(id)], { timeoutMs: 30_000 });
  }

  /** Removes the container; with `deleteData` also the site's files and database. */
  async remove(id: string, deleteData = false) {
    if (!this.meta(id)) throw new WpBoxError("Unknown box.");
    await this.exec("docker", ["rm", "-f", this.containerName(id)], { timeoutMs: 30_000 });
    if (deleteData) {
      // The files belong to this user (the container runs as them), so a plain remove works.
      fs.rmSync(this.dir(id), { recursive: true, force: true });
    }
  }
}

export const wpBoxes = new WpBoxes();
