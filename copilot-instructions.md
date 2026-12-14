# Copilot instructions

This repo is a Windows desktop board game catalogue: Electron shell → local Node HTTP server
(ESM, zero runtime dependencies) → vanilla JS UI. Autocomplete uses a local index built from
BoardGameGeek's CSV rank dump, with a throttled live BGG fallback.

Full rules are in `AGENTS.md`; the roadmap is in `PLAN.md`. Work on one plan task at a time.

## Commands
- `npm start` runs the server only (http://localhost:3000)
- `npm run desktop` runs the Electron app
- `npm test` runs `node --test`
- `npm run dist` builds the Windows installer
- Use `DATA_DIR=./tmp-data` in development so real user data is never touched

## Code style
- JavaScript ES modules, Node 18+ APIs, `node:` import prefixes
- 2-space indent, single quotes, semicolons, trailing commas in multiline literals
- `const` by default, no `var`, named exports only (no default exports)
- Files, functions and variables in `camelCase`; constants in `UPPER_SNAKE`
- Small single-purpose functions; plain objects and functions over classes
- Comments explain why, not what; one-line JSDoc on public functions
- Game IDs are always strings of digits; API JSON keys are `camelCase`

## Hard rules
- **No runtime dependencies.** Never add to `dependencies`. Electron and electron-builder are dev-only.
- **All BGG HTTP calls go through `src/bggClient.js`.** Never call `fetch` to BGG elsewhere.
- BGG host is exactly `https://boardgamegeek.com/xmlapi2` (no `www.`).
- Keep at least 5 seconds between upstream BGG requests; retry only on 429/500/503, max 3 attempts. Never lower the limit to make something work.
- Never log, commit, return from an API, or send the BGG token to the browser.
- Never invent BGG endpoints, parameters or CSV columns. Mark anything unverified with `VERIFY`.
- Tests must never call the real BGG; use fixtures in `test/fixtures/`.
- Never write user data inside the install directory; use `DATA_DIR` (production default `%APPDATA%\Board Game Catalogue\data`, dev `./tmp-data`).
- Writes to `games.json` must be atomic (temp file + rename) and serialised.

## Security
- The server binds to `127.0.0.1` only. Keep Host/Origin checks on all `/api` routes.
- Validate all input: ids match `/^\d+$/`, query length ≤ 100, enforce body size caps.
- Static file serving must be path-traversal safe: check `file.startsWith(PUBLIC + path.sep)`.
- Electron: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. Block navigation away from the local origin; open only `https:` URLs externally.
- No remote scripts, CDNs or analytics. The app must work offline.

## Error handling
- Throw `Error` with a `code`: `BGG_BUSY`, `BGG_AUTH`, `BAD_INPUT`, `NOT_FOUND`, `FORBIDDEN`, `PAYLOAD_TOO_LARGE`, `INTERNAL`.
- HTTP mapping: BAD_INPUT 400, FORBIDDEN 403, NOT_FOUND 404, PAYLOAD_TOO_LARGE 413, BGG_AUTH 502, BGG_BUSY 503, INTERNAL 500.
- Response shape: `{ "error": "message", "code": "BGG_BUSY" }`.
- Never swallow errors silently, and never send stack traces or file paths to the client.

## UI
- Build DOM with `textContent` or the `esc()` helper. Never put unescaped external data in `innerHTML`.
- Keyboard accessible, ARIA combobox for autocomplete, responsive from 360 px.
- Respect `prefers-color-scheme` and `prefers-reduced-motion`.
- Use CSS variables from `:root`; do not hard-code colours elsewhere.

## Testing
- Use `node:test` and `node:assert/strict`; inject clocks and `fetch` for determinism.
- Every new module gets unit tests; every bug fix gets a regression test.
- Integration tests start the server with `start(0)` and a temp `DATA_DIR`.
- Run `npm test` before calling a task done and report failures honestly.

## Git
- Conventional Commits (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`).
- One logical change per commit; the app stays runnable at every commit.
- Branches: `feat/<short-name>`, `fix/<short-name>`.

## Ask before
- Adding a runtime dependency or build tooling
- Changing the data model, API contracts or storage format
- Touching auth tokens, code signing or auto-update
- Deleting files or doing large renames outside the current task
- Adding any network access outside `src/bggClient.js`
