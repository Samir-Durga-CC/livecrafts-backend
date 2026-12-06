# Notes for coding agents

## Web UI (`web/`)
- The UI uses **ui-sdk** (`@ui-sdk/react`, `@ui-sdk/core`, beta): headless, accessible behaviors (popups, menus,
  select, tabs, dialogs, typeahead, focus, drag and drop, virtual lists). Before using it, follow the ui-sdk skill in
  `web/node_modules/@ui-sdk/core/skills/ui-sdk/SKILL.md` and read `web/node_modules/@ui-sdk/react/docs/llms.txt`;
  open only the component pages you need. Import each component from its own entry (`@ui-sdk/react/select`).
- Don't hand-roll a `role="listbox|menu|dialog|tablist|switch|tree…"` element: use the ui-sdk component.
- Components are unstyled: style them with the app's CSS tokens via `data-slot` / state attributes
  (`data-open`, `data-pressed`). `@ui-sdk/core/layer.css` is imported first in `src/styles.css`.
- Design rules for Livecrafts screens: `../../context/skill.md` (workspace `context/` folder).
