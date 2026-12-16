import crypto from "node:crypto";
import { createOpencodeClient, type Config } from "@opencode-ai/sdk/v2/client";
import { RUN_AS_LC, SANDBOX_PATHS, SHELL_TEMPLATE, shQuote, type ExecResult, type ShellSandbox, type ShellSandboxProvider, type TemplateRecipe } from "../shellSandbox/index.js";
import type { OpenCodeHost, StartOpenCodeHost } from "./engine.js";
import { MCP_NAME, type OpenCodeModel } from "./config.js";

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

export function sandboxOpenCodeConfig(o: { model: OpenCodeModel; publicUrl: string; siteId: string; jobId: string; pass: string }): Config {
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
    },
    // Its own machine, thrown away afterwards: OpenCode's tools need no second yes. Livecraft's tools still pass the
    // backend gate (approvals for changes to the customer's site).
    permission: { edit: "allow", bash: "allow", webfetch: "allow", task: "allow", external_directory: "deny", doom_loop: "deny", [`${MCP_NAME}_*`]: "allow", "steel_*": "allow" },
  } as Config;
}

/** A WordPress that lives in the chat's sandbox (src/wpbox/): its image, its public port, and how to start it. */
export interface SandboxWordPress {
  /** The image with WordPress baked in (wpbox/railwayRecipe.ts). */
  template: () => Promise<TemplateRecipe>;
  /** The port its site is served on: it gets a public https address next to OpenCode's. */
  port: number;
  /** Runs while OpenCode starts; the chat begins when both are ready. */
  start: (c: { sandbox: ShellSandbox; exec: (command: string, timeoutSec?: number) => Promise<ExecResult> }) => Promise<unknown>;
  /** The site the sandbox belongs to: its disk is kept between chats (saved when a chat ends, booted from the next time). */
  keep?: { key: string; disk: () => string | undefined; saved: (name: string) => void };
}

/** Disks being saved, by site: the next chat on the site waits for its last chat's save. */
const saving = new Map<string, Promise<void>>();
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

/** A StartOpenCodeHost that starts OpenCode inside a fresh sandbox. */
export function sandboxOpenCodeHost(o: SandboxHostOptions): StartOpenCodeHost {
  return async (config) => {
    const p = o.provider;
    const t0 = Date.now();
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
      ? await p.create({ ...ports, disk }).catch((e) => { o.onLog?.("warn", `The site's saved sandbox could not be used (${(e as Error).message.slice(0, 160)}); starting from a fresh WordPress.`); return p.create({ template, ...ports }); })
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
      const job = p.saveDisk(created.id, name)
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
