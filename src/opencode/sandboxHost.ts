import crypto from "node:crypto";
import { takePooledBox } from "./sandboxPool.js";
import { createOpencodeClient, type Config } from "@opencode-ai/sdk/v2/client";
import { RUN_AS_LC, claimSandbox, SANDBOX_PATHS, SHELL_TEMPLATE, shQuote, type ExecResult, type ShellSandbox, type ShellSandboxProvider, type TemplateRecipe } from "../shellSandbox/index.js";
import type { OpenCodeHost, StartOpenCodeHost } from "./engine.js";
import { MCP_NAME, type OpenCodeModel } from "./config.js";
import { WP_MCP_BIN } from "../wpbox/railwayRecipe.js";

/**
 * OpenCode as a real coding agent: one Railway sandbox (its own Linux machine) per chat request, OpenCode's server
 * inside it with its OWN tools on - shell, files, web fetch, subagents (`task`), the todo list - plus two MCP servers:
 *
 *   livecraft  the backend's tools for this chat (WordPress changes, approvals, history), through the backend gate;
 *   steel      Playwright MCP on Steel (tools steel_browser_*), through the backend's CDP relay (cdpRelay.ts), shown live in the Browser pane.
 *
 * Nothing secret goes in: the model goes through the backend's relay (llmRelay.ts) and MCP and browser through the
 * backend too, all with one chat pass (sandboxAuth.ts). The machine is thrown away when the request ends.
 */

export const SANDBOX_OC_PORT = 4096;

/** wordpress: the box has a WordPress of its own (src/wpbox/): its Elementor and Astra MCP tools come along. */
export function sandboxOpenCodeConfig(o: { model: OpenCodeModel; publicUrl: string; siteId: string; jobId: string; pass: string; wordpress?: boolean }): Config {
  const pub = o.publicUrl.replace(/\/+$/, "");
  const ws = pub.replace(/^http/, "ws");
  const relay = (p: string) => ({ options: { baseURL: `${pub}/sandbox/llm/${p}`, apiKey: o.pass } });
  return {
    model: `${o.model.providerID}/${o.model.modelID}`,
    small_model: `${o.model.providerID}/${o.model.modelID}`,
    share: "disabled",
    autoupdate: false,
    snapshot: false,
    provider: {
      openai: relay("openai/v1"),
      anthropic: relay("anthropic/v1"),
      openrouter: relay("openrouter/v1"),
      groq: relay("groq/v1"),
    },
    mcp: {
      [MCP_NAME]: { type: "remote", url: `${pub}/mcp/${o.siteId}?jobId=${encodeURIComponent(o.jobId)}`, headers: { "X-Livecrafts-Sandbox": o.pass }, oauth: false, enabled: true },
      steel: { type: "local", command: [SANDBOX_PATHS.playwrightMcp, "--cdp-endpoint", `${ws}/sandbox/cdp?token=${o.pass}`, "--isolated", "--viewport-size", "1280x800"], enabled: true, timeout: 30_000 },
      ...(o.wordpress ? {
        elementor: { type: "local", command: [WP_MCP_BIN, "elementor"], enabled: true, timeout: 180_000 },
        astra: { type: "local", command: [WP_MCP_BIN, "astra"], enabled: true, timeout: 60_000 },
      } : {}),
    },
    // Its own machine, thrown away afterwards: OpenCode's tools need no second yes. Livecraft's tools still pass the
    // backend gate (approvals for changes to the customer's site).
    permission: { edit: "allow", bash: "allow", webfetch: "allow", task: "allow", external_directory: "deny", doom_loop: "deny", [`${MCP_NAME}_*`]: "allow", "steel_*": "allow", "elementor_*": "allow", "astra_*": "allow" },
  } as Config;
}

