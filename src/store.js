import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fail } from './http.js';

const TEXT_FIELDS = {
  name: 200,
  year: 10,
  image: 500,
  minPlayers: 10,
  maxPlayers: 10,
  playTime: 10,
};

/**
 * @param {unknown} id
 * @returns {id is string} true for a string of digits (ids are never numbers)
 */
export function isGameId(id) {
  return typeof id === 'string' && /^\d+$/.test(id);
}

/**
 * Validates client input and keeps only known fields. `addedAt` is set by the store.
 * @param {unknown} body
 * @returns {Record<string, string>}
 */
export function toGameRecord(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw fail('BAD_INPUT', 'Body must be a JSON object');
  }
  if (!isGameId(body.id)) throw fail('BAD_INPUT', 'id must be a string of digits');

  const record = { id: body.id };
  for (const [field, maxLength] of Object.entries(TEXT_FIELDS)) {
    const value = body[field];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string' && typeof value !== 'number') {
      throw fail('BAD_INPUT', `${field} must be text or a number`);
    }
    const text = field === 'name' ? String(value).trim() : String(value);
    if (text.length > maxLength) throw fail('BAD_INPUT', `${field} is too long`);
    record[field] = text;
  }
  if (!record.name) throw fail('BAD_INPUT', 'name is required');
  return record;
}

/**
 * File-backed collection store. All operations run through one promise chain,
 * so concurrent requests cannot lose updates.
 * @param {string} dataDir absolute path to the user data folder
 */
export function createStore(dataDir) {
  const file = path.join(dataDir, 'games.json');
  let chain = Promise.resolve();

  const enqueue = (task) => {
    const run = chain.then(task);
    chain = run.catch(() => {});
    return run;
  };

  async function readAll() {
    let text;
    try {
      text = await readFile(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    try {
      return JSON.parse(text);
    } catch {
      throw fail('INTERNAL', 'games.json is not valid JSON');
    }
  }

  async function writeAll(games) {
    await mkdir(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(games, null, 2), 'utf8');
      await rename(tmp, file);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  }

  return {
    /** @returns {Promise<object[]>} newest first */
    list: () => enqueue(readAll),

    /**
     * Adds a game unless its id already exists (idempotent).
     * @param {Record<string, string>} record output of toGameRecord
     * @returns {Promise<{game: object, created: boolean}>}
     */
    add: (record) =>
      enqueue(async () => {
        const games = await readAll();
        const existing = games.find((g) => g.id === record.id);
        if (existing) return { game: existing, created: false };
        const game = { ...record, addedAt: new Date().toISOString() };
        games.unshift(game);
        await writeAll(games);
        return { game, created: true };
      }),

    /** Removes a game if present; a missing id is not an error. */
    remove: (id) =>
      enqueue(async () => {
        const games = await readAll();
        const kept = games.filter((g) => g.id !== id);
        if (kept.length !== games.length) await writeAll(kept);
      }),
  };
}
