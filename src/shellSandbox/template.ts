import type { TemplateRecipe } from "./provider.js";

/**
 * The machine image every shell sandbox boots from. Built once per recipe (Railway identifies a template by the hash
 * of these steps), so changing ANY step builds a new image: bump the name with it.
 *
 * Base (Railway, probed 2026-12-13): Ubuntu 26.04, root, node/npm/python3 through mise (under /root), git, curl,
 * docker, opencode v2.5.1 in /root/.opencode/bin. Missing for WordPress work: php, wp-cli, image tools, ffmpeg.
 *
 * Work happens as the unprivileged user `lc` in /work, so it needs node and opencode OUTSIDE /root (which is 0700):
 * both are copied to /usr/local/bin. OpenCode is pinned to the version the backend's SDK speaks; the last step fails
 * the build if the base image ever ships a different one, instead of booting chats into a mismatch.
 */
export const OPENCODE_VERSION = "2.5.1";

/**
 * Prefix for every command that runs as `lc`: an EMPTY environment plus only what we set. The base image's
 * /etc/environment points PATH, XDG_CACHE_HOME and mise's folders at /root for every user (probed 2026-12-13), so
 * `su`/`su -` still sent OpenCode to /root/.cache (EACCES). Nothing of root's (paths, variables) reaches lc's work.
 */
export const RUN_AS_LC = "runuser -u lc -- env -i HOME=/home/lc USER=lc LOGNAME=lc SHELL=/bin/bash LANG=C.UTF-8 "
  + "PATH=/usr/local/bin:/usr/bin:/bin XDG_CACHE_HOME=/home/lc/.cache XDG_CONFIG_HOME=/home/lc/.config "
  + "XDG_DATA_HOME=/home/lc/.local/share XDG_STATE_HOME=/home/lc/.local/state";

export const SHELL_TEMPLATE: TemplateRecipe = {
  name: "livecrafts-shell-v1",
  instructions: [
    "export DEBIAN_FRONTEND=noninteractive && apt-get update -q && apt-get install -y -q --no-install-recommends "
      + "php-cli php-mysql php-xml php-mbstring php-curl php-zip php-gd imagemagick webp libavif-bin ffmpeg jq unzip "
      + "&& rm -rf /var/lib/apt/lists/*",
    "curl -fsSL -o /usr/local/bin/wp https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar && chmod 755 /usr/local/bin/wp",
    // node is a single self-contained binary: copy the real one (not mise's shim, which lives under /root).
    `cp "$(node -e 'process.stdout.write(process.execPath)')" /usr/local/bin/node && chmod 755 /usr/local/bin/node`,
    "install -m 755 /root/.opencode/bin/opencode /usr/local/bin/opencode",
    "id lc >/dev/null 2>&1 || useradd -m -s /bin/bash lc",
    "mkdir -p /work && chown lc:lc /work && chmod 750 /work",
    // Fails the build (so no sandbox boots from it) if anything is missing or OpenCode is not the pinned version.
    `set -e; php -r 'echo PHP_VERSION, PHP_EOL;'; wp --version --allow-root; convert -version | head -1; cwebp -version; `
      + `avifenc --version | head -1; ffmpeg -version | head -1; jq --version; `
      // It prints "opencode v2.5.1": compare only the number.
      + `test "$(/usr/local/bin/opencode --version | grep -oE '[0-9]+[.][0-9]+[.][0-9]+' | head -1)" = "${OPENCODE_VERSION}"; `
      // As lc, exactly the way phase 2 starts the agent (RUN_AS_LC).
      + `${RUN_AS_LC} sh -c 'node -v && opencode --version && test -w /work'`,
  ],
};
