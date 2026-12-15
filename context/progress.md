# Livecraft backend — progress and hand-over

Read this first when you pick up work in this repo (another agent, another session, or a person). Update it at the end of
every session: what changed, what is verified, what is left. Keep it short and factual; details belong in commits.

_Last updated: 2026-12-15 (dashboard rebuild on `feat/dashboard-shell`, see "Session 2026-12-15"; before that 2026-12-13 on `staging`, see "Staging now" just below and "Session 2026-12-12"; older sections are from 2026-12-10/11)._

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
