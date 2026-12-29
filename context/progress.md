# Livecraft backend — progress and hand-over

Read this first when you pick up work in this repo (another agent, another session, or a person). Update it at the end of
every session: what changed, what is verified, what is left. Keep it short and factual; details belong in commits.

_Last updated: 2026-12-23 (DORA central agent, see the last entry; before that 2026-12-15 dashboard rebuild on `feat/dashboard-shell`, see "Session 2026-12-15"; before that 2026-12-13 on `staging`, see "Staging now" just below and "Session 2026-12-12"; older sections are from 2026-12-10/11)._

## Staging now (2026-12-13) — start here on any device

- **URL:** https://livecrafts-staging.project-in-progress.com — deployed by GitHub Actions on every push to `staging`
  (tests must pass). Last deployed commit: `cdac2b6` or later on `staging`.
- **Configured on the server** (saved in its data folder, survives deploys): OpenAI key, Steel on Railway
  (`https://steel-production-27476c4f.up.railway.app`, connected), Railway sandboxes (account token, environment
  `40084a0a-…`), public address. Nothing on a laptop has to be running.
- **To test OpenCode's own agent:** new chat → model picker → **OpenCode (sandbox) › gpt-5.4-mini** → ask for two
  parallel subagents (bash + browser). Expect ~2 min before the first tool call (known, not investigated). The Browser
  panel shows OpenCode's browser; if it stays empty, reload (two server processes, see Known limits in the
  2026-12-13 entry below).
- **Proof scripts** (dev machine, not the server): `npm run proof` (4 parts) — details in the 2026-12-13 entries.
- **Secrets live only on Samir's main PC** (git-ignored): `.env`, `data/hosted-staging.txt`, `data/secrets.json`,
  `~/.config/livecrafts/{steel-gate.key,railway-project.token}`. See `docs/architecture.md` §4.A. The Railway token
  was shown in a chat screenshot on 2026-12-13: replace it after testing (railway.com/account/tokens, then
  `scripts/configure-staging.mts <token-file>`).
- **CI note:** deploys were red from `4b541c5` to `b1a2bbe` (human-cursor timing on Linux), fixed in `b1a2bbe`.

## Session 2026-12-15: dashboard rebuild, phases 0-1b (branch `feat/dashboard-shell` from `staging` `c252d81`, NOT committed)

Samir's brief: the web app should feel like a premium coding agent for developers and non-technical clients. Only
`staging` is the base (not `merge/ui-redesign`). Worktree: `.claude/worktrees/dashboard-recreation-878116/backend`.
- **Phase 0 (chat basics):** header no longer scrolls away (`.sr-only` escaped `overflow: hidden`; frames are
  `position: fixed`); task cards stop spinning when a run is paused, stopped or failed ("Paused at step 1 · 0 of 4
  done"); errors read plainly with Retry and folded "Technical details" (`components/ErrorNote.tsx`, also on
  Automation and Support); context meter shows its %. Backend: `src/toolPairs.ts` closes tool calls left without a
  result before every model call (the "No tool output found for function call" failure); test `test/tool-pairs.ts`.
- **Phase 1 (one shell):** `web/src/router.ts` (client-side pages), `components/shell/ShellContext.tsx` (shared data,
  header slots), `components/shell/Shell.tsx` (one sidebar, fixed top bar and status line, background-work panel,
  account dialogs, sign-in), `DashboardPage.tsx` (`/`: every website with connection, phone speed, what the agent is
  doing, last activity; "Needs you" list), `ChatsPage.tsx` (`/chats`). The chat (`App.tsx`) lives in the shell:
  its old sidebar is gone; projects moved into the site switcher. Background panel: step progress bars and
  "Finished recently".
