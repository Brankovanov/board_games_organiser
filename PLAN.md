# Board Game Catalogue: Implementation Plan

## 1. Goal and scope

A lightweight, locally installed Windows desktop app for cataloguing board games.
Autocomplete is powered by BoardGameGeek (BGG) data. The collection is stored locally.

**In scope:** add/remove/filter games, instant autocomplete, details fetched on add,
Windows installer, offline use after the first data import.
**Out of scope (v1):** accounts, cloud sync, mobile, multi-user, BGG collection import.

## 2. Decisions and assumptions

| # | Decision | Rationale | Status |
|---|----------|-----------|--------|
| D1 | Electron shell around a local Node HTTP server | Reuses working server and UI; real installer | Decided |
| D2 | Zero runtime deps in server and UI (Electron and builder are dev deps only) | Small, auditable, easy for agents to reason about | Decided |
| D3 | Autocomplete from a local index built from the BGG CSV rank dump | BGG throttles to ~1 request / 5 s | Assumed, confirm |
| D4 | Live BGG search kept as a fallback, behind a throttled queue | Covers games missing from the dump | Assumed |
| D5 | `/thing` called only when a game is added | Rare, easy to throttle | Decided |
| D6 | Storage: JSON files in `%APPDATA%\Board Game Catalogue\data` | Simple; revisit if >5k games | Decided |
| D7 | No `www.` host for BGG calls | Docs say it can break authorization | Decided |

**Open questions (VERIFY before Phase 3; the BGG dump workflow is parked by the user and comes last):**
- Does downloading `https://boardgamegeek.com/data_dumps/bg_ranks` require login? Yes (user-confirmed). The Terms of Service (read by the user, 2026-12-14) restrict automated access: no "robots" or "spiders", no request volume beyond what a human browser could produce, and no downloading or modifying the site "except with express written consent". Default: the user downloads the dump in their browser and imports it in-app. Automated download, even with an API token, needs BGG's written permission. Do not build a web-login form, and do not circumvent login (AGENTS.md rule 8).
- What are the exact CSV columns? (Expected, VERIFY: `id,name,yearpublished,rank,bayesaverage,average,usersrated,is_expansion,...`)
- Is a registered application token required for `/xmlapi2`, and in what header format?
- Read the XML API Terms of Use (caching, display, attribution, commercial use).

## 3. Architecture

```
Electron main (main.js)
  ├─ sets DATA_DIR, starts server on 127.0.0.1:<random port>
  └─ BrowserWindow → http://127.0.0.1:<port>

server (Node http, ESM)
  ├─ routes:    /api/search  /api/thing  /api/games  /api/index/*  static files
  ├─ search:    local index (primary) → live BGG (fallback)
  ├─ bggClient: serial queue, 5 s gap, retry on 429/500/503, cache
  └─ store:     games.json, token.txt, index/bgg-index.json (all in DATA_DIR)

UI (public/, vanilla JS modules)
  └─ autocomplete combobox, collection grid, filter, toasts
```

Target layout after refactor:

```
main.js
server.js              # wiring only: createHandler + start()
src/
  config.js            # DATA_DIR, paths, constants
  http.js              # send(), readBody(), router, security guards
  bggClient.js         # queue, retry, cache, token
  searchIndex.js       # CSV parse, normalise, build, query
  store.js             # games.json read/write (atomic)
  xml.js               # minimal server-side XML extraction for /thing
public/                # index.html, style.css, app.js (split into modules as it grows)
test/                  # node:test files + fixtures
PLAN.md
README.md
AGENTS.md
docs/UPSTREAM.md
docs/SMOKE.md
```

## 4. Data model and API contracts

**Game** (stored in `games.json`, array, newest first):
```json
{ "id": "13", "name": "CATAN", "year": "1995", "image": "https://...",
  "minPlayers": "3", "maxPlayers": "4", "playTime": "120",
  "addedAt": "2026-12-14T10:00:00.000Z" }
```
`id` is always a **string** of digits. Unknown fields are omitted, never `"undefined"`.

