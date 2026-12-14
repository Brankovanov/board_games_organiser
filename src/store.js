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

/** Built-in places a game can be. Games with no `list` field are in the collection. */
const MAIN_LISTS = ['collection', 'wishlist'];
const RESERVED_LIST_NAMES = ['collection', 'wish list'];
export const MAX_LIST_NAME = 50;

/**
 * @param {unknown} id
 * @returns {id is string} true for a custom list id (12 lowercase hex characters)
 */
export function isListId(id) {
  return typeof id === 'string' && /^[0-9a-f]{12}$/.test(id);
}

/** @returns {'collection' | 'wishlist'} */
function checkMainList(value) {
  if (!MAIN_LISTS.includes(value)) throw fail('BAD_INPUT', 'list must be collection or wishlist');
  return value;
}

/** @returns {string} trimmed custom list name */
function checkListName(value) {
  if (typeof value !== 'string') throw fail('BAD_INPUT', 'list name must be text');
  const name = value.trim();
  if (!name) throw fail('BAD_INPUT', 'list name is required');
  if (name.length > MAX_LIST_NAME) throw fail('BAD_INPUT', 'list name is too long');
  if (RESERVED_LIST_NAMES.includes(name.toLowerCase())) throw fail('BAD_INPUT', 'That name is reserved');
  return name;
}

/** Custom list names are unique, ignoring case. */
function assertUniqueListName(lists, name, exceptId) {
  const key = name.toLowerCase();
  if (lists.some((l) => l.id !== exceptId && l.name.toLowerCase() === key)) {
    throw fail('BAD_INPUT', 'A list with that name already exists');
  }
}

/** @returns {string[]} de-duplicated custom list ids */
function checkListIds(value) {
  if (!Array.isArray(value) || !value.every(isListId)) {
    throw fail('BAD_INPUT', 'lists must be an array of list ids');
  }
  return [...new Set(value)];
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
  if (body.list !== undefined) record.list = checkMainList(body.list);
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
  if (body.list !== undefined) record.list = checkMainList(body.list);
  if (!record.name) throw fail('BAD_INPUT', 'name is required');
  return record;
}

/**
 * Validates an edit. `null` clears a field; `{reset: true}` drops all edits to a BGG game.
 * `list` moves a game between the collection and the wish list; `lists` replaces its custom lists.
 * @param {unknown} body
 * @returns {{reset: true} | Record<string, string | string[] | null>}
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
  if (body.list !== undefined) patch.list = checkMainList(body.list);
  if (body.lists !== undefined) patch.lists = checkListIds(body.lists);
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
  const listsFile = path.join(dataDir, 'lists.json');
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

  async function writeFileAtomic(target, data) {
    await mkdir(dataDir, { recursive: true });
    const tmp = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
      await rename(tmp, target);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  }

  const writeAll = (games) => writeFileAtomic(file, games);

  async function readLists() {
    let text;
    try {
      text = await readFile(listsFile, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    try {
      return JSON.parse(text);
    } catch {
      throw fail('INTERNAL', 'lists.json is not valid JSON');
    }
  }

  const writeLists = (lists) => writeFileAtomic(listsFile, lists);

  return {
    /** @returns {Promise<{id: string, name: string}[]>} custom lists in creation order */
    listLists: () => enqueue(readLists),

    /**
     * @param {unknown} body `{name}`
     * @returns {Promise<{id: string, name: string}>}
     */
    createList: (body) =>
      enqueue(async () => {
        assertObject(body);
        const name = checkListName(body.name);
        const lists = await readLists();
        assertUniqueListName(lists, name);
        const list = { id: randomBytes(6).toString('hex'), name };
        lists.push(list);
        await writeLists(lists);
        return list;
      }),

    /**
     * Renames a custom list. A missing id is NOT_FOUND.
     * @param {string} id
     * @param {unknown} body `{name}`
     * @returns {Promise<{id: string, name: string}>}
     */
    renameList: (id, body) =>
      enqueue(async () => {
        assertObject(body);
        const name = checkListName(body.name);
        const lists = await readLists();
        const list = lists.find((l) => l.id === id);
        if (!list) throw fail('NOT_FOUND', 'No list with that id');
        assertUniqueListName(lists, name, id);
        list.name = name;
        await writeLists(lists);
        return list;
      }),

    /**
     * Deletes a custom list and removes it from every game. The games themselves are kept.
     * A missing id is not an error (idempotent).
     * @param {string} id
     */
    deleteList: (id) =>
      enqueue(async () => {
        const lists = await readLists();
        const kept = lists.filter((l) => l.id !== id);
        if (kept.length !== lists.length) await writeLists(kept);
        const games = await readAll();
        let changed = false;
        for (const game of games) {
          if (Array.isArray(game.lists) && game.lists.includes(id)) {
            game.lists = game.lists.filter((l) => l !== id);
            changed = true;
          }
        }
        if (changed) await writeAll(games);
      }),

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
        } else {
          // List membership is not game data, so it is never stored in `edited`.
          const { list, lists, ...fields } = patch;
          if (lists !== undefined) {
            const known = new Set((await readLists()).map((l) => l.id));
            if (!lists.every((id) => known.has(id))) {
              throw fail('BAD_INPUT', 'Unknown list id');
            }
          }
          updated = current.source === 'manual'
            ? applyToManual(current, fields)
            : { ...current, edited: { ...current.edited, ...fields } };
          if (list !== undefined) updated.list = list;
          if (lists !== undefined) updated.lists = lists;
        }
        games[index] = updated;
        await writeAll(games);
        return updated;
      }),
  };
}