/** A WordPress that lives in the chat's sandbox (src/wpbox/): its image, its public port, and how to start it. */
export interface SandboxWordPress {
  /** The image with WordPress baked in (wpbox/railwayRecipe.ts). */
  template: () => Promise<TemplateRecipe>;
  /** The port its site is served on: it gets a public https address next to OpenCode's. */
  port: number;
  /** Runs while OpenCode starts; the chat begins when both are ready. onLocalReady: the sandbox's own address answers. */
  start: (c: { sandbox: ShellSandbox; exec: (command: string, timeoutSec?: number) => Promise<ExecResult>; onLocalReady?: (url: string) => void }) => Promise<unknown>;
  /**
   * The website is not made yet (a chat's reserved site): the box comes up without starting WordPress, and the agent
   * starts it when it decides to (box.startWp, the create_website tool).
   */
  deferStart?: () => boolean;
  /**
   * The site the sandbox belongs to. Its sandbox stays up between chats (siteBox below) and its disk is kept: saved
   * when the sandbox finally stops, booted from the next time. `live` remembers the running sandbox, so a backend
   * restart picks it up again instead of starting another one.
   */
  keep?: {
    key: string; disk: () => string | undefined; saved: (name: string) => void;
    live?: () => string | undefined; setLive?: (sandboxId: string | undefined) => void;
  };
}

/** Disks being saved, by site: the next chat on the site waits for its last chat's save. */
const saving = new Map<string, Promise<void>>();
export async function saveCheckpoint(provider: ShellSandboxProvider, id: string, name: string) {
  if (!provider.saveDisk) throw new Error("No disk storage available");
  try { await provider.saveDisk(id, name); }
  catch {
    await new Promise(resolve => setTimeout(resolve, 1000));
    await provider.saveDisk(id, name);
  }
}

const diskName = (key: string) => `lc-site-${key.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40)}-${Date.now().toString(36)}`;

export interface SandboxHostOptions {
  provider: ShellSandboxProvider;
  onLog?: (level: "info" | "warn" | "error", message: string) => void;
  /** Called once the sandbox exists (its id), so a Stop or a crash can still clean it up. */
  onSandbox?: (id: string) => void;
  /** Also start the chat's own WordPress in this sandbox (built-from-scratch sites). */
  wordpress?: SandboxWordPress;
}

/** Images already confirmed to exist at the host in this process: the check is one API call, the first build takes minutes. */
const preparedImages = new Map<string, Promise<string>>();

/** Prepares the image once per process (the check is one API call; the first build takes minutes). */
async function prepareImage(p: ShellSandboxProvider, wordpress: SandboxWordPress | undefined, onLog: SandboxHostOptions["onLog"]): Promise<TemplateRecipe> {
  if (!wordpress) return SHELL_TEMPLATE;
  const template = await wordpress.template();
  await ensureSandboxImage(p, template, onLog);
  return template;
}

/** Makes sure the image exists at the host, once per process (also used by the pool). */
export async function ensureSandboxImage(p: ShellSandboxProvider, template: TemplateRecipe, onLog?: SandboxHostOptions["onLog"]): Promise<void> {
  const key = template.name + template.instructions.length;
  let ready = preparedImages.get(key);
  if (!ready) {
    onLog?.("info", "Preparing the WordPress sandbox image (only the first time, a few minutes)...");
    ready = p.ensureTemplate(template, (line) => onLog?.("info", line));
    preparedImages.set(key, ready);
    ready.catch(() => preparedImages.delete(key));
  }
  await ready;
}

