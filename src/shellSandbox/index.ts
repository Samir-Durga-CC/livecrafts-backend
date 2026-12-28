import { secrets } from "../secrets.js";
import { DEFAULT_WORKSPACE, wsContext } from "../workspaceContext.js";
import type { ShellSandboxProvider } from "./provider.js";
import { RailwaySandboxes } from "./railway.js";

export * from "./provider.js";
export { RailwaySandboxes, RailwayError, RAILWAY_API } from "./railway.js";
export { SHELL_TEMPLATE, OPENCODE_VERSION, PLAYWRIGHT_MCP_VERSION, RUN_AS_LC, SANDBOX_PATHS } from "./template.js";

/** The configured sandbox host, or null when none is set up (then nothing may use a shell sandbox). */
export function shellSandboxProvider(opts: { fetch?: typeof fetch } = {}): ShellSandboxProvider | null {
  const s = secrets.shellSandboxSettings();
  if (!s.railwayToken || !s.railwayEnvironmentId) return null;
  const p = new RailwaySandboxes({
    token: s.railwayToken, tokenKind: s.railwayTokenKind ?? "project", environmentId: s.railwayEnvironmentId, fetch: opts.fetch,
  });
  // Each workspace may hold its own number of sandboxes at once (the owner's Resources page; equal by default). On the
  // platform's shared Railway every sandbox is recorded with the workspace that made it, and counted for that one.
  const ws = wsContext.current() ?? DEFAULT_WORKSPACE;
  const env = s.railwayEnvironmentId;
  const create = p.create.bind(p);
  const destroy = p.destroy.bind(p);
  p.create = async (o) => {
    const cap = wsContext.limits(ws).sandboxes;
    if (Number.isFinite(cap)) {
      const n = (await mine(p, ws, env, !!s.railwayShared).catch(() => [])).length;
      if (n >= cap) {
        const msg = `This workspace already has ${n} sandbox${n === 1 ? "" : "es"} (its limit is ${cap}). Wait for one to stop, or ask the owner to raise the limit on the Resources page.`;
        wsContext.reportFailure({ kind: "limit", title: "Sandbox limit reached", detail: msg, workspaceId: ws });
        throw new Error(msg);
      }
    }
    const sb = await create(o);
    wsContext.recordSandbox(sb.id, ws, env);
    return sb;
  };
  p.destroy = async (id) => { await destroy(id); wsContext.forgetSandbox(id); };
  return p;
}

/**
 * This workspace's sandboxes at the environment: those recorded for it. One nobody recorded (made before records were
 * kept) belongs to the environment's owner: the platform (= the default workspace), or the workspace whose own it is.
 * Records of sandboxes that are gone are dropped.
 */
export async function mine(p: ShellSandboxProvider, ws: string, env: string, shared: boolean) {
  const active = await p.listActive();
  const owners = wsContext.sandboxOwners(env);
  const alive = new Set(active.map((a) => a.id));
  for (const id of owners.keys()) if (!alive.has(id)) wsContext.forgetSandbox(id);
  const home = ws !== DEFAULT_WORKSPACE && !shared ? ws : DEFAULT_WORKSPACE;
  return active.filter((a) => (owners.get(a.id) ?? home) === ws);
}

/** A sandbox made by someone else (a warm box from the pool) now belongs to the workspace running now. */
export function claimSandbox(sandboxId: string) {
  const s = secrets.shellSandboxSettings();
  if (s.railwayEnvironmentId) wsContext.recordSandbox(sandboxId, wsContext.current() ?? DEFAULT_WORKSPACE, s.railwayEnvironmentId);
}

/** How many sandboxes the workspace running now has at its Railway environment (null when it has none set up). */
export async function sandboxCount(): Promise<{ count: number; running: number; shared: boolean; error?: string } | null> {
  const p = shellSandboxProvider();
  if (!p) return null;
  const s = secrets.shellSandboxSettings();
  try { const l = await mine(p, wsContext.current() ?? DEFAULT_WORKSPACE, s.railwayEnvironmentId!, !!s.railwayShared); return { count: l.length, running: l.filter((x: any) => /run/i.test(String(x.status ?? x.state ?? ""))).length, shared: !!s.railwayShared }; }
  catch (e) { return { count: 0, running: 0, shared: !!s.railwayShared, error: (e as Error).message.slice(0, 200) }; }
}

/** For settings screens: whether it is set up, and never the token itself. */
export function shellSandboxStatus() {
  const s = secrets.shellSandboxSettings();
  return {
    host: "railway" as const,
    configured: !!(s.railwayToken && s.railwayEnvironmentId),
    tokenSet: !!s.railwayToken,
    tokenKind: s.railwayTokenKind ?? "project",
    environmentId: s.railwayEnvironmentId ?? null,
    source: process.env.LC_RAILWAY_TOKEN ? ("env" as const) : s.railwayToken ? ("saved" as const) : ("none" as const),
  };
}
