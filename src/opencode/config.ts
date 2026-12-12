import type { Config } from "@opencode-ai/sdk/v2/client";

/**
 * The OpenCode configuration for running ONE Livecraft chat request.
 *
 * Livecraft is a SaaS talking to customers' WordPress sites; OpenCode is a coding agent built to work on the machine it
 * runs on. So OpenCode gets no hands of its own here: its built-in tools (shell, file read/edit, web fetch, LSP ...)
 * are switched off AND denied, it runs in an empty scratch folder, and the only tools it has are Livecraft's, over
 * our MCP endpoint for this chat. Every one of those calls passes the backend's own approval gate
 * (JobRunner.gateToolCall: browser policy, approvals, approval mode), so the safety decisions stay with the backend
 * whatever OpenCode's own permission settings say - they are "allow" for our tools only so OpenCode does not ask a
 * second time.
 */

/** OpenCode's built-in tools / permissions. All off: OpenCode must not touch the backend's machine. */
export const OPENCODE_BUILTINS = [
  "bash", "read", "edit", "write", "patch", "multiedit", "glob", "grep", "list", "lsp", "webfetch", "websearch", "codesearch",
  "question", "skill", "external_directory",
] as const;

/**
 * OpenCode's own task list (todowrite / todoread). On: it only keeps a list in the session - no file, no shell, nothing
 * on the machine - and its `todo.updated` events become the chat's task list card (engine.ts onPlan).
 */
export const OPENCODE_PLAN_TOOLS = ["todowrite", "todoread"] as const;

/** The MCP server name inside OpenCode; its tools show up as `livecraft_<tool>`. */
export const MCP_NAME = "livecraft";

export interface OpenCodeModel { providerID: string; modelID: string }

/** "opencode:anthropic/claude-sonnet-5-5" → { providerID: "anthropic", modelID: "claude-sonnet-5-5" }. */
export function parseOpenCodeModel(spec: string): OpenCodeModel {
  const rest = spec.replace(/^opencode:/, "").trim();
  const i = rest.indexOf("/");
  if (i <= 0 || i === rest.length - 1) throw new Error(`"${spec}" must name a provider and a model, e.g. opencode:anthropic/claude-sonnet-5-5.`);
  return { providerID: rest.slice(0, i), modelID: rest.slice(i + 1) };
}

export function openCodeConfig(o: {
  model: OpenCodeModel;
  mcpUrl: string;
  mcpHeaders: Record<string, string>;
  /** API keys for OpenCode's providers (from the backend's own key store), by OpenCode provider id. */
  providerKeys?: Record<string, string>;
  /** Parallel subagents (OpenCode's `task` tool): they get the same Livecraft-only tools and the same gate. */
  subagents?: boolean;
}): Config {
  const off = Object.fromEntries(OPENCODE_BUILTINS.map((t) => [t, false]));
  const deny = Object.fromEntries(OPENCODE_BUILTINS.map((t) => [t, "deny" as const]));
  const provider = Object.fromEntries(Object.entries(o.providerKeys ?? {}).filter(([, k]) => !!k).map(([id, apiKey]) => [id, { options: { apiKey } }]));
  return {
    model: `${o.model.providerID}/${o.model.modelID}`,
    share: "disabled",
    autoupdate: false,
    snapshot: false,
    formatter: false,
    lsp: false,
    instructions: [],
    mcp: { [MCP_NAME]: { type: "remote", url: o.mcpUrl, headers: o.mcpHeaders, oauth: false, enabled: true } },
    tools: { ...off, ...Object.fromEntries(OPENCODE_PLAN_TOOLS.map((t) => [t, true])), task: !!o.subagents, [`${MCP_NAME}_*`]: true },
    permission: { ...deny, ...Object.fromEntries(OPENCODE_PLAN_TOOLS.map((t) => [t, "allow" as const])), task: o.subagents ? "allow" : "deny", doom_loop: "deny", [`${MCP_NAME}_*`]: "allow" },
    ...(Object.keys(provider).length ? { provider } : {}),
  } as Config;
}
