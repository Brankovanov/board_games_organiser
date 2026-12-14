# AGENTS.md

Guidance for AI coding agents (and humans) working in this repo.
Read this fully before making changes. The plan is in `PLAN.md`.

## Project summary

Windows desktop board game catalogue. Electron shell → local Node HTTP server (ESM, no
runtime deps) → vanilla JS UI. Autocomplete uses a local index built from BoardGameGeek's
CSV rank dump, with a throttled live BGG fallback. Data lives in `DATA_DIR`.

## Commands

```bash
npm install          # dev deps only (electron, electron-builder)
npm start            # server only, http://localhost:3000 (browser dev)
npm run desktop      # run in Electron
npm test             # node --test
npm run dist         # build Windows installer into dist/
```

Set `DATA_DIR=./tmp-data` when developing so you never touch real user data.
Env vars: `PORT`, `DATA_DIR`, `BGG_TOKEN`.

## Repository map

| Path | Responsibility |
|------|----------------|
| `main.js` | Electron lifecycle, window, menu. No business logic |
| `desktop/` | Electron-only renderer pages (token dialog) and their sandboxed preload (`preload.cjs`) |
| `build/` | App icon for Electron and the installer |
| `server.js` | Wires `src/` modules; exports `start(port)` |
| `src/config.js` | Paths and constants |
| `src/http.js` | Response helpers, body reading, security guards |
| `src/bggClient.js` | **The only module allowed to call BGG** |
| `src/searchIndex.js` | CSV parsing, normalisation, index, queries |
| `src/store.js` | Reading/writing `games.json` |
| `src/xml.js` | Extracting fields from BGG XML |
| `public/` | UI (no build step, no frameworks) |
| `test/` | Tests and `fixtures/` |

## Conventions

### Language and style
- JavaScript, ES modules (`"type": "module"`), Node 18+ APIs, `node:` import prefixes.
- 2-space indent, single quotes, semicolons, trailing commas in multiline literals.
- `const` by default; no `var`; no default exports (named exports only).
- Small functions; one responsibility per module. Prefer plain objects and functions over classes.
- Comments explain *why*, not *what*. Public functions get a one-line JSDoc with types.

### Dependencies
- **Zero runtime dependencies.** Do not add packages to `dependencies`. If you believe one
  is justified, stop and ask.
- Dev dependencies only for Electron and packaging.

### Naming
- Files: `camelCase.js`. Functions/vars: `camelCase`. Constants: `UPPER_SNAKE`.
- Game IDs are **strings**. Never compare a string id to a number.
- API JSON uses `camelCase` keys.

### Error handling
- Throw `Error` with a `code` property (`BGG_BUSY`, `BGG_AUTH`, `BAD_INPUT`, `NOT_FOUND`, `FORBIDDEN`, `PAYLOAD_TOO_LARGE`, `INTERNAL`).
- The HTTP layer maps codes to statuses: BAD_INPUT 400, FORBIDDEN 403, NOT_FOUND 404, PAYLOAD_TOO_LARGE 413, BGG_AUTH 502, BGG_BUSY 503, INTERNAL 500.
- Never swallow errors silently. Log with `console.error` and return a safe message.
- Never send stack traces or filesystem paths to the client.

### UI
- Build DOM from data using `textContent` or the `esc()` helper. **Never** put unescaped
  external data (names, URLs) in `innerHTML`.
- Keyboard accessible, ARIA combobox pattern for autocomplete, responsive from 360 px,
  respects `prefers-color-scheme` and `prefers-reduced-motion`.
- Use CSS variables from `:root`; don't hard-code colours elsewhere.

### Git
- Conventional Commits: `feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`.
- One logical change per commit; keep the app runnable at each commit.
- Branch names: `feat/<short-name>`, `fix/<short-name>`.

## BGG API rules (do not violate)

1. All BGG HTTP calls go through `src/bggClient.js`. No `fetch` to BGG anywhere else.
2. Host is exactly `https://boardgamegeek.com/xmlapi2` (**no `www.`**).
3. Minimum 5 seconds between upstream requests (configurable constant, never lower it
   as a "fix"). Retry only on 429/500/503, max 3 attempts, with backoff.
4. `/thing` accepts at most 20 ids per request.
5. Collection endpoints may return **202** (queued): poll with delay until not 202.
6. Token comes from `BGG_TOKEN` or `DATA_DIR/token.txt`. **Never** log it, commit it,
   return it from an API, or send it to the browser.
7. Tests use fixtures in `test/fixtures/`. **Tests must never hit the real BGG.**
8. The API is BETA and the Terms of Use apply. Don't add scraping, bulk crawling, or
   features that bypass the documented API.

## Security rules

- Server binds to `127.0.0.1` only. Keep Host/Origin checks on all `/api` routes.
- Validate every input: ids match `/^\d+$/`, query length ≤ 100, body size caps enforced.
- Static serving must stay path-traversal safe (resolve, then check the prefix **with a
  path separator**: `file.startsWith(PUBLIC + path.sep)`).
- Electron: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. Block
  navigation away from the local origin. Only `https:` URLs may be opened externally.
- Do not add remote scripts, CDNs, or analytics. The app must work offline.

## Data rules

- User data lives only in `DATA_DIR`. Never write inside the install directory, and never
  resolve data paths relative to the working directory.
- Production default `DATA_DIR` is `%APPDATA%\Board Game Catalogue\data` (PLAN D6).
  Development uses `DATA_DIR=./tmp-data`.
- Writes to `games.json` are atomic (temp file + rename) and serialised.
- Don't change the stored Game shape without a migration note in `PLAN.md`.
- Never delete or overwrite user data files in tests; use a temp `DATA_DIR`.

## Testing requirements

- Every bug fix gets a regression test. Every new module gets unit tests.
- Use `node:test` and `node:assert/strict`. Inject clocks and `fetch` for determinism.
- Integration tests start the server with `start(0)` and a temp `DATA_DIR`.
- Run `npm test` before declaring a task complete, and report the result honestly,
  including failures you couldn't fix.

## Workflow for agents

1. Read `PLAN.md` and find the relevant phase and task. Work on **one task at a time**.
2. State your plan briefly before editing. Prefer the smallest change that satisfies the
   acceptance criteria.
3. Make the change, add or update tests, run `npm test`.
4. Update `PLAN.md` checkboxes and any affected docs.
5. Summarise: what changed, files touched, test results, follow-ups.

### Ask first (don't proceed unilaterally)
- Adding any runtime dependency or build tooling.
- Changing the data model, API contracts, or storage format.
- Anything involving auth tokens, code signing, or auto-update.
- Deleting files or large-scale renames/restructures outside the current task.
- Anything that contacts the network beyond `src/bggClient.js`.

### Never
- Commit secrets, user data, or the CSV dump (add `data/`, `tmp-data/`, `dist/` to `.gitignore`).
- Disable security checks, tests, or the rate limiter to make something pass.
- Invent BGG endpoints, parameters, or CSV columns. If unsure, check `docs/UPSTREAM.md`
  or ask. Mark unverified assumptions with `VERIFY`.
- Claim something works without running it.

## Definition of done

- [ ] Meets the task's acceptance criteria in `PLAN.md`
- [ ] `npm test` passes; new behaviour covered
- [ ] No new runtime deps; no secrets; no unescaped `innerHTML`
- [ ] UI changes checked at 360/768/1280 px, light and dark
- [ ] Docs and plan checkboxes updated; Conventional Commit message
