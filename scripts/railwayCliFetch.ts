import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * A `fetch` for RailwaySandboxes that sends each GraphQL document through the signed-in Railway CLI (`railway api`),
 * so a developer can use the sandbox client on their own machine without making a Railway token. The backend itself
 * uses a real token (LC_RAILWAY_TOKEN); this is for scripts only.
 */
export const railwayCliFetch = (async (_url: unknown, init: any) => {
  const { query, variables } = JSON.parse(String(init.body));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rwq-"));
  try {
    fs.writeFileSync(path.join(dir, "q.graphql"), query);
    fs.writeFileSync(path.join(dir, "v.json"), JSON.stringify(variables));
    let out: string;
    try {
      out = execFileSync(process.platform === "win32" ? "railway.cmd" : "railway",
        ["api", "-f", path.join(dir, "q.graphql"), "--variables", "@" + path.join(dir, "v.json")],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 660_000, shell: process.platform === "win32" });
    } catch (e: any) {
      out = String(e.stdout || "") || JSON.stringify({ errors: [{ message: String(e.stderr || e.message).slice(0, 400) }] });
    }
    const parsed = JSON.parse(out.slice(out.indexOf("{")));
    return new Response(JSON.stringify(parsed.data !== undefined || parsed.errors ? parsed : { data: parsed }), { status: 200 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}) as typeof fetch;

/** The environment the CLI is linked to (`railway status`). */
export function railwayCliEnvironment(): string {
  const out = execFileSync(process.platform === "win32" ? "railway.cmd" : "railway", ["status", "--json"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
  const id = /"environmentId"\s*:\s*"([^"]+)"/.exec(out)?.[1] ?? JSON.parse(out)?.environments?.edges?.[0]?.node?.id;
  if (!id) throw new Error("The Railway CLI is not linked to a project here: run `railway link` in this folder.");
  return id;
}
