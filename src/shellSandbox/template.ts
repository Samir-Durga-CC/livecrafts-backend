import type { TemplateRecipe } from "./provider.js";

/**
 * The machine image every shell sandbox boots from. Saved once per recipe as a checkpoint named after a hash of the
 * steps (provider.ts templateKey), so changing ANY step makes a new image: bump the name with it.
 *
 * Base (Railway, probed 2026-12-13): Ubuntu 26.04, root, node/npm/python3 through mise (under /root), git, curl,
 * docker, and an OpenCode 2.x the base image ships. Missing for WordPress work: php, wp-cli, image tools, ffmpeg.
 *
 * OpenCode is installed from npm at the version our SDK speaks (@opencode-ai/sdk 1.19.6), not the base image's 2.x,
 * whose server API is a different generation. Playwright MCP is OpenCode's browser: it drives a Steel session over
 * CDP (no browser of its own, so no Chromium download). Work happens as the unprivileged user `lc` in /work, so node
 * and both tools live outside /root (0700).
 */
export const OPENCODE_VERSION = "1.19.6";
export const PLAYWRIGHT_MCP_VERSION = "0.0.87";

/** Where things are inside the sandbox. */
export const SANDBOX_PATHS = {
  opencode: "/usr/local/bin/opencode",
  playwrightMcp: "/opt/pwmcp/node_modules/.bin/playwright-mcp",
  work: "/work",
  home: "/home/lc",
} as const;

/**
 * Prefix for every command that runs as `lc`: an EMPTY environment plus only what we set. The base image's
 * /etc/environment points PATH, XDG_CACHE_HOME and mise's folders at /root for every user (probed 2026-12-13), so
 * `su`/`su -` still sent OpenCode to /root/.cache (EACCES). Nothing of root's (paths, variables) reaches lc's work.
 */
export const RUN_AS_LC = "runuser -u lc -- env -i HOME=/home/lc USER=lc LOGNAME=lc SHELL=/bin/bash LANG=C.UTF-8 "
  + "PATH=/usr/local/bin:/usr/bin:/bin XDG_CACHE_HOME=/home/lc/.cache XDG_CONFIG_HOME=/home/lc/.config "
  + "XDG_DATA_HOME=/home/lc/.local/share XDG_STATE_HOME=/home/lc/.local/state";

export const SHELL_TEMPLATE: TemplateRecipe = {
  name: "livecrafts-shell-v2",
  instructions: [
    "export DEBIAN_FRONTEND=noninteractive && apt-get update -q && apt-get install -y -q --no-install-recommends "
      + "php-cli php-mysql php-xml php-mbstring php-curl php-zip php-gd imagemagick webp libavif-bin ffmpeg jq unzip "
      + "&& rm -rf /var/lib/apt/lists/*",
    "curl -fsSL -o /usr/local/bin/wp https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar && chmod 755 /usr/local/bin/wp",
    // node is a single self-contained binary: copy the real one (not mise's shim, which lives under /root).
    `cp "$(node -e 'process.stdout.write(process.execPath)')" /usr/local/bin/node && chmod 755 /usr/local/bin/node`,
    `mkdir -p /opt/oc /opt/pwmcp && cd /opt/oc && npm i --no-audit --no-fund opencode-ai@${OPENCODE_VERSION} `
      + `&& cd /opt/pwmcp && npm i --no-audit --no-fund @playwright/mcp@${PLAYWRIGHT_MCP_VERSION} `
      + `&& chmod -R a+rX /opt/oc /opt/pwmcp && ln -sf /opt/oc/node_modules/.bin/opencode ${SANDBOX_PATHS.opencode}`,
    "id lc >/dev/null 2>&1 || useradd -m -s /bin/bash lc",
    "mkdir -p /work && chown lc:lc /work && chmod 750 /work",
    // Fails the build (so no sandbox boots from it) if anything is missing or OpenCode is not the pinned version.
    `set -e; php -r 'echo PHP_VERSION, PHP_EOL;'; wp --version --allow-root; convert -version | head -1; cwebp -version; `
      + `avifenc --version | head -1; ffmpeg -version | head -1; jq --version; `
      // It prints "1.19.6" (2.x printed "opencode v2.5.1"): compare only the number.
      + `test "$(${SANDBOX_PATHS.opencode} --version | grep -oE '[0-9]+[.][0-9]+[.][0-9]+' | head -1)" = "${OPENCODE_VERSION}"; `
      // As lc, exactly the way chats start it (RUN_AS_LC).
      + `${RUN_AS_LC} sh -c 'node -v && opencode --version && test -x ${SANDBOX_PATHS.playwrightMcp} && test -w /work'`,
  ],
};