/** Starts OpenCode's server in a running sandbox and waits until it answers at its public address. */
async function startOpenCodeIn(p: ShellSandboxProvider, sandboxId: string, base: string, config: Config) {
  const password = crypto.randomBytes(24).toString("base64url");
  const cfg = Buffer.from(JSON.stringify(config)).toString("base64");
  const start = `echo ${cfg} | base64 -d > /home/lc/opencode.json && cd ${SANDBOX_PATHS.work} && `
    + `OPENCODE_CONFIG=/home/lc/opencode.json OPENCODE_SERVER_PASSWORD=${password} OPENCODE_DISABLE_AUTOUPDATE=1 `
    + `nohup ${SANDBOX_PATHS.opencode} serve --hostname 0.0.0.0 --port ${SANDBOX_OC_PORT} > /home/lc/opencode.log 2>&1 & sleep 1; echo started`;
  const r = await p.exec(sandboxId, `${RUN_AS_LC} sh -c ${shQuote(start)}`, 60);
  if (!/started/.test(r.stdout)) throw new Error(`OpenCode did not start in the sandbox: ${(r.stderr || r.stdout).slice(0, 300)}`);
  const auth = "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
  // The public address takes a few seconds to route; OpenCode a few to listen.
  const until = Date.now() + 90_000;
  for (let wait = 500; ; wait = Math.min(wait * 1.5, 4_000)) {
    const ok = await fetch(`${base}/config`, { headers: { authorization: auth }, signal: AbortSignal.timeout(8_000) }).then((x) => x.ok, () => false);
    if (ok) break;
    if (Date.now() > until) {
      const log = await p.exec(sandboxId, "tail -20 /home/lc/opencode.log", 20).then((x) => x.stdout, () => "");
      throw new Error(`OpenCode in the sandbox did not answer at ${base}.${log ? ` Its log: ${log.slice(-400)}` : ""}`);
    }
    await new Promise((res) => setTimeout(res, wait));
  }
  return createOpencodeClient({ baseUrl: base, directory: SANDBOX_PATHS.work, headers: { authorization: auth } } as any);
}

// ---- a site's sandbox, kept up between chats ------------------------------------------------------------------------

/**
 * A website built in a sandbox lives in ONE sandbox while anyone uses it: every chat on the site works in it, and visits
 * through the site router (siteRouter.ts, the site's fixed address) keep it awake. After SITE_BOX_IDLE_MS with no chat
 * and no visit its disk is saved and the sandbox stops; the next visit or chat starts it again from that disk, at the
 * same fixed address. (Before: a new sandbox, at a new address, for every message, and gone when the reply ended.)
 */
export interface SiteBox {
  key: string;
  sandboxId: string;
  /** OpenCode's public address in this sandbox. */
  ocBase: string;
  /** The sandbox's own address for its WordPress, once it answers (what the site router forwards to). */
  siteUrl?: string;
  /** WordPress started (and registered). */
  wp: Promise<unknown>;
  /** Starts WordPress now, once (a box whose site was not made yet). Undefined once it is started. */
  startWp?: () => Promise<unknown>;
  chats: number;
  lastUsed: number;
  /** When the box came up (ms). */
  startedAt: number;
  /** Stop the box once no chat uses it any more (the agent asked: website stop); the reason. */
  stopWhenFree?: string;
  closing: boolean;
  /** One chat at a time drives OpenCode in the box: the next waits for this. */
  turn: Promise<void>;
  provider: ShellSandboxProvider;
  stop: (why: string) => Promise<void>;
}

export const siteBoxIdleMs = () => Number(process.env.LC_SITE_BOX_IDLE_MS) || 30 * 60_000;

/** The person has the website open in Livecrafts (the app calls this every few minutes): its box stays up. */
export function keepSiteBoxAwake(key: string): boolean {
  const b = liveBoxes.get(key);
  if (!b || b.closing) return false;
  b.lastUsed = Date.now();
  return true;
}

/** What the box is doing, for the agent's website tool and the app. */
export function siteBoxInfo(key: string): { state: "running" | "starting" | "off"; sandboxId?: string; upMinutes?: number; sleepsInMinutes?: number; chats?: number; stopWhenFree?: string } {
  const b = liveBoxes.get(key);
  if (!b || b.closing) return { state: boxes.has(key) ? "starting" : "off" };
  const left = b.chats > 0 ? undefined : Math.max(0, Math.round((siteBoxIdleMs() - (Date.now() - b.lastUsed)) / 60_000));
  return {
    state: b.siteUrl ? "running" : "starting", sandboxId: b.sandboxId.slice(0, 8), upMinutes: Math.round((Date.now() - b.startedAt) / 60_000),
    ...(left !== undefined ? { sleepsInMinutes: left } : {}), chats: b.chats, ...(b.stopWhenFree ? { stopWhenFree: b.stopWhenFree } : {}),
  };
}
const boxes = new Map<string, Promise<SiteBox>>();
/** Boxes that exist right now, also while they start (the site registers itself through its fixed address then). */
const liveBoxes = new Map<string, SiteBox>();

