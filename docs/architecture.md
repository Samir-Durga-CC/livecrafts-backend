# Livecrafts — System Architecture

## 1. Tech Stack
- **Backend (`livecrafts-backend`):** Node.js 22+, TypeScript, Vercel AI SDK v7 (`ToolLoopAgent`), Playwright (`playwright-core`), Lighthouse (`lighthouse`), `unpdf` / `mammoth` (document parsing), `@modelcontextprotocol/sdk` + `@ai-sdk/mcp`, `@hostinger/mcp`.
- **WordPress Plugin (`livecrafts-plugin`):** PHP 7.4+ / 8.x, WordPress REST API (`livecrafts/v1/*`), Draft & Change Ledger, Elementor/Divi/Gutenberg/ACF adapters, Universal Meta/Content Patcher (`universal.php`), Plugin Lifecycle Manager (`plugin-updates.php`), Browser Widget (`assets/widget.js`).
- **Frontend (`web/`):** React + TypeScript + Vite.

## 2. High-Level Component Diagram

```text
  [Web Console / WordPress Widget / Task Queue]
                       │
                       ▼
  [livecrafts-backend (src/jobs.ts + src/agent.ts)]
     ├── Per-Site Write Lock (sequential per site, parallel across sites)
     ├── Model Providers (OpenAI, Anthropic, Google, Groq, OpenRouter, Claude CLI, Custom)
     ├── Ingestion & Vision (src/vision.ts, src/documents.ts, src/figma.ts)
     ├── Browser & Audit (src/browser.ts, src/eyes.ts, src/pagespeed.ts, src/verify.ts)
     └── WordPress Bridge (src/bridge.ts, src/abilities.ts, src/sitefiles.ts, src/hostinger.ts)
                       │
          HTTPS REST (App Password + X-Livecrafts-Actor)
                       ▼
  [livecrafts-plugin (/wp-json/livecrafts/v1/* + wp-abilities/v1/*)]
     ├── Draft Sandbox & Change Ledger (revertable drafts, preview tokens)
     ├── Universal Kinds (meta.set, meta.patch, content.replace, css.rule)
     ├── Builder Kinds (Elementor, Gutenberg Blocks, Divi, ACF, Schema)
     └── Plugin Lifecycle (install, activate, deactivate, update + backup + health check)
```

## 3. Key Subsystems

### A. Agent Harness (`src/agent.ts`, `src/tools.ts`, `src/config.ts`)
- Uses `ToolLoopAgent` with `stopWhen: [isStepCount(config.maxSteps), shouldStop]`.
- `config.maxSteps` defaults to `60` (configurable via `LC_MAX_STEPS`) to support full-page multi-section builds and PageSpeed verify-fix loops.
- Role-aware tool provisioning: `account.role` (`owner` | `developer` | `client`) controls whether full-access tools (`install_plugin`, `activate_plugin`, `deactivate_plugin`, `update_plugin`, `rollback_plugin`, `edit_file`, `create_file`, `restore_file`, `run_ability`) are exposed.

### B. Concurrency & Multi-Site Safety (`src/jobs.ts`)
- Jobs across **different** sites execute concurrently.
- Jobs on the **same** `siteId` are serialized via a per-site queue lock so two runs never race on `_elementor_data`, `post_content`, or the WordPress draft ledger.

### C. WordPress Bridge & Universal Layer (`src/bridge.ts`, `livecrafts/includes/universal.php`)
- **Rung 1 (Specific Kinds):** `el.setting`, `el.insert`, `block.*`, `divi.*`, `acf.*`, `post.field`, `css.rule`.
- **Rung 2 (Universal Kinds):** `meta.patch` (RFC 6902 JSON Patch), `meta.set`, `content.replace`, `GET /livecrafts/v1/meta`.
- **Rung 3 (WP Abilities / MCP):** `src/abilities.ts` queries `wp-abilities/v1` (WP 6.9+) and `/wp-json/mcp/mcp-adapter-default-server`.
- **Rung 4 (Plugin & File Ops):** `plugin-updates.php` (install/activate/deactivate/update/rollback with zip backup and homepage/wp-admin health check) and `SiteFiles` (theme files via plugin or Hostinger).

### D. External Context Ingestion
- **Reference URLs:** `fetch_url` (SSRF-guarded HTML-to-text) + `screenshot_url` (Playwright desktop/mobile capture injected via `vision.ts`).
- **Documents:** `src/documents.ts` + `read_document` tool for searching/paging uploaded PDF/DOCX/TXT specs.
- **Figma:** `src/figma.ts` + `read_figma` tool reading frame JSON, tokens, and rendered PNGs via Figma REST API (`FIGMA_TOKEN`).