Optional fields added for manual games and edits:
- `"source": "manual"` marks a game that is not from BGG. Manual ids start at `9000000001` and count up from the highest manual id. Records without `source` are BGG games.
- `"edited": {field: value | null}` on a BGG game holds the user's overrides. The base BGG fields are kept. A `null` value hides that field.
- `"list": "collection" | "wishlist"` says which built-in tab the game is in. A game is in exactly one of them.
- `"lists": ["<12 hex chars>", ...]` holds the ids of the user's custom lists. A game can be in any number of them, and a custom list can hold any game. A list id is removed from every game when the list is deleted.

Custom lists are stored in `DATA_DIR/lists.json` as `[{id, name}]`. Names are 1–50 characters, unique ignoring case, and may not be `collection` or `wish list`.

Migration: none needed. A missing `list` means `collection`. A missing `lists` means no custom lists. Existing records keep their meaning. `list` and `lists` are never stored in `edited`.

**Endpoints**

| Method | Path | Behaviour |
|--------|------|-----------|
| GET | `/api/search?q=` | JSON `[{id,name,year,rank,source}]`, max 8. `source` is `index` or `live`. 400 if `q` < 2 chars. `&live=1` queries BGG directly; only sent on explicit user action. 204 if a newer live search superseded this one |
| GET | `/api/thing?id=` | Normalised JSON game details (server parses the XML). 400 if id isn't digits |
| GET | `/api/games` | Collection array |
| POST | `/api/games` | Body = Game, optional `list`. 201 on create, 200 if it already exists (idempotent). With `"source": "manual"` it adds a manual game with a new id (201) |
| PATCH | `/api/games?id=` | Body = changed fields. `null` or `''` clears a field. `{"reset": true}` drops a BGG game's `edited` overrides (400 for manual games). 200 with the game. 404 if unknown, 400 if id isn't digits or name is cleared |
| DELETE | `/api/games?id=` | 204, whether or not the game existed (idempotent). 400 if id isn't digits |
| GET | `/api/lists` | Custom lists array `[{id,name}]` |
| POST | `/api/lists` | Body `{name}`. 201 with the list. 400 if the name is empty, too long, reserved, or already used |
| PATCH | `/api/lists?id=` | Body `{name}` renames the list. 200. 404 if unknown, 400 if the name is invalid |
| DELETE | `/api/lists?id=` | 204, whether or not the list existed (idempotent). Removes the id from every game's `lists`. Games are kept |
| GET | `/api/index/status` | `{ready, count, builtAt}` |
| POST | `/api/index/import` | Body = raw CSV text, `Content-Type: text/csv` (400 otherwise, 413 over 50 MB). Builds the index. Returns `{count, builtAt}` |

Moving XML parsing to the server means the UI never touches BGG's XML format, so an upstream change only affects `src/xml.js`.
Error shape everywhere: `{ "error": "message", "code": "BGG_BUSY" }`.

## 5. Phases

Each phase ends in a working app and a commit. Do them in order.

### Phase 0: Verify upstream (0.5 day)
- [ ] Resolve the VERIFY items in section 2 and record answers in `docs/UPSTREAM.md`.
- [ ] Save a sample of the CSV (first 50 rows) and a real `/search` and `/thing` XML response under `test/fixtures/`.

**Done when:** fixtures exist and the open questions are answered.

### Phase 1: Baseline and refactor (1 day)
- [x] Create the section 3 layout for the files Phase 1 needs. `bggClient.js`, `searchIndex.js`, `xml.js` come with Phases 2–3, and `main.js` with Electron in Phase 4.
- [x] `config.js`: `DATA_DIR` from env. Production default `%APPDATA%\Board Game Catalogue\data` (D6); dev sets `DATA_DIR=./tmp-data`. Never resolve data relative to the working or install directory.
- [x] `store.js`: atomic writes (write temp file, then rename); serialise writes with a promise chain to avoid lost updates.
- [x] Make `POST /api/games` idempotent and add `addedAt`.
- [x] Add `node:test` setup and tests for `store.js` and the route handler (use `start(0)` and `fetch`).