/** The site's box if it is up (or coming up), without starting one. */
export async function siteBox(key: string): Promise<SiteBox | null> {
  const b = await boxes.get(key)?.catch(() => null);
  return b && !b.closing ? b : null;
}

/** For the site router: where the site answers now, and a visit counts as use. */
export function siteBoxRoute(key: string): { state: "ready"; url: string } | { state: "starting" } | { state: "off" } {
  const b = liveBoxes.get(key);
  if (b && !b.closing && b.siteUrl) { b.lastUsed = Date.now(); return { state: "ready", url: b.siteUrl }; }
  return boxes.has(key) ? { state: "starting" } : { state: "off" };
}

/** Starts the site's box, or returns the one that is up. Chats and the site router both come through here. */
export function openSiteBox(o: SandboxHostOptions & { wordpress: SandboxWordPress & { keep: NonNullable<SandboxWordPress["keep"]> } }): Promise<SiteBox> {
  const key = o.wordpress.keep.key;
  const existing = boxes.get(key);
  if (existing) {
    return existing.then((b) => (b.closing ? reopen() : b), () => reopen());
  }
  return reopen();

  function reopen(): Promise<SiteBox> {
    const cur = boxes.get(key);
    const made = makeBox(o).catch((e) => { if (boxes.get(key) === made) boxes.delete(key); throw e; });
    // a box that is still being saved: the new one boots from the saved disk once that is done
    boxes.set(key, cur ? cur.then((b) => b.closing ? (saving.get(key) ?? Promise.resolve()) : undefined, () => undefined).then(() => made) : made);
    return boxes.get(key)!;
  }
}