## 4. Where Things Run (updated 2026-12-11)

```text
  Browser (person)                     Hostinger: livecrafts-staging.project-in-progress.com
  ───────────────                      ───────────────────────────────────────────────────────
  web app  ──── HTTPS / WS ─────────▶  livecrafts-backend (Node 22, Express, 2 processes)
                                          │  no shell tools, no Chrome, no OpenCode binary
                                          │  data/ (secrets, jobs, speed reports) stays on the server
                                          │
            ┌─────────────────────────────┼──────────────────────────────┐
            ▼                             ▼                              ▼
  WordPress site (plugin)        Steel browser (CDP over WSS)     Connectors (OUTBOUND WS from the machine
  REST livecrafts/v1/*           Steel Cloud OR self-hosted        to the backend: no port, no tunnel)
                                 Steel behind steel-gate + ngrok   /connector: "Your computer" (Claude CLI)
                                                                   /sandbox:   planned OpenCode sandbox
```

### A. Hostinger (staging backend)
- Shared Node hosting: there is **no usable shell**, no image tools (cwebp, ImageMagick), no Chrome, no `opencode`.
  Never design a feature that needs any of these to run on the backend host. `run_command` checks once
  (`localShellWorks`) and answers in one line when there is no shell.
- Deploy: `git archive` zip → `hosting_deploy` (nodejs, Node 22, build script `build`, entry `server.js`). The upload
  sometimes fails with a TUS 404: just retry. Never deploy `.env` or `data/`. Two server processes run, each with
  its own browser and Steel session.
- Deploys come from GitHub Actions on every push to `staging` (`.github/workflows/deploy.yml`: typecheck, web build,
  `npm test`, then `tools/deploy-hostinger.mjs`). A red test blocks the deploy: check
  `https://github.com/Samir-Durga-CC/livecrafts-backend/actions` after a push.
- **Staging settings (2026-12-13), all saved on the server** in `LC_DATA_DIR/secrets.json`
  (`/home/u815763759/livecrafts-staging-data`, never touched by a deploy), so any device only needs a browser:
  OpenAI key (Settings › Models), Steel = Railway URL + key (Settings › Browser, hosting, speed), and the OpenCode
  sandbox settings: Railway account/workspace token (kind `account`), environment `40084a0a-1663-47a6-a14b-b5db48e1866d`,
  public address `https://livecrafts-staging.project-in-progress.com`. Set or re-set them from a dev machine with
  `node --env-file=.env --import tsx scripts/configure-staging.mts [token-file]` (reads the admin token from
  `data/hosted-staging.txt`, the Steel key from `~/.config/livecrafts/steel-gate.key`, OpenAI from `.env`; prints no
  secret). `PUT /integrations/shell-sandbox` is the route; it answers whether Railway accepts the token.
- Only on Samir's main PC (git-ignored, never on GitHub): `.env`, `data/hosted-staging.txt`, `data/secrets.json`
  (Hostinger token), `~/.config/livecrafts/steel-gate.key`, `~/.config/livecrafts/railway-project.token`. Another
  device can USE staging without them; to deploy or reconfigure from it, copy them over privately.
- Railway tokens: only a person can create one (railway.com/account/tokens, workspace "Samir Durga's Projects");
  the CLI and API refuse. The project-token page under project settings did not offer a Create button.

### B. Browser: Steel (`src/browser.ts`, `src/steel.ts`, `scripts/steel-gate.mjs`)
- One shared Steel session (`shared-browser`) per backend process, created **on demand** (not at startup) and
  **released** on close, shutdown and settings change (a Steel Cloud session is billed until released).
- Saving new Steel URL/key in Settings → Browser, hosting, speed switches every process over (`getBrowser`
  notices the change).
- Steel Cloud: `api.steel.dev`, header `Steel-Api-Key`, no `/v1/health` (we fall back to `GET /v1/sessions`).
  Proxy and CAPTCHA solving need a paid deposit (403 `deposit_required`): we retry without them.
- Self-hosted Steel (free): Docker container `livecraft-steel` (`ghcr.io/steel-dev/steel-browser-api`, port 3000) on
  Samir's machine. It has **no auth**, so it is reached only through `scripts/steel-gate.mjs` (port 3100, key in
  `~/.config/livecrafts/steel-gate.key`, rewrites `ws://127.0.0.1:3000` to the public host) and `ngrok http 3100`.
  The free ngrok URL changes on every restart → paste the new one in staging Settings. Laptop must stay on.