**Done when:** `npm test` passes and `npm start` behaves as before.

### Phase 2: Upstream client and security (1 day)
- [x] `bggClient.js`: serial queue, 5000 ms gap (configurable), up to 3 attempts on 429/500/503 with backoff, cache with TTL (1 h for `/thing`), token read from env or `DATA_DIR/token.txt` per call.
- [x] Surface `BGG_BUSY` and `BGG_AUTH` (401/403) as distinct errors; the UI shows a specific message. (Server and UI done in Phase 5.)
- [x] Server hardening: reject requests whose `Host` isn't `127.0.0.1:<port>`/`localhost:<port>` (DNS rebinding); require `Content-Type: application/json` on POST; reject cross-origin `Origin` on mutating calls; cap request body at 64 KB (CSV import: 50 MB).
- [x] `xml.js` and `/api/thing` returning normalised JSON; unit tests against fixtures. (Fixture is hand-written and still needs a real capture, see Phase 0.)

**Done when:** a burst of 10 parallel `/api/thing` calls results in spaced upstream calls (tested with a fake `fetch`), and a foreign `Host` header gets 403.

### Phase 3: Local search index (1.5 days)
- [x] `searchIndex.js`:
  - CSV parser handling quoted fields, embedded commas and quotes, CRLF, BOM.
  - Normalise: lowercase, NFD + strip diacritics, drop punctuation, collapse whitespace.
  - Per entry store `{id, name, norm, year, rank, usersrated, isExpansion}` (`usersrated` and `is_expansion` columns: VERIFY); sort by `usersrated` desc.
  - Query ranking tiers: (1) exact, (2) name-prefix, (3) any word-prefix, (4) substring. Within a tier, higher `usersrated` first. Return top 8. Hide expansions unless the query is long or matches nothing else.
  - Persist to `DATA_DIR/index/bgg-index.json`; load on startup; memory budget < 50 MB for ~150k rows.
- [x] `/api/index/import` and `/api/index/status`.
- [x] `/api/search`: use the index when ready. Live BGG search runs only when the user asks for it (`live=1`, e.g. Enter or a "Search BGG" button shown after 0 index hits), never as they type. Live requests use the queue with latest-wins (a newer search drops any queued, unsent search; the superseded request returns 204), a queue depth cap that returns `BGG_BUSY`, and a 24 h negative cache for empty results keyed by normalised query.
- [x] UI (minimal, Phase 3 only): search box, results with Add, "Search BoardGameGeek" button after 0 index hits, CSV import picker, "N games indexed" status line. First-run banner and polish are in Phase 5.
- [x] Tests: ranking tiers, diacritics ("Pandemie" vs "Pandémie"), CSV edge cases, and a 150k-row query (best of 5 under 50 ms; a linear scan measured about 21 ms median on the dev machine).

**Done when:** typing "cata" shows CATAN near the top within one frame, offline.

### Phase 4: Electron shell (1 day)
- [x] Fix `main.js` single-instance handling: if the lock isn't acquired, quit *and stop*; on `second-instance`, focus the existing window.
- [x] `webPreferences`: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. Deny all navigation away from `127.0.0.1:<port>`; open external links via `shell.openExternal` only for `https:`.
- [x] Remember window size/position (`DATA_DIR/window.json`).
- [x] Menu: File → Import game data…, Open data folder, Set BGG token… (writes `token.txt`).
- [x] App icon (`build/icon.ico`, 256 px). Drawn procedurally (a plain die); replace with final artwork before release.

**Done when:** `npm run desktop` works from a clean `%APPDATA%`, and a second launch focuses the first.

