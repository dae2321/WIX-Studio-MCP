# WIX Studio MCP

An MCP server for the Wix Studio editor. It connects to a browser you are already signed in to and calls the editor's internal `documentServices` API, so an agent can read and change real pages, sections, components, responsive layout, breakpoints, CSS and Velo code. The official Wix MCP is aggregated into the same process.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org)
[![Version](https://img.shields.io/badge/version-2.10.3-blue.svg)](CHANGELOG.md)
[![Tools](https://img.shields.io/badge/tools-151-informational.svg)](skill/references/tool-catalog.md)

[![WIX Studio MCP](docs/preview.png)](https://dae2321.github.io/WIX-Studio-MCP/)

## Why this exists

Wix's official MCP can read and write CMS collections, stores and media. It has no tools for page structure, layout or CSS. The Studio editor can change all of that, but it exposes no public API.

Inside the editor, the UI itself calls `window.documentServices` in the render frame. This project attaches to that frame and calls the same interface. Reads and writes are structured calls rather than screen scraping, and the official Wix MCP tools are registered alongside the editor tools.

## Browser channels

The channel is chosen by `WIX_AGENT`. One MCP process uses one channel at a time.

| Channel | How to select | Transport | Notes |
|---|---|---|---|
| WorkBuddy in-app browser | `WIX_AGENT=workbuddy` | Host `mcp__browser__*` tools | No CDP, no arbitrary JS eval. The server does routing, visible-DOM parsing and `cua_execute` batch validation; layout/style tools that need `ds` are unavailable. |
| Doubao in-app bridge | `WIX_AGENT=doubao` | Injected client + `127.0.0.1:9399` | The editor tab runs a small injected client that long-polls the local bridge. |
| Dedicated Edge / CDP | default (or `WIX_BROWSER_MODE=edge`) | Chrome DevTools Protocol, `127.0.0.1:9222` | Full tool set. `start-edge.ps1` launches Edge with a separate profile and remote debugging enabled. |

`WIX_BROWSER_MODE` only selects `edge` / `cdp` / `embedded` inside the Edge family. It cannot move a WorkBuddy or Doubao session to another browser.

In WorkBuddy mode the tools that do not depend on `ds` still work: `wix_workbuddy_iab`, `wix_iab_snapshot`, `wix_iab_actions`, `wix_native_batch`, `wix_validate_rich_text`, `wix_responsive_review({changes})`, `wix_cms_*`, `wix_media_batch` and `wix_official_*`.

## Requirements

- Node.js 18 or newer
- A Wix account with access to a Studio editor
- A browser signed in to Wix (which browser depends on the channel)
- An MCP client (Trae, Claude Desktop, Cursor, WorkBuddy, or any stdio MCP client)

## Install

```bash
git clone https://github.com/dae2321/WIX-Studio-MCP.git
cd WIX-Studio-MCP/mcp
npm install
```

## MCP client configuration

Default channel (dedicated Edge over CDP):

```json
{
  "mcpServers": {
    "wix-studio": {
      "command": "node",
      "args": ["D:/path/to/WIX-Studio-MCP/mcp/server.js"]
    }
  }
}
```

WorkBuddy in-app browser:

```json
{
  "mcpServers": {
    "wix-studio": {
      "command": "node",
      "args": ["D:/path/to/WIX-Studio-MCP/mcp/server.js"],
      "env": { "WIX_AGENT": "workbuddy" }
    }
  }
}
```

For Doubao, use `"WIX_AGENT": "doubao"` instead. Restart the MCP process after changing the environment.

### Starting Edge (CDP channel only)

If you use the default Edge channel, start Edge with remote debugging and sign in to Wix once:

```powershell
.\start-edge.ps1
```

The script starts Edge with `--remote-debugging-port=9222` and a dedicated profile. To open a specific editor on launch:

```powershell
$env:WIX_EDITOR_URL = "https://<site>.editor.wix.com/studio/<pageId>?metaSiteId=<siteId>"
.\start-edge.ps1
```

You can also start it without a URL, sign in manually, open the Studio editor, and let `wix_sites` discover the open tab.

## Verify the connection

Call `wix_browser_status` and check the fields it returns:

- **WorkBuddy**: `agent:"workbuddy"`, `mode:"iab"`, `channel:"workbuddy-iab"`, `hostBrowser.transport:"mcp__browser__*"`. `connected:false` is expected here — it only means this process does not connect to a separate browser. Follow [skill/references/workbuddy-iab.md](skill/references/workbuddy-iab.md).
- **Doubao bridge**: `agent:"doubao"`, `mode:"inapp"`, `channel:"builtin-bridge"`, `inappBridge.hasClient:true`.
- **Edge / CDP**: `mode:"edge"`, `channel:"cdp"`, `connected:true`. If it is not connected, call `wix_start_here({startEdge:true})`.
- **Embedded endpoint**: `mode:"embedded"`, `connected:true`, `embeddedAvailable:true` (only inside the Edge family, when `WIX_EMBEDDED_CDP_URL` is set).

## Configuration

### Channel selection order

| Order | Condition | Mode |
|---|---|---|
| 1 | `WIX_AGENT=workbuddy` (also `workbuddy-ai`) | `iab` — host browser, `mcp__browser__*` |
| 2 | `WIX_AGENT=doubao` (also `doubao-work`) | `inapp` — local bridge on `127.0.0.1:9399` |
| 3 | `WIX_BROWSER_MODE=edge\|cdp\|embedded` | Forced mode inside the Edge family (ignored for 1 and 2) |
| 4 | `WIX_EMBEDDED_CDP_URL` is set | `embedded` — client-authorized local endpoint |
| 5 | Default CDP URL is `127.0.0.1:9222` | `edge` — dedicated Edge, started only with `startEdge:true` or `WIX_AUTO_EDGE=1` |
| 6 | Anything else | `cdp` — whatever `WIX_CDP_URL` points to |

### Editor URL

The editor URL is never hardcoded. It is resolved in this order:

1. `WIX_EDITOR_URL` environment variable
2. `editorUrl` in `.state/config.json` (written by `wix_set_config`)
3. An already open editor tab, discovered by `wix_sites`

Apart from the default editor URL in CDP mode, tools do not bind the process to a single site. Each call carries its own `siteId` where needed (`wix_cms_*`, `wix_media_batch`, `wix_official_call`, and others), so multiple sites can be handled in one session.

### CDP URL

`embedded` mode uses `WIX_EMBEDDED_CDP_URL`. Other modes resolve `WIX_CDP_URL` → `cfg.cdpUrl` → `http://127.0.0.1:9222`.

### Official Wix MCP (OAuth)

The official endpoint is `https://mcp.wix.com/mcp`. It supports dynamic client registration, so the OAuth flow is handled in-process:

```powershell
cd mcp
npm run login
```

The scope must be `offline_access wix:account`. Requesting only `offline_access` is rejected with `Authorization rejected`.

Once authorized, these tools are available: `wix_auth_status`, `wix_auth_login`, `wix_auth_logout`, `wix_official_tools`, `wix_official_call`.

If the in-process login reports `fetch failed`, run `node oauth-login.mjs` instead. It reuses the signed-in Edge profile, clicks Allow automatically, and writes the token to the same `.state/wix-oauth.json`; no MCP restart is needed.

## Safety

### Layout and style writes have no undo

`ds.responsiveLayout.update` and `ds.components.style.update` do not enter the undo stack. After the call, `ds.history.canUndo()` still returns `false`. The editor's manual drag handles can be undone with Ctrl+Z; writes made through the MCP cannot.

Write tools therefore save the previous state to `.state/layout-backups/` first and return `backupFile`:

| Kind | Tools |
|---|---|
| `layout` | `wix_update_responsive_layout`, `wix_set_section_visible`, `wix_insert_section_after`, `wix_reorder_sections`, `wix_reindex_rows`, `wix_move_component`, `wix_delete_component` |
| `style` | `wix_set_component_style`, `wix_set_text_style`, `wix_set_button_style` |
| `style+design` | `wix_set_section_background` |
| `theme` | `wix_set_theme_color` |
| `pageBg` | `wix_set_page_background` |

Restore with `wix_layout_restore`:

```
wix_layout_restore({})                        # list snapshots
wix_layout_restore({ backup, dryRun: true })  # compare only
wix_layout_restore({ backup })                # restore
wix_layout_restore({ backup, componentId })   # restore one component
```

Snapshots contain layout and style only, not content or the component tree. A deleted component cannot be restored from a snapshot, so prefer `wix_set_section_visible` to hide a section before deleting it.

### Code write guard

`wix_css_set`, `wix_write_code` and `wix_code_apply` back up the previous file to `.state/code-backups`. A write that would shrink the file by more than 50% is refused unless `force=true`. `wix_code_restore` compares the backup with the current file and refuses to restore a backup that is less than half the current size.

### Publish preflight

`wix_publish` runs six checks by default and blocks publishing if any of them fail (`force=true` overrides):

| Check | Meaning |
|---|---|
| `hidden_section` | A section is hidden |
| `zero_height` | A section has zero height |
| `text_overlap` | Text elements actually overlap |
| `typography_drift` | Font size or color drifted from baseline (0.6px tolerance on size, exact match on color) |
| `canvas_mismatch` | Canvas width is not 1485 |
| `height_drift` | Section height differs from baseline |

Page and component deletion require `confirm=true`.

## Tools

The server registers 151 tools. Run `node mcp/cli.mjs list` to see them in the installed package, or `node mcp/cli.mjs schema <tool>` for parameters.

| Area | Tools |
|---|---|
| Channel, connection and status | 18 |
| Pages | 7 |
| Components and text | 14 |
| Sections and structure | 7 |
| Layout and breakpoints | 8 |
| Styles, theme and menu | 11 |
| Code and `global.css` | 16 |
| Audit, measurement and baselines | 12 |
| Save, rollback and publish | 6 |
| Screenshots and UI actions | 12 |
| Official channel and auth | 5 |
| CMS | 10 |
| Content pipeline and native batch | 24 |
| Escape hatch (`wix_eval`) | 1 |
| **Total** | **151** |

The full catalog with per-tool notes and channel markers is in [skill/references/tool-catalog.md](skill/references/tool-catalog.md). The tool matrix and hard rules are in [skill/SKILL.md](skill/SKILL.md).

## Known limitations

- **Built on Studio 1 sites.** The editor channel was developed and tested against Studio 1 (`editorType=STUDIO`). Wix's official Studio Two remote-dev-machine flow does not apply to existing Studio 1 sites, and the editor channel has not been tested on Studio Two.
- **No headless mode.** There is no server-side credential. The server attaches to a browser you have already signed in to, so it cannot run on a CI runner or serverless host.
- **Layout snapshots are not full backups.** They cover layout and style, not content or the component tree.
- **Official tools need their own setup.** OAuth is separate, and business APIs depend on the apps installed on the site. For example, `stores-reader/v1/products` returns 401 when Wix Stores is not installed.
- **Some Wix REST endpoints do not exist.** `GET /site-pages/v1/pages` returns 404; use `site-list/v2/sites/query` or the editor channel instead. CMS item queries must be `POST /wix-data/v2/items/query`; `GET` returns 404.
- **`global.css` is compiled, not served as-is.** Component ids get a `wixui-` prefix, so `#comp-xxx` selectors do not match. Layout properties (`margin`, `padding`, `display`, `width`, `height`) are stripped. Adjacent sibling selectors are dropped. Use structural selectors such as `main > section:has(h1):has(h2)` and put layout changes through `responsiveLayout.update`.
- **Injecting a `<style>` tag does nothing.** CSS must be written to the file, flushed, and refreshed through `ds.customCSS.refresh()`. See `wix_css_set`.
- **Coordinates must be document-absolute.** `getBoundingClientRect()` returns viewport coordinates; add `scrollX` / `scrollY` before comparing positions across scroll states.
- **Section order is `gridArea.rowStart`.** Duplicated sections inherit the source row and overlap until reindexed with `wix_insert_section_after`, `wix_reorder_sections` or `wix_reindex_rows`.
- **Canvas width changes every measurement.** A section can be 235px tall at a 1485 canvas and 640px at 1265. Call `wix_set_canvas({ canvasWidth: 1485 })` before comparing. Switching breakpoints requires clicking the top-bar buttons; `deviceType.set` does not change the canvas width.
- **Publishing usually closes the editor tab.** Call `wix_reopen_editor` before continuing.
- **SDK transport cannot be retried in place.** `StreamableHTTPClientTransport` throws `already started` or `ECONNRESET` if reused, so every retry rebuilds the client and transport.

More field-tested details are in [skill/references/compat-cheatsheet.md](skill/references/compat-cheatsheet.md).

## Tests

Offline checks (no browser or site required):

```powershell
cd mcp
npm test
```

`npm test` runs the offline test suites, verifies every `wix_*` tool mentioned in the docs exists in source, checks the tool catalog covers all tools, and prints the tool list.

Live checks run against an isolated test site. `test:live` needs `WIX_TEST_SITE_ID` and a matching `WIX_EDITOR_URL`:

```powershell
npm run test:snapshot   # snapshot/restore round trip
npm run test:eng        # logging, instrumentation, tool count
npm run test:log        # log output only
npm run test:retry      # retry and backoff against a bad endpoint
npm run test:live       # full live self-test
```

Other scripts: `npm run test:style`, `npm run test:canvas`, `npm run test:production-browser`, `npm run audit`.

## Repository layout

```
WIX-Studio-MCP/
├─ README.md
├─ CHANGELOG.md
├─ CONTRIBUTING.md
├─ LICENSE
├─ docs/                  # GitHub Pages landing page (index.html, og.png, preview.png)
├─ .github/               # issue templates and Pages workflow
├─ mcp/
│  ├─ server.js           # editor-channel tool definitions
│  ├─ cli.mjs             # list / schema / batch CLI
│  ├─ oauth-login.mjs     # out-of-process OAuth helper
│  ├─ start-edge.ps1      # launch Edge with remote debugging
│  ├─ lib/                # channels, CMS, official MCP, review, workflow, guards
│  ├─ tests/              # offline tests and live self-tests
│  └─ selftest-*.mjs      # logging / retry / instrumentation checks
└─ skill/
   ├─ SKILL.md            # tool matrix and operating rules
   ├─ scripts/            # site-builder scripts (wixcdp, wixbuild, wixsite, ...)
   └─ references/         # tool catalog and field notes
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). In short: `server.js` holds tool definitions, shared logic lives in `lib/`, every write tool must leave a snapshot, and no site IDs or tokens go into the repository.

## License

[MIT](LICENSE)
