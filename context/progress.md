# Livecraft backend — progress and hand-over

Read this first when you pick up work in this repo (another agent, another session, or a person). Update it at the end of
every session: what changed, what is verified, what is left. Keep it short and factual; details belong in commits.

_Last updated: 2026-12-10 (branch `feat/opencode-adapter`, commit `cdb77c6`)._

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

## Gotchas

- Worktrees: this work lives in `.claude/worktrees/phase1-safety`. `node_modules` and `web/node_modules` are
  **symlinks to the main checkout's**. Installing a package here changes the main checkout's `node_modules` too
  (`@opencode-ai/sdk` is now there, unlisted in main's `package.json` until merged).
- The git stash is shared between worktrees: never use bare `git stash` / `git stash pop`.
- Tests set `LC_VERIFY_CHANGES=0` (no browser checks), so a change in tests shows verification `not_run`.
- Commit or push only when Samir asks. End commit messages with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Samir is new to WordPress (background: React/Python): explain WordPress by translating it into those terms.