### Phase 5: UI quality (1 day)
- [x] Split `app.js` into ES modules (`api.js`, `autocomplete.js`, `collection.js`).
- [x] Accessibility: `aria-activedescendant` on the combobox, live region for results count, visible focus states, `prefers-reduced-motion`.
- [x] Empty/error/loading states for search, add, and import. Debounce 120 ms (the index is local); 300 ms in live mode.
- [x] Image fallback placeholder (letter thumb, no remote images: the page CSP is `default-src 'self'`); confirm-undo toast on remove (5 s).
- [x] Sorting (name, year, date added) persisted in `localStorage`.
- [x] Home page is the collection. A local filter bar (name contains, year range, fits players, max play time, source) and a sort control (any property, asc/desc) apply to the local collection. Missing values fail a filter and sort last. The table and cards views switch with a toggle. The view and sort are saved under `localStorage` key `bgc.prefs`. BGG search and manual add live in the "Add a game" dialog.

**Done when:** keyboard-only use covers search, add, filter, remove; manual check at 360, 768, and 1280 px widths in light and dark mode.

### Phase 6: Packaging and release (1 day)
- [ ] `electron-builder` NSIS config (done, per-user, `deleteAppDataOnUninstall: false`); verify the installer on a clean Windows 11 VM (open: silent install/run/uninstall verified on the dev PC only).
- [ ] Confirm data survives uninstall/reinstall and upgrade (`deleteAppDataOnUninstall: false`). Uninstall verified; reinstall and upgrade still open.
- [x] `npm run dist` produces `dist/Board Game Catalogue Setup x.y.z.exe`; document the SmartScreen warning in `README.md`.
- [x] No auto-update in v1 (see Phase 7).
- [ ] README: install, import data, set token, backup (copy the `DATA_DIR` folder), attribution to BGG per the Terms of Use (attribution wording still VERIFY).

**Done when:** a fresh machine can install, import data, add games, and keep them after an upgrade.

### Phase 7: Backlog (unscheduled)
Auto-update via `electron-updater` (needs approval of a runtime dependency and code signing), ratings and notes, owned/wishlist tags, expansions linked to base games, CSV/JSON export, BGG collection import by username (use the `202` retry rule from the docs), SQLite store if the collection exceeds ~5k games, in-app data refresh reminders.

## 6. Testing strategy

- **Unit (`node:test`):** csv parser, normaliser, ranking, xml extraction, store atomicity, queue spacing (inject fake clock and fake `fetch`).
- **Integration:** start the server on port 0 with a temp `DATA_DIR`; exercise every endpoint, including malformed input and security rejections.
- **Fixtures only:** tests never call BGG.
- **Manual smoke checklist** (in `docs/SMOKE.md`) before each release: first run, import, search, add, offline add of an indexed game, remove, restart persistence, token change without restart, second-instance launch, upgrade install.

## 7. Risks

| Risk | Impact | Mitigation |
|------|--------|------------|
| CSV dump needs login or changes format | No local index | Phase 0 check; manual file import path; live fallback |
| BGG auth requirements change | `/thing` fails | Isolate in `bggClient.js`; clear `BGG_AUTH` UI message |
| Rate limiting | Slow details fetch | Queue, cache, add game immediately with name-only data and enrich in the background |
| Terms of Use restrictions | Can't distribute | Read before release; keep the app personal-use until confirmed |
| Local server reachable by web pages | Data tampering | Bind to loopback, Host/Origin checks (Phase 2) |
| Large index memory/startup | Slow launch | Lazy-load; measure; trim fields |
| Unsigned installer | SmartScreen warning | Document; sign later |

## 8. Definition of done (per task)

Code merged with tests, `npm test` green, docs updated if behaviour or
conventions changed, manual check for UI changes, no new runtime dependency without approval.
No lint or format tooling is configured yet; add it only with approval.