- One command starts all three and checks them from outside (with the key, and refused without it):
  `powershell -ExecutionPolicy Bypass -File scripts\steel-local.ps1` (`-Stop` to stop). It prints the URL to paste.
  Docker's disk must not be on a full C: drive (the Steel image is ~1.5 GB): Docker Desktop › Settings › Resources ›
  Advanced › Disk image location.
- **Railway (live since 2026-12-13, the default now):** project `livecrafts`, service `steel`,
  `https://steel-production-27476c4f.up.railway.app`. One container (`deploy/steel/Dockerfile` + `start.sh`): Xvfb,
  Steel on 127.0.0.1:3000 (never exposed), and `steel-gate.mjs` on Railway's `$PORT` (`STEEL_GATE_HOST=0.0.0.0`).
  Variables: `STEEL_GATE_KEY` (same key as `~/.config/livecrafts/steel-gate.key`), `RAILWAY_DOCKERFILE_PATH`.
  `GET /healthz` is the only path without the key. Redeploy: `railway up --service steel --ci` from the repo root.
  The base image is pinned by digest: Steel's only tag is `latest`, and the 2026-12-11 build ships an empty
  `entrypoint.sh`, so `start.sh` starts Steel itself. Verified: session create, CDP over wss through the gate, page
  load, screenshot, release.
- Local Docker is a fallback only: on Samir's machine Chromium in this image segfaulted under WSL kernel 5.15.
- The person sees ONE cursor: the app draws it over the live picture (`BrowserPane` / `LiveBrowserPane`). The page
  itself only gets the target highlight and the click ripple (`CURSOR_OVERLAY_SCRIPT`); Playwright's `showActions`
  pointer is not used, it painted a second cursor into the frames.

### C2. Sandbox on Railway sandboxes — PLAN (2026-12-13, replaces the Docker host in C below; C's rules still hold)

Probed 2026-12-13 (sandbox created, checked, destroyed):
- Firecracker VM, Ubuntu 26.04, kernel 6.18, 2 vCPU / 1 GB, 29 GB disk, root. Has node, npm, python3, git, curl,
  docker, **opencode v2.5.1**. Missing: php, wp-cli, ImageMagick, cwebp/avifenc, ffmpeg (→ template).
- Network: default `ISOLATED` = public egress only (reached staging `/health` in ~1 s; `steel.railway.internal` not
  reachable). Public domains on a sandbox require `PRIVATE` (joins the project network, sees Steel) → **not used**.
- GraphQL API (Railway token): `sandboxCreate` (template | image | checkpoint, variables, resources, idle timeout),
  `sandboxExec` (synchronous, `timeoutSec`, returns stdout/stderr/exit), `sandboxHeartbeat`, `sandboxDestroy`,
  `sandboxes`, `sandboxTemplateBuild`, checkpoints. Idle timeout on this plan: 1-5 min → heartbeat while a chat runs.
- Marked experimental by Railway: keep it behind one interface (`SandboxProvider`) so E2B/Daytona/Fly can replace it.

Shape:

```text
 Hostinger backend                                   Railway sandbox (one per chat, ISOLATED)
 ─────────────────                                   ───────────────────────────────────────
 JobRunner ── runOpenCode(startHost = sandboxHost)    sandbox-agent.mjs (user lc, started by sandboxExec nohup)
   │  OpenCode client, fetch() over the tunnel ───────▶  └─ opencode serve 127.0.0.1 (pinned = our SDK version)
   │                                                        cwd /work/<site>; bash/read/edit/write ON here only
   ◀── wss /sandbox  (the agent dials OUT, one-time token; HTTP + SSE both ways over this one socket)
   │       ├─ MCP  /mcp/:site?jobId  (livecraft_* tools, same gate)      ← OpenCode → 127.0.0.1:4100 → tunnel
   │       └─ model proxy /sandbox/model/:provider (backend adds the key) ← OpenCode provider baseURL → tunnel
   └─ permission.asked (bash, edit) → JobRunner gate → approval card / auto rules
```

Rules (on top of C):
- **No secrets in the sandbox.** Model keys stay in the backend: OpenCode's provider `baseURL` points at the tunnel and
  the backend adds the key (also: per-chat token and spend cap). MCP uses a per-job token, never the internal token.
  The sandbox has a shell and reads untrusted web pages: assume anything inside it can leak.
- One sandbox per chat request; destroyed when the request ends; heartbeat while it runs; hard cap on lifetime
  (30 min) and on concurrent sandboxes (3); a reaper destroys orphans at backend start (`sandboxes(active: true)`).
