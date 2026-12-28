import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { DEFAULT_WORKSPACE, wsContext } from "./workspaceContext.js";

/** A CLI's own config folder for the workspace that runs now (data/workspace-cli/<workspace>/<cli>), private to the backend. */
export function workspaceCliDir(cli: "claude" | "codex"): string {
  const ws = (wsContext.current() ?? DEFAULT_WORKSPACE).replace(/[^\w-]/g, "");
  const dir = path.join(config.dataDir, "workspace-cli", ws, cli);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
