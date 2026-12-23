# Changelog

Notable changes to WIX Studio MCP. Older entries are condensed from the notes that used to live at the bottom of the README.

## 2.10.4 — 2026-12-23

- Added `wix_overflow_audit`: read-only per-breakpoint overflow check that walks every section's direct children and reports off-screen components, internal horizontal overflow, page-level horizontal scroll and section heights without relying on screenshots.
- `cli.mjs`: `call wix_eval` now accepts a raw `.js`/`.mjs`/`.cjs`/`.txt` file or `--raw` code and wraps it as `{code}`; `-`/`--stdin` reads arguments from stdin; `--out <file>` / `-o <file>` writes large results to disk and prints a small `{savedTo,bytes,chars}` summary.
- Added `skill/references/bridge-recipes.md` with field-tested Doubao bridge recipes (component attach waits, text-style mirroring, `ExternalLink` mailto, per-page breakpoint variants, overflow verification and site-wide content audit) and brought `skill/scripts/text-style-mirror.js` into the repository.

## 2.10.3 — 2026-12-23

- Removed implicit site binding. Tools that need a site take `siteId` per call, so several sites can be handled in one session.
- Fixed CMS reads and writes, and read-only tools under the WorkBuddy host mode.
- CMS scanning now sends up to 10 page queries in one `CallWixSiteAPI` batch, remembers collections that reject `_id` sorting in `.state/cms-no-id-sort.json`, and checks page totals and duplicate IDs more strictly.
- `wix_set_text` and `wix_set_texts` mirror inline text styles into component-level `style.properties`, so styles survive when the editor rewrites the HTML on the next manual text edit. `wix_set_text_style` writes both inline and component-level styles.
- Added tests for parsing inline font shorthand and style mirroring.

## 2.10.2 — 2026-12-21

- Isolated channels by `WIX_AGENT`: a WorkBuddy session no longer falls back to the Doubao bridge.
- Aligned the version number between `lib/paths.mjs` and `package.json`.

## 2.10.1 — 2026-12-21

- Removed the Codex in-app browser channel. WorkBuddy IAB, the Doubao bridge and Edge/CDP remain.

## 2.10.0 — 2026-12-21

- Added WorkBuddy in-app browser support: `wix_workbuddy_iab` routes tabs and classifies browser error codes, `wix_iab_snapshot` parses visible-DOM snapshots, and `wix_iab_actions` validates and chunks `cua_execute` batches.
- Added native editing and preview checks: `wix_native_batch`, `wix_gallery_reflow`, `wix_edit_roundtrip` and `wix_preview_review`.

## 2.9.0 — 2026-12-21

- Native panel selection, gallery reflow, text edit round trips and preview review.
- Dedicated Edge became opt-in through `WIX_BROWSER_MODE=edge`.

## 2.4.0 — 2026-12-18

- The in-app browser became the default channel; dedicated Edge moved behind an explicit opt-in.

## 2.0.1 — 2026-12-15

- Added `wix_save_verify` and `wix_draft_check` for save and reload verification.
- Added `wix_section_configure`, `wix_media_batch`, `wix_batch_rich_text`, `wix_restore_patch` and `wix_order_grid_rows`.

## 2.0.0 — 2026-12-15

- Added `wix_bootstrap` to bind a process to a specific editor URL and site.
- Standardized page code paths to `public/pages/{pageId}.js`.
- Added `node cli.mjs batch jobs.json` for sequential tool calls over one connection.

## 1.9.0 — 2026-12-12

- Added the content pipeline: `wix_build_blueprint`, `wix_component_map`, `wix_native_fill`, `wix_fill_copies`, `wix_card_grid`, `wix_native_restore`, `wix_link_assets` and `wix_visual_compare`.

## 1.8.0 — 2026-12-12

- Added cross-page planning and execution with `wix_workflow_plan` and `wix_workflow_run`.

## 1.7.0 — 2026-12-12

- Added `wix_project_review` for checking an HTML reference page against text content.
- Added `wix_extract_html` for offline extraction with optional inline-script rendering.

## 1.6.0 — 2026-12-12

- Added native component, content and media tools: `wix_native_insert`, `wix_native_template`, `wix_detail_template`, `wix_seo_patch`, `wix_binding_apply` and `wix_media_batch`.

## 1.5.2

- Added the offline test script and the `npm run tools` command.

## 1.4.0

- Added multi-width layout audit: `npm run audit -- capture|compare|save-verify <config.json> [baseline.json]`.

## 1.2.1 — 2026-12-11

- First public release: 88 tools, layout and style snapshot rollback, standard repository files.
