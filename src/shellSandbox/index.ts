import { secrets } from "../secrets.js";
import type { ShellSandboxProvider } from "./provider.js";
import { RailwaySandboxes } from "./railway.js";

export * from "./provider.js";
export { RailwaySandboxes, RailwayError, RAILWAY_API } from "./railway.js";
export { SHELL_TEMPLATE, OPENCODE_VERSION, PLAYWRIGHT_MCP_VERSION, RUN_AS_LC, SANDBOX_PATHS } from "./template.js";

/** The configured sandbox host, or null when none is set up (then nothing may use a shell sandbox). */
export function shellSandboxProvider(opts: { fetch?: typeof fetch } = {}): ShellSandboxProvider | null {
  const s = secrets.shellSandboxSettings();
  if (!s.railwayToken || !s.railwayEnvironmentId) return null;
  return new RailwaySandboxes({
    token: s.railwayToken, tokenKind: s.railwayTokenKind ?? "project", environmentId: s.railwayEnvironmentId, fetch: opts.fetch,
  });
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
