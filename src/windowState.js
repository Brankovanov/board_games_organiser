import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_SIZE = { width: 1100, height: 800 };
export const MIN_SIZE = { width: 360, height: 480 };
const MAX_SIZE = 10000;
const TITLE_BAR_MARGIN = 50;

/**
 * Validates a saved window state. Returns null when the data is unusable.
 * @param {unknown} value
 * @returns {{x?: number, y?: number, width: number, height: number, maximized: boolean} | null}
 */
export function sanitizeWindowState(value) {
  if (!value || typeof value !== 'object') return null;
  const int = (v) => (Number.isFinite(v) ? Math.round(v) : undefined);
  const width = int(value.width);
  const height = int(value.height);
  if (width === undefined || height === undefined) return null;
  if (width < MIN_SIZE.width || height < MIN_SIZE.height) return null;

  const state = {
    width: Math.min(width, MAX_SIZE),
    height: Math.min(height, MAX_SIZE),
    maximized: value.maximized === true,
  };
  const x = int(value.x);
  const y = int(value.y);
  if (x !== undefined && y !== undefined) {
    state.x = x;
    state.y = y;
  }
  return state;
}

/**
 * Drops the saved position if its top-left corner is no longer on a connected display,
 * so the window never opens somewhere the user cannot reach.
 * @param {ReturnType<typeof sanitizeWindowState>} state
 * @param {{x: number, y: number, width: number, height: number}[]} workAreas
 * @returns {ReturnType<typeof sanitizeWindowState>}
 */
export function fitToDisplays(state, workAreas) {
  if (state.x === undefined) return state;
  const onScreen = workAreas.some((area) =>
    state.x >= area.x &&
    state.y >= area.y &&
    state.x < area.x + area.width - TITLE_BAR_MARGIN &&
    state.y < area.y + area.height - TITLE_BAR_MARGIN);
  if (onScreen) return state;
  const { x, y, ...rest } = state;
  return rest;
}

/**
 * @param {string} dataDir
 * @returns {Promise<ReturnType<typeof sanitizeWindowState>>} null if missing or corrupt
 */
export async function readWindowState(dataDir) {
  try {
    return sanitizeWindowState(JSON.parse(await readFile(path.join(dataDir, 'window.json'), 'utf8')));
  } catch {
    return null;
  }
}

/**
 * Writes DATA_DIR/window.json atomically.
 * @param {string} dataDir
 * @param {object} state
 * @returns {Promise<void>}
 */
export async function writeWindowState(dataDir, state) {
  const clean = sanitizeWindowState(state);
  if (!clean) return;
  const file = path.join(dataDir, 'window.json');
  const tmp = `${file}.${process.pid}.tmp`;
  await mkdir(dataDir, { recursive: true });
  await writeFile(tmp, JSON.stringify(clean, null, 2), 'utf8');
  await rename(tmp, file);
}
