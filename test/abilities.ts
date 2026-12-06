import assert from "node:assert/strict";
import { Abilities, inputQuery, runMethod } from "../src/abilities.js";
import { BridgeError } from "../src/bridge.js";
import { APPROVAL_REQUIRED } from "../src/tools.js";

/**
 * WordPress Abilities (rung 3): listing from core REST and the MCP Adapter, the right HTTP method per ability,
 * read-only enforcement, and run_ability always asking a person.
 *   node --import tsx test/abilities.ts
 */

let failed = 0;
const check = async (name: string, fn: () => Promise<void>) => {
  try { await fn(); console.log(`  ok  ${name}`); } catch (e) { failed++; console.error(`  FAIL ${name}: ${(e as Error).message}`); }
};

const REST = [
  { name: "core/get-site-info", label: "Site info", description: "Site name and URL", category: "site", meta: { annotations: { readonly: true } } },
  { name: "woo/create-product", label: "Create product", description: "Adds a product", category: "commerce", meta: { annotations: { readonly: false } } },
  { name: "woo/delete-product", label: "Delete product", description: "Deletes", category: "commerce", meta: { annotations: { destructive: true, idempotent: true } } },
];

function fakeBridge(opts: { rest?: boolean } = {}) {
  const calls: Array<{ method: string; route: string; query?: any; json?: any }> = [];
  const bridge: any = {
    site: { url: "https://shop.test", username: "u", appPassword: "p" },
    authHeader: () => "Basic x",
    request: async (method: string, route: string, o: any = {}) => {
      calls.push({ method, route, query: o.query, json: o.json });
      if (opts.rest === false) throw new BridgeError(404, "rest_no_route", "No route");
      if (route === "wp-abilities/v1/abilities") return o.query.page === 1 ? REST : [];
      if (route.endsWith("/run")) return { ran: route, method };
      if (route.startsWith("wp-abilities/v1/abilities/")) return { name: route.split("abilities/")[1], input_schema: { type: "object" } };
      throw new Error("unexpected " + route);
    },
  };
  return { bridge, calls };
}

function fakeMcp(log: string[]) {
  return async (url: string) => {
    log.push("connect " + url);
    return {
      callTool: async ({ name, arguments: args }: any) => {
        log.push(`${name} ${JSON.stringify(args)}`);
        if (name === "mcp-adapter-discover-abilities") return { content: [{ type: "text", text: JSON.stringify({ abilities: [{ name: "acf/update-field-group", label: "Update field group", description: "ACF" }, { name: "core/get-site-info", label: "dup" }] }) }] };
        if (name === "mcp-adapter-execute-ability") return { content: [{ type: "text", text: JSON.stringify({ ok: true, did: args.ability_name }) }] };
        return { content: [{ type: "text", text: "{}" }] };
      },
    };
  };
}

await check("input becomes PHP-style query parameters for GET / DELETE", async () => {
  assert.deepEqual(inputQuery({ id: 5, tags: ["a", "b"], opts: { draft: true } }), { "input[id]": "5", "input[tags][0]": "a", "input[tags][1]": "b", "input[opts][draft]": "1" });
});

await check("the HTTP method follows the annotations like core's run route", async () => {
  assert.equal(runMethod({ readonly: true, destructive: false, idempotent: false }), "GET");
  assert.equal(runMethod({ readonly: false, destructive: true, idempotent: true }), "DELETE");
  assert.equal(runMethod({ readonly: false, destructive: true, idempotent: false }), "POST");
  assert.equal(runMethod({ readonly: false, destructive: false, idempotent: false }), "POST");
});

await check("lists REST abilities and adds MCP-only ones (REST wins on duplicates)", async () => {
  const { bridge } = fakeBridge(); const log: string[] = [];
  const r = await new Abilities(bridge, { mcpClient: fakeMcp(log) }).list();
  assert.deepEqual(r.abilities.map((a) => `${a.name}:${a.via}`), ["acf/update-field-group:mcp", "core/get-site-info:rest", "woo/create-product:rest", "woo/delete-product:rest"]);
  assert.deepEqual(r.sources, ["rest", "mcp"]);
  assert.equal(r.abilities.find((a) => a.name === "core/get-site-info")!.label, "Site info");
});

await check("runs each REST ability with its method; input in the body for POST, in the query for GET/DELETE", async () => {
  const { bridge, calls } = fakeBridge();
  const ab = new Abilities(bridge, { mcpClient: async () => { throw new Error("no adapter"); } });
  await ab.run("core/get-site-info", { fields: ["name"] }, true);
  await ab.run("woo/create-product", { name: "Mug" });
  await ab.run("woo/delete-product", { id: 7 });
  const runs = calls.filter((c) => c.route.endsWith("/run"));
  assert.deepEqual(runs.map((c) => c.method), ["GET", "POST", "DELETE"]);
  assert.deepEqual(runs[0].query, { "input[fields][0]": "name" });
  assert.deepEqual(runs[1].json, { input: { name: "Mug" } });
  assert.deepEqual(runs[2].query, { "input[id]": "7" });
});

await check("read_ability's path refuses an ability that can change the site", async () => {
  const { bridge, calls } = fakeBridge();
  const ab = new Abilities(bridge, { mcpClient: async () => null });
  await assert.rejects(ab.run("woo/create-product", { name: "x" }, true), /can change the site/);
  assert.equal(calls.filter((c) => c.route.endsWith("/run")).length, 0);
});

await check("an unknown ability name is a clear error, nothing runs", async () => {
  const { bridge } = fakeBridge();
  await assert.rejects(new Abilities(bridge, { mcpClient: async () => null }).run("nope/x", {}), /find_abilities/);
});

await check("a site without the Abilities API falls back to the MCP Adapter", async () => {
  const { bridge } = fakeBridge({ rest: false }); const log: string[] = [];
  const ab = new Abilities(bridge, { mcpClient: fakeMcp(log) });
  const r = await ab.run("acf/update-field-group", { key: "group_1" });
  assert.deepEqual(r.result, { ok: true, did: "acf/update-field-group" });
  assert.ok(log.some((l) => l.startsWith('mcp-adapter-execute-ability {"ability_name":"acf/update-field-group","parameters":{"key":"group_1"}')));
});

await check("no Abilities API and no adapter: an explanation instead of an empty list", async () => {
  const { bridge } = fakeBridge({ rest: false });
  const r = await new Abilities(bridge, { mcpClient: async () => { throw new Error("404"); } }).list();
  assert.equal(r.abilities.length, 0);
  assert.match(r.note ?? "", /6\.9/);
});

await check("unannotated abilities named like reads may run without a yes; writes never", async () => {
  const { namedLikeRead } = await import("../src/abilities.js");
  for (const n of ["hostinger-ai/elementor-get-page-structure", "hostinger-ai/cpt-list-types", "hostinger-ai/comments-search", "core/get-site-info"]) assert.ok(namedLikeRead(n), n);
  for (const n of ["hostinger-ai/elementor-update-widget-content", "hostinger-ai/cpt-delete", "hostinger-ai/comments-unspam", "woo/create-product", "x/get-and-delete"]) assert.ok(!namedLikeRead(n), n);
});

await check("run_ability always needs a person's approval", async () => {
  assert.ok((APPROVAL_REQUIRED as readonly string[]).includes("run_ability"));
  assert.ok(!(APPROVAL_REQUIRED as readonly string[]).includes("read_ability"));
});

console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
