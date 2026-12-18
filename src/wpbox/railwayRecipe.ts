import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RUN_AS_LC, SHELL_TEMPLATE, type TemplateRecipe } from "../shellSandbox/index.js";
import { bakedPlugins } from "./plugins.js";

/**
 * The Railway sandbox image WITH WordPress: the shell image (php, wp-cli, OpenCode, Playwright MCP) plus a ready WordPress
 * (core + SQLite + the Livecrafts plugin + ACF, Elementor and the Astra theme, docker/wpbox/plugins.txt) baked at /opt/site-template, exactly like the local Docker image in
 * docker/wpbox/. The scripts are the same files (lc-wp, lc-wp-mcp, router.php, lc-sandbox.php, wp-config-extra.php, bake.sh), so a
 * local box and a sandbox cannot drift apart.
 *
 * The recipe is a list of shell steps run once in a plain sandbox; its disk is saved as a checkpoint named after a hash
 * of the steps (shellSandbox/provider.ts templateKey), so a new plugin version or a changed script is a new image.
 */

export const WP_CORE_VERSION = "7.1.4";
export const WP_SITE_PORT = 8080;
/** Where Claude Code lives in the box (baked into the image). */
export const CLAUDE_CODE_DIR = "/opt/cc";
/** The box WordPress's MCP tools for the agent (docker/wpbox/lc-wp-mcp, a stdio MCP server): `lc-wp-mcp elementor` / `astra`. */
export const WP_MCP_BIN = "/usr/local/bin/lc-wp-mcp";
export const SQLITE_PLUGIN_URL = "https://downloads.wordpress.org/plugin/sqlite-database-integration.latest-stable.zip";

const DOCKER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../docker/wpbox");
const SCRIPTS: { file: string; dest: string; mode: string }[] = [
  { file: "lc-wp", dest: "/usr/local/bin/lc-wp", mode: "755" },
  { file: "lc-wp-mcp", dest: WP_MCP_BIN, mode: "755" },
  { file: "bake.sh", dest: "/opt/lc/bake.sh", mode: "755" },
  { file: "router.php", dest: "/opt/lc/router.php", mode: "644" },
  { file: "lc-sandbox.php", dest: "/opt/lc/lc-sandbox.php", mode: "644" },
  { file: "wp-config-extra.php", dest: "/opt/lc/wp-config-extra.php", mode: "644" },
  { file: "plugins.txt", dest: "/opt/lc/plugins.txt", mode: "644" },
];

/** Writes a repo file into the image without any quoting trouble. */
const putFile = (src: string, dest: string, mode: string) =>
  `mkdir -p "$(dirname ${dest})" && echo ${Buffer.from(fs.readFileSync(path.join(DOCKER_DIR, src))).toString("base64")} | base64 -d > ${dest} && chmod ${mode} ${dest}`;

/**
 * Run as root when a box starts with a FIXED address (the site router's https://…/<siteId>): WordPress is then served
 * under that path (router-prefixed.php). Written at start, not baked, so the image (and its cache) stays the same.
 */
export const prefixedRouterCommand = () => putFile("router-prefixed.php", "/opt/lc/router.php", "644");

export interface PluginRelease { version: string; downloadUrl: string }

export function wordpressTemplate(plugin: PluginRelease): TemplateRecipe {
  return {
    name: "livecrafts-shell-v3-wp",
    instructions: [
      ...SHELL_TEMPLATE.instructions,
      // SQLite and what WordPress media work wants beyond the v2 packages.
      "export DEBIAN_FRONTEND=noninteractive && apt-get update -q && apt-get install -y -q --no-install-recommends php-sqlite3 php-intl php-imagick "
        + "&& rm -rf /var/lib/apt/lists/*",
      // Claude Code, where the box looks for it (claudecode/sandboxClaude.ts): baked in, so no chat waits for the install.
      `mkdir -p ${CLAUDE_CODE_DIR} && cd ${CLAUDE_CODE_DIR} && npm i --no-audit --no-fund @anthropic-ai/claude-code >/tmp/cc-install.log 2>&1 && chmod -R a+rX ${CLAUDE_CODE_DIR} && ${CLAUDE_CODE_DIR}/node_modules/.bin/claude --version`,
      ...SCRIPTS.map((s) => putFile(s.file, s.dest, s.mode)),
      // WordPress core where bake.sh expects it, the SQLite plugin, and the Livecrafts plugin (version in the step: a new
      // release is a new image).
      `wp core download --allow-root --path=/usr/src/wordpress --version=${WP_CORE_VERSION}`,
      `curl -fsSL -o /tmp/sqlite.zip ${SQLITE_PLUGIN_URL}`,
      `curl -fsSL -o /tmp/lc-plugin.zip ${plugin.downloadUrl} # livecrafts ${plugin.version}`,
      // ACF, Elementor, the Astra theme... (plugins.txt, versions pinned): one step each, so a new version is a new image.
      ...bakedPlugins().map((p) => `mkdir -p /tmp/extra-plugins && curl -fsSL -o /tmp/extra-plugins/${p.file} ${p.url}`),
      "rm -rf /tmp/lcpl && mkdir -p /tmp/lcpl && php -r '$z = new ZipArchive; if ($z->open(\"/tmp/lc-plugin.zip\") !== true) exit(1); $z->extractTo(\"/tmp/lcpl\");' "
        + "&& if [ -d /tmp/lcpl/livecrafts ]; then mv /tmp/lcpl/livecrafts /tmp/livecrafts; else mv /tmp/lcpl /tmp/livecrafts; fi && test -f /tmp/livecrafts/livecrafts.php",
      // Installs WordPress at /site (its run-time path), fails the build if the plugin does not load on SQLite, keeps it as the template.
      "bash /opt/lc/bake.sh",
      "rm -rf /tmp/sqlite.zip /tmp/lc-plugin.zip /tmp/lcpl /tmp/livecrafts /tmp/extra-plugins /usr/src/wordpress",
      // Every sandbox gets its own copy of this disk, so the site lives at /site already (no copy at start, which cost 7 s):
      // owned by the unprivileged user, and /state for the box's logins.
      "rm -rf /site && mv /opt/site-template /site && mkdir -p /state && chown -R lc:lc /site /state && chmod -R a+rX /opt/lc",
      // As the unprivileged user, the way the sandbox runs it: WordPress loads from /site and the folders are writable.
      `set -e; ${RUN_AS_LC} sh -c 'wp --path=/site core version && wp --path=/site plugin is-active livecrafts && touch /site/wp-content/.w /state/.w && rm /site/wp-content/.w /state/.w'`,
    ],
  };
}

/** The Livecrafts plugin release the image is built with: what the update feed offers right now. */
export async function wordpressTemplateNow(f: typeof fetch = fetch): Promise<TemplateRecipe> {
  const { latestPluginRelease } = await import("../sandbox.js");
  const r = await latestPluginRelease(f);
  return wordpressTemplate({ version: r.version, downloadUrl: r.downloadUrl });
}
