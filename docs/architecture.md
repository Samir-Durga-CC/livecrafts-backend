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
