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
 * Manually added games get ids above every BGG id, so the two can never collide.
 * BGG ids are far below this (about 400000 today).
 */
export const MANUAL_ID_BASE = 9000000000;

/**
 * @param {unknown} id
 * @returns {id is string} true for a string of digits (ids are never numbers)
 */
export function isGameId(id) {
  return typeof id === 'string' && /^\d+$/.test(id);
}

/**
 * @param {unknown} body
 * @returns {Record<string, unknown>}
 */
function assertObject(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw fail('BAD_INPUT', 'Body must be a JSON object');
  }
  return body;
}

/**
 * @param {string} field
 * @param {unknown} value
 * @returns {string} trimmed text, validated against TEXT_FIELDS
 */
function checkText(field, value) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw fail('BAD_INPUT', `${field} must be text or a number`);
  }
  const text = field === 'name' ? String(value).trim() : String(value);
  if (text.length > TEXT_FIELDS[field]) throw fail('BAD_INPUT', `${field} is too long`);
  return text;
}

/**
 * @param {Record<string, unknown>} body
 * @returns {Record<string, string>} known text fields that have a value
 */
function pickTextFields(body) {
  const fields = {};
  for (const field of Object.keys(TEXT_FIELDS)) {
    const value = body[field];
    if (value === undefined || value === null || value === '') continue;
    fields[field] = checkText(field, value);
  }
  return fields;
}

/**
 * Validates a BGG game as added from search. Unknown fields are dropped; `addedAt` is set by the store.
 * @param {unknown} body
 * @returns {Record<string, string>}
 */
export function toGameRecord(body) {
  assertObject(body);
  if (!isGameId(body.id)) throw fail('BAD_INPUT', 'id must be a string of digits');
  const record = { id: body.id, ...pickTextFields(body) };
  if (!record.name) throw fail('BAD_INPUT', 'name is required');
  return record;
}

/**
 * Validates a game added by hand. The store assigns the id.
 * @param {unknown} body
 * @returns {Record<string, string>}
 */
export function toManualRecord(body) {
  assertObject(body);
  const record = { source: 'manual', ...pickTextFields(body) };
  if (!record.name) throw fail('BAD_INPUT', 'name is required');
  return record;
}

/**
 * Validates an edit. `null` clears a field; `{reset: true}` drops all edits to a BGG game.
 * @param {unknown} body
 * @returns {{reset: true} | Record<string, string | null>}
 */
export function toGamePatch(body) {
  assertObject(body);
  if (body.reset === true) return { reset: true };
  const patch = {};
  for (const field of Object.keys(TEXT_FIELDS)) {
    if (!(field in body)) continue;
    const value = body[field];
    patch[field] = value === null || value === '' ? null : checkText(field, value);
  }
  if ('name' in patch && !patch.name) throw fail('BAD_INPUT', 'name is required');
  return patch;
}

/** @returns {string} the next free manual id (highest manual id so far + 1) */
function nextManualId(games) {
  let max = MANUAL_ID_BASE;
  for (const game of games) {
    if (game.source === 'manual') max = Math.max(max, Number(game.id));
  }
  return String(max + 1);
}

/** Applies a patch to a manual game: `null` removes the field. */
function applyToManual(game, patch) {
  const updated = { ...game };
  for (const [field, value] of Object.entries(patch)) {
    if (value === null) delete updated[field];
    else updated[field] = value;
  }
  return updated;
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

    /**
     * Adds a game entered by hand, with a newly assigned id.
     * @param {Record<string, string>} record output of toManualRecord
     * @returns {Promise<object>}
     */
    addManual: (record) =>
      enqueue(async () => {
        const games = await readAll();
        const game = { id: nextManualId(games), ...record, addedAt: new Date().toISOString() };
        games.unshift(game);
        await writeAll(games);
        return game;
      }),

    /**
     * Edits a game. A manual game is changed in place. A BGG game keeps its base fields,
     * and changes go in `edited`, so resetting restores the BGG data.
     * @param {string} id
     * @param {ReturnType<typeof toGamePatch>} patch
     * @returns {Promise<object>} the updated game
     */
    update: (id, patch) =>
      enqueue(async () => {
        const games = await readAll();
        const index = games.findIndex((g) => g.id === id);
        if (index === -1) throw fail('NOT_FOUND', 'No game with that id');
        const current = games[index];
        let updated;
        if (patch.reset) {
          if (current.source === 'manual') {
            throw fail('BAD_INPUT', 'Manual games have no BGG data to reset to');
          }
          const { edited, ...base } = current;
          updated = base;
        } else if (current.source === 'manual') {
          updated = applyToManual(current, patch);
        } else {
          updated = { ...current, edited: { ...current.edited, ...patch } };
        }
        games[index] = updated;
        await writeAll(games);
        return updated;
      }),
  };
}