async function makeBox(o: SandboxHostOptions & { wordpress: SandboxWordPress & { keep: NonNullable<SandboxWordPress["keep"]> } }): Promise<SiteBox> {
  const p = o.provider, keep = o.wordpress.keep;
  const t0 = Date.now();
  const template = await prepareImage(p, o.wordpress, o.onLog);
  await saving.get(keep.key);
  const ports = { idleTimeoutMinutes: 5, publicPort: SANDBOX_OC_PORT, extraPublicPorts: [o.wordpress.port] };

  // The backend restarted while the site's sandbox ran: take it over (WordPress is still up in it).
  let adopted: ShellSandbox | null = null;
  const liveId = keep.live?.();
  if (liveId) {
    // A provider outage is not evidence that the live machine disappeared.
    adopted = await p.get(liveId);
    if (adopted?.status !== "RUNNING") adopted = null;
    if (!adopted) keep.setLive?.(undefined);
  }
  let created: ShellSandbox;
  // A new website: a fresh box already started and warmed up, when the pool has one (sandboxPool.ts).
  const pooled = !adopted && !keep.disk() ? await takePooledBox(p, template).catch(() => null) : null;
  if (adopted) created = adopted;
  else if (pooled) { created = pooled; claimSandbox(pooled.id); o.onLog?.("info", `Took a fresh, warmed-up box from the pool (${pooled.id.slice(0, 8)})`); keep.setLive?.(created.id); }
  else {
    const disk = keep.disk();
    created = disk
      ? await p.create({ ...ports, disk }).catch((e) => { throw new Error("Could not restore the saved WordPress site. Retry without resetting it. " + (e as Error).message.slice(0, 160)); })
      : await p.create({ template, ...ports });
    keep.setLive?.(created.id);
  }
  o.onSandbox?.(created.id);

  const box: SiteBox = {
    key: keep.key, sandboxId: created.id, ocBase: "", wp: Promise.resolve(), chats: 0, lastUsed: Date.now(), startedAt: Date.now(), closing: false,
    turn: Promise.resolve(), provider: p, stop: async () => {},
  };
  liveBoxes.set(keep.key, box);
  const beat = setInterval(() => { void p.heartbeat(created.id).catch(() => {}); }, 60_000);
  beat.unref?.();
  const idle = setInterval(() => {
    if (!box.closing && box.chats === 0 && Date.now() - box.lastUsed > siteBoxIdleMs()) void box.stop(`no chat or visit for ${Math.round(siteBoxIdleMs() / 60_000)} min`);
  }, Math.max(50, Math.min(30_000, siteBoxIdleMs() / 4)));
  idle.unref?.();
  let siteUp = !!adopted;
  box.stop = async (why: string) => {
    if (box.closing) return;
    box.closing = true;
    clearInterval(beat); clearInterval(idle);
    if (liveBoxes.get(keep.key) === box) liveBoxes.delete(keep.key);
    if (boxes.has(keep.key)) void boxes.get(keep.key)!.then((b) => { if (b === box) boxes.delete(keep.key); }, () => {});
    const destroy = () => p.destroy(created.id).catch(() => {});
    keep.setLive?.(undefined);
    if (!siteUp || !p.saveDisk) { await destroy(); return; }
    // Keep the site for next time: save the disk, then destroy the sandbox; the old disk goes once the new one is saved.
    const name = diskName(keep.key), prev = keep.disk();
    const t = Date.now();
    const job = saveCheckpoint(p, created.id, name)
      .then(async () => {
        keep.saved(name);
        o.onLog?.("info", `Saved the site's sandbox (${why}) in ${((Date.now() - t) / 1000).toFixed(1)}s`);
        if (prev && prev !== name) await p.deleteDisk?.(prev).catch(() => {});
      }, (e) => { o.onLog?.("warn", `Could not save the site's sandbox (${(e as Error).message.slice(0, 160)}); it starts from its last saved state next time.`); })
      .finally(() => destroy().then(() => { if (saving.get(keep.key) === job) saving.delete(keep.key); }));
    saving.set(keep.key, job);
    await job;
  };

  try {
    const sb = adopted ?? pooled ?? await p.waitRunning(created.id, 180_000);
    const ocBase = sb.domains?.find((d) => d.port === SANDBOX_OC_PORT)?.url;
    const wpBase = sb.domains?.find((d) => d.port === o.wordpress.port)?.url?.replace(/\/+$/, "");
    if (!ocBase) throw new Error("The sandbox came up without its public address.");
    box.ocBase = ocBase;
    if (adopted) {
      box.siteUrl = wpBase;
      o.onLog?.("info", `Picked up the site's running sandbox ${created.id.slice(0, 8)}`);
    } else {
      const startWp = () => {
        box.startWp = undefined;
        box.wp = o.wordpress.start({ sandbox: sb, exec: (command, timeoutSec) => p.exec(created.id, command, timeoutSec), onLocalReady: (url) => { box.siteUrl = url; } })
          .then((r) => { siteUp = true; box.siteUrl ??= wpBase; return r; });
        // A failed start must not stick: the next create_website (or message) tries again instead of
        // getting the same old error back.
        box.wp.catch(() => { if (!siteUp && !box.closing && o.wordpress.deferStart?.()) box.startWp ??= startWp; });
        return box.wp;
      };
      if (o.wordpress.deferStart?.()) {
        box.startWp = startWp;
        o.onLog?.("info", `Box ${created.id.slice(0, 8)} ready in ${((Date.now() - t0) / 1000).toFixed(1)}s; the website is made when the agent asks for it`);
      } else {
        // WordPress starts in the background: a chat can start its agent meanwhile (enterSiteBox waits for it unless
        // told not to). If it does not come up, the box goes.
        void startWp().then(
          () => o.onLog?.("info", `Site sandbox ${created.id.slice(0, 8)} ready in ${((Date.now() - t0) / 1000).toFixed(1)}s; it stays up while the site is used`),
          (e) => { o.onLog?.("warn", `WordPress did not start in the site's sandbox: ${(e as Error).message.slice(0, 200)}`); void box.stop("WordPress did not start"); });
      }
    }
    return box;
  } catch (e) { await box.stop("it did not start"); throw e; }
}

