# Board Game Catalogue

A Windows desktop catalogue for your board game collection. It runs locally: your data stays on your PC.

## Install

1. Run `Board Game Catalogue Setup x.y.z.exe` (built into `dist/` by `npm run dist`).
2. The installer is **unsigned**, so Windows SmartScreen shows a warning. Click **More info**, then **Run anyway**.
3. The installer is per-user (no administrator rights) and lets you choose the folder.

## First run

- **Search index:** download the ranks CSV from BoardGameGeek in your browser, then use **Search index → Ranks CSV file** to import it. Search then works offline.
- **BGG token (optional, for live search):** the app asks for a BoardGameGeek API token. It is stored in `token.txt` in your data folder. You can also set the `BGG_TOKEN` environment variable.

## Your data and backups

All data is in `%APPDATA%\Board Game Catalogue\data`:

- `games.json`: your collection
- `token.txt`: your BGG token, if set
- `window.json`: window size and position

To back up, close the app and copy that whole folder. To restore, copy it back.

Uninstalling the app does **not** delete this folder. This was checked with a silent install, run, and uninstall.

## Attribution

Game data comes from [BoardGameGeek](https://boardgamegeek.com). BoardGameGeek is not affiliated with this app. Use of its data is subject to the BoardGameGeek API Terms of Use. <!-- VERIFY: exact attribution wording, see docs/UPSTREAM.md -->

## Development

```bash
npm install          # dev dependencies only (Electron, electron-builder)
npm start            # server only, http://localhost:3000
npm run desktop      # run in Electron
npm test             # node --test
npm run dist         # build the Windows installer into dist/
```

Use `DATA_DIR=./tmp-data` while developing so you never touch real data.

Developer rules are in [AGENTS.md](AGENTS.md). The roadmap is in [PLAN.md](PLAN.md).