- **Phase 1b (Samir's mockups: Library, Settings, Automation, Overview; "extract the good parts, don't copy"):**
  icons are one Lucide outline family (`Lu` in `icons.tsx`, no new dependency); the sidebar nav is larger with a Pine
  active tint, and chat history is a tree (website › project › chats, default project = no folder) plus "All
  conversations" / Ctrl-Cmd K; the chat header is a breadcrumb (site / project / chat). Websites (`/`): stat tiles,
  cards with a real picture of each home page (new `GET /sites/:id/thumbnail`, `siteThumbnail()` in
  `src/browser.ts`: Playwright screenshot, cached a day in `data/thumbs`, never of an error page), a list view, a
  "Needs your attention" panel with Review/Retry/Check actions, a "Last 24 hours" report bar. `/library` = tabs
  Templates / Components / Section usage (old addresses open their tab). Settings › WordPress sites: setup card
  (download plugin, connect), connected-sites table with live status and plugin version vs the feed, connection
  report. Automation: per routine a header (schedule, next run, Pause/Resume, Edit, Run now, Stop all), the latest
  run per site (status chip, step progress, Stop / Retry / Review / Report), a live panel (% and the run's task
  list, View logs) and a run report. `components/ReportBar.tsx`, `siteChecks.ts` shared. Not yet seen live: the
  Automation live panel during a running site (the preview's mock model finishes routine runs at once).
- **Automation runs like CI (later the same day, Samir: "too messy", one chat per site in Chat history):** sessions
  started by the task board carry `Job.origin` (`board.ts` `originOf`; older ones answered by `board.originForJob`),
  are named after the run, and leave Chat history. `src/runView.ts` + `GET /autopilot/runs/:taskId` (steps with
  start/end from plan events, a log of paired tool calls, open approvals); `approve-all` takes `taskId`/`siteId`.
  Web: `/runs/<taskId>?site=` (`RunPage.tsx`): websites left, review panel (approve / reject / approve all), steps
  with times and logs, report. Automation's Review/Report/Logs/Runs and the dashboard link there. Health: a run bar,
  plugin "Updating" badge from the run's current tool, the cycle strip stays in order, speed tiles show when they
  were measured. Test `test/run-view.ts`. Preview model has a routine scenario (3 steps, one approval). Not seen:
  the plugin "Updating" badge (the preview has no plugin updates).
- Local preview: `test/preview.ts` (fake site + scripted model; "fail", "slow", "steps"; now 3 sites, one offline),
  `.claude/launch.json` "livecrafts-preview" on port 8799. Checked at 1280 and 375, light and dark.
- **Next (planned with Samir):** phase 2 edit-in-place (backend rewind endpoint), tool-step cards with Retry,
  composer shortcuts, queued messages; phase 3 Automation run detail with live logs and progress; phase 4 Connect a
  site page (build new vs connect existing, stepper); phase 5 real multi-tenant workspaces (backend has none yet:
  the sidebar's "Workspace" block is where the switcher goes).

## Session 2026-12-13 (late): design engine + Autopilot backend (on `staging`)

- `src/design/`: DESIGN.md → tokens → theme.json, token/CSS linter (`tokens.ts`); 9 section primitives with typed
  slots and motion presets on the plugin's lc-* classes (`sections.ts`); page plan validate/render/block round-trip/
  structure (`plan.ts`); T0–T6 check pipeline, probes return violations only, images only for changed crops
  (`checks.ts`). Test `test/design.ts` (30).
- `src/autopilot.ts` + `src/autopilotRoutes.ts`: routines (kind, sites, daily/weekly/monthly, autonomy
  report|ask|auto-safe, escalate), run as board tasks labelled `autopilot`, minute tick; needs-you (approvals,
  escalations with P1–P3), daily digest (subject/text/html). Routes `/autopilot*`, `/design/*`. Test `test/autopilot.ts`.
- **Not done (Samir's token limit ran out):**
  1. Web screens for Autopilot (Home "needs you", Routines editor, Activity, support Queue/Ticket): designs are in
     Stitch project "Livecrafts – Product map (12 screens)"; API above is ready.
  2. Sending the digest by email (needs a mail provider: Hostinger Mail API token or Resend); now only built.
  3. An agent tool `build_page_from_plan` (validate → render → save draft → runPipeline) and the plan catalog in the
     cached prompt; real `CheckDeps` on Steel/Playwright (evaluate, odiff diff, Haiku crop judge).
  4. Stitch: missing screens (approval email, daily digest email, per-site autonomy page); remove duplicate variants.
  5. Research: teaching the agent golden-quality templates (evals on golden pages, few-shot from the section library).
  Report: `D:/Hackathon/reports/Token efficient WordPress design agent.md`.

## What this project is

Livecraft is a SaaS that edits customers' WordPress sites with an AI agent. Two repos:

- `livecrafts-backend` (this repo): Node/TypeScript server (`src/`), React UI (`web/`), the agent loop, tools, approvals,
  change ledger, browser checks, MCP server.
- `livecrafts-plugin`: the WordPress plugin. Every change is stored as a **draft** in the plugin's history (revertable);
  nothing goes live until a person deploys.

The backend owns safety: what may run, what needs a person's yes, and whether a change was verified.

## Plan (implementation order)

From Samir's research pack (decision baseline 2026-12-10; the pack itself is not in this repo):

1. **Protect the current workflow** — correct verification status, one tool/browser policy, screenshot cost. ✅ done
2. Restructure `src/` into folders. ⏳ not started
3. Merge `feat/ui-redesign`. ⏳ not started
4. **OpenCode adapter** (OpenCode drives steps, MCP, subagents; the backend keeps safety). 🟡 started early, at Samir's request
5. Agent Browser on Steel. ⏳ not started

## Branches

| Branch | State |
| --- | --- |
| `staging` | latest shared branch (`f034a8e`); phase 1 was cut from here |
| `fix/phase1-safety` | phase 1, committed `9fdd0ce`, **not pushed, not merged** |
| `feat/opencode-adapter` | from `fix/phase1-safety`; OpenCode adapter committed `cdb77c6`, **not pushed** |

Nothing from this work is pushed or has a PR yet.

## Done

### Phase 1 (`9fdd0ce`)

- **Fail-closed verification** (`src/verify.ts`): `Verification.status` = `passed | failed | incomplete | not_run`;
  only `passed` counts (`passed: true` only then). A draft that could not be opened, a failed mobile check, or checks
  switched off are no longer reported as verified. `status` is the gate result an engine/harness should read.
- **One browser policy**: `browserPolicy(actor, site, tool, action, args) → { decision: allow | needs_approval | deny,
  reason, readOnly }` in `src/browserPolicy.ts` (pure, no I/O). `runBrowserAction()` in `src/browserActions.ts` is the
  only caller of the low-level `interactive*` functions in `src/browser.ts` and enforces it. Used by the chat tools,
  the agent's approval gate (`src/agent.ts`), the MCP server, and the Browser pane routes (`server.ts`). Read-only =
  snapshot/screenshot only; `eval` is never read-only; click/fill/type/select/press need approval; password fields,
  cookie/storage-reading scripts, non-http URLs and client accounts are denied.
- **Snapshot-first observations**: browser actions return a text snapshot to the model; pictures only from
  `browser_screenshot` (element crop with a selector). `src/vision.ts` sends only the newest tool round's images and the
  latest message's attachments; older ones become text placeholders (`view_image { id }` shows one again). The UI's
  `browser_frame` stream is unchanged.

### OpenCode adapter (`cdb77c6`)

- Model `opencode:<provider>/<model>` (e.g. `opencode:anthropic/claude-sonnet-5-5`) runs the chat in OpenCode
  (`src/opencode/engine.ts`, branch in `JobRunner.run` in `src/jobs.ts`). It starts `opencode serve` through
  `@opencode-ai/sdk@1.19.6` in an empty temp folder, and streams text, usage and Stop.
- OpenCode has **no tools of its own** (`src/opencode/config.ts`): built-ins off and denied; its only tools are ours,
  as `livecraft_*`, over `/mcp/:siteId?jobId=`. Its own permission prompts are answered `reject`.
- **Backend gate on the job-bound MCP endpoint**: every call goes through `JobRunner.gateToolCall` → `decideToolCall`
  (`src/toolGate.ts`: browser policy + `APPROVAL_REQUIRED` + approval mode). "Ask" shows a **live approval card**
  (`JobRunner.awaitApproval`, `PendingApproval.live`); the MCP call waits for `respond()`. This also gates the existing
  `claudecli:` native-MCP path now.

## Verify

```bash
npm run typecheck
npm test
```

At `cdb77c6`: typecheck clean; all suites pass, none skipped (smoke 61, features 36, browser-policy 21, opencode 14,
verify-browser 9 in a real browser, …). `test/verify-browser.ts` and part of `test/browser-policy.ts` skip themselves
when no Chrome/Edge is installed — say so if that happens.

## Staging state (2026-12-11)

- **Live on staging:** branch `feat/workspace-polish`, pushed to `origin/staging`, deployed `a73bc81`
  (livecrafts-staging.project-in-progress.com). The branch table above is older than this.
- **Read `docs/architecture.md` §4 before any infrastructure work:** what Hostinger cannot do, how Steel is wired
  (cloud or self-hosted through `steel-gate` + ngrok), the planned OpenCode sandbox in Docker, images, and the
  shared health findings.
- Running on Samir's machine (only while it is on): Docker `livecraft-steel`, `scripts/steel-gate.mjs`, `ngrok http 3100`,
  and the "Your computer" connector (Claude CLI) — staging has no model API key of its own.

## Open items / next steps

1. **Run the OpenCode adapter for real**: install the `opencode` binary, set a model key, run a chat with
   `opencode:...`. Not yet verified against the real binary: the `livecraft_*` wildcard in OpenCode's `tools` /
   `permission` config, and the event names (taken from SDK 1.19.6 types).
2. OpenCode: one process per request today → consider a pool; add `opencode:` models to the UI model picker;
   decide whether OpenCode subagents (`task`) are allowed (off by default, `subagents` option in the config).
3. Push `fix/phase1-safety` and `feat/opencode-adapter` and open PRs (only when Samir asks).
4. Phase 2: restructure `src/` into folders; then merge `feat/ui-redesign`.
5. Phase 5: Agent Browser on Steel.
6. **OpenCode sandbox in Docker** (decided 2026-12-11, not built): see `docs/architecture.md` §4.C. Needs a model API
   key for OpenCode inside the container. Do not reintroduce a custom exec path.
7. **Non-technical clients:** the agent must not hand technical decisions to the person (see the chat of
   2026-12-11). Pending design: what the agent does by itself with a safety net, what it routes to a developer queue.
8. **Deploy + wp-admin access** (built 2026-12-11, plugin 1.4.0): Deploy dialog, deploy passes, `deploy_site`, one-time
   wp-admin sign-in. See `docs/architecture.md` §4.F. Not yet tried on a real site: needs plugin 1.4.0 installed there.
9. **Build sites from scratch + house style** (work in progress, 2026-12-11; plugin 1.5.0).
   Done and tested:
   - `src/reference.ts` `study_reference(url, purpose)`: stack, motion, type scale, ranked colours, button, signature moves,
     sections, page weight, problems, one 3-frame screenshot strip (~4.6k chars). Tried on Stayflh: correct (Switzer +
     Angelface accent, #ef4b25 pill buttons). `purpose: "clone"` only for owned domains / connected sites.
   - `src/houseStyle.ts`: house styles (data/house-styles, one default, per-site override) in every prompt; AI settings
     (data/ai-settings.json: disabled skills, motion defaults, owned domains); tools `study_reference`, `save_house_style`.
     Tests: `test/house-style.ts` (10).
   - Skills: `build-site` (order of work + quality gate), `house-style`, `motion`, `anti-slop`.
   - `src/builder.ts`: build tools on sites with `site.build` (build_theme, activate_theme, site_settings,
     set_navigation, set_motion) + the BUILD MODE prompt section.
   - `src/sandbox.ts`: Sandboxes - subdomain → WordPress install (generated admin in secrets.sandboxes, never shown to the
     model) → HTTPS → sign-in → plugin upload from the update feed → app password → connect → build mode, motion, 7-day
     deploy pass. Resumable per step. **Compiles; not yet tested** (no test, never run against Hostinger).
   - Plugin 1.5.0: `includes/motion.php` + `assets/motion.css/js` (lc-reveal, lc-stagger, lc-split-text, lc-image-reveal,
     lc-parallax, lc-scrub-*, lc-pin, lc-marquee, lc-counter; Lenis opt-in) and `includes/build.php` (build mode by
     password / wp-admin / LIVECRAFTS_BUILD_MODE; `/theme/create`, `/theme/activate`, never writes into a theme it did not
     make). `tests/build-offline.php` (36 checks). wp-admin: build mode + motion switches in "Assistant access".
   Next:
   a. Server routes: `GET/PUT /ai/settings`, `POST/DELETE /ai/house-styles`, `POST /ai/house-styles/learn`,
      `GET/POST /sandboxes`, `GET /sandboxes/:id`, `POST /sandboxes/:id/resume` (owner/developer only; never return
      `secrets.sandboxAdmin`). Wire `new Sandboxes({ hosting: () => secrets.hostingerToken() ? hostinger : null, sites,
      onConnected: connectWidget + linkSite, motion: houseStyles.settings().motion })`. Add `sandboxDomain` +
      `sandboxEmail` to AiSettings.
   b. Web: an "AI" section (Skills on/off, House style with "Learn from sites", Motion, Our domains, link to MCP) and a
      "New site" dialog (name, reference URL → progress of the 7 steps → open the build chat).
   c. `test/sandbox.ts` with a fake Hostinger + fake WordPress (login cookies, plugin upload form, REST nonce).
   d. First real run: new sandbox on project-in-progress.com, then "clone https://staging.project-in-progress.com/stayflh/
      with small tweaks" (add project-in-progress.com to Our domains first). Unknown until tried: whether
      `wordpress_installations_install` accepts the subdomain as `domain` right after it is created (sub-demo-dora shows
      it does for an older one), and how long HTTPS takes.

## Session 2026-12-12 (on `staging` 4e08da4, uncommitted at the time of writing)

- **One cursor** in the assistant's browser: dropped Playwright `showActions` and the in-page arrow; the app's arrow is
  the only cursor (legacy pane restyled to the same arrow, tip on the click point).
- **Plugin download**: `GET /integrations/plugin` (newest on the feed) and `/integrations/plugin/download` (the zip,
  staff only); Settings › Sites › WordPress plugin › Download livecrafts.zip.
- **Motion on every site**: `motion_status` (read) + `set_motion` (approval) outside build mode too; prompt line
  "Motion for NEW design"; motion skill has an "existing site" section (where classes go per builder).
- **Task list card, side questions, background inspector, cheaper saves**: see `docs/architecture.md` §4.G.
- **Steel locally**: `scripts/steel-local.ps1` (container + gate + ngrok, checked from outside). Railway: not built.
- Tests added: `test/store.ts` (new, first in `npm test`), `test/opencode.ts` §7. Typecheck clean (backend + web).
- Baseline before these changes: `test/wpadmin.ts:182` failed once on staging (a click timed out in a real browser),
  so `deploy.ts` and `house-style.ts` did not run that time. With these changes the full `npm test` passed (wpadmin
  too, so it was a one-off) and `web` builds. Checked in a local preview (port 8799, `data/preview` copy of the sites,
  a sample busy chat `job_demotasklist`): task card, side Q&A, Background panel, plugin download (1.5.0, 358 KB).
- **Workspace UI clean-up** (Samir's review): composer is "+" left, mic (built-in dictation, `widget/dictation.ts`) /
  Stop / Send right, approval-model-context as a quiet line below; no "Knows site" or page chip. Sidebar's Chat opens
  the chat alone and focuses the box; the sidebar hides completely (logo-side toggle); safe-mode row removed (it is in
  Settings › Access). Right panel: 360px minimum, close button, toolbar collapses into one menu under 520px.
- **Same-site awareness**: `JobRunner.othersOnSite` / `othersNote` (other busy chats on the site, their step and
  changes, added to the run's context) and `checkOverlap` (an `overlap` event in both chats when they change the same
  key). Test: `test/opencode.ts` §8. Limit: a chat in the other server process is not written to, only warned from its side.
- **2026-12-13: Steel moved to Railway** (Samir: local Docker not reliable). Live and verified end to end, see
  `docs/architecture.md` §4.B. Staging still needs the URL + key pasted in Settings › Browser, hosting, speed.
- **2026-12-13: OpenCode sandbox on Railway sandboxes** — plan in `docs/architecture.md` §4.C2. **Phase 1 done**:
  `src/shellSandbox/` (Railway client, image recipe, settings), `test/shell-sandbox.ts` (35, in `npm test`), checked
  against the real API (create, exec, heartbeat, destroy, list, checkpoint image, boot from it in ~5 s; nothing left
  running). Next: phase 2 (sandbox agent + tunnel, SDK 1.19.6 → 2.x). Needs from Samir: a model API key and a Railway
  project token (Railway › project livecrafts › Settings › Tokens) for the backend.
- **2026-12-13 (later):** human-like cursor (`src/humanCursor.ts`: curved eased path, overshoot, natural click spot,
  press time; the pane draws the same curve, `web/src/workspace/cursorPath.ts`), tabs in `wp_admin_open`
  (`tab: "new"` / `t3`, max 6), clear error when the Steel address answers with HTML (dead ngrok).
  `npm run proof` (`scripts/proof.ts`): real subagents (OpenAI), two chats on Railway Steel, two Railway sandboxes;
  all checks passed. Staging still needs the Railway Steel URL + key pasted in Settings (it pointed at a dead ngrok).
  **Samir's direction (2026-12-13): subagents, parallel work, sandbox and browser control must use OpenCode's
  built-ins (task tool, bash/edit, MCP browser), not our own code.** Replan phases 2-4 around that.
- **2026-12-13: OpenCode's own agent in a sandbox (built).** An `opencode:<provider>/<model>` chat runs OpenCode in a
  Railway sandbox per request when `shellSandboxProvider()` is configured AND `LC_PUBLIC_URL` is an https address the
  sandbox can call back to (else the old locked-down local mode). Files: `src/opencode/sandboxHost.ts` (start sandbox,
  `opencode serve` with a password, config with its own tools on), `llmRelay.ts` (`/sandbox/llm/<provider>/...`, the
  backend's key added), `cdpRelay.ts` (`/sandbox/cdp`: Playwright MCP → shared Steel Chromium, live frames + pointer to
  the Browser pane), `sandboxAuth.ts` (signed chat pass, `data/sandbox-signing.key`, opens only that chat's MCP,
  relay and browser). Engine maps OpenCode's own tool calls (also inside `task` subagents) to `tool_start/tool_end`.
  Image `livecrafts-shell-v2` (OpenCode 1.19.6 = our SDK, `@playwright/mcp` 0.0.87). MCP name `steel` → tools
  `steel_browser_*`. Proof: `npm run proof -- opencode` (ngrok tunnel; 9/9 passed: 2 parallel task subagents, bash,
  browser via Steel, frames to the pane, all model calls via the relay). Known: ~2 min before the first tool call
  (not investigated); pane and relay must be in the same server process (Hostinger runs two); `--isolated` gives each
  chat its own context but the CDP relay passes every command (a chat could in theory reach another chat's pages).
  Switched on for staging the same day (settings saved on the server, see "Staging now"); env vars
  `LC_PUBLIC_URL`, `LC_RAILWAY_TOKEN`, `LC_RAILWAY_TOKEN_KIND`, `LC_RAILWAY_ENVIRONMENT_ID` still win if set.
- Steel locally (end of 2026-12-12, all stopped on Samir's request; superseded by Railway):
  - Docker's disk moved to `D:\DockerDesktopWSL` (old C: copy deleted, C: ~17 GB free). Startup crashes were stale
    socket files (`Docker\run\dockerInference`, `docker-secrets-engine\engine.sock`) left by force-closing Docker:
    rename those folders aside if it happens again; quit Docker with `docker desktop stop`, never kill it.
  - Steel image (only tag `latest`, 2026-12-11) ships an EMPTY `entrypoint.sh`; `steel-local.ps1` now starts Xvfb +
    `node build/index.js` itself (`ac793b1`). Gate moved to port 3110 (3100 is taken by another dev server on [::]).
    Through ngrok: no key 401, key 200 - verified.
  - Blocker: Chromium in the image segfaults (even `--version`) on WSL kernel 5.15. WSL updated to 3.0.5 / kernel
    6.18.58 at the end of the session; NOT yet retested. Next: start Docker, `docker exec livecraft-steel chromium
    --version`, then POST `/v1/sessions`; if it still crashes, use Steel Cloud.

## Gotchas

- **C: drive full (2026-12-12)**: Docker's disk lives on C: by default; pulling the Steel image filled it. Tests,
  builds and Claude's tools all need some C: space (temp folder). Move Docker's disk image to D:.
- PowerShell 5.1 `Get-Content -Raw` reads UTF-8 files without a BOM as ANSI: rewriting a file with it garbles `→ › …`.
  Edit files with an editor / the Edit tool, or read with `-Encoding UTF8`.

- Worktrees: this work lives in `.claude/worktrees/phase1-safety`. `node_modules` and `web/node_modules` are
  **symlinks to the main checkout's**. Installing a package here changes the main checkout's `node_modules` too
  (`@opencode-ai/sdk` is now there, unlisted in main's `package.json` until merged).
- The git stash is shared between worktrees: never use bare `git stash` / `git stash pop`.
- Tests set `LC_VERIFY_CHANGES=0` (no browser checks), so a change in tests shows verification `not_run`.
- Commit or push only when Samir asks. End commit messages with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Samir is new to WordPress (background: React/Python): explain WordPress by translating it into those terms.

## Session 2026-12-16 — chat UI on staging

- Updated workspace and widget chat, history search, composer, status, errors and background activity. Edits and retries use the current job's messages endpoint with original file IDs. Earlier turns remain in history. No server changes.
- Web typecheck, build (large chunk warning), git diff --check and node test/chat.mjs passed. Chromium component fixtures covered 320, 390 and 900 px, both themes, search, failed and successful edits, retry with attachments, draft preservation and pause/resume.
- Root npm test stopped at test/team-bridge.mjs:43 (mock CLI assertion). Automatic review rejected an unrestricted full suite run. Live WordPress, server streaming, microphone and end-to-end background activity remain unverified.

## Session 2026-12-16 — WordPress boxes (local Docker) + plan for the Railway sandbox

- Pulled `staging`: backend `87acfb6` and plugin `ae613b6` were already level with `origin/staging`. Did not touch the other agent's `web/` edits.
- Wrote `docs/sandbox-wordpress-plan.md`: why the sandbox cannot run WordPress today (no DB, no core, no web server, browser and backend cannot reach it, sandbox dies per request), and the design (image v3 with WordPress core + SQLite + Livecrafts plugin baked in, `lc-wp up`, second public port, `Site` registered before OpenCode starts, bundle persistence, background publish to Hostinger).
- Verified in a Docker spike (offline, official WordPress image, not Railway's image): WordPress 7.1.4 + SQLite + `php -S` serves in about 2.5 s; Livecrafts plugin 1.5.0 activates, `/ping`, build mode and `/theme/create` work. Needs a must-use plugin forcing application passwords on under `php -S` (in the plan).
- **Built (local):** `docker/wpbox/`, `src/wpbox/index.ts`, `src/wpboxRoutes.ts` (hooked in `server.ts`: one import, one line, `wpbox` added to the API prefix list), `test/wpbox.ts` (in `npm test`). `POST /wpbox` = a WordPress on `127.0.0.1:PORT` in ~1-3 s, registered as a site in build mode; page at `/wpbox/page`. Real agent run on it passed (title, tagline, About page, checked on the site). Details: `docs/sandbox-wordpress-plan.md` §0. Run it: `npm start`, open `http://127.0.0.1:8790/wpbox/page`. LC_MODEL must be a model with a key (`google:gemini-3.5-flash` works; `gemini-2.5-flash` is retired for new keys).
- Verified: typecheck (backend + web), `test/wpbox.ts` 32 (+3 real Docker), smoke 61, shell-sandbox 35, opencode 21. Not run: the full `npm test`.
- Not done: Railway version (same recipe into `SHELL_TEMPLATE`), the agent's own shell in the box, persistence and publish, a "New WordPress" button in the web app (other agent: call `POST /wpbox`).
- Not verified: Railway image build with php-sqlite3, a second public port on one sandbox, the front page rendering the new theme, the exact failure the agent shows today.
- Browser panel: no conflict while this work stays out of `web/src/**`, `src/opencode/cdpRelay.ts` and the pane routes in `src/server.ts`.

### Railway version of the WordPress box, 2026-12-16 (verified on real Railway with `npm run proof -- wpbox`)

- A site with `build.sandboxId = "wprw:<siteId>"` gets its own WordPress inside each OpenCode (sandbox) chat: `jobs.ts` main chat call passes `wordpress: sandboxWordPressFor(...)` to `sandboxOpenCodeHost`; it boots the `livecrafts-shell-v3-wp` image, starts WordPress while OpenCode starts, and registers the site with the sandbox's public https address (new address every chat, same site id). The agent's prompt gets `WP_SANDBOX_NOTE`. Side-question call in `jobs.ts` is untouched.
- New: `src/wpbox/railwayRecipe.ts` (image = SHELL_TEMPLATE + php-sqlite3/intl/imagick + the five `docker/wpbox` scripts embedded as base64 + WP core 7.1.4 + sqlite plugin + latest Livecrafts plugin zip from the update feed + `bake.sh`), `src/wpbox/sandboxSite.ts`, `src/wpbox/register.ts` (`registerWpSite`, shared with local boxes), `CreateOptions.extraPublicPorts` (provider.ts, railway.ts), routes `POST /wpbox/railway` (make the site) and `POST /wpbox/railway/image` (build the image ahead of time), `scripts/proof.ts` part `wpbox`, `test/wpbox-railway.ts` (40 checks, in `npm test`).
- Verified: typecheck (only error left is the other agent's `test/preview.ts`), full `npm test` exit 0 before the new test was added to it, `test/wpbox-railway.ts` 40 checks. Ran the real recipe steps offline in a clean `wordpress:php8.3-apache` container as user `lc`: bake passes ("WP 7.1.4 + livecrafts 1.5.0"), `lc-wp up` ready in 0.9 s, front page links use the public https address, plugin `/ping` answers behind `X-Forwarded-Proto: https`, db file / wp-config / readme return 403, `lc-wp wp option get siteurl` shows the public address.
- Fixed on the way: `lc-wp` stores the public address in `/state/url` so wp-cli matches; `lc-sandbox.php` stops the canonical redirect for the local address (agent's `curl http://127.0.0.1:8080`).
- **Real Railway run (project `livecrafts`, env `production`, account token from Samir): all 5 proof checks PASS.** Image build 158-194 s (once; saved as a checkpoint, a new plugin release or script change = new image). A fresh sandbox boots in ~5 s, WordPress is live on a public https address ~19 s later (24 s total; was 37 s with a 7 s template copy, removed by baking the site at `/site` in the image). Second public domain per sandbox works; apt names `php-sqlite3`/`php-imagick` work; core/plugin downloads work inside the sandbox.
- Found on the real run: Railway's gateway can return 504 on a long image-build step. `ensureTemplate` now restarts the whole image on a fresh sandbox (up to 3 tries) on 502/503/504; real step failures are not retried (`test/shell-sandbox.ts` 4b).
- Still open: of the ~13 s inside the sandbox, most is exec round trips and the two wp-cli calls that make the logins; could be trimmed. Run `POST /wpbox/railway/image` once before first use so the first chat does not wait for the build. Rotate the Railway account token that was pasted in chat.
- Not done: persistence between chats (a new chat starts from a fresh WordPress; the site row keeps its id and history), publish from sandbox to a real host, a web-app button for `POST /wpbox/railway`.

### Baked plugins + browser pane for sandbox WordPress, 2026-12-16

- Pulled `staging`: backend and plugin were already level with `origin/staging` (`566c0f6`, the browser workspace). Another agent is editing `jobs.ts`, `server.ts`, `wpadmin.ts`, `App.tsx`, `BrowserPane.tsx` at the same time: my edits there are small and anchored; `server.ts`, `wpadmin.ts`, `BrowserPane.tsx` untouched.
- **Baked plugins:** `docker/wpbox/plugins.txt` (ACF 6.8.13.1, Elementor 4.4.3, pinned) is read by both images (`src/wpbox/plugins.ts`): local build downloads the zips on the host, the Railway recipe curls them; `bake.sh` activates them and fails the build if one is not active. A box starts with Livecrafts + ACF + Elementor active (zero install time; real Railway proof shows all three).
- **Faster start:** logins made in ONE wp-cli start with `--skip-plugins --skip-themes` (0.16 s); start + wait for the box is one call to the sandbox; `lc-wp up` pre-reads the site's PHP files in parallel (restored sandbox disks load lazily: first wp-cli start was 4.8 s cold vs 0.45 s warm) and runs `php -S` with opcache on (it is off in the CLI: a warm Elementor page was ~0.86 s, 0.06 s with opcache locally). Local box ready in ~1.5-1.7 s.
- **Browser integration:** the agent's prompt gets the sandbox site's real address after it is up (`OpenCodeRun.refreshSystem`, called after the host starts; `withSandboxSiteUrl` swaps the old address and re-reads the site status from the new one) and is told to open it first in its browser (`steel_browser_navigate`), which the Browser pane already streams (`cdpRelay.ts`). New job event `site_ready {siteId,url}` (types.ts); `App.tsx` reloads the site on it (Preview follows the new address) and opens the Browser tab, also on `steel_browser_*` tool starts (before: only `wp_admin_*`).
- Verified: backend + web typecheck (only the other agent's `test/preview.ts` error), `test/wpbox.ts` 34 (+3 real Docker), `test/wpbox-railway.ts` 47, shell-sandbox 37, opencode 21, wpadmin 34. `npm test` stops at `test/jira.ts`/`board.ts`/`documents.ts` only because port 8784 is held by an unrelated `language_server` process on this machine.
- Real Railway, final run: 21.4 s from nothing to a public WordPress with ACF + Elementor active (sandbox boot 5.1 s, WordPress inside 9.7 s, public route 1.2 s, registering 5.4 s); was 23.5 s / 11.6 s before opcache + prefetch. 6 of 7 proof checks pass; the "under 5 s inside the sandbox" check fails: the floor there is the restored sandbox's lazy disk plus ~2.5 s per exec round trip, not WordPress (1.5 s locally). It runs while OpenCode starts. Next ideas: register without the 5 s of plugin calls (build mode etc. could be baked), keep a warm sandbox ready. Not verified: a full chat in the web app (pane showing the agent opening the sandbox site) - needs the backend's public URL set for sandboxes.

### Railway start cut, 2026-12-16

- `lc-wp up` now does the box's Livecrafts setup itself, in the same single wp-cli start as the logins (heavy plugins skipped): fresh widget secret (`livecrafts_secret(true)`), build mode 720 h, motion on, a 7-day deploy pass made after the password (it is tied to it); all in `box.json`. `registerWpSite({prepared})` then only pings and saves (an expired pass from an old local box.json is not saved). Local boxes use it too.
- Real Railway: registering 5.4 s → 1.3 s; total from nothing to a public WordPress with ACF + Elementor 21.4 s → **15.5 s** (sandbox boot 5.2 s, WordPress inside 8.0 s, public route 1.1 s, register 1.3 s). 6/7 proof checks; the "under 5 s inside the sandbox" target still fails.
- Tried and dropped: forking a warm, running WordPress sandbox (`sourceSandboxId`). The fork took 7.3 s to run (fresh create 5.1 s), kept no processes (php not running) and its disk was just as cold (first wp-cli 4.7 s). The remaining 8 s is the restored disk loading lazily + ~2.5 s per exec, and it overlaps OpenCode's own start.

### Sandbox WordPress for real use on staging, 2026-12-16 (not pushed yet)

- Staging = Hostinger Node.js site `livecrafts-staging.project-in-progress.com`, deployed by `.github/workflows/deploy.yml` on push to `staging` (the Railway project only runs Steel). Sandbox mode there needs `PUT /integrations/shell-sandbox` {railwayToken, railwayTokenKind, railwayEnvironmentId, publicUrl} (staff) or hPanel env vars `LC_RAILWAY_TOKEN`, `LC_RAILWAY_TOKEN_KIND`, `LC_RAILWAY_ENVIRONMENT_ID`, `LC_PUBLIC_URL`. No web screen for it yet. Its default model is `gpt-5.5`.
- **New website chats** (no site) get a sandbox WordPress site automatically when sandboxes are set up (`newSandboxWordPressSite`, jobs.ts run start); the app follows `site_ready` to that site (marked seen, so no Health detour) and shows the Browser tab.
- **Model routing:** a `wprw:` site always runs as the sandbox coding agent on the person's model (`chatModelFor`: `gpt-5.5` -> `opencode:openai/gpt-5.5`; relay providers openai/anthropic/openrouter/groq); plain errors when sandboxes are not set up or the model cannot run there.
- **Kept between messages and chats (was: every message got a blank WordPress, because the host destroys the sandbox after each run):** when a run ends the sandbox disk is saved as the site's checkpoint (`saveDisk`, ~3.1 s on Railway), `site.build.disk` records it, the old one is deleted, the next run waits for the save and boots from it (`CreateOptions.disk`); a missing disk falls back to a fresh WordPress. Real Railway check: a page and a file survived save + restore, same logins, new address picked up.
- Tests: wpbox-railway 63, wpbox 34, shell-sandbox 37, opencode 21, wpadmin 34, smoke 61; backend + web typecheck. Not verified: a full chat on staging (needs the push + staging sandbox settings).

### Chat layout follow-up, 2026-12-16

- Wider desktop sidebar, full collapse, Projects and new project action above navigation in chat, responsive split width, inline message edit with check/cancel and auto-growing composer without scrollbar chrome.
- Typecheck, build, component browser tests and diff check passed. Verified the local demo in Chromium at 1366 × 608, including the project dialog, composer growth, and full-width collapse. Existing saved divider widths still take precedence. Demo uses temporary data.

### Sidebar and progress follow-up, 2026-12-16

- Resizable desktop sidebar (240 px minimum, stored width), project folders, profile Settings, hover actions, relative times, sorting/filtering, activity dots and persistent run progress. Chat titles use cleaned prompt text with manual names preserved.
- Web typecheck/build, git diff --check and node test/chat.mjs passed. Chromium local demo verified drag/reload at 369 px, keyboard minimum, collapse, hover scrolling, pin, delete cancellation, sort/filter and profile Settings. No real sites or live model tested.

### Sidebar layout refinement, 2026-12-16

- Projects below navigation on all routes, remembered fold state, open folders, hover/focus sliders and add controls, conversation search on demand, compose-style New session and 10-second title scroll. Fixed external attachment filename access in Composer.
- Typecheck and production build passed. Confirmed in Chromium at 1366 × 608 and 390 × 740 with local demo data. Search focus, filtering, Escape, project folding and hover visibility checked.

### Transcript and composer refinement, 2026-12-16

- Neutral bubbles, aligned message spacing, hover/focus actions with copy feedback, activity animation with elapsed time, responsive composer with integrated approval, model and context controls. Frontend only.
- Web build, git diff --check and node test/chat.mjs passed. Inspected the local demo at desktop, 390 px and 320 px. Web typecheck blocked by the separate PreviewPane.tsx:111 api.screenshot reference. Live voice and real model calls untested.

### 2026-12-16 — Chat feedback and browser preview
- Added compact animated copy confirmation, in-progress edit drafting and mobile activity spacing. Added edge-to-edge browser layout, collapsible tabs, navigation and sandboxed preview property edits staged as chat comments. Fixed preview snapshot API use. No backend changes.
- Web typecheck, build, chat browser tests and diff checks passed. Verified simulated jobs, pause/resume, inspector and mobile layout locally on port 8796. Real remote browser and WordPress untested.

### 2026-12-16 — Live browser selection and pause controls
- Grouped browser navigation, updated icons, replaced the chat pause glyph with a square and simplified paused controls. Added a local visual overlay for edits on streamed browser frames using the existing read-only inspector. Remote DOM remains unchanged and layout is approximate.
- Typecheck, build, diff check, chat and live-panel Chromium tests passed. The panel test simulates the socket and inspection response. No real remote session tested or backend code changed.

### 2026-12-16 — Message revisions, dictation and connectivity
- Frontend transcript groups edits and replacement answers by original slot, storing sequence pairs locally per job. Updated approval icon and added a level-driven waveform with discard/accept. Browser and preview show a blurred disconnected state with retry.
- Build, typecheck, diff check, chat and live-panel tests passed. Local simulated chat retained one edited turn after reload. Offline recovery tested. Microphone input simulated. Server history remains append-only.

### 2026-12-16 — Automation preflight (agent + browser)

- Before a routine's sites start, `src/preflight.ts` checks the AI agent (a tiny real model request on the task's model, `opencode:` models on their provider) and the browser (`getBrowser()`: local Chrome/Edge or Steel), in parallel, 2 tries, 45 s each. `Autopilot.run()` makes the task, saves `preflight: {status: "checking"}` and returns at once; passed → `board.start`, failed → `board.skip`: every site gets the new run state **`skipped`** with the reason and no session starts (it never reads "done").
- Board: `RunState` + `skipped` (final, "Needs you" column, startable again), `setPreflight`, `skip`. Routine keeps `lastPreflight`. `needsYou` returns `skipped` (not an escalation, no Jira ticket); digest and report count them. Run view carries `task.preflight`.
- Web: Automation shows a checking/skipped panel above the run table (each check, its error, the fix, "Check again"), "Skipped" chip and row text, routine card wording, Run now disabled while checking; Tasks board and run page know `skipped`.
- Verified: `test/preflight.ts` (14, added to `npm test`), autopilot, run-view, board tests; backend + web typecheck; web build; local preview at port 8812 (no model key there, so it shows the "AI agent not available" skip). Not run: the full `npm test`. Not tried on staging.

### 2026-12-16 — Automation: CLI agents, real auto-safe, failed runs, live findings

- **Agent check without API keys:** preflight tries the routine's model, then `claudecli:sonnet`, then `codexcli:default` (`agentsToTry`); the first that answers runs the sites (`board.update(model)`). Seen live: no OpenAI key → "Claude Code (sonnet) answered".
- **Auto-safe never waits:** new approval modes `safe` and `report` (`src/autoSafe.ts`, `ApprovalMode`). Safe list: update_plugin(s), rollback_plugin, optimize_image, make_change (drafts), revert_change; every other change, browser input, wp-admin saves, Jira writes and ask_person/propose_plan are refused at once with a reason the agent reports ("Needs approval"). Report-only refuses every change. Routines: auto-safe → `safe`, report → `report`, ask → `every`. Gate in `agent.ts` and `toolGate.ts` (MCP engines). Not on the safe list on purpose: wp_option_set, install_plugin (cache settings therefore end up under "Needs approval").
- **Healthy sites:** `health_cycle` check returns `healthy` when phone and desktop ≥ `HEALTHY_SCORE` (90, tools.ts) and nothing is high impact, and tells the agent to skip fixes and the recheck. Health brief: wait for the check, fix only high/medium, a fix the recheck still finds is reverted.
- **Failed runs:** `jobs.ts` aborts the run's in-flight work on failure. `runView.closeOut`: the step it died in is `failed` (error + failed action), the step it was on when it ended is `notdone`, later ones `skipped`, open tool lines closed; `unfinished` count. Run page: red "Failed here" step with "Why the run stopped"; Automation live panel no longer spins after a run ends.
- **Live findings:** `web/src/components/RunFindings.tsx` on the run page: the run's health check findings by impact with Queued / Fixing / Fixed / Still showing / Left alone, the plugin being updated, polled every 4 s while live. Shown only once the run has a speed report.
- Verified: preflight (26), run-view, autopilot, board, tool-pairs, browser-policy, opencode, smoke, features; backend + web typecheck; web build; preview (port 8812, `LC_CLAUDE_NATIVE_MCP=0`): auto-safe routine made its change with 0 approvals and finished; routine "Weekly crash test" (preview trigger `crash test`) shows the red failed step and "Not reached". **Not seen:** the live findings card (the preview has no PageSpeed) and a real routine on staging.

### 2026-12-16 — Workspace design notes
- Documented the sidebar, chat, composer, voice controls, preview and streamed browser in docs/workspace-ui.md. Separated the proposed background disclosure from shipped behavior. Documentation only.

### 2026-12-16 — Local workspace spacing
- Removed outer chat and pane gutters and adjusted sidebar contrast. Build passed. Chromium measured zero gaps for chat and split views at 1366 and mobile chat at 390.
- **Scheduled runs start on time (follow-up):** the routine check runs every 5 s, not every minute (a routine could start up to 59 s late, while the page said "in 1m"). A claim file per routine and due time (`data/autopilot/.claims`) makes sure only one of staging's two server processes starts it. Once due, the routine card says "Starting" and the page refreshes every 4 s. Test: two `Autopilot`s on one folder, one run (`test/preflight.ts`).

### 2026-12-16 — Automation run explorer
- Added routine and site navigation, searchable site runs, status filters, schedule and site controls, run graph, step links and log search. Existing routine management, Jira, approvals and reports remain available. No backend edits.
- Typecheck, build and local desktop/mobile Chromium checks passed. Mock site runs on port 8796. Multi-step responses and restart request were simulated.
- **Browser closing mid-run (follow-up):** a self-hosted Steel (Railway) runs ONE browser; creating a session ends the running one. Both staging processes and every chat created their own (chats with the 5-minute default timeout), so runs lost their pages ("Target page, context or browser has been closed"), all sites at once. `steel.ts`: on a non-`steel.dev` Steel every caller joins the live session (`GET /v1/sessions`), a new one gets a 6 h timeout, and only a settings change releases it (`isSingleSessionSteel`, override `LC_STEEL_MULTI_SESSION=1`). read_page / inspect_element / screenshot_page retry once after a closed browser. Test `test/steel-session.ts` (fake Steel). Not verified against the real Railway Steel: the shape of its `GET /v1/sessions` (if it differs, it falls back to creating, now with the long timeout).

### 2026-12-16 — Website-focused automation layout
- Replaced the secondary navigation with routine selection, completion ring, grouped website histories and per-site step timelines. Verified the build, typecheck, filters, collapsing, simulated step search and 320/390/1366 layouts in Chromium. Local only.
- **Routines run as a pipeline (follow-up):** auto-safe and report-only routines no longer hand the whole job to the AI. `src/pipeline.ts` runs fixed steps in code: nobody editing the site (else skipped) → site loads (5xx / PHP fatal = P1, nothing changed) → plugin updates (minor/patch, compatible; database-changing only patch; major waits; stops at the first rollback) → PageSpeed health check → AI fixes only high/medium findings, only when not healthy (a session of its own, mirrored into the run's log) → recheck (slower by 5+ = the AI's changes undone, P2) → link check over HTTP → AI-by-nature tasks (blog draft, security scan) → one browser look (no browser = skipped, not failed) → report. Each site's session is still a Job (`job.pipeline`, `runPipelineJob` in jobs.ts) so the run page, live panel and board read it unchanged; `job.skipReason` → board state `skipped`. Preflight: browser optional for pipeline routines (warning). "Ask" routines still run as one AI session. Tests: `test/pipeline.ts` (24). Seen in the preview: a full run (old plugin → warning, healthy → fix skipped) and an AI step (blog draft). Not seen: the AI fix step on a real slow site, the slower → undo path outside tests, staging.
- **Pipeline after its first real run on staging (follow-up):** a score drop must show on two rechecks (PageSpeed noise: desktop 89 → 65 with only drafts changed); only live changes are undone for a slowdown, drafts never (drafts only → a warning); a plugin update that failed without changing anything is a warning and the next plugins still update (one ACF host time-out had stopped 16 updates); accessibility findings go to the person, not the AI (it had edited a Contact Form 7 form); the AI is told speed changes only and not to retry refused changes; the AI step stops after 20 min (`LC_PIPELINE_AI_MS`); undoing a change the AI already undid counts as undone. Railway "Application not found" now reads "Steel is not running at <host>" instead of "install Edge". Staging: the Railway Steel service is gone (404); several sites still run an old Livecrafts plugin (0.6 needed for meta reads).
- **Routines update Livecrafts first (plugin 1.5.1):** a new "Update Livecrafts" step right after "the site loads". The plugin's own safe update (prepare → install, backup, health check, automatic restore, recover.php) now also accepts Livecrafts itself, only with a package from our own feed host. Sites on 1.5.1+ are updated by the routine; older ones (1.2.3 on RealBites, rathi foods, smartlaboratories, Bajrang; 1.3.0 on Staging CC) cannot replace themselves from here, so the report asks once for "Update now" in wp-admin → Plugins and the run goes on. A rollback of Livecrafts is a problem and stops the other plugin updates. A plugin update the host cut off "before it changed anything" is tried once more. The "needs the Livecrafts plugin 0.6 or newer" message was a catch-all for any missing route (those sites run 1.2.3): it now names 1.3 for meta/option/wp-rest/wp-cli, 1.4 for admin-login/deploy-pass, else just "a newer Livecrafts".
- **Browser checked early in each routine run:** a "Check the browser" step right after "the site loads". No browser → a warning in the report, the home page look is skipped without trying (no red line at the end), and the AI fix step is told not to use read_page / screenshot_page / inspect_element. A browser that was there at the start but fails at the look still shows as a failed look.
- **New-website chats failed at once on staging (2026-12-16):** "OpenCode needs the backend's own MCP endpoint, and the server is not listening yet." On Hostinger the server listens on a socket file, so `runner.localServerUrl` stays empty, and jobs.ts required it even for sandbox chats, which call back at the public https address instead. Now only local OpenCode needs it (test/opencode.ts section 9). Not committed yet. The local server on 127.0.0.1:8796 answered with a canned "local demo uses sample data" reply: not the real agent.
- **Steel ran out of memory (2026-12-16 14:31 IST):** Railway Trial gives the Steel container 1 GB; four routine sites opening heavy pages at once filled it, the container was killed, and its restart policy (On Failure, max 1 retry) left it down until 16:42 (address answered Railway 404 "Application not found"). `openPage` in browser.ts now waits for a page slot: 2 pages at a time on a self-hosted Steel, 4 otherwise (`LC_BROWSER_MAX_PAGES`); a slot frees when the page closes, or after 3 min. Raising Railway max restart retries to 10 is a dashboard setting (not saved from automation; Samir to set). Trial: $4.17 / 27 days left on 2026-12-16.

### 2026-12-16 — Routine schedule, action logs and chat handoff
- Added next-execution countdown and schedule/run menus, website-by-action layout, vertical step navigation, log search/copy, in-memory composer attachment and per-site deployment review after successful completion. Checklist-only runs identify shared logs.
- Typecheck, build and Chromium local checks passed. Tested isolated sample checklist, clipboard, mobile chat transfer and intercepted send. Deploy visibility tested with simulated changes only. No backend edits or deployment.

### 2026-12-17 — Codex CLI for sandbox WordPress
- Explicit codexcli selections keep the local/connector AI SDK adapter even with Claude Code configured. Jobs enter the site box and register WordPress before constructing Livecrafts tools. Codex has no native Railway shell or Playwright MCP in this route. Added connector setup/status and provider-specific recheck in the web UI.
- Backend staging already current. Typecheck, offline wpbox-railway and simulated Codex read_page tool call passed. Local ChatGPT login confirmed. No deploy or live connector/Railway test. Browser CDP 502, reloads and tab navigation still need separate investigation.

### 2026-12-17 — Agent makes its own websites (warm pool), many-tab browser pane
- Commits a74e583, a7885ad, a9a97c1 on staging. Staging pool size 1 (`PUT /integrations/shell-sandbox {"sandboxPool":1}`); the image with Claude Code baked in built in ~3 min, a warm box in ~12 s.
- Real chat on staging (claudecli:sonnet, "Bean There" coffee shop): box from the pool in 0.6 s, Claude Code ready 4 s later, create_website → WordPress up in 7.7 s, the page built, checked on mobile, preview reloaded; done in 103 s.
- Fixed on staging: Claude Code models did not get a sandbox website (newWebsiteInSandbox); the site router refused a website while it was being made (HTTP 404 in create_website).
- Open: the agent made the page as a draft, so its own browser got "not found" and it used the editor view; the "Preparing the WordPress sandbox image" line shows even when the image is ready. test/website-pool.ts not yet in `npm test`.

### 2026-12-17 — Local preview and browser
- Removed duplicate working indicators, background toolbar button and status footer. Preview stays mounted during ticket retries. Refreshes on completion, revert or explicit reload. Site links use the preview, public addresses use the live browser. Blank tabs focus the address bar. Personal tabs can start without a WordPress login.
- Active tool screenshots use authenticated, bounded WebP previews. Original PNGs remain available. Live CDP still streams JPEG. Clicking the snapshot returns to interactive preview.
- Typecheck, web build, wpadmin and claude-sandbox suites passed. Local Chromium component checks covered blank/focus, prefixed paths, tab switching, google.com HTTPS handoff, snapshot dismissal and simulated ticket 502. No external Google load, staging deployment or live Steel test. Upstream CDP 502 remains unverified.

### 2026-12-17 — Local end-to-end browser checks and CDP recovery
- Actual Codex CLI against an isolated local test site on 8793 called screenshot_page. Chromium showed the WebP snapshot and returned to the interactive preview. New tab opened empty and loaded https://www.google.com/ alongside Home. Existing 8790 server left alone. Fixed the completion event name and added Vite CDP proxying.
- Steel session starts coalesce within a process. The sandbox relay connects upstream first, retries transient session or WebSocket failure once, and reports persistent errors in the job. Main-frame CDP navigation now updates the pane when target discovery is off.
- Typecheck, web build, steel-session, claude-sandbox and test/cdp-recovery.ts passed. The latter simulates an initial Steel 502 and checks a real Chromium session via the signed relay. Staging health reported connected, but local Steel credentials were refused, the matching Railway environment was unavailable, and the historical outage could not be confirmed or reproduced live. No deployment.

### 2026-12-17 — Screenshot dismissal and CLI selection
- Added Hide screenshot, caption close and scoped Escape. Grouped model and context controls independently from approval menu. Resume now accepts the selected model, and an older connector without Codex support fails before dispatch. CLI choices use visible cached model names plus default and any custom entries.
- In an isolated local site on 8793, Resume on a simulated failed Claude job sent codexcli:gpt-5.5. Actual Codex rejected that model on this account. Codex CLI default completed with screenshot_page. Checked /models, close and Escape, and stable control positions with the approval menu open at 390, 940, 1180 and 1366px. 36 feature checks, typecheck, build and connector syntax passed. Staging and remote connector not tested or deployed.

- Staging recheck 2026-12-17 — remote staging still at a9a97c1, which routes Codex selections to the Claude sandbox default. Hosted bundle lacks the new CLI label. Hosted /models required sign-in. Added existing-site Claude to codexcli:default regression, all 66 wpbox-railway checks passed locally. No push.

### 2026-12-17 — Website machine stays up while open; agent controls it; faster start (staged, not committed)
- Cause of "vanishes after ~30 min": the site box sleeps (disk saved, sandbox destroyed) after 30 min with no chat or visit; the next message restored it (the 20-30 s wait).
- Now: the open chat keeps it awake (`POST /sites/:id/box` on open and every 3 min while the tab is visible; also wakes a sleeping box at once). Agent tool `website` {status, start, restart (PHP server), stop (saved, after the reply ends)}; preview open/reload/close stays show_in_workspace. A woken site starts WordPress in the background: Claude Code's bridge comes up alongside (enterSiteBox wpInBackground). Prompt: browser down → say so, use screenshot_page, do not install a browser in the box.
- Tests: website-pool 39 (section 10), all sandbox suites + smoke pass on the staged set alone. Not tried on staging.

### 2026-12-17 — Staging browser, Codex and Background work
- Deployed d8b6924 and 860d98e to staging. Restored Background work with a static icon and count on desktop and mobile. Page checks retry stale Steel CDP connections and use the gateway TLS port for rewritten private URLs.
- Local Chromium passed injected 502 and stale endpoint recovery, screenshot and preview frames, and opening the background panel with a running job. Staging CI and smoke passed. Live bundle index-C7Lh57XZ.js matched the build and /health reported Steel connected. No logged-in staging chat available to retest.

### 2026-12-17 — Side questions and managed sandbox sign-in (local)
- Claude sandbox side questions use a tool-free /side process on the active bridge. The main CLI continues. Other chat models answer from the task context without launching another sandbox.
- request_sign_in redeems the managed site's one-use plugin link server-side and sets cookies only in the relay's isolated agent context. Cold editor navigation has up to 60 seconds and recovers once from Elementor onboarding. External sites retain manual handoff.
- Verified locally with an ephemeral WordPress Docker box and Chrome (editor, dashboard, no link in pane events, external WP HTTP disabled for test), simulated Claude CLI plus real bridge, CDP recovery, OpenCode, wpadmin, typecheck. Not deployed.

### 2026-12-17 — Local chat polish and naming
- Side questions use normal chat bubbles and inline answers. Removed the sticky plan overlay, added a small edited marker and unified green splitter states.
- Session names honor manual names, saved topics and agent plan suggestions, with concise fallback names. New chat-created sandbox websites begin as Untitled and can receive agent names with default project synchronization.
- Verified production UI build in local Chrome with simulated events in both themes, session-names test, 39 website-pool checks and typecheck. Local only.

### 2026-12-17 — Clone: live progress, side answers that can act, timed step log
- Why the staging clone took 6+ min: the clone tools take ~16 s (study 17 s, capture 13.6 s, build 0.2 s, uploads), but the Codex CLI agent never called clone_reference_page: ~10 s per `codex exec` step (whole transcript re-sent, 240 s step timeout = "took too long"), and stayflh.com not being in Our domains made it "verify ownership" and invent its own design.
- `clone_reference_page` now emits `clone_progress` job events (`cloneProgress` in tools.ts; `CloneProgress` callbacks in clone.ts capture/measure/build): stage, px scrolled, images uploaded, %, elapsed, ETA, the page's own sections (top/height, found before scrolling) and a style study run alongside (retried once: in parallel its page sometimes has no body). Web: `components/CloneCard.tsx` (steps, sections looked at / left, fonts, colours, the reference picture). Real run on stayflh.com: done in 16 s, 11 sections, 28 images, ETA tracked.
- Clone skill: clone_reference_page is the first tool, no ownership investigation; the style-only note says to call it on an explicit clone request.
- Side answers (`answerOnTheSide`): tool activity with inputs, durations and "STILL RUNNING for Ns", clone progress; an order ("just start cloning") gets `steer: true` (model mark `[[STEER]]` or wording) and the chat shows "Stop and do this now" → `POST /jobs/:id/steer` (`JobRunner.steer`: stop, then continue as a correction). Test: test/opencode.ts §7b.
- Step log (`StepTrail.tsx`): group header in the present while running ("Clicking, waiting, finding in 4 steps") with a live total time, open while running; each row shows the agent's reason, the target (URL/command/path) and its duration; details show tool, time, input, result. Timeline items carry `at`/`endAt`.
- Preview scenario `clone <url>` (test/preview.ts). Verified: typecheck both, web build, test/clone.ts, smoke 61, features 36, opencode 25, web test/chat.mjs, live preview (card, steer button, timed trail). Not verified on staging with Codex CLI.

### 2026-12-17 — Staging Steel health fixes
- Published a5be5ce. Hostinger connection timed out on first attempt, retry and smoke passed. Verified index-DQVqmpSg.js and browser + Steel healthy. Railway CLI account lacks livecrafts project access.

### 2026-12-17 — Staging clone failed: root causes (diagnosis, no code changed yet)
- Chat job_ef7e0aa31c0a (claudecli:opus, site_95b5d1d271d3): create_website → "HTTP 502" twice (2nd instant), clone_reference_page stuck at stage "open" 12:31:10 → 12:36:50 then "Target page... closed", find_posts HTTP 502.
- 1) Hostinger runs the backend as TWO lsnode processes and kills idle ones ("lsnode: no request in 300 seconds, exit" in runtime logs). Box/route state is in memory per process: the site router (node-production-acf63f07.up.railway.app/<siteId>) alternates 502 "Could not reach Livecrafts" / 200 for the same site seconds apart. Same class as the earlier "pane and relay must be in one process" notes.
- 2) Bug: `startWp` in sandboxHost.ts clears itself before running, so after one failure every create_website returns the cached rejection.
- 3) Bug: captureReference's 150 s timer starts after newContext, and measurePage awaits document.fonts.ready with no limit; on the shared self-hosted Steel (one browser, 1 GB) the page never progressed. Study run in parallel adds a third page on that browser.
- Recommended: run the backend as one always-on process (Railway service + volume, or a VPS) instead of Hostinger shared Node; managed browser (Steel Cloud / Browserbase) instead of self-hosted single-session Steel; then fix 2) and 3).
- Cost research (2026-12-17, from vendor pages, verify before buying): Steel Cloud Launch $0 + $30 one-time credits (~300 browser-h, 90 days), then ~$0.08-0.10/browser-h, ~10 concurrent; Scale $250/mo. Browserbase free 3 concurrent, $20/mo 25 concurrent. Cloudflare Browser Run free 10 min/day, 3 browsers. InstaWP: no free plan ($25 credit with a card), Sandbox $2/site/month billed by the day, API on every plan. Railway Hobby $5/mo incl. $5 usage, RAM ~$10/GB-month for services but ~$50/GB-month for sandboxes/VMs. Free/open source: Playwright MCP + Chromium, WordPress Playground CLI (persistent WordPress in Node), OpenHands (browser + Docker sandbox), DeepSeek Harness (MIT, preview, no built-in browser: MCP only).
- Cost research (2026-12-17): InstaWP ~$2/site/month Sandbox (API on all plans, billed per day). Steel Cloud Launch free: $30 one-time credit (~300 browser-h), 10 concurrent, 15-min max session; then $0.08-0.10/h; Scale $250/mo. Cloudflare Browser Run free = 10 min/day, 3 browsers. Vercel Sandbox Hobby 5 CPU-h/mo free. E2B $100 one-time. Cloudflare Sandbox needs Workers Paid $5. Railway Hobby $5 incl. $5 usage, RAM ~$10/GB/mo. Hetzner 4 GB ~EUR 5.5-6, 8 GB ~EUR 9 (availability unclear). DeepSeek Harness (MIT, Aug 2026) has no built-in browser: browser via MCP, like Claude Code/Codex/OpenCode. Free browser = Playwright Chromium on our own server. Free WordPress = WordPress Playground CLI.

### 2026-12-17 — Fixes for the staging clone failure + ready to move to Railway (not committed)
- Website start: a failed start no longer sticks (`sandboxHost.ts` restores `box.startWp`), and create_website retries once after 3 s.
- Clone: `captureReference` has one hard limit (150 s) over everything, opening the browser included (late contexts are closed); `document.fonts.ready` waits 5 s at most; the style study starts after the capture's page is closed, not alongside it.
- Restart: `recover()` returns chats cut off in the last 30 min; `resumeAfterRestart` carries on with them (note to the model not to redo changes). Only on one-process hosts (`RAILWAY_ENVIRONMENT_ID` or `LC_AUTO_RESUME=1`). Test `test/restart-resume.ts` (in `npm test`); clone time-limit check in `test/clone.ts`.
- Server move: owner-only `GET /admin/data/export` / `POST /admin/data/import?confirm=replace` (tested between two local servers). Plan: `docs/railway-move.md`.
- Blocked: the Railway CLI/MCP on this machine is signed in as Poojan.s (project gleaming-kindness), not the account with the `livecrafts` project.
- Server Chrome (`LC_BROWSER=server`, `src/serverChrome.ts`): one headless Chrome next to the backend, DevTools on 127.0.0.1 only; `getBrowser` connects to it and `/sandbox/cdp` relays the box agents to it instead of Steel. Restarts on next use after a crash. Test `test/server-chrome.ts` (4, in `npm test`). `Dockerfile` (Playwright 1.63 image, LC_BROWSER=server, data at /data) for Railway.
- 2026-12-18: Railway service `backend` (project livecrafts, production) created and deployed with `railway up` from the working tree
  (not yet from git): volume `backend-data` at /data (500 MB, trial cap), PORT 8790, LC_BROWSER=server, new LC_API_TOKEN
  (Hostinger's value is unreadable). Live at https://backend-production-19288bc1.up.railway.app — /health ok, server Chrome up in 0.8s.
  Trial plan caps: 1 GB memory, 500 MB volume (Hobby needed for 2 GB / 5 GB). Data not moved yet; domain not moved yet.
- 2026-12-18: staging data (62.6 MB, 700 files, 12 sites, accounts) imported into Railway `backend`; it restarted with
  accounts and sites, server Chrome up. Code committed d2a194b and deployed to Hostinger staging. Domain still on Hostinger.
- 2026-12-18: domain moved. Hostinger DNS: removed livecrafts-staging A 62.72.15.61 / AAAA 2a02:4780:11:1778:0:309f:912f:f,
  added CNAME 3yn74ghv.up.railway.app + TXT _railway-verify.livecrafts-staging. Cert needed one retry. LC_PUBLIC_URL set to the
  domain. GitHub staging env: LC_DEPLOY_DOMAIN removed (pushes no longer deploy to Hostinger). Railway could not link the repo
  (its GitHub app has no access to Samir-Durga-CC/livecrafts-backend): deploy with `railway up` until Samir grants it.
- 2026-12-18: Railway `backend` is now linked to GitHub Samir-Durga-CC/livecrafts-backend, branch `staging`: a push deploys
  to Railway (first build from GitHub succeeded). Railway trial: ~25 days / $2.93 credit left — move to Hobby before it ends.

### 2026-12-18 — Elementor's MCP in the website boxes
- Free Elementor 4.4.3 ships an MCP server (33 tools: create page, widget schemas, build composition from XML + CSS, edit
  elements, global variables/classes, media upload, publish, undo by revision) on WordPress's own MCP endpoint
  `/wp-json/mcp/mcp-adapter-default-server`. Off until option `elementor_mcp_enabled` = 1. It only edits page bodies:
  header/footer/404/archive ("site parts") need Elementor Pro.
- `docker/wpbox/bake.sh`: switches it on; adds a `page-full-width` block template (theme header + footer, content edge to
  edge, no title; Elementor's own "full width" template drops a block theme's header/footer); serves the site for a moment
  and saves the tool list to `/opt/lc/elementor-tools.json` (bake fails if `elementor-build-composition` is missing).
- `docker/wpbox/lc-elementor-mcp` (PHP, stdio MCP): answers `tools/list` from the saved list (so the tools exist even
  before create_website), forwards `tools/call` to WordPress with the login in `/state/box.json`, re-opens expired
  sessions, switches the option on for sites made before it existed. In both images (Dockerfile, railwayRecipe SCRIPTS).
- Agents: Claude Code (`claudeMcpConfig`) and OpenCode in a WordPress box (`sandboxOpenCodeConfig({wordpress})`) get server
  `elementor`. Codex CLI in a box does not (no MCP on that route). `ELEMENTOR_NOTE` (in WP_SANDBOX_NOTE and
  NO_WEBSITE_YET_NOTE): page bodies with these tools + template page-full-width + publish; header, footer and menus as
  theme template parts (`lc-wp wp eval` or REST template-parts), never suggest Pro.
- Verified: new local image built (bake checks pass, 36 tools saved); in a real box the bridge created, built, set the
  template and published a page (~4 s, mostly the build), page rendered with theme header/footer and full-width section;
  a box with no website answers tools/list and says "call create_website first". `test/elementor-mcp.ts` (16, real PHP
  against a fake WordPress MCP; in `npm test`), wpbox-railway 66, claude-sandbox 41, wpbox, opencode, shell-sandbox,
  website-pool, smoke, typecheck.
- Not verified: the Railway image (new recipe = new image, ~3 min: run `POST /wpbox/railway/image` before the first
  chat), a real Claude Code / OpenCode chat using the tools. Sites saved from the old image restore the old disk (no
  bridge, no template): they have no elementor tools until made again.

### 2026-12-18 — Astra theme + its MCP in the website boxes
- Boxes start with the Astra theme (4.14.5, pinned: `theme astra 4.14.5` in `docker/wpbox/plugins.txt`; `bakedPlugins()`
  has `kind`/`file`, themes download from `/theme/` as `<slug>.theme.zip`). Classic theme: Elementor's own template
  `elementor_header_footer` keeps Astra's header and footer (the block-theme `page-full-width` template stays for
  Twenty Twenty-Five, made before Astra is activated).
- Astra 4.13+ has its own free MCP server (`/wp-json/astra/v1/mcp`, 74 typed tools: palette, fonts, buttons, container,
  header/footer builder and design, site title/logo, per-page meta ...). The bake runs `wp astra abilities enable
  --with-mcp` (needs WordPress's MCP Adapter, which Elementor brings) and fails if it is not on.
- Bridge renamed `lc-elementor-mcp` → `docker/wpbox/lc-wp-mcp <elementor|astra>`; tool lists saved at
  `/opt/lc/<server>-tools.json` (bake fails without `elementor-build-composition` / `astra-update-header-builder`).
  Astra answering 404: switches its MCP on once, else says Astra is not the active theme.
- Agents: Claude Code and OpenCode in WordPress boxes get servers `elementor` and `astra`. `SITE_TOOLS_NOTE` (replaces
  ELEMENTOR_NOTE): palette and fonts first with astra-*, page bodies with elementor-* (template elementor_header_footer,
  hide_title, publish), header/footer with astra-*, check contrast, never suggest Elementor Pro or Astra Pro.
- Verified: local image built (Astra active, MCP on, 36 + 74 tools saved); a full site through the two bridges in the
  box in 10 calls / 1.7 s (palette, heading font, header and footer colours, title, Elementor hero, page meta), rendered
  with Astra's header/footer around a full-width hero. `test/wp-mcp.ts` (21), wpbox 34, wpbox-railway 66,
  claude-sandbox 41, opencode 25, shell-sandbox 37, website-pool 39, smoke 61, both typechecks.
- Not verified: the Railway image build (rebuilds on first use, ~3-4 min), a real agent chat with these tools.
- 2026-12-18: live browser test on Railway (railway ssh). example.org study+capture OK (~3.6s). elementor.com crashed the page:
  1 GB trial memory (peak 953 MB, OOM). Fixed 6ff5833: Chrome runs in its own process group, killed whole when it dies
  (an OOM had left ~600 MB of orphan page processes). Same image with 2 GB + fast DNS: elementor.com and
  advancedcustomfields.com study 7-13s and capture 15-21s, peak 1.36 GB, no OOM -> Hobby plan (2 GB) needed for heavy sites.
  Note: Docker on Samir's office PC has 3s DNS lookups (local resolvers), so local Docker clone timings are misleading.

### 2026-12-18 — Settings › Skills, anti-slop skills, website-box MCP card
- New built-in skill `skills/frontend-design` (Anthropic's, Apache 2.0, LICENSE.txt + SOURCE.txt, unmodified) next to our
  `anti-slop`. Build mode loads both; box agents are told (SITE_TOOLS_NOTE) to load them before designing. `load_skill`'s
  description now lists the skill names (box agents see no catalogue otherwise).
- Skills a person adds (or the agent saves with fetch_skill) live in `<data>/skills` (survives deploys), not ./skills.
  `Skills.add(md, origin)` / `remove(name)`; frontmatter reads YAML blocks (`description: >-`). Built-in names win.
- API `src/skillRoutes.ts`: GET /skills (everyone), POST /skills {url|text}, POST /skills/:name/switch {on}, DELETE
  /skills/:name (staff). GitHub tree/blob links become raw SKILL.md; addresses checked with assertPublic; only SKILL.md
  is read, never scripts. On/off is the existing AI setting disabledSkills.
- GET /wpbox/mcp: Elementor and Astra (versions from plugins.txt, 36/74 tools as of 4.4.3/4.14.5) and whether the
  sandbox image is built (`provider.templateReady`). Settings › MCP servers shows it as "Built into every website box".
- Web: Settings › Skills (search, Added / Built in, switch, remove, add from link or pasted SKILL.md). Checked in the
  preview: added taste-skill from its GitHub folder link, removed it. Tests: `test/skills-settings.ts` (11), npm test ok.
- Staging check (19f42b8 deployed on Railway): GET /wpbox/mcp → available, image livecrafts-shell-v3-wp-7a0279ad09a6
  built (POST /wpbox/railway/image returned in 0 s). A real new-website chat (job_76e66a7de925, Claude Code sonnet in a
  pooled box): box in 0.4 s, WordPress public in 5.6 s, load_skill frontend-design + anti-slop first, then 13 astra and 7
  elementor calls, 40 tools, 0 failures, done in ~2 min; the page rendered with Astra's header/footer and readable
  contrast. Not looked at: the Settings screens on staging (checked in the local preview only).

## 2026-12-18 — Browser feedback and comment dismissal
- Normal-size live pointer with action pill, independent click pulse, and scaled click markers in preview snapshots.
  The existing chat activity was restored as requested. The temporary local replay includes a selector demo.
  Both comment editors have an X to discard the current draft and local edits.
- Passed npm test, web typecheck/build, and web/test/{live-panel,chat}.mjs in Chromium with local fixtures.
  Staging 48fe150 verified on Railway (health 200, deployed JS matches local SHA-256). No remote agent walkthrough.

- Restored the 28 × 32 cursor with a white-outlined arrow, subtle shadow and closer pill. Web typecheck, build and both Chromium tests passed.
- Desktop alerts route correctly in a simulated foreground/background and mute test. No OS-level popup verified. Closed-tab delivery requires Web Push.
- 2026-12-18: the agent's interactive browser (`interactiveOpen`, wp-admin / Browser pane) still made Steel sessions when
  Steel was saved in settings, even with LC_BROWSER=server. Now skipped when the server's Chrome is on; page slots = 2
  with the server's Chrome. server-chrome test check 6 (fails without the fix). Not pushed yet. Railway project transfer
  to the Communication Crafts workspace (Pro) not done yet: that workspace only has an empty project "Livecrafts".
- 2026-12-18: 6127a9e deployed on Railway; the `steel` service's deployment removed (`railway down -s steel`, its address
  now 404; redeploy the service in Railway to bring it back). Backend browser = server's Chrome only, healthy.
- 2026-12-18: Railway project `livecrafts` transferred to the Communication Crafts workspace (Pro). Backend memory limit
  4 GB (billed by use). Live on Railway: elementor.com study 5.9s / capture 24.1s, advancedcustomfields.com 10s / 13s,
  no OOM, peak 1.79 GB at a 1.9 GB limit (test ran a second node process). Disk still 500 MB: grow it in the dashboard
  (volume → live resize). Website boxes broke: the saved Railway token was the personal workspace's ("Not Authorized").
  Set LC_RAILWAY_TOKEN_KIND=project + LC_RAILWAY_ENVIRONMENT_ID on `backend`; Samir to add LC_RAILWAY_TOKEN (a project
  token, livecrafts → Settings → Tokens, production) himself in the dashboard.
- 2026-12-18: LC_RAILWAY_TOKEN (project token, added by Samir) live: website-box image reachable again (ready). Volume
  backend-data resized to 5 GB (4.4 GB usable). Only the `livecrafts` project may be touched in the Communication Crafts
  workspace (company projects live there). Left: stop the Hostinger staging Node.js app; revoke the old personal-workspace
  Railway token; Samir's workspace role back to Member (his call).
  Empty duplicate project "Livecrafts" (cd1a1284…) deleted 2026-12-18 at Samir's request (Railway removes it fully after 2 days).

## 2026-12-20 - local staging changes, not deployed
- Sandbox draft pages: temporary 24h page grants via sandbox_preview and checkedNew. Installs a sandbox-only MU reader on demand via lc-wp, checks the guest response for page ID. One site per chat guidance.
- Faster screenshot waits and blank-frame detection. Restore errors no longer substitute a new site, provider lookup errors propagate and checkpoint writes retry once.
- Passed backend tsc, test/guest-preview.ts (guards, synthetic PNGs, save retry), wpbox-railway (66), website-pool (39).
- Pending real WordPress/Railway verification: anonymous page, changed ID, expiry, latest draft edits, browser captures and cold wake. Docker engine unavailable locally. Both save attempts failing can still lose changes since last checkpoint.

## 2026-12-20 - Hostinger migration (local, no push or live migration)
- Chat menu > Deploy to Hostinger. Owner/root only, one configured fresh target, package expires after 15 minutes, explicit homepage/domain and server-side approval code. See docs/hostinger-migration.md for setup, recovery and exclusions.
- Backend and web typecheck, web build (chunk warning), PHP parsing, test/hostinger-migration.ts and test/hostinger-install.sh passed. Bash fixture simulates WP-CLI, happy path and rollback after a mismatched homepage.
- Still needs a real disposable Railway to Hostinger rehearsal. No local Docker daemon, no configured SSH destination or approval code. Verify WP-CLI, SQLite export, deployment, rollback, Elementor CSS and media on real infrastructure before production use.

## 2026-12-20 - agent Hostinger pipeline
- 3ed21d6 confirmed on Railway backend. Follow-up adds owner sandbox tools hostinger_prepare/status, exact project path confirmation and non-overwriting subfolder provisioning after approval. Example project-in-progress.com/wp-remote-connection-by-sam in docs/hostinger-migration.md.
- Pipeline only per Samir. No live clone, new folder, install or import requested. SSH and owner approval settings still need configuration before first use.
- Typecheck and offline migration guards, simulated install and rollback passed. Live installation untested.

## 2026-12-20 · Workspace frontend
- Updated New session and WordPress onboarding, sign-in, shared sidebar, breadcrumbs, Websites reports, Tasks, Support, Library and Admin. Existing active editor, browser, chat history and Automation views retain their workflows.
- Traffic uses temporary per-site date,visits CSV imports. No visitor analytics API. Support requests are support-labelled board tasks with start disabled. History covers available job changes and plugin actions.
- Web typecheck, Vite build and Chrome fixture previews passed. Tested CSV imports, invalid dates, board/list, support request payload and 390px layouts. Live accounts, WordPress and Jira not tested or deployed. Vite warns about the main bundle size.

## 2026-12-21 - new look, round 2 (branch `feat/hostinger-dora-ui`, not committed)
- Explored hPanel signed in (Home, Websites, site Dashboard, Analytics, Page Speed, Domains) and wrote the measurements to `docs/design-reference.md`.
- `web/src/look.css`: navy window with a 64px top bar; sidebar and page on one sheet inset 8px with 24px corners; white active nav pill; "New session" as hPanel's Ask Agent pill; text #18181a / #58585e; titles at weight 500; buttons 32px, radius 12, bold (new `.btn.dark`); cards radius 24 with a hairline; segmented as a grey track with a white pill; inputs with a ring; Websites toolbar as a card; "Next steps" as a feature card with grey rows; phone rules. It beats polish.css, which reset the primary to green and the title to 730, by repeating polish.css's selectors.
- `web/CLAUDE.md` rules updated. Web typecheck and build passed. Checked in local Chrome against a stand-in API at 1366 (light and dark) and 375: Websites and the new-session page. Not checked: signed-in staging, the chat workspace with a live job, Automation, Settings. `npm test` not run (C: full).
- Not done: the floating "Ask or search anything" bar (needs draft text passed into the composer), a site-level dashboard with an info aside, and the green logo on the sign-in page.

## 2026-12-21 - Websites rounds 3-7 and DORA name (branch `feat/hostinger-dora-ui`, not committed)
- Renamed `web/src/hostinger.css` → `look.css`, `docs/hostinger-hpanel-notes.md` → `design-reference.md` (Dhara: no "Hostinger" in our names; the hosting integration keeps it).
- Websites: compact tiles (four across, picture + name + "address · last activity"), phone and desktop speed as animated gauges with a word (desktop read from the same speed run, `Check.desktop`), "Open site" on hover (always on touch), agent line only when busy; attention panel shows 3 with "Show more"; list view Speed column shows both. `useTween` clamps progress (first frame went negative).
- Product name in the web app is now DORA: mark redrawn as SVG from the DORA site's CSS logo (`Mark`, `Wordmark` in `components/shell/Shell.tsx`), title, manifest, favicon `public/icons/dora.svg`, and app copy. "Livecrafts" stays where it names the WordPress plugin, wp-admin settings, headers and the widget. PNG app icons still show the old mark.
- Web typecheck and build passed; checked against a local stand-in API at 1568 and 375. Not seen: the sign-in page (the stand-in signs in automatically), signed-in staging.

## 2026-12-22 - Add any website (branch `feat/add-any-website` from `staging` 62dab72)
- Websites › Add a website › "Add any website": a site that is not WordPress (first one: vuzone.ai, static HTML) by address only.
  Picture, uptime, phone and desktop speed (first test starts by itself), short report, "Test speed" and "Remove from DORA".
- `src/webSites.ts` + `GET/POST /web-sites`, `DELETE /web-sites/:id` (staff only). Kept in `data/web-sites`, NOT in `sites`: the agent,
  Automation and site pickers never see them. `/sites/:id/{status,thumbnail,pagespeed}` answer for both. Private addresses refused.
- Web: `shell.webSites`, `Site.kind === "web"`; `siteChecks.ts` now follows a running speed test and says when one failed.
- Verified: `test/web-sites.ts` (7, in `npm test`), typechecks, build, local preview with the real vuzone.ai at 1366 and 375.
  Not seen: real speed scores (the preview has no PageSpeed key), signed-in staging.

## 2026-12-22 - Edit HTML websites in the chat (same branch, after 37b4393)
- An HTML website now has chats, projects, tasks, support, drafts, preview, Changes with diff and undo, and Deploy, like a WordPress site.
- `src/webBridge.ts` = `WebBridge extends Bridge`: the plugin's job done in our data folder (`data/web-ledger`, `web-drafts`, `web-releases`).
  Deploy (a person's click, no password; staff only): live file changed since the draft = stop; upload over Hostinger; read back; open the pages;
  any failure puts the old files back. `RemoteFiles.readText` is exact to the byte or refuses. Hostinger's API cannot delete files.
- `src/webTools.ts` = the assistant's tools and instructions there. `src/webPreview.ts` = `/web-preview/<pass>/`: drafts over the live
  site, sandboxed to its own origin (never add allow-same-origin: the site's scripts would run as our app).
- `findSite` / `everySite` (webSites.ts) for both kinds; plain `sites` stays WordPress only. Not for HTML sites: Automation, plugins, Library, blog dialog.
- Tests: `test/web-edit.ts` (in `npm test`). `PREVIEW_WEB_DIR=<copy of a site folder> node --import tsx test/preview.ts` shows it locally.
- Not verified: a real deploy over Hostinger, a real model, and whether staging's saved Hostinger token can see vuzone.ai.

## 2026-12-23 - DORA central agent (branch `claude/livecraft-parallel-instructions-48ae40` from `staging` 05c1e47, NOT committed)
- One conversation over every website: the bar at the bottom of Websites ("Ask DORA anything…") opens a drawer beside the page (non-modal, the grid narrows and stays usable; full screen on phones). Staff only (POST /jobs `scope: "workspace"`, 403 for clients).
- Backend: a central chat is a `Job` with `scope: "workspace"` and no site. `src/centralAgent.ts` gives it read tools only (list_websites, website_status, list_threads, thread_status, automation_status, tickets) plus two hand-over tools: `start_site_threads` (1-12 websites, one thread each: a normal chat on that site with `parentJobId`; offline sites skipped unless `even_if_down`; a busy site queues behind its running chat via `JobRunner.create({after})` → `job.waitingFor`) and `message_thread`. It never gets site tools. Hand-overs ask first unless the approval mode is Auto-approve; threads inherit mode, model, account. Wired in server.ts (`runner.central`), agent in `agent.ts` `centralAgent()`. Also fixed: stopping a queued (not yet active) chat left a stop flag that paused its next run.
- Web: `components/CentralAgent.tsx` (drawer, conversation menu, welcome, `AgentBar`), `components/ThreadsCard.tsx` (live status per thread, rows open the thread), `central.css`. Central chats are left out of Chat history, the Chats page, background strip, dashboard lists and notifications (`isCentral`). "Hand these to the agent" on Websites opens DORA.
- Tests: `test/central-agent.ts` (8, in `npm test`). Full `npm test`: everything passes except `test/server-chrome.ts` check 6, which fails the same way on unchanged `staging` 05c1e47 once `web/dist` is built (`/no-such-page` then serves the app's nearly empty first paint and the blank-screenshot guard in `browser.ts` throws); it passes with no build. Preview model: in the drawer "what needs me", "automation", "tickets", or an instruction such as "change the footer year to 2027 on every site" (threads take a few seconds each).
- Seen in the local preview (port 8821) at 1440 and 375, light and dark: answer from list_websites; fan-out with started/skipped; "ask before every change" → approval card → threads; Northwind queued behind a running chat and started when it was stopped; a thread opened from the card with its own approval.
- Not done / not verified: a real model; Jira status beyond what the board's tasks carry (no live Jira read); the Ops MCP for support agents (WORK-MODEL.md); DORA on pages other than Websites (only the bar there and the dashboard button).
- **Round 2 (same day, Samir's review against Stitch screens 9ddaa/7d8e; third screen, multi-select tasks, deferred by him).** Decided with him: a card opens that site's side panel; one website picked in the bar sends a site chat into its panel and stays on Websites; a busy site puts people first.
  - DORA's official mark everywhere DORA appears (`components/shell/DoraMark.tsx`: gradient, or `mono` beside line icons).
  - Site side panel (`components/SitePanel.tsx`, `shell.openSitePanel`): cards, list rows, "Review", thread rows on DORA's card. Opens the chat waiting for an OK, else the running one, else today's latest, else a new one; same chats as the sidebar (site's default project). Header as in 7d8e: site, Open full workspace, close / chats menu, Changes N, + New thread. Composer = the workspace's (mic, model picker via `useModelChoice`, approval, context meter), one row down to 380px; DORA's drawer got the same composer.
  - DORA bar: website picker (All websites = DORA's drawer, staff only; one website = its panel), mic, the pick survives a panel opening and closing; phones keep the full "All websites" label.
  - Busy-site rule: a person's chat starts at once; fixed-step routines skip a busy site (as before); "Ask" board runs and DORA hand-overs queue (`RequestOptions.waitIfBusy`, `JobRunner.busyOn`) and re-check when their turn comes; a chat only waiting for an OK blocks nothing.
  - DORA warns when an active routine already does that kind of work (`kindsIn`, `similar_automation` on `start_site_threads`, routines listed in its brief) and offers to make one-off work a routine.
  - Website cards redone after 9ddaa/7d8e (`web/src/websites.css`, `SiteCard`): name + host + one status pill, one line on what is happening, step bar, home page picture (opens the report), chats · needs you · drafts, phone score, menu. Beside a panel they shrink to the small cards of 7d8e and the open site is outlined. Views are Cards and List; the wide "rows" strip and ~170 lines of its CSS (look/polish/shell.css) are gone.
  - Found and fixed while checking in the preview: picking a website kept the menu open and ate the next click (radio items need `closeOnSelect`; focus now returns to the input); the panel title collapsed under its buttons (two-row header); panels open with the cursor in the composer on desktop, not on phones (keyboard); "checked now ago"; "Needs your attention" wrapping on phones.
  - Checked in the preview (8821) at 1440 light and dark and at 375: card → panel → approve → Changes 1; + New thread → send → the chat in the sidebar under its site; Open full workspace on the same chat; bar with Aero picked → Aero's panel, page stays on Websites; All websites → DORA; hand-over to 3 sites with chats waiting for an OK started at once (offline one skipped); thread row → Northwind's panel; Review → the waiting chat; List view intact. Mic not tried with a real microphone.
  - Tests: `test/central-agent.ts` now 10 checks (busy-site rule, routine warning). Both typechecks pass; full `npm test`: the 20 test files before `test/server-chrome.ts` pass, server-chrome stops at the same known check 6 (blank screenshot once `web/dist` is built, as on staging), and the 24 after it pass when run on their own.
  - Not this round: a "Today" summary card, grouping by client, Preview/Changes tabs inside the panel, Stitch's "Plan first" chip (the workspace has no such mode).
- **Round 3 (same day, Stitch screen 72ec8e1b "Assistant", used as the Websites page).** "Good morning, <first name>" + "DORA is watching N websites and M running agents · updated …"; two tabs (ui-sdk Tabs, kept in `lc_dash_tab`):
  - **Overview**: Today's brief (sentences from real data; buttons Review N requests / the top speed-or-uptime fix / Read full report = DORA writes it; copy the Automation report), four tiles (healthy websites with a dot per site, agents working + chats per day, needs you + breakdown, changes this week + vs last week + per day), Insights with All / Speed / Uptime / Changes / Automation (offline, approvals, failed chats, Automation escalations and approvals, phone speed under 90 with Fix it / Explain, untested sites, drafts not live yet), Running now, new websites in progress. Samir chose real data only: no hours saved, SEO, SSL or traffic figures.
  - **Websites**: the cards (and List), and the DORA bar, now a pill. DORA's drawer and a site's chat open only here: opening one switches to this tab, going to Overview closes it. Overview buttons open the site's chat here with the request sent (Samir: "jump to chat and fix it, not necessary open to workspace").
  - The chat column is attached to the page at the same level, a split view (Samir: "both at same level, chat and side attach with each other"): full height of the sheet, one line between page and chat, and resizable: `components/ChatResize.tsx` on its left edge (drag, arrows, double-click resets; 380-820px, `--chat-w`, `lc_chat_w`); the page narrows beside it; the panel header drops the chat count and the "New thread" words as it narrows (container query).
  - Removed from Websites: the "Needs your attention" panel and stat tiles (now Insights and the tiles), Recent activity, the "Last 24 hours" report bar (now the brief).
  - Checked in the preview (8821) at 1440 light and dark and at 375: Overview with live data, Review on a draft insight → Websites tab + Northwind's chat; real mouse drag 460 → 609 and back to the minimum, width kept; composer stays on one row; no sideways scroll on the phone. Web typecheck and build pass; backend untouched this round.

## 2026-12-24 - Automation Phase 1: standard runs like GitHub Actions (worktree `livecraft-parallel-instructions-48ae40`, on `0421dad`, NOT committed)
- Plan and scenarios: `../design/command-center/WORK-MODEL.md` v2 and `AUTOMATION-SCENARIOS.md` (scoreboard P1–P7 there).
- **Standard mode (no AI, the new default):** `runPipeline` with autonomy `standard` checks only (busy, loads, browser, Livecrafts, plugin updates, speed, home page look) and changes nothing. Its result is `Job.outcome` {ready, held, speed, warnings}: Livecrafts and minor/patch updates are "Ready to deploy", major ones "Held back". A slow site or a failed speed test is a warning. Preflight skips the agent check (`agentRequired: false`).
- **Deploy is a second job** (`runDeploy`, `board.deploy`, `POST /autopilot/runs/:taskId/deploy {siteId?}`): Livecrafts first, one update at a time with the plugin's backup; a rollback stops the rest; then it checks the site and measures the speed again (measures twice when it drops 10+). `TaskRun.deploy`. Only the routine's latest run may deploy (409 otherwise).
- **Re-run and Ask DORA:** `POST .../rerun {failed|siteIds|siteId}`; `POST .../ask {siteId}` opens that website's own chat (`fixPrompt`: failed step, error, warnings, last log lines; "fix it on this website only"), saved as `TaskRun.fix`. A failed re-run is sent into the same chat. Central DORA has `rerun_routine`.
- **Web (redone 2026-12-25, staging look):** the GitHub-style screens (RunsList, actions.css) were dropped because Samir prefers staging's Automation UI. Automation › Routines = `automation/RunExplorer.tsx`: staging's routine list and run history per website, plus a "Needs you now" strip (updates ready → Deploy all, failed → Ask DORA / Re-run), a Standard/AI tag, the last 10 runs as a strip, Run now, and Deploy / Ask DORA on run rows. `RunPage.tsx` = staging's run page (summary, lanes of step chips, left list, timed step logs) plus a progress bar split by website, a ready callout, the Deploy chip at the end of each lane, the Ready to deploy card, deploy banners and the deploy job view (`?job=deploy`). `automation/status.tsx` (looks incl. ready/deploying/deployed/deploy failed), styles in `automation/flow.css`. Class `run-acts`, not `site-acts` (that name is taken in shell.css).
- **Automation step A (2026-12-25, after Samir found the page confusing):** one page, no tabs and no stat tiles: **Needs you** (what the newest run of each routine left: Deploy, Review, Ask DORA / Re-run; each decision once), **Routines** (Run now, Edit opens the routine popup, menu: last run, report, pause, stop, delete; "Manage schedules" is gone), **Runs** (one row per routine run, newest first, 10 a page, filters routine / website / status; `/autopilot` returns the last 60). Failures no longer go to Support by themselves: `needsYou()` returns `failures` (only the newest run of a routine counts) instead of `escalations`, the routine "escalate" switch and label are gone, a failed round no longer opens a Jira issue (`jiraEscalate` kept for the coming Hand to support), Support lists only its own tickets, no Support badge, no separate escalation alert (routine notifications already say "finished with issues"). Step B (agreed, not built): Support = Tasks › Support queue, "Hand to support" on a failed website, statuses Received → In progress → Fixed (DORA re-runs) → Resolved.
- **Custom routines + daily blog (2026-12-25, Samir: "one generic instruction, written once"):** a routine is **Standard** or **Custom**. Custom = `kinds: ["custom"]` + `instructions` (written once, every run follows them) + one website + autonomy `drafts` (new background approval mode in `autoSafe.ts`: only `create_blog_post`, `generate_image`, `make_change`, `create_page`, `set_post_terms`, `revert_change`; the rest refused, nobody is asked). Template "Daily AI blog" fills the instructions (newest AI trend of the last 2 days, small-business audience, 800–1,000 words, 2 images, sources). The run brief (`customBrief`) adds today, "never ask", the past topics of this routine (from the runs' posts) and blog rules (web_search first, own words, generate_image only, Sources heading). A run that writes a post keeps it on the run (`TaskRun.post` via `postOf(job)`), shown as **Ready to publish**: the run page shows the post (sanitised), with Publish (the site's Deploy dialog, then `POST /autopilot/runs/:id/review {published}`), Ask for changes (the site chat with the draft) and Discard (reverts the draft, `review: discarded`). Needs you, the dashboard and the Automation badge list every waiting post. While 3 posts wait, the schedule skips the routine (Run now still runs). The "Blog draft" task is hidden from Standard (it was silently skipped there). The preview (`test/preview.ts`) stubs the preflight and its scripted model writes a sample post for a CUSTOM ROUTINE brief. Next: DORA's Automation tools (run logs, create/edit/pause routines with a yes first), then Step B.
- Verified: backend + web typecheck, web build; tests pipeline (incl. new standard, deploy and deploy-offer checks), run-view, autopilot, board, preflight, central-agent. Preview on 8821 (fake sites): a run with 2 ready + 1 failed; Deploy on Aero (3 updates, rechecked); Ask DORA on the offline site (chat beside the run, same chat after a failed re-run); 1366 and 375, light and dark.
- Not done: default routines on connect (P1), one notification per run (P5), R8 "wait 15 min then skip", a run with no model key at all, staging.

### 2026-12-18 — Automation local preview
Grouped routines by website selection with countdowns and expandable run history. Added Standard and AI steps with per-step permissions and saved approval progress. Tested with fake sites and pipeline tests. Live WordPress updates and AI drafts still need integration verification. No deployment.

### 2026-12-21 — Browser and notification fixes
Replaced placeholder icons with Livecrafts branding. Added chat and external preview controls, sandbox guest link resolution and selected tab protection. Build, type checks, guest-preview and 44 sandbox tests passed locally. Real staging WordPress and desktop alerts still need verification.

### 2026-12-24 — Motion direction pilot
Added motion-director skill and six scene briefs, linked from motion. Hero validation rejects missing media targets and suggests a fallback. Verified skill discovery, test/heroMotion.ts, test/design.ts, tsc --noEmit and updated external hero-baseline probe (16 accepted, 4 rejected). Custom scenes remain specifications. No live generation, editor or device run.

### 2026-12-24 · Fragrance director pilot
Added staff POST /design/directions, src/design/director.ts, scripts/perfume-direct.ts and test/perfume-director.ts. Shared workspace ../perfume-studio contains the demo compiler, run, previews, recording and QA. TypeScript, design suite, selector tests and 8 Chromium cases passed. Remote Google calls failed or ended without plans. Used six Codex session proposals via --replay. Live endpoint, WordPress publishing and real commerce remain unverified. See ../perfume-studio/README.md.

### Motion studio / six prototypes
Added six built-in skills with source references generated by ../motion-studio/package.cjs. Verified Skills.load for all six, in-app browser interactions, and 24 Chromium flows via check.cjs. Run the static server on 4178 from motion-studio. No WordPress integration or real transactions tested.

### Calibre prototype
Added exploded-product skill and source reference. Standalone ../calibre/index.html tested in local Chromium. Preference ranker connected offline to spacing variants, no training or publishing.

### Tideborn Phase 4 · local cinematic skills
Added cinematic-direction, living-creature and liquid-contact with six Markdown references and motion-director routing. Verified the three skill validators, node --import tsx test/cinematic-skills.ts, and timing code extracted from the skill. Standalone WebGL encounter, QA and report live in ../output/phase4. Chrome interaction tests passed, including phone viewport emulation. No remote generation, backend renderer, device test, training or deployment. Test independent short briefs with and without skills before making quality claims.

### Phase 5 · local creative engine
Added scripts/creative/engine and a cinematic-direction shot-plan workflow. Verified five text briefs in Blender 5.0.1, Chrome video seeking on desktop and phone viewports, routing and preference tests, and an alternate watch preview from the backend copy. See sibling output/phase5 for Tideborn, editable scenes and the report. No hosted API, deployment, model training or physical phone test. Future work includes isolating render jobs, held-out briefs and visual quality gates. Keep the backend engine and experiment snapshot in sync when reproducing.

## 2026-12-28 - Workspaces: separate tenants with their own credentials (on `staging` 5f53cc5, NOT committed)
- Samir's brief: create workspaces with their own credentials (API keys, Claude subscription, Codex subscription, Railway sandboxes with a token; staging only, sandboxes thrown away); a website can be in one workspace only ("already connected"); inside a workspace, dashboards distribute websites like teams with shared credits; Postgres in the backend.
- Backend: `src/workspaces.ts` (workspaces, members admin/member, dashboards, site links with a unique address, credentials AES-256-GCM with `LC_WORKSPACE_KEY` or `data/workspace.key`). Postgres when `DATABASE_URL` is set (tables created on start: workspaces, workspace_members, dashboards, workspace_sites with a unique host index, workspace_credentials), else `data/workspaces.json`. In memory, written through; one process.
- `src/workspaceContext.ts`: AsyncLocalStorage. A request enters its caller's workspace (`X-Workspace`, checked); a chat (`JobRunner.kick`) and a routine (`Autopilot.run`) run in theirs. `secrets.providerKey/providerSource/providerBaseUrl/shellSandboxSettings` read only the workspace's own credentials outside the default (never env or secrets.json; no warm sandbox pool). Claude/Codex CLIs: the workspace's token / auth.json in `data/workspace-cli/<ws>/`, never Your computer (`workspaceCli.ts`). Usage rows carry `workspace`.
- Default workspace `ws_default` ("Livecrafts") = the backend as before: every existing account and site is put into it on start. New sites join the workspace they are made in (sites/web-sites store put hook in `createApp`).
- Access: `canUseSite` checks the site's workspace; `canUseJob` (DORA chats with no site), `canSeeWork` (board tasks, routines); one guard in server.ts for every `/sites|/mcp|/web-sites/:id` and `/jobs/:id` address. Central DORA lists only its workspace's websites. POST /sites and /web-sites return 409 "already connected in another workspace" (it never says whose). New accounts join the creator's workspace; deleted ones leave every workspace.
- Routes `src/workspaceRoutes.ts` (`/workspaces…`, list in the file). Owners see every workspace; only an owner moves a website between workspaces.
- Web: sidebar switcher (workspaces, Workspace settings, New workspace; switching reloads), `/workspace` page (`WorkspacePage.tsx`, `workspaces.css`): Dashboards (create/rename/delete, a dropdown per website), Credentials (ServiceCard/SecretField, now exported from HostingSettings.tsx), Members, Usage. `api.ts` sends `X-Workspace`.
- Verified: `test/workspaces.ts` (11, in `npm test`; its Postgres part ran against a throwaway postgres:16 container with `LC_TEST_DATABASE_URL`), backend + web typecheck, web build, full `npm test` except the known server-chrome check 6 (blank screenshot once web/dist is built, as on staging) and the 24 suites after it pass on their own. Preview (port 8812): created a workspace (empty websites and chats), saved a masked key, made a dashboard and moved a website into it, 375 px.
- Not done: Railway Postgres service + `DATABASE_URL` + `LC_WORKSPACE_KEY` on `backend`, push/deploy, the three workspaces themselves; a real chat on a workspace's own key/subscription/Railway token; Websites page grouped by dashboard (distribution lives on /workspace); per-member dashboard visibility (members see the whole workspace).

## 2026-12-28 - Workspaces live on staging; per-workspace AI connections
- Staging (Railway livecrafts/backend) runs workspaces on Postgres service `Postgres-sl_m` (DATABASE_URL reference) with LC_WORKSPACE_KEY set. Existing `Postgres` and `dora-team-1/2/3` services are Samir's earlier node-per-team setup, untouched.
- Workspaces: "Samir" (ws_default: Staging CC, Test Bakery, smartlaboratories) and "Test environment" (ws_834bac0e3c06: Bajrang Namkeen, RealBites, rathi foods, VuZone). Samir is the only owner (sees every workspace); Kartik is a developer and Test environment admin. Dhara: account still to create.
- "Your computer" connector is per workspace (connector.ts: one Link per workspace; default token in secrets.json, others' hash in workspace credentials). A token answers only its workspace.
- Settings › AI connections: the default workspace shows DORA's page; any other workspace shows its own credentials (API keys, Your computer, Claude/Codex subscription, Railway sandbox token). Writes to /integrations/* from another workspace save provider keys / sandbox token to that workspace, everything else is 403 (global settings belong to the owner's workspace).
- 2026-12-28 later: Resources + limits + failures. Railway env `test-environment` (ebc753a4-…) created in livecrafts for Test environment's sandboxes; the project token must be made by a Railway admin (Samir's CLI got "Not Authorized" on projectTokenCreate) and pasted into Test environment › Settings › AI connections › Website sandboxes.
  - Limits: each workspace may hold `limits.sandboxes` sandboxes (default 5, LC_WORKSPACE_SANDBOXES), counted with listActive at its own Railway environment; enforced in shellSandboxProvider().create. A site's box wakes with its own workspace's provider (siteRouter.ts).
  - Browser: page slots shared fairly (browser.ts takePageSlot): alone a workspace uses all, together each gets an equal share.
  - Failures: failed chats/runs (jobs.setStatus), every log("error") (server.ts followLog) and limits reached become workspace_events (Postgres, last 300 per workspace, same title within 10 min counts up). GET /workspaces/events: owner all, admins theirs; the app polls it each minute into a "Failures" notification section (components/FailureAlerts.ts).
  - /resources (ResourcesPage.tsx, owner only, workspace menu › Resources): per-workspace sandboxes vs limit (editable), browser, AI credits, Your computer, tokens, failures; failure list.
- 2026-12-28 later still: platform-managed sandboxes (option A). A workspace without its own Railway token runs sandboxes on the platform's (secrets.shellSandboxSettings: railwayShared). Every sandbox is recorded with its workspace and environment (Postgres workspace_sandboxes); a workspace's count is its recorded ones, unrecorded ones belong to the environment's owner; gone ones are dropped. A pooled box is claimed by the workspace that takes it. Own Railway token stays optional. The empty Railway env `test-environment` is no longer needed.

- 2026-12-28 — DORA Hunyuan3D-2. Settings › MCP servers has an opt-in preset and searchable tools. Central chat allows only the built-in adapter. Generation asks before sending a chat attachment to Tencent on Hugging Face. Downloads use job permissions. After pulling staging, added GLB manifest checks, disabled-server coverage and search normalization. Verified backend and web typechecks, test/hunyuan.ts, Chrome lookup/save/test with mocked settings, and live /info discovery. No real inference or image upload. /openapi.json timed out twice. Pending a live generation and authenticated download with a permitted test image.

## 2026-12-28 - Automation tested on staging (Samir workspace); Claude CLI everywhere
- Routines on staging: Test A (report: health + links, smartlaboratories + Staging CC), Test B (standard: updates + speed, Staging CC only; Test Bakery removed), "Staging CC: AI health fix" (auto-safe, health-fix). All switched off (Run now only).
- Default model is `claudecli:sonnet` (saved setting + `LC_MODEL` on Railway `backend`): the platform OpenAI key hit its spend limit.
- Found: a sleeping sandbox site (Test Bakery) answers the router's `503 Starting…`; the pipeline's "site loads" step calls that P1 down (not fixed yet).
- Found and fixed (local, not pushed): Claude CLI sometimes writes its native `<invoke name=…><parameter …>` call instead of `<tool_call>{json}`; `parseReply` read it as the final answer, so the AI fix step ended in 18 s with 0 changes. `invokeCalls()` in claudeCli.ts; test in test/claude-cli.ts.
- smartlaboratories runs Livecrafts 1.2.3 but reports "up to date" (old plugins cannot see the feed).
- Fixed and live (252af25, 02ff380): the text parser reads `<invoke>`; native MCP mode (background routines on claudecli) runs with its own `--session-id` and resumes up to twice when the final reply only WROTE a call; prompt maps bare tool names to `mcp__livecrafts__<name>`. Verified on staging LC-16: AI fix made 1 draft change (home slide poster → optimised WebP 3596), marked 1 of 2 fixed, document latency left as server-side; no errors or failure events.

## 2026-12-29 - Setup guide for Claude Code / Codex
- Found: the backend image has no Claude or Codex CLI; every claudecli/codexcli job runs through a connected computer ("Your computer" connector), one per workspace. Samir's laptop connector serves ws_default only, so Test environment has nothing to run AI jobs. The workspace "Claude subscription" token box cannot work for chats/routines until the CLIs are in the Docker image. A `claude auth login` session expired on the laptop 2026-12-29; fixed by starting the connector with `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`). The `CLAUDE_CODE_OAUTH_TOKEN` variable on Railway `backend` is unused.
- `web/src/components/ConnectGuide.tsx` (+ `.cg*` in workspaces.css): Settings › AI connections (default workspace) and a workspace's credentials show a step-by-step guide (Claude Code / Codex, macOS-Linux / Windows, copy per step, troubleshooting, live connected state, names the workspace) and "Share setup instructions" (one text, no token, also works as a prompt for Claude Code / Codex).
- Verified: web typecheck + build; local preview at 1280 and 375 (no overflow, no console errors), Codex switch, share text. Not seen in a non-default workspace or on staging.

## 2026-12-29 - Claude Code on the backend server, token pasted in the browser
- Dockerfile installs `@anthropic-ai/claude-code` (`IS_SANDBOX=1`, the container is root).
- One token per workspace, pasted in the browser: default workspace in Settings › AI connections › "Claude Code on DORA's server" (`secrets.claudeCliToken`, `GET/PUT /integrations/claude-cli-token`); other workspaces keep Settings › Workspace › Credentials › Claude subscription.
- `claudeCli.ts`: with a token and the CLI installed, jobs run on the server; else the connected computer; else this machine. The CLI never sees `CLAUDE_CODE_OAUTH_TOKEN` from the server's environment (the Railway variable is now ignored). Status cache is per workspace. A missing token no longer shows as "CLI not found".
- Temporary: one shared server; splitting per workspace later.