/**
 * A chat's turn in its site's box: opens the box (or joins it), then waits until no other chat drives an agent in it.
 * close() ends the turn (the box itself stays up until it is idle).
 */
export async function enterSiteBox(o: Parameters<typeof openSiteBox>[0] & {
  /** Do not wait for the site's WordPress here (the caller starts its agent meanwhile, then awaits box.wp itself). */
  wpInBackground?: boolean;
}): Promise<{ box: SiteBox; close: () => void }> {
  const box = await openSiteBox(o);
  box.chats++;
  box.lastUsed = Date.now();
  let release!: () => void;
  const mine = new Promise<void>((r) => { release = r; });
  const before = box.turn;
  box.turn = before.then(() => mine);
  let released = false;
  const close = () => {
    if (released) return; released = true;
    box.chats = Math.max(0, box.chats - 1); box.lastUsed = Date.now(); release();
    if (box.chats === 0 && box.stopWhenFree) void box.stop(box.stopWhenFree);
  };
  if (box.chats > 1) o.onLog?.("info", "Another chat is working on this site; this one starts when it finishes.");
  await before;
  if (!o.wpInBackground) await box.wp.catch((e) => { close(); throw e; });
  return { box, close };
}

/** A StartOpenCodeHost that starts OpenCode inside a fresh sandbox (or, for a site, inside the site's own box). */
export function sandboxOpenCodeHost(o: SandboxHostOptions): StartOpenCodeHost {
  return async (config) => {
    const p = o.provider;
    const t0 = Date.now();
    if (o.wordpress?.keep) {
      const { box, close } = await enterSiteBox(o as Parameters<typeof openSiteBox>[0]);
      try {
        await p.exec(box.sandboxId, "pkill -f '[o]pencode serve' >/dev/null 2>&1; exit 0" /* [o]: never matches this shell's own command line */, 20).catch(() => {});
        const client = await startOpenCodeIn(p, box.sandboxId, box.ocBase, config);
        o.onLog?.("info", `Sandbox ${box.sandboxId.slice(0, 8)} ready in ${((Date.now() - t0) / 1000).toFixed(1)}s (OpenCode with its own tools, browser through Steel)`);
        return { client, close, sandboxId: box.sandboxId } as OpenCodeHost;
      } catch (e) { close(); throw e; }
    }
    let template: TemplateRecipe = SHELL_TEMPLATE;
    if (o.wordpress) {
      template = await o.wordpress.template();
      let ready = preparedImages.get(template.name + template.instructions.length);
      if (!ready) {
        o.onLog?.("info", "Preparing the WordPress sandbox image (only the first time, a few minutes)...");
        ready = p.ensureTemplate(template, (line) => o.onLog?.("info", line));
        const key = template.name + template.instructions.length;
        preparedImages.set(key, ready);
        ready.catch(() => preparedImages.delete(key));
      }
      await ready;
    }
    const keep = o.wordpress?.keep;
    if (keep) await saving.get(keep.key);
    const ports = { idleTimeoutMinutes: 5, publicPort: SANDBOX_OC_PORT, extraPublicPorts: o.wordpress ? [o.wordpress.port] : undefined };
    const disk = keep?.disk();
    // The site's own disk (its WordPress as the last chat left it); a fresh one from the image if it is gone.
    const created = disk
      ? await p.create({ ...ports, disk }).catch((e) => { throw new Error("Could not restore the saved WordPress site. Retry without resetting it. " + (e as Error).message.slice(0, 160)); })
      : await p.create({ template, ...ports });
    o.onSandbox?.(created.id);
    let beat: NodeJS.Timeout | null = null;
    let siteUp = false;
    const destroy = () => p.destroy(created.id).catch(() => {});
    const close = () => {
      if (beat) clearInterval(beat); beat = null;
      if (!keep || !siteUp || !p.saveDisk) { void destroy(); return; }
      // Keep the site for the next chat: save the disk, then destroy the sandbox; the old disk goes once the new one is saved.
      const name = diskName(keep.key), prev = keep.disk();
      const t = Date.now();
      const job = saveCheckpoint(p, created.id, name)
        .then(async () => {
          keep.saved(name);
          o.onLog?.("info", `Saved the site's sandbox for the next chat in ${((Date.now() - t) / 1000).toFixed(1)}s`);
          if (prev && prev !== name) await p.deleteDisk?.(prev).catch(() => {});
        }, (e) => { o.onLog?.("warn", `Could not save the site's sandbox (${(e as Error).message.slice(0, 160)}); the next chat starts from its last saved state.`); })
        .finally(() => destroy().then(() => { if (saving.get(keep.key) === job) saving.delete(keep.key); }));
      saving.set(keep.key, job);
    };
    try {
      const sb = await p.waitRunning(created.id, 180_000);
      const base = sb.domains?.find((d) => d.port === SANDBOX_OC_PORT)?.url;
      if (!base) throw new Error("The sandbox came up without its public address.");
      beat = setInterval(() => { void p.heartbeat(created.id).catch(() => {}); }, 60_000);
      // The chat's WordPress starts at the same time as OpenCode: neither waits for the other.
      const wp = o.wordpress?.start({ sandbox: sb, exec: (command, timeoutSec) => p.exec(created.id, command, timeoutSec) });
      wp?.catch(() => {}); // reported below; this only stops an early failure from being "unhandled" while OpenCode starts
      const password = crypto.randomBytes(24).toString("base64url");
      const cfg = Buffer.from(JSON.stringify(config)).toString("base64");
      const start = `echo ${cfg} | base64 -d > /home/lc/opencode.json && cd ${SANDBOX_PATHS.work} && `
        + `OPENCODE_CONFIG=/home/lc/opencode.json OPENCODE_SERVER_PASSWORD=${password} OPENCODE_DISABLE_AUTOUPDATE=1 `
        + `nohup ${SANDBOX_PATHS.opencode} serve --hostname 0.0.0.0 --port ${SANDBOX_OC_PORT} > /home/lc/opencode.log 2>&1 & sleep 1; echo started`;
      const r = await p.exec(created.id, `${RUN_AS_LC} sh -c ${shQuote(start)}`, 60);
      if (!/started/.test(r.stdout)) throw new Error(`OpenCode did not start in the sandbox: ${(r.stderr || r.stdout).slice(0, 300)}`);
      const auth = "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
      // The public address takes a few seconds to route; OpenCode a few to listen.
      const until = Date.now() + 90_000;
      for (let wait = 500; ; wait = Math.min(wait * 1.5, 4_000)) {
        const ok = await fetch(`${base}/config`, { headers: { authorization: auth }, signal: AbortSignal.timeout(8_000) }).then((x) => x.ok, () => false);
        if (ok) break;
        if (Date.now() > until) {
          const log = await p.exec(created.id, "tail -20 /home/lc/opencode.log", 20).then((x) => x.stdout, () => "");
          throw new Error(`OpenCode in the sandbox did not answer at ${base}.${log ? ` Its log: ${log.slice(-400)}` : ""}`);
        }
        await new Promise((res) => setTimeout(res, wait));
      }
      await wp;
      siteUp = !!o.wordpress;
      o.onLog?.("info", `Sandbox ${created.id.slice(0, 8)} ready in ${((Date.now() - t0) / 1000).toFixed(1)}s (OpenCode with its own tools, browser through Steel)`);
      const client = createOpencodeClient({ baseUrl: base, directory: SANDBOX_PATHS.work, headers: { authorization: auth } } as any);
      return { client, close, sandboxId: created.id } as OpenCodeHost;
    } catch (e) { close(); throw e; }
  };
}
