import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fail } from './http.js';

const MAX_TOKEN_LENGTH = 200;

/**
 * Trims and checks a pasted BGG token. Throws BAD_INPUT if it is empty, too long or contains whitespace.
 * @param {unknown} raw
 * @returns {string} the trimmed token
 */
export function validateToken(raw) {
  const token = typeof raw === 'string' ? raw.trim() : '';
  if (!token || token.length > MAX_TOKEN_LENGTH || /\s/.test(token)) {
    throw fail('BAD_INPUT', 'The token must be one non-empty string without spaces');
  }
  return token;
}

/**
 * Writes DATA_DIR/token.txt atomically. The token is read on every BGG call, so no restart is needed.
 * @param {string} dataDir
 * @param {unknown} raw
 * @returns {Promise<void>}
 */
export async function saveToken(dataDir, raw) {
  const token = validateToken(raw);
  const file = path.join(dataDir, 'token.txt');
  const tmp = `${file}.${process.pid}.tmp`;
  await mkdir(dataDir, { recursive: true });
  await writeFile(tmp, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  await rename(tmp, file);
}
