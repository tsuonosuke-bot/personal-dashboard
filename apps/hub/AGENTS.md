共通の開発・マイグレーション・環境変数の手順は [OPERATIONS.md](../../OPERATIONS.md) を参照。

# Personal Dashboard instructions

## UI defaults

- Build compact, information-dense, mobile-first dashboard screens.
- Do not add hero sections, oversized slogans, decorative dates, or large empty introductory areas unless the user explicitly asks for them.
- Use the existing top bar for page identity and primary actions. Start the main content with useful status, counts, filters, or records.
- Keep frequent actions above the fold and make touch targets practical without making cards unnecessarily tall.
- Prefer clear hierarchy, readable contrast, and functional states over decorative copy.
- Give each dashboard route a distinct but restrained accent color; do not reuse another route's visual identity.
- The look is Personal Dashboard's own, not a copy of another product: white surfaces, neutrals tinted toward the Hub's deep green (`#245949`), thin dividers instead of boxes, small radii (4/6/10px), borderless header buttons, tabular numbers, small type no smaller than 12px. Frame something only when it must stand out (warnings, individual items to act on); sections are separated by spacing and dividers. Neutral colors, type sizes, radii and the popover shadow are tokens in `public/dashboard-shell.css` (`--text`, `--bg`, `--border`, …, the same names as Knowledge and Finance); page stylesheets alias `--paper`/`--ink`/`--muted`/`--line` to them. Write new neutral colors as these tokens, not hex values.
- Each page keeps its theme color as `--page-accent` (Hub dark green, Idea green, Projects gold, Writing plum, Habits rust, SF6 crimson, Finance blue-green, Knowledge purple). Use it only for the brand mark, the primary action and small highlights; never borrow another page's color.
- The header shows the connection badge only when something is wrong (`.source-badge.live` is hidden).
- Screens show numbers and actions only. Put explanations of how something works or what a number means in `public/help/index.html` (one section per page, opened from the header's `?` link at `/help/#<page>`), and update it when the screen's wording changes. Keep short notes that say what an action will do right before it happens (e.g. that saving creates a Google Calendar event), and short hints in empty states.
- Check both a narrow phone viewport and desktop layout after UI changes.
- Before reporting a deployment complete, verify the normal production URL and live data rather than relying only on deployment status.

## Code layout

- The home screen (`/`) is `public/hub.js` (state, loading and rendering) plus DOM-free or self-contained modules: `home-parts.js` (the `/api/hub?part=` groups and how their payloads merge; mirrors `HUB_PARTS` / `HUB_PART_LISTS` in `functions/_shared/hub.ts`, and `tests/hubParts.test.ts` checks they match), `home-focus.js` (Focus panel and its dialog), `home-settings-panel.js` (which sections are hidden), `home-sections.js`, `home-inbox.js`, `home-reunion.js`. The server builds every `/api/hub` response through `normalizeHub` in `functions/_shared/hubModel.ts`.
- The Idea screen (`/compass/`) is `public/app.js` (event wiring and boot only) plus ES modules in `public/compass/`: `state` / `constants` / `format` (shared parts), `list`, `data`, `bulk`, `route`, `project-route` and `triage-flow` (triage flow; `triage-flow` steps through the unsorted Inbox), `want-category` (the Wants categories; DOM-free like `calendar-grid`, so tests import it directly), `todos` (ToDo and Calendar), `calendar` / `calendar-grid` (the ToDo month view with drag-and-drop rescheduling; `calendar-grid` is DOM-free so tests import it directly), `edit-forms`, `drawer`. Vite bundles them into one script, so no build setting is involved. UI tests read the whole screen through `tests/compassScript.ts` instead of a single file. After adding a module, `npm run check` syntax-checks every file in `public/compass/`.
- The SF6 screen (`/sf6/`) is `public/sf6.js` with `/api/sf6` (GET all) and `/api/sf6/<situations|sequences|drills|logs|matches>` (POST / PATCH with `updatedAt` / DELETE `{ id }`; sequences save their starts and results through the `sf6_save_sequence` / `sf6_delete_sequence` RPCs) plus `GET /api/sf6/moves?character=` for frame data; the field definitions in `functions/_shared/sf6.ts` drive validation and column mapping. `public/sf6-plan.js` and `public/sf6-frames.js` are DOM-free so tests import them directly. Frame data is loaded per character with `scripts/sf6-moves-sql.mjs`; the official data itself is never committed.

## Pitfalls

- A new browser module that tests import needs a sibling `X.d.ts` and an entry in `tsconfig.client.json` `files`; otherwise `npm run typecheck` fails with TS7016.
- Several UI tests (`tests/hub-ui.test.ts`, `tests/homePriority.test.ts`, …) read `public/hub.js` as text and match regexes against it. Renaming a function, moving a block into a module or changing a selector can break them even when the page works; update the regex together with the code and keep the asserted behavior.
- Regenerate dark CSS only with `npm run theme` (it passes every stylesheet at once). Running `build-dark-theme.mjs` on a single file drops the shared aliases from the other generated files.
- To see a page without production login, run `npm run dev:mock` (see README "モックで画面確認"). The mock builds `/api/hub` with the real `normalizeHub` / `pickHubPart`, so a shape change in the server shows up in the mock too; other APIs answer 501 until `dev/mockApi.ts` handles them.

## Dark mode

- `public/static/theme.js` loads before every stylesheet and sets `data-theme="light|dark"` on `<html>` from the saved choice (`dashboard-theme` in localStorage: 自動/ライト/ダーク) or the OS setting. Knowledge and Finance ship the same script, so the choice is shared under the Hub origin.
- Author light CSS only. After editing any stylesheet, run `npm run theme` to regenerate the matching `*.dark.css`; `tests/darkTheme.test.ts` fails when a generated file is stale. Never edit `*.dark.css` by hand.
- A new page must load `/theme.js` before its stylesheets, link `X.dark.css` right after each `X.css`, and include the `select[data-theme-select]` switcher.

## Page header and tab bar

- Every page uses the shared `.dashboard-header` from `public/dashboard-shell.css` (brand mark, page name, ← Hub, page switcher, refresh, primary action). Keep the switcher links in this order on every page: Idea, Projects, Writing, SF6, Finance, Knowledge, 接続状態. Habits was retired in 2026-11 (#363): `/habits/` only shows a notice and is not linked from anywhere; its tables and APIs stay until a later Issue decides.
- The Hub home has no page switcher: its app row (below Today) lists the same destinations in the same order, and the theme select sits in the ⚙ settings dialog. Exports live on `/status/`. `tests/hub-ui.test.ts` checks that the app row, the switcher and the tab bar offer the same destinations.
- At 680px and below the header hides ← Hub and the switcher; `public/static/tabbar.js` draws the bottom tab bar instead. Load it on every page with `<script src="/tabbar.js" data-page="<id>" defer></script>`.
- `tabbar.js` and the `/* tabbar:start */ … /* tabbar:end */` CSS block are shared verbatim with Knowledge and Finance; change all three copies together (`tests/hub-ui.test.ts` checks they match).
- Fixed-position toasts add `var(--tabbar-space, 0px)` to their bottom offset so they stay above the tab bar.
