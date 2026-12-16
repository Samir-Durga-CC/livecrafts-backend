# WordPress-in-the-sandbox: plan (2026-12-16)

Goal: when the agent gets "build me a website from scratch", a working WordPress is already there in seconds, inside the
agent's own sandbox, and it starts building. No installing, no "I can't set that up".

Status: **plan, a measured spike, and the local version built (section 0).** Written against `staging` at backend `87acfb6`,
plugin `ae613b6` (both were already level with `origin/staging` when fetched).

---

## 0. Built locally (2026-12-16): WordPress boxes on this machine

Phase 0 of section 7, for a local Docker instead of Railway. Same image recipe, so moving it into the Railway image
(section 3) is copying `docker/wpbox/` steps into `SHELL_TEMPLATE`.

- `docker/wpbox/`: image `livecrafts-wpbox:<hash>` (WordPress 7.1.4 + SQLite + Livecrafts plugin baked in; template at
  `/opt/site-template`; `lc-wp up` seeds `/site`, creates this box's logins, serves with `php -S` and 4 workers behind
  `router.php`, which hides the database file and `wp-config.php`).
- `src/wpbox/index.ts` (`WpBoxes`): builds the image when the plugin or recipe changed (hash tag; `wp-cli.phar` and the
  SQLite plugin are downloaded on the host and cached in `data/wpbox/cache`: the build network could not do TLS here),
  starts/stops/removes boxes. Files and database live in `data/wpbox/<id>/site`, logins in `data/wpbox/<id>/state`
  (mode 600); the container is disposable. Runs as the calling user, `--cap-drop ALL`, no-new-privileges, 1 GB, 512 pids,
  published on `127.0.0.1` only.
- `src/wpboxRoutes.ts`: `GET/POST /wpbox`, `POST /wpbox/:id/stop|admin`, `DELETE /wpbox/:id[?data=1]`,
  `GET /wpbox/page` (one-button page). `POST /wpbox` starts the box and registers it as an ordinary site with build mode,
  motion and a 7-day deploy pass on, so every existing tool, approval and history works on it. Never returns a password.
- Measured on this machine: image build 39 s (once); new box ready in about 2.0-2.9 s (first start copies the template and
  makes logins); stopped box started again 0.63 s + 0.10 s to register; same port, same files.
- Agent run (Gemini 3.5 flash, approvals auto): changed title and tagline and created a published About page in 20 s with
  `site_settings` and `wp_rest_write`; checked on the box (title, tagline, `/about/` 200 with the text).
- Tests: `test/wpbox.ts` (32 checks, fake Docker, in `npm test`); `LC_WPBOX_REAL=1` adds 3 against real Docker.
- Not done: the agent's own shell inside the box (the box is reached through the Livecrafts tools only), the Railway
  version, persistence/publish (sections 3-4), a "New WordPress" button in the app (the web UI belongs to the other agent;
  they can call `POST /wpbox`).

---

## 0b. Built for Railway (2026-12-16)

The same recipe now runs inside the chat's Railway sandbox. Verified on real Railway (proof part `wpbox`, 5/5 checks): a fresh sandbox has WordPress on a public https address in about 24 s once the image exists (the image takes about 3 minutes, once).

- Make a site: `POST /wpbox/railway {name}`. Build the image once ahead of time: `POST /wpbox/railway/image` (minutes the first time, a lookup after; a new plugin release or a changed `docker/wpbox` script is a new image).
- Each OpenCode (sandbox) chat on that site boots the `livecrafts-shell-v3-wp` image with ports 4096 (OpenCode) and 8080 (the site) public, starts WordPress next to OpenCode, waits for it inside the sandbox, then for the public address, then registers the site (same id, new address, build mode, motion, deploy pass). The agent is told WordPress is already running at `/site` and not to install anything.
- Real check: `LC_RAILWAY_TOKEN=... LC_RAILWAY_ENVIRONMENT_ID=... npm run proof -- wpbox` (prints timings and five checks); passed on 2026-12-16.
- Every box starts with Livecrafts, ACF and Elementor active (docker/wpbox/plugins.txt, pinned versions, baked into both images).
- The agent is told the site's real address once it is up and opens it in its browser first; the chat's Browser pane streams that browser, and the app reloads the site on the `site_ready` event so the Preview follows the new address.
- Open: persistence between chats; the lazy disk of a restored sandbox (the first PHP start inside it is several seconds).

## 1. Why it fails today (from the code; the exact error text is still needed, see "Questions")

The OpenCode sandbox (`src/opencode/sandboxHost.ts`, image `SHELL_TEMPLATE` in `src/shellSandbox/template.ts`) has
`php-cli`, `php-mysql` (only the PHP extension) and `wp-cli`. It is missing everything WordPress needs to actually run:

| Missing | Effect |
| --- | --- |
| a database server (MySQL/MariaDB) | `wp core install` has nothing to connect to |
| WordPress core files | must be downloaded on every sandbox, over the network |
| a web server | nothing serves the site |
| root (the agent runs as user `lc`) | it cannot `apt install` a database itself |

And three design gaps that would still bite after the above:

1. **The browser cannot see it.** The agent's browser is Steel on Railway (`cdpRelay.ts`). `127.0.0.1` inside the sandbox
   is not reachable from there.
2. **The backend cannot see it.** The `livecraft_*` tools talk to a site through its public URL (`Bridge`). A local site
   has none.
3. **It dies after every message.** One sandbox per chat request, destroyed at the end (`sandboxHost.ts`). A site built
   over several messages would be lost each time.

The old path (`src/sandbox.ts`: Hostinger subdomain, then WordPress, then HTTPS, ...) works but its own time budgets are
3 + 8 + 20 minutes. It is the right place to **publish** to, not to **build** in.

## 2. Measured: WordPress is ready in about 2.5 seconds, offline

Spike (scratchpad `wpspike/`, Docker `wordpress:php8.3-apache` image, `--network none`):

- WordPress 7.1.4 + PHP 8.3.36 + **SQLite** (`sqlite-database-integration` plugin as `db.php` drop-in) + PHP's built-in
  server (`php -S`) + wp-cli: copy files 0.14 s, `wp core install` 0.37 s, first page served after about 2.2-2.6 s
  in total. No MySQL, no Apache, no network.
- **Livecrafts plugin 1.5.0 runs on it unchanged**: activated, its three `livecrafts_*` tables are created by `dbDelta`
  on SQLite, `GET /livecrafts/v1/ping` returns `ok`, `POST /build-mode` turns build mode on, `POST /theme/create`
  creates and activates a block theme.
- One non-obvious fix was needed (otherwise every REST call is `401`): with `php -S`, WordPress reports application
  passwords as unavailable (`wp_is_application_passwords_available()` is false in web requests though true in wp-cli).
  This must-use plugin fixes it and belongs in the image:

```php
<?php // wp-content/mu-plugins/lc-sandbox.php
if ( empty( $_SERVER['PHP_AUTH_USER'] ) ) {
	$h = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
	if ( stripos( $h, 'basic ' ) === 0 ) {
		$p = explode( ':', (string) base64_decode( substr( $h, 6 ) ), 2 );
		$_SERVER['PHP_AUTH_USER'] = $p[0]; $_SERVER['PHP_AUTH_PW'] = $p[1] ?? '';
	}
}
add_filter( 'wp_is_application_passwords_available', '__return_true', 99 );
add_filter( 'wp_is_site_protected_by_basic_auth', '__return_false', 99 );
```

Also needed: pretty permalinks (`wp rewrite structure '/%postname%/'`; `php -S` falls back to `index.php`, so no
rewrite file), `WP_ENVIRONMENT_TYPE=local` while the URL is plain http.

**Not verified:** this ran on the official WordPress image, not on Railway's Ubuntu 26.04 sandbox image; the front page
with the new theme was not checked (theme created and active only); SQLite is not 100% compatible with every plugin
(WooCommerce, some page builders), fine for block-theme builds.

## 3. Design: "WP-in-a-box" baked into the image

```text
sandbox image livecrafts-shell-v3 (checkpoint, built once, boots ~5 s)
  /opt/wp/core            WordPress core, pinned version, read-only
  /opt/wp/sqlite-plugin   sqlite-database-integration
  /opt/wp/livecrafts.zip  Livecrafts plugin (from the update feed at image build time)
  /opt/wp/lc-sandbox.php  the mu-plugin above
  /usr/local/bin/lc-wp    launcher (below)
  php-sqlite3, php-gd, php-imagick, php-intl added to the apt line

per chat request, BEFORE OpenCode starts (backend runs it with sandboxExec):
  lc-wp up --url https://<sandbox-domain-8080> [--restore bundle]
    -> copy core to /work/site, install with SQLite, activate Livecrafts, permalinks, build mode,
       start `php -S 0.0.0.0:8080` with PHP_CLI_SERVER_WORKERS=4 (php -S is single-threaded otherwise)
    -> prints JSON {url, admin user, application password}
  backend registers a `Site` with that URL + app password   (reuses the "connect" and "build" steps of src/sandbox.ts;
                                                              skips subdomain / wordpress / https / sign-in / plugin upload)
  OpenCode then starts with the usual livecraft_* tools, now pointed at THIS site, plus its own shell and wp-cli.
```

Decisions and why:

- **Public URL for the site** by asking Railway for a second public domain (`publicDomains` is already a list in the
  create call, `railway.ts:72`; today only port 4096 is used). Steel and the backend then reach the site like any
  other. *Not verified live: a second port on one sandbox.* Fallback if Railway refuses: run Chromium inside the sandbox.
- **Gate the public URL** (a sandbox that is public is a risk): the mu-plugin only answers requests that carry the chat's
  pass, as a header (backend, `Bridge`) or `?lc_pass=` once, which sets a cookie (the browser). Same pass format as
  `sandboxAuth.ts`. The URL is random and short-lived anyway.
- **Everything the agent does to this site still goes through the existing gate** (`JobRunner.gateToolCall`, approvals,
  change ledger). Its shell and `wp` are inside a throwaway VM with no secrets (rule from `architecture.md` §4.C2).
