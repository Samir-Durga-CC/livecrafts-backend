import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Which workspace the code that runs now belongs to (workspaces.ts).
 *
 * A request enters its caller's workspace once it is signed in; a chat runs inside its own workspace. Everything that
 * reads a key (secrets.ts), writes a usage row (usage.ts) or makes a site follows it, so none of the ~25 places that
 * read a provider key needs to be passed a workspace.
 *
 * No workspace (scripts, tests, the root key without X-Workspace) = the default workspace, which is what the backend
 * was before workspaces: the global keys in secrets.json and the environment.
 *
 * This file has no imports of our own on purpose: secrets.ts and auth.ts use it, and workspaces.ts plugs into it.
 */
export const DEFAULT_WORKSPACE = "ws_default";

const als = new AsyncLocalStorage<string>();

/** A workspace's own credentials, decrypted (only workspaces.ts fills it). */
export interface WorkspaceCredentials {
  /** API keys by provider id (openai, anthropic, openrouter, google, groq, ...). */
  providers?: Record<string, string>;
  /** `claude setup-token`: Claude Code on this workspace's Claude subscription. */
  claudeOauthToken?: string;
  /** The contents of ~/.codex/auth.json after `codex login`: Codex CLI on this workspace's ChatGPT subscription. */
  codexAuthJson?: string;
  /** Railway: this workspace's own sandboxes, billed to its own Railway account. */
  railwayToken?: string;
  railwayTokenKind?: "project" | "account";
  railwayEnvironmentId?: string;
  /** sha256 of this workspace's "Your computer" connector token (connector.ts). */
  connectorTokenHash?: string;
}

interface Hooks {
  credentials(workspaceId: string): WorkspaceCredentials;
  siteWorkspace(siteId: string): string;
  connectorHashes(): { workspaceId: string; hash: string }[];
  setConnectorHash(workspaceId: string, hash: string): void;
  limits(workspaceId: string): { sandboxes: number };
  reportFailure(e: FailureReport): void;
  recordSandbox(sandboxId: string, workspaceId: string, environmentId: string): void;
  forgetSandbox(sandboxId: string): void;
  sandboxOwners(environmentId: string): Map<string, string>;
}
/** A failure to show on the owner's Resources page and in notifications (workspaces.ts keeps it). */
export interface FailureReport { kind: "failed" | "error" | "limit"; title: string; detail?: string; siteId?: string; jobId?: string; workspaceId?: string }
let hooks: Hooks | null = null;

export const wsContext = {
  /** Run fn inside a workspace (a chat, a routine). */
  run<T>(workspaceId: string | undefined, fn: () => T): T { return workspaceId ? als.run(workspaceId, fn) : fn(); },
  /** The rest of this request runs in this workspace. */
  enter(workspaceId: string | undefined) { if (workspaceId) als.enterWith(workspaceId); },
  /** The workspace now, or undefined outside any (= the default). */
  current(): string | undefined { return als.getStore(); },
  /** True when the code runs for a workspace other than the default: global keys and Your computer are not its to use. */
  isolated(): boolean { const w = als.getStore(); return !!w && w !== DEFAULT_WORKSPACE; },
  /** This workspace's own credentials ({} in the default workspace or before workspaces.ts is loaded). */
  credentials(): WorkspaceCredentials { const w = als.getStore(); return w && w !== DEFAULT_WORKSPACE && hooks ? hooks.credentials(w) : {}; },
  /** The workspace a site belongs to (the default when it was never claimed). */
  siteWorkspace(siteId: string): string { return siteId && hooks ? hooks.siteWorkspace(siteId) : DEFAULT_WORKSPACE; },
  /** Every workspace's connector token hash (not the default's, which is in secrets.json). */
  connectorHashes(): { workspaceId: string; hash: string }[] { return hooks ? hooks.connectorHashes() : []; },
  setConnectorHash(workspaceId: string, hash: string) { if (!hooks) throw new Error("Workspaces are not loaded."); hooks.setConnectorHash(workspaceId, hash); },
  /** What the workspace may hold at once (sandboxes). */
  limits(workspaceId = als.getStore() ?? DEFAULT_WORKSPACE) { return hooks ? hooks.limits(workspaceId) : { sandboxes: Infinity }; },
  /** Report a failure; the workspace is the one given, else the site's, else the one running now. */
  reportFailure(e: FailureReport) { hooks?.reportFailure({ ...e, workspaceId: e.workspaceId ?? (e.siteId ? undefined : als.getStore()) }); },
  /** Sandboxes: which workspace made which (the platform's Railway is shared; each workspace is counted apart). */
  recordSandbox(sandboxId: string, workspaceId: string, environmentId: string) { hooks?.recordSandbox(sandboxId, workspaceId, environmentId); },
  forgetSandbox(sandboxId: string) { hooks?.forgetSandbox(sandboxId); },
  sandboxOwners(environmentId: string): Map<string, string> { return hooks ? hooks.sandboxOwners(environmentId) : new Map(); },
  install(h: Hooks) { hooks = h; },
};
