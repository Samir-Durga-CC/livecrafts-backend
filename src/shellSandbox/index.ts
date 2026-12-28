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
  // Each workspace may hold its own number of sandboxes at once (the owner's Resources page; equal by default).
  const ws = wsContext.current() ?? DEFAULT_WORKSPACE;
  const create = p.create.bind(p);
  p.create = async (o) => {
    const cap = wsContext.limits(ws).sandboxes;
    if (Number.isFinite(cap)) {
      const n = (await p.listActive().catch(() => [])).length;
      if (n >= cap) {
        const msg = `This workspace already has ${n} sandbox${n === 1 ? "" : "es"} (its limit is ${cap}). Wait for one to stop, or ask the owner to raise the limit on the Resources page.`;
        wsContext.reportFailure({ kind: "limit", title: "Sandbox limit reached", detail: msg, workspaceId: ws });
        throw new Error(msg);
      }
    }
    return create(o);
  };
  return p;
}

/** How many sandboxes the workspace running now has at its Railway environment (null when it has none set up). */
export async function sandboxCount(): Promise<{ count: number; running: number; error?: string } | null> {
  const p = shellSandboxProvider();
  if (!p) return null;
  try { const l = await p.listActive(); return { count: l.length, running: l.filter((x: any) => /run/i.test(String(x.status ?? x.state ?? ""))).length }; }
  catch (e) { return { count: 0, running: 0, error: (e as Error).message.slice(0, 200) }; }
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