- OpenCode's `permission.asked` for bash/edit goes to `JobRunner.gateToolCall` (today it is always "reject").
- Nothing persists in the sandbox: results leave only through livecraft_* tools (media upload, plugin endpoints).

Phases:
1. ✅ **Railway client + image** (2026-12-13): `src/shellSandbox/` (not `src/sandbox.ts`, which makes WordPress
   sandbox sites). `provider.ts` = the `ShellSandboxProvider` interface; `railway.ts` = create (always ISOLATED) /
   get / waitRunning / exec / heartbeat / destroy / listActive / ensureTemplate; `template.ts` = `SHELL_TEMPLATE`
   (php 8.5, wp-cli 3, ImageMagick 7, cwebp, avifenc, ffmpeg 8, jq, user `lc`, `/work`, node + opencode 2.5.1 copied
   to /usr/local/bin) and `RUN_AS_LC` (runuser + `env -i`: the base image's /etc/environment points PATH and
   XDG_CACHE_HOME at /root for every user). Settings: `secrets.shellSandboxSettings()` (`LC_RAILWAY_TOKEN`,
   `LC_RAILWAY_TOKEN_KIND` project|account, `LC_RAILWAY_ENVIRONMENT_ID` win over saved). Test: `test/shell-sandbox.ts`.
   - **Images are checkpoints, not Railway templates**: `sandboxTemplateBuild` failed for every recipe (even
     `echo hello`) on 2026-12-13. `ensureTemplate` runs the steps in a plain sandbox and saves a checkpoint named
     `templateKey(recipe)` = name + hash of the steps. Real run: prepared in 145 s once; a sandbox boots from it in ~5 s.
     Saved: `livecrafts-shell-v1-1eadf2687f1c` in project `livecrafts`, environment production.
2. **Tunnel**: `tools/sandbox-agent.mjs` + `src/sandbox/hub.ts` (`/sandbox` WebSocket, streaming `fetch` for the
   OpenCode client, reverse proxy for MCP + model) → `sandboxOpenCodeHost: StartOpenCodeHost`. Upgrade
   `@opencode-ai/sdk` to the sandbox's OpenCode major (2.x) and re-check event names. Test with a fake agent.
3. **Safety**: sandbox-mode OpenCode config (built-ins on, cwd /work), permission bridge to the gate, model proxy with
   spend cap, per-job MCP token, lifetime/concurrency caps, reaper. Tests: no key in the sandbox env/config; bash asks.
4. **UI + first run**: Settings › Browser, hosting, speed › Sandbox (token, status, "Build template"); Activity pane
   row (sandbox, commands, time); `opencode:` models in the picker. First real task: convert a sandbox site's images
   to AVIF/WebP.

Needs from Samir before phase 2 runs for real: a model API key (Anthropic or OpenAI) in the backend; a Railway token.

### C. Sandbox for shell work — PLAN, NOT BUILT (decision: Samir, 2026-12-11)
- **Use the OpenCode harness, not custom exec code.** A custom `exec` over the connector was started and deliberately
  removed. The sandbox = OpenCode itself running inside a Docker container, with OpenCode's own `bash`, `read`,
  `edit`, `write` tools switched ON there only (they stay denied in `src/opencode/config.ts` everywhere else).
- Why a container: those tools act on the machine OpenCode runs on. On the backend host they would touch the
  backend's code and secrets; in a container they touch only `/work/<site>`.
- Shape: SDK 1.19.6 starts one `opencode serve` per chat with the chat's config (`OPENCODE_CONFIG_CONTENT`, MCP URL +
  job headers). So the container must start `opencode serve` per job on request, and the backend reaches it over
  the connector's outbound WebSocket (HTTP + SSE proxied over the WS) — no inbound port, no ngrok.
- Container rules: non-root user, no Docker socket, no home-folder mounts, only a `/work` volume, read-only root,
  CPU/memory/pid limits, `--cap-drop ALL`, `no-new-privileges`. Tools in the image: bash, node, python3+pip,
  imagemagick, webp, avifenc, ffmpeg, php-cli, wp-cli, curl, git, jq.
- Approvals stay in the backend: OpenCode's `permission.asked` for bash/edit is answered by the backend policy
  (JobRunner gate), never auto-allowed.
- Needs a model **API key** (Anthropic or OpenAI) for OpenCode inside the container; a Claude Pro login does not work
  there.
- Where it runs: now, Docker on Samir's machine; later, the same image on Railway / a VPS. For SaaS scale: short-lived
  sandboxes from a pool or a managed service (E2B, Daytona, Modal, Fly Machines) behind the same switch — never one
  server per site.
