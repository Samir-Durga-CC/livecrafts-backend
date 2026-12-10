# Livecrafts Complete Project Goal & Open-Source Harness Evaluation

## 1. Complete Project Goal
Build a **full-access autonomous WordPress AI Coding Agent** (matching Claude Code / Antigravity capabilities) that operates any connected WordPress site safely or autonomously via:
- **Multi-Modal LLM Brain (API-first in production, CLI-optional locally):**
  - Chat & Coding reasoning (`claude-opus`, `claude-sonnet`, `gpt-5.5`, or `claudecli:` via local connector)
  - Vision (reading UI screenshots, design mockups, Figma frames, visual regression checks)
  - Realtime Voice (`gpt-realtime` / WebRTC + tool-calling handoff)
  - Image & Mockup Generation (Gemini/OpenAI + zero-key Chromium studio mockups via `create_mockup`)
- **Complete WordPress & Infrastructure Control Plane:**
  - **WordPress Application Password + WP REST API (`wp_rest_read`, `wp_rest_write`, `create_page`, `create_blog_post`, `make_change`)** — create, edit, and publish pages/posts/CPTs/menus/meta directly
  - **WordPress Plugin & Options Lifecycle (`install_plugin`, `activate_plugin`, `deactivate_plugin`, `update_plugin`, `rollback_plugin`, `wp_option_get`, `wp_option_set`)**
  - **Live Code & Server Access (`edit_file`, `create_file`, `run_command`, `wp_cli`, Hostinger API `hostinger_execute`)**
  - **Real Browser Automation (Playwright / CDP)** — scrape any reference URL (`fetch_url`, `screenshot_url`), drive `wp-admin` live with visible clicks (`browser_open`, `browser_click`, `browser_fill`, `browser_scroll`, `browser_viewport`), and run desktop/tablet/mobile visual + PageSpeed Before/After audits
  - **Concurrent Subagents & Role-Based Governance** — fan out parallel research/audits (`parallel_subagents`) while keeping `client` accounts draft-only and unlocking full autonomous control for `owner` accounts.

---

## 2. Browser Control: Local Testing vs Production Server (Is Local Connector Mandatory?)
**No — the local `livecrafts-connector.mjs` is strictly optional.**

| Environment | How LLM Runs | How Playwright / Chrome Runs | Local Connector Needed? |
| :--- | :--- | :--- | :--- |
| **Local dev (`npm start` on your PC)** | Claude Pro CLI or OpenAI/Anthropic API | Local `/usr/bin/google-chrome` via Playwright directly | **No** |
| **Hostinger Shared Hosting (current staging)** | Local Claude Pro CLI (or API keys) | Shared LiteSpeed has no Chrome & blocks `127.0.0.1` CDP loops -> falls back over WS RPC (`browser_cmd`) | **Only on browser-less shared hosting** |
| **Production (VPS / Docker / Railway / Fly.io)** | OpenAI / Anthropic / Gemini API keys | Headless Chromium inside container (`playwright`) or managed CDP (`LC_BROWSER_WS_ENDPOINT` e.g. Browserbase/Steel) | **No (100% cloud-autonomous)** |

In `src/browser.ts` (`launch()`), local/container Chromium or `LC_BROWSER_WS_ENDPOINT` always runs first; the connector RPC fallback only runs when no local browser exists on the server.

---

## 3. Open-Source Agent Harness Comparison (2-Day Ship Target)

| Criteria | **OpenCode** (`anomalyco/opencode`) | **OpenHands** (`All-Hands-AI/OpenHands`) | **Goose** (`block/goose`) | **Current Livecrafts Harness** (`ToolLoopAgent` + `/mcp/:siteId`) |
| :--- | :--- | :--- | :--- | :--- |
| **License & Core Stack** | **MIT** · TypeScript / Bun | MIT · Python backend + React frontend | Apache-2.0 · Rust core | Custom TypeScript + Vercel AI SDK (`ai`) + Playwright + MCP SDK |
| **Setup Time** | **Minutes** (single binary + `@opencode-ai/sdk` HTTP server + SSE) | Hours (heavy Docker sandbox orchestrator) | Hours (Rust desktop/CLI runtime; custom UI embedding harder) | **Already live & deployed** in `livecrafts-backend` |
| **Built-in CLI + Tools** | Built-in Bash/shell, Edit, Read, Glob, Grep, LSP | Built-in Docker bash & file editor | Built-in Developer shell & filesystem extensions | `run_command`, `wp_cli`, `edit_file`, `create_file` across WP paths |
| **MCP Support** | **Native MCP** (stdio + Streamable HTTP) | Native MCP inside agent runtime | Built natively around MCP + MCP Apps UI | **Already exposes `ALL /mcp/:siteId`** (Streamable HTTP MCP server!) |
| **Browser Control** | Native `@playwright/mcp` integration | Built-in sandbox browser | MCP Playwright extension | Built-in `browser.ts` + connector WS RPC (`browser_cmd`) + Workbench iframe |
| **Subagents & Parallelism** | Built-in primary (`build`/`plan`) + async subagents (`@general`) | Agent Canvas multi-agent orchestrator (heavier Docker footprint) | Subagent extensions | Built-in `runSubagentTask` / `runSubagentsBatch` (`spawn_subagent` / `parallel_subagents`) |
| **Multi-Modal & Realtime Voice** | Text + Vision via API keys (`75+` providers) — **no built-in WebRTC voice** | Text + Vision — **no built-in WebRTC voice** | Text + Vision — no WebRTC voice widget | Already has **Realtime Voice (`gpt-realtime`), Image/Mockup Gen, Figma, PageSpeed, Draft Ledger** |

### Verdict for Shipping in 2 Days
1. **Fastest 2-Day Path (Recommended):** Keep your Livecrafts UI, WordPress plugin, Realtime Voice, Draft/Revert Ledger, Figma/PageSpeed tools, AND your existing **`ALL /mcp/:siteId` StreamableHTTP MCP Server** — and swap/attach **`anomalyco/opencode`** (`opencode serve` headless TypeScript HTTP server + `@opencode-ai/sdk`) as your swappable execution engine (`provider: opencode` alongside `claudecli:` / OpenAI / Anthropic)!
   - Why **OpenCode + Livecrafts MCP (`/mcp/:siteId`)** wins in < 2 days:
     - OpenCode is **MIT-licensed TypeScript** and runs as a headless HTTP+SSE server (`@opencode-ai/sdk`), giving you hardened **compaction, error recovery, native CLI/bash, subagents, multi-provider API routing (OpenAI/Anthropic/Gemini/OpenRouter), and Playwright MCP** out of the box without maintaining a custom loop.
     - Connecting OpenCode to Livecrafts requires **zero WordPress tool rewrites**: point OpenCode's MCP config at `https://<your-livecrafts-host>/mcp/:siteId` (already built in `src/server.ts` & `src/mcpServer.ts`!) plus `@playwright/mcp` on the VPS/container.
2. **If staying pure API in production with zero swap right now:** Deploying `livecrafts-backend` as-is onto a $5–$10/mo Docker VPS (or Railway/Render) with Chromium preinstalled + OpenAI/Anthropic keys + **Full-Access Mode ON (`LC_FULL_ACCESS=1` or UI Unlock)** already gives you server-side Playwright browser control, subagents, WP REST/WP-CLI, URL scraping, image generation, and Realtime Voice with zero connector dependency.
