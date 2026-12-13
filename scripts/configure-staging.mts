// Configures the hosted staging backend for OpenCode-in-a-sandbox chats: OpenAI key, Railway Steel, the public
// address, and (when given) the Railway project token. Reads every secret from local files; prints none.
//   node --env-file=.env --import tsx scripts/configure-staging.mts [railway-token-file]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const kv = Object.fromEntries(fs.readFileSync("data/hosted-staging.txt", "utf8").split(/\r?\n/).filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]));
const base = String(kv.URL).replace(/\/+$/, "");
const h = { authorization: `Bearer ${kv.LC_API_TOKEN}`, "content-type": "application/json" };
const put = async (p: string, body: unknown) => {
  const r = await fetch(base + p, { method: "PUT", headers: h, body: JSON.stringify(body) });
  const j: any = await r.json().catch(() => ({}));
  return { status: r.status, j };
};

const tokenFile = process.argv[2];
if (tokenFile) {
  const token = fs.readFileSync(tokenFile, "utf8").trim();
  const r = await put("/integrations/shell-sandbox", { railwayToken: token, railwayTokenKind: process.argv[3] === "project" ? "project" : "account", railwayEnvironmentId: "40084a0a-1663-47a6-a14b-b5db48e1866d", publicUrl: base });
  console.log(`Railway sandboxes: ${r.j.ok ? "OK, staging can start sandboxes" : `NOT working: ${r.j.error ?? r.status}`}`);
} else {
  const s = await put("/integrations/steel", { apiUrl: "https://steel-production-27476c4f.up.railway.app", apiKey: fs.readFileSync(path.join(os.homedir(), ".config/livecrafts/steel-gate.key"), "utf8").trim() });
  console.log(`Steel: ${s.j.steel?.connected ? "connected" : `not connected (${s.status} ${s.j.steel?.error ?? s.j.error ?? ""})`}`);
  const o = await put("/integrations/models/openai", { apiKey: process.env.OPENAI_API_KEY });
  console.log(`OpenAI key: ${o.status === 200 ? "saved" : `failed (${o.status} ${o.j.error ?? ""})`}`);
  const p = await put("/integrations/shell-sandbox", { publicUrl: base, railwayEnvironmentId: "40084a0a-1663-47a6-a14b-b5db48e1866d" });
  console.log(`Public address: ${p.j.publicUrl ?? `not set (${p.status} - deploy not live yet?)`}`);
}