- Prefer dedicated tools over the shell: most common jobs (images, plugins, speed) have their own tool and must not
  need the sandbox at all.

### D. Images (`src/imageOptimize.ts`)
- `sharp` (npm, ships libvips; works on Hostinger). `optimize_image` tool: resize + WebP/AVIF/JPEG, uploaded as a NEW
  media item (original untouched); refuses when the result is not smaller. Every upload converts to WebP with sharp
  first, the browser canvas (`toWebp`) only as a fallback.

### E. Health findings (`src/shared/healthFindings.ts`)
- ONE definition imported by the web Health tab (badge, list) **and** the agent (`site_health`, `health_cycle`), so
  both always show the same items and count. Never add findings logic on only one side.
- Rules: performance fixes from the latest speed report, phone/desktop duplicates merged, under 150 ms / 0.02 CLS /
  50 KB dropped as run-to-run noise; plugins behind on updates; accessibility score < 90.
- Marks live in the speed report's `fixState` (`"<device>:<fix id>"`, `mobile:a11y`): `progress` (Fix with
  Livecrafts), `fixed` / `skipped` (leave the count; the agent uses `mark_finding`). `skipped` carries over to the
  next speed test; `fixed` does not (the new test decides whether it is really gone).

### F. Deploy and wp-admin access (plugin 1.4.0, backend `src/deploy.ts`)

- **Deploy from the app**: header button **Deploy** (and the button under an assistant message) opens
  `web/src/components/DeployDialog.tsx`. `GET/POST /sites/:id/deploy`, `DELETE /sites/:id/deploy-pass` (staff only).
  The password goes to the plugin's `/deploy` and is never stored.
- **Deploy pass**: in the same dialog, "until tonight" or "for 7 days". The plugin makes it (`/deploy-pass`, stores only
  the SHA-256, tied to the user and to the current password); the backend keeps the token in `secrets.json`
  (`sites[id].deployPass`). It never reaches a prompt, tool result, event or log. `/deploy` and reset accept `pass`;
  each use is counted, in the plugin's access log, and in the release notes ("[Deployed by the Livecrafts assistant
  with deploy pass #N]"). A pass the site refuses is forgotten. Revoke: dialog "Stop now", or WordPress Settings → Livecrafts.
- **Agent tool `deploy_site`** (approval required): `check` lists drafts; with a pass it deploys; without one it returns
  `needsPerson` and the chat shows a Deploy button. The app notifies when the assistant deployed.
- **wp-admin sign-in**: `bridge.adminLogin` → plugin `/admin-login` makes a 60-second single-use link
  (`wp-login.php?lc_login=…`) that sets the auth cookie for the connected user and only redirects inside wp-admin.
  Used by `wpadmin.ts` when the assistant's browser hits a login screen; on by default, switch in Settings → Livecrafts,
  or `LIVECRAFTS_NO_LOGIN_LINKS` in wp-config.php. The link is a password: never logged or shown to the model.
- Tests: plugin `tests/access-offline.php`, backend `test/deploy.ts`.

### G. Task list, side questions, background work (2026-12-12)

- **Task list card**: `update_plan` (`src/workspace.ts`, every site, no approval) emits a `plan` event; `JobRunner.emit`
  keeps it on the job (`job.plan`, for the current `requestSeq`). OpenCode chats use OpenCode's own `todowrite`
  (switched on in `src/opencode/config.ts`: it only keeps a list in the session); its `todo.updated` events map to the
  same `plan` event (`engine.ts` `onPlan`). The chat draws it with `web/src/components/TaskCard.tsx`: pinned at the
  bottom while the request runs (current step, clock), in place once it is done.
- **Side questions**: while a chat works, the composer sends to `POST /jobs/:id/ask` → `JobRunner.ask`: one model call,
  no tools, from the conversation, the task list and the recent tool activity. Events `side_question` / `side_answer`.
  It never enters `job.messages` (the run is using them) and never changes the site.
- **Background inspector**: the Background strip's chip opens `BackgroundPanel` (every busy chat: task list, the tool
  running now, elapsed, tokens, Open / Stop), polling `/background-tasks` every 2 s while open.
- **Cheaper running chats**: `JsonStore.putSoon` coalesces a running chat's event saves (250 ms) instead of rewriting
  the whole chat file synchronously per event; status changes are still saved at once, and `flushStores()` runs on
  exit. `JsonStore.mapCached` (used by `GET /jobs` and `/background-tasks`) only re-reads chats whose file changed.
