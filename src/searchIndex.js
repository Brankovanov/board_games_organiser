import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fail } from './http.js';
import { isGameId } from './store.js';

export const MAX_RESULTS = 8;
/** Expansions are shown with normal games only when the query has this many words. */
const LONG_QUERY_TOKENS = 3;

/**
 * Parses CSV text (RFC 4180 style): quoted fields, doubled quotes, embedded commas
 * and newlines, CRLF or LF line endings, and an optional BOM. Blank lines are skipped.
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsv(text) {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== '') rows.push(row);
  }
  return rows;
}

/**
 * Lowercases, strips diacritics and punctuation, and collapses whitespace so that
 * "Pandémie" and "Pandemie" compare equal.
 * @param {string} text
 * @returns {string}
 */
export function normalise(text) {
  return String(text)
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function toInt(value) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : null;
}

/**
 * Builds the in-memory index from the BGG dump CSV. Column names are read from the
 * header, so column order doesn't matter. `usersrated` and `is_expansion` are VERIFY
 * against a real dump (docs/UPSTREAM.md).
 * @param {string} csvText
 * @param {Date} [now]
 * @returns {{builtAt: string, entries: Array<{id: string, name: string, norm: string,
 *   year?: string, rank: number|null, usersrated: number, isExpansion: boolean}>}}
 */
export function buildIndex(csvText, now = new Date()) {
  const rows = parseCsv(csvText);
  if (rows.length < 2) throw fail('BAD_INPUT', 'The CSV has no data rows');

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name) => header.indexOf(name);
  const iId = col('id');
  const iName = col('name');
  if (iId < 0 || iName < 0) throw fail('BAD_INPUT', 'The CSV needs id and name columns');
  const iYear = col('yearpublished');
  const iRank = col('rank');
  const iRated = col('usersrated');
  const iExpansion = col('is_expansion');

  const entries = [];
  for (const row of rows.slice(1)) {
    const id = (row[iId] ?? '').trim();
    const name = (row[iName] ?? '').trim();
    if (!isGameId(id) || !name) continue;
    const entry = {
      id,
      name,
      norm: normalise(name),
      rank: toInt(row[iRank]),
      usersrated: toInt(row[iRated]) ?? 0,
      isExpansion: ['1', 'true'].includes((row[iExpansion] ?? '').trim().toLowerCase()),
    };
    const year = (row[iYear] ?? '').trim();
    if (year) entry.year = year;
    entries.push(entry);
  }

  entries.sort((a, b) => b.usersrated - a.usersrated);
  return { builtAt: now.toISOString(), entries };
}

/**
 * Ranking tiers: 0 exact, 1 name prefix, 2 every word starts with a query word,
 * 3 every query word appears somewhere. Within a tier, entries keep the
 * usersrated-descending order from buildIndex.
 * @param {ReturnType<typeof buildIndex>} index
 * @param {string} query
 * @param {number} [limit]
 * @returns {Array<{id: string, name: string, year?: string, rank: number|null}>}
 */
export function queryIndex(index, query, limit = MAX_RESULTS) {
  const qn = normalise(query);
  if (!qn) return [];
  const tokens = qn.split(' ');

  const tiers = [[], [], [], []];
  const expansionTiers = [[], [], [], []];
  for (const entry of index.entries) {
    if (!tokens.every((t) => entry.norm.includes(t))) continue;
    let tier = 3;
    if (entry.norm === qn) {
      tier = 0;
    } else if (entry.norm.startsWith(qn)) {
      tier = 1;
    } else {
      const words = entry.norm.split(' ');
      if (tokens.every((t) => words.some((w) => w.startsWith(t)))) tier = 2;
    }
    (entry.isExpansion ? expansionTiers : tiers)[tier].push(entry);
  }

  const showExpansions = tokens.length >= LONG_QUERY_TOKENS || tiers.every((t) => t.length === 0);
  const ordered = tiers.flatMap((bucket, tier) =>
    showExpansions ? [...bucket, ...expansionTiers[tier]] : bucket,
  );
  return ordered.slice(0, limit).map(({ id, name, year, rank }) => ({ id, name, year, rank }));
}

function indexFile(dataDir) {
  return path.join(dataDir, 'index', 'bgg-index.json');
}

/**
 * Writes the index atomically (temp file, then rename), like games.json.
 * @param {string} dataDir
 * @param {ReturnType<typeof buildIndex>} index
 */
export async function saveIndex(dataDir, index) {
  const file = indexFile(dataDir);
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(index), 'utf8');
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/**
 * Loads the saved index. A missing file means "not imported yet"; a corrupt file is
 * logged and treated the same way so the user can re-import.
 * @param {string} dataDir
 * @returns {Promise<ReturnType<typeof buildIndex>|null>}
 */
export async function loadIndex(dataDir) {
  let text;
  try {
    text = await readFile(indexFile(dataDir), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    const index = JSON.parse(text);
    if (!Array.isArray(index.entries)) throw new Error('entries missing');
    return index;
  } catch (err) {
    console.error('Search index is unreadable, re-import it:', err.message);
    return null;
  }
}
