import os from 'node:os';
import path from 'node:path';

export const DEFAULT_PORT = 3000;
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_IMPORT_BYTES = 50 * 1024 * 1024;

/**
 * Resolves the user data folder. Production uses %APPDATA% (PLAN D6);
 * developers set DATA_DIR=./tmp-data to keep real data untouched.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string} absolute path
 */
export function resolveDataDir(env = process.env) {
  if (env.DATA_DIR) return path.resolve(env.DATA_DIR);
  const appData = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Board Game Catalogue', 'data');
}
