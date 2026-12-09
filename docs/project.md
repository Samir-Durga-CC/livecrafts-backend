# Livecrafts — Project Vision & Scenarios

## 1. End Goal
Livecrafts is an **AI WordPress Agency & Client Operations Platform**. It bridges AI agents with live WordPress sites through a draft-first, verifiable, and reversible workflow—giving **clients** a safe visual editing experience inside WordPress and giving **agencies/developers** full-access automation across multiple projects and sites.

## 2. Production Positioning (Why Livecrafts vs. Generic Coding Agents)
Generic coding agents (Claude Code, Codex, Antigravity) are developer IDE tools without a WordPress UI, draft/deploy ledger, or client portal. Livecrafts provides:
- **In-page WordPress Widget + Visual Element Picker:** Non-technical users click any element/section on their site and edit via chat or voice.
- **Draft-First Change Ledger + 1-Click Revert & Deploy:** Content, builder, meta, and CSS changes stay in draft until a human deploys; live actions (plugin updates, theme file edits) run health checks with automatic rollback.
- **Multi-Project & Multi-Site Agency Operations:** Manage multiple WordPress sites, projects, requirement documents, Jira tickets, PageSpeed audits, and role-based access control from one platform.

## 3. Core Production Scenarios

### Scenario 1: Multi-Project & Multi-Page Management
- Operate across multiple client sites and projects (`src/projects.ts`, `src/accounts.ts`).
- Execute queued tasks across sites concurrently while serializing write jobs **per site** so concurrent agents never collide on a site's draft ledger or `_elementor_data`.

### Scenario 2: Edit Existing Pages, Elements, Styles & Schema
- Read any page structure (`get_page_map`), raw content (`read_post`), or post meta (`read_meta`).
- Apply builder-specific edits (`el.setting`, `el.insert`, `el.remove`, `block.*`, `divi.*`, `acf.*`), general edits (`meta.patch`, `meta.set`, `content.replace`), CSS rules (`css.rule`, `css.block`), and structured JSON-LD schema (`livecrafts/includes/schema.php`).

### Scenario 3: Full Plugin Lifecycle (Install, Activate, Update, Rollback)
- List installed plugins, available updates, and saved backups (`list_plugins`).
- Install new plugins from WordPress.org (`install_plugin`), activate/deactivate (`activate_plugin`, `deactivate_plugin`), update with pre-backup + homepage/wp-admin health check + auto-rollback (`update_plugin`), and roll back (`rollback_plugin`).

### Scenario 4: PageSpeed Audit → Fix → Before/After Comparison
- Run Lighthouse/PageSpeed (`pagespeed_report`) to capture baseline Core Web Vitals & `assistantCanFix` issues.
- Apply optimizations (images, CSS/JS, markup, caching/plugin settings), re-run PageSpeed, and generate a **Before vs. After** comparison (`pagespeed_compare`).

### Scenario 5: AI Image Design & Editing
- Generate new featured/section images (`generate_image`), edit existing screenshots/photos (`edit_image` via Google Gemini), or upload from chat/URL, then insert into posts, blocks, or Elementor widgets.

### Scenario 6: Build Complete Pages From Scratch (Document, Reference URL, Figma)
- **From Document:** Ingest PDF/DOCX/TXT requirement specs (`src/documents.ts`, `read_document`) into a structured blueprint and build the page section-by-section.
- **From Reference URL:** Scrape and screenshot external reference pages (`fetch_url`, `screenshot_url`) to extract layout, sections, color palette, typography, and copy, then recreate on WordPress.
- **From Figma:** Read Figma frame structure, design tokens, and visual exports (`read_figma`) to build matching WordPress sections/pages.

### Scenario 7: Role-Based Access Control
- **Owner / Developer:** Full-access capabilities (plugin install/activate/update/rollback, file edits, WP Abilities `run_ability`, external scraping, Figma).
- **Client:** Scoped to their assigned sites, draft-only content/style edits, daily spend limits (`src/accounts.ts`), and zero access to destructive admin or server tools.
