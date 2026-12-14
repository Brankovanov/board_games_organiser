import { app, BrowserWindow, dialog, ipcMain, Menu, screen, session, shell } from 'electron';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from './server.js';
import { MAX_IMPORT_BYTES, resolveDataDir } from './src/config.js';
import { saveToken } from './src/token.js';
import {
  DEFAULT_SIZE,
  MIN_SIZE,
  fitToDisplays,
  readWindowState,
  writeWindowState,
} from './src/windowState.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const dataDir = resolveDataDir();
const SAVE_DEBOUNCE_MS = 500;

let mainWindow = null;
let tokenWindow = null;
let server = null;
let appOrigin = '';
let saveTimer = null;

/** Only the local app origin may load inside the window; everything else goes to the browser. */
function isAppUrl(url) {
  try {
    return new URL(url).origin === appOrigin;
  } catch {
    return false;
  }
}

function openExternalIfHttps(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') shell.openExternal(parsed.href);
  } catch {
    // Malformed URLs are ignored; nothing is opened.
  }
}

function guardNavigation(win) {
  const contents = win.webContents;
  const block = (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    openExternalIfHttps(url);
  };
  contents.on('will-navigate', block);
  contents.on('will-redirect', block);
  contents.setWindowOpenHandler(({ url }) => {
    openExternalIfHttps(url);
    return { action: 'deny' };
  });
}

function saveWindowStateSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveWindowState, SAVE_DEBOUNCE_MS);
}

async function saveWindowState() {
  if (!mainWindow || mainWindow.isMinimized()) return;
  const maximized = mainWindow.isMaximized();
  const bounds = maximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
  try {
    await writeWindowState(dataDir, { ...bounds, maximized });
  } catch (err) {
    console.error('Could not save window position:', err.message);
  }
}

async function createMainWindow() {
  const saved = await readWindowState(dataDir);
  const workAreas = screen.getAllDisplays().map((display) => display.workArea);
  const state = saved ? fitToDisplays(saved, workAreas) : null;

  mainWindow = new BrowserWindow({
    width: state?.width ?? DEFAULT_SIZE.width,
    height: state?.height ?? DEFAULT_SIZE.height,
    x: state?.x,
    y: state?.y,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    title: 'Board Game Catalogue',
    icon: path.join(ROOT, 'build', 'icon.ico'),
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  guardNavigation(mainWindow);
  mainWindow.once('ready-to-show', () => {
    if (state?.maximized) mainWindow.maximize();
    mainWindow.show();
  });
  mainWindow.on('resize', saveWindowStateSoon);
  mainWindow.on('move', saveWindowStateSoon);
  mainWindow.on('close', () => {
    clearTimeout(saveTimer);
    saveWindowState();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(`${appOrigin}/`);
}

function focusMainWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}

async function importData() {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: 'Import BGG CSV data',
    filters: [{ name: 'CSV files', extensions: ['csv'] }],
    properties: ['openFile'],
  });
  if (canceled || !filePaths[0]) return;

  try {
    const { size } = await stat(filePaths[0]);
    if (size > MAX_IMPORT_BYTES) {
      dialog.showErrorBox('Import failed', 'That file is larger than 50 MB.');
      return;
    }
    const text = await readFile(filePaths[0], 'utf8');
    // The server is the only place that parses the CSV; the shell just forwards it.
    const res = await fetch(`${appOrigin}/api/index/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/csv' },
      body: text,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      dialog.showErrorBox('Import failed', body.error ?? 'The file could not be imported.');
      return;
    }
    const { count } = await res.json();
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      message: `Imported ${count} games.`,
    });
    mainWindow?.webContents.reload();
  } catch (err) {
    console.error('Import failed:', err.message);
    dialog.showErrorBox('Import failed', 'The file could not be read.');
  }
}

function openTokenDialog() {
  if (tokenWindow) {
    tokenWindow.focus();
    return;
  }
  tokenWindow = new BrowserWindow({
    width: 440,
    height: 280,
    parent: mainWindow ?? undefined,
    modal: Boolean(mainWindow),
    resizable: false,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    show: false,
    title: 'Set BGG token',
    webPreferences: {
      preload: path.join(ROOT, 'desktop', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  tokenWindow.once('ready-to-show', () => tokenWindow.show());
  tokenWindow.on('closed', () => {
    tokenWindow = null;
  });
  tokenWindow.loadFile(path.join(ROOT, 'desktop', 'token-dialog.html'));
}

function registerIpc() {
  ipcMain.handle('token:save', async (event, raw) => {
    // Only the token dialog may save a token, so the main window cannot call this channel.
    if (!tokenWindow || event.sender.id !== tokenWindow.webContents.id) {
      return { ok: false, message: 'Not allowed.' };
    }
    try {
      await saveToken(dataDir, raw);
    } catch (err) {
      if (err.code === 'BAD_INPUT') return { ok: false, message: err.message };
      console.error('Could not save token:', err.message);
      return { ok: false, message: 'The token could not be saved.' };
    }
    tokenWindow.close();
    return { ok: true };
  });
}

function buildMenu() {
  return Menu.buildFromTemplate([
    {
      label: 'File',
      submenu: [
        { label: 'Import game data…', click: importData },
        { label: 'Open data folder', click: () => shell.openPath(dataDir) },
        { label: 'Set BGG token…', click: openTokenDialog },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
  ]);
}

async function main() {
  try {
    server = await start(0, { dataDir });
  } catch (err) {
    console.error('Could not start the local server:', err.message);
    dialog.showErrorBox('Board Game Catalogue', 'The local server could not start.');
    app.quit();
    return;
  }
  appOrigin = `http://127.0.0.1:${server.address().port}`;
  console.log(`Board Game Catalogue running at ${appOrigin}`);

  // Deny every permission prompt (camera, notifications, etc.); the app needs none.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

  Menu.setApplicationMenu(buildMenu());
  registerIpc();
  await createMainWindow();
}

// Single instance: a second launch quits immediately and the first window is focused instead.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', focusMainWindow);
  app.on('before-quit', () => {
    server?.closeAllConnections();
    server?.close();
  });
  app.whenReady().then(main);
}