- **Persistence across messages**: at the end of each request (and every few minutes) `lc-wp bundle` tars
  `wp-content/` (theme, uploads, SQLite file) and uploads it to the backend with the chat pass
  (`PUT /sandbox/site/:siteId`, size cap, kept per site). The next request boots, `lc-wp up --restore`, and the site is
  back in about 5 s + 3 s. Alternative to compare: Railway checkpoints per site.
- **Publish** is a separate, background step: while the person iterates, the existing `Sandboxes` flow creates the real
  Hostinger subdomain + WordPress + HTTPS (minutes, off the critical path); "Publish" then pushes the built theme and
  content to it with the plugin's existing deploy path. The build never waits on hosting.
- **Prompt/skill**: `build-site` gets one new first step: "a WordPress already runs for this chat at `<url>`; do not
  install anything; use `lc-wp status`". Without that line the agent will still try to install WordPress itself.

## 4. Controls (what "proper control" means here)

Taken from DeepSeek Harness' split (sandbox = what the environment can touch; approval = what needs a person's yes):

| Layer | Today | Add |
| --- | --- | --- |
| Approval | backend gate for `livecraft_*` tools; OpenCode `permission.asked` rejected | route `bash`/`edit` asks to the same gate for "ask" mode |
| Presets | one config | `read-only`, `workspace-write` (default: shell + files only under `/work`, `external_directory: deny`), `full-sandbox` (staff only) |
| Network | Railway `PRIVATE` when a public port exists, else `ISOLATED` | log egress; allow-list only if the provider supports it (E2B does, Railway does not) |
| Limits | idle 5 min + heartbeat | lifetime cap 30 min, 3 concurrent, reaper at start (already in the plan, not built) |
| Secrets | none in the sandbox, model via relay | keep. Bundles and logs never contain the admin or app password |

## 5. Research verdicts

| Option | Verdict | Why |
| --- | --- | --- |
| **Native PHP + SQLite in our image** (spike above) | **Use** | 2.5 s, offline, no new dependency, runs our plugin; we control it |
| WordPress Playground CLI (`@wp-playground/cli`) | Keep as a dev/offline fallback only | docs say it needs Node 24.18+, document no way to bind `0.0.0.0` and no wp-cli usage, no stated start time; PHP in WASM is slower and harder to expose |
| **DeepSeek Harness** (`dsh`, MIT) | **Copy the ideas, do not adopt** | developer preview; its own `SAFETY.md` says not production-ready; documents local confinement only (Landlock/Seatbelt/Windows ACL) and **no remote sandbox providers**. Adopting it means replacing OpenCode and the whole adapter. Optional later: Landlock-style confinement for user `lc` inside our VM |
| OpenCode SDK (`@opencode-ai/sdk` 1.19.6) | **Already used**, keep | it is the agent engine; it has permissions and subagents but no sandbox of its own. Keep the SDK version pinned to the opencode in the image |
| E2B / Vercel Sandbox / Daytona / Modal / Cloudflare | Stay behind `ShellSandboxProvider`; **E2B first** if Railway proves flaky | E2B documents a public URL per port (`getHost(port)`) and templates for fast boot. Vendor benchmarks disagree (resume 0.7-3.3 s, cold start 0.3-5 s), so test with our image before moving |
| Rivet `sandbox-agent` | Watch | claims permission bridging for OpenCode; the pages read did not show how |

## 6. Browser panel: conflict check

No conflict **if** this work stays out of: `web/src/**` (the other agent has ~11 uncommitted files there right now:
`App.tsx`, `Composer.tsx`, `Messages.tsx`, `Shell.tsx`, ...), `src/opencode/cdpRelay.ts` and the pane routes in
`src/server.ts` (~lines 1425-1475). My files: `src/shellSandbox/*`, `src/opencode/sandboxHost.ts`, a new `src/wpbox/`,
the skill text and tests. The only contract between us: the job emits one event `sandbox_site { url, siteId }`; the pane
(their side) can show that URL in its address bar. The browser already shows whatever page the agent opens.

## 7. Phases (each ends with a test and a real run)

0. **Image v3 + `lc-wp`** (about a day): add the packages, bake core + plugins, `lc-wp up|status|bundle`. Test in Docker
   offline (the spike, kept as `test/wpbox.ts`), then one real Railway sandbox: time to first page under 15 s.
1. **Site registration + public URL + skill line**: second public port, gate, `Site` created before OpenCode starts.
   Real run: "build a landing page for a bakery" end to end with screenshots through Steel.
2. **Persistence**: bundle upload/restore, size caps, a second message continues the same site.
3. **Publish** to a Hostinger subdomain in the background (reuse `src/sandbox.ts`).
4. **Controls**: presets, bash/edit asks to the gate, lifetime and concurrency caps, reaper.
5. **Latency**: the known ~2 minutes before the first tool call (progress.md, "not investigated"). Time each stage
   (boot, `opencode serve` up, route ready, first model call) and cut the biggest one.

## Questions / open items

- The exact error the agent shows today (paste one transcript). This plan is from reading the code, not from reproducing it.
- "Open box sandbox": read as OpenCode's sandbox. Say so if you meant something else.
- Railway: a second public port on one sandbox is untested.
