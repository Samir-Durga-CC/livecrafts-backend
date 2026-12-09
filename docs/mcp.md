# Using Livecrafts as an MCP Server (Antigravity / Claude Code / Codex / Cursor)

Exposing Livecrafts as an MCP server lets coding agents (Antigravity, Claude Code, Cursor, Codex) use **native tool calling + their own Bash/file/image tools** alongside all Livecrafts WordPress tools.

## 1. Environment Variables
Set either a direct site target or point to your Livecrafts `LC_DATA_DIR` (uses your already-connected sites):

```bash
LC_SITE_URL=https://your-site.com
LC_WP_USER=admin
LC_WP_APP_PASSWORD="xxxx xxxx xxxx xxxx"
# Optional:
LC_ALLOW_THEME_FILES=1
FIGMA_TOKEN=figd_...
```

## 2. Run via `npm run mcp`
```json
{
  "mcpServers": {
    "livecrafts": {
      "command": "node",
      "args": [
        "--env-file-if-exists=.env",
        "--import",
        "tsx",
        "/home/samir/Documents/Livecraft/livecrafts-backend/src/mcpServer.ts",
        "--site",
        "https://your-site.com"
      ],
      "env": {
        "LC_ALLOW_THEME_FILES": "1"
      }
    }
  }
}
```

## 3. Recommended Companion MCP: Elementor MCP (One-Time Per Site)
- Elementor **4.3.0+** (with WordPress **6.8+**, HTTPS, and Atomic Editor) includes native **Elementor MCP**.
- You enable it **once per WordPress site** (not per webpage) in WordPress Admin under **Elementor → Elementor MCP** → **Enable MCP access** → copy the connection config into your AI client.
- Combined with Livecrafts MCP, external coding agents get native Elementor V4 layout creation + Livecrafts' draft ledger, plugin lifecycle (`install_plugin`, `activate_plugin`, `update_plugin`), `wp_rest_*`, `wp_option_*`, `wp_cli`, Playwright browser tools, and PageSpeed Before/After verification.
