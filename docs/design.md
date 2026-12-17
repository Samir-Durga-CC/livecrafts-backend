# Livecrafts — Agent Harness Design Principles

For the frontend layout, controls, and interaction details, see [Workspace design notes](workspace-ui.md).

## 1. Core Harness Rules
1. **Minimize Forced Ceremony:** Do not force 5–6 `load_skill` calls before every edit. Keep core builder/editing rules concise in the system prompt and load specialized skills (`wp-block-development`, `wp-performance`, `wp-abilities-api`, etc.) only when the task genuinely enters that domain.
2. **General Power Tools + Typed Safety:** Combine universal primitives (`meta.patch`, `content.replace`, `fetch_url`, `screenshot_url`, `read_document`, `read_figma`) with typed, audited WordPress mutations (`make_change`, `create_page`, `install_plugin`, `update_plugin`) so every write is logged, validated, and reversible where possible.
3. **Verify Before Claiming Success:**
   - Content/style edits run through `Verifier` (`src/verify.ts`) + `screenshot_page`.
   - Plugin installs/updates/activations run a live homepage + `wp-admin` health check and auto-restore on failure.
   - PageSpeed optimizations follow **Baseline → Fix → Re-audit → Compare** (`pagespeed_report` + `pagespeed_compare`).

## 2. Security & Access Control Boundaries
- **Role Gating (`src/accounts.ts`):**
  - `owner` and `developer`: Full-access tools enabled (plugin lifecycle, theme/file writes when configured, `run_ability`, external URL/Figma/document tools).
  - `client`: Restricted to their own sites, draft-only changes, and safe read/design tools. Plugin install/update/rollback, file writes, and live `run_ability` are withheld.
- **SSRF Protection:** `fetch_url` and `screenshot_url` block `localhost`, loopback (`127.0.0.1`, `::1`), link-local (`169.254.x.x`), and private RFC1918 networks.
- **Approval Modes:** Respects `every`, `request` (plan approval), and `auto` modes via `APPROVAL_REQUIRED` in `src/tools.ts`.

## 3. Compatibility & Resilience
- **PHP Extension Safety (`livecrafts-plugin`):** Never assume optional PHP extensions (`mbstring`, `dom`) are installed without a `function_exists()` / `class_exists()` guard or fallback (e.g., `livecrafts_substr()` in `universal.php`).
- **Per-Site Serialization:** One active job per `siteId` in `src/jobs.ts` prevents race conditions when running multi-site task queues.
