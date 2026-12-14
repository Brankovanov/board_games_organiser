import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fail } from './http.js';
import { isGameId } from './store.js';

export const BGG_BASE_URL = 'https://boardgamegeek.com/xmlapi2';
export const MIN_GAP_MS = 5000;
export const THING_BATCH_MAX = 20;
export const THING_TTL_MS = 60 * 60 * 1000;

const MAX_ATTEMPTS = 3;
const RETRYABLE_STATUS = new Set([429, 500, 503]);
const REQUEST_TIMEOUT_MS = 15000;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * BGG_TOKEN wins over DATA_DIR/token.txt. The value must never be logged or returned.
 * @param {{dataDir: string, env?: NodeJS.ProcessEnv}} options
 * @returns {Promise<string|null>}
 */
export async function readBggToken({ dataDir, env = process.env }) {
  const fromEnv = env.BGG_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  try {
    return (await readFile(path.join(dataDir, 'token.txt'), 'utf8')).trim() || null;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * The only BGG client (AGENTS.md rule 1). Upstream calls are serial, spaced by
 * `minGapMs`, retried on 429/500/503, and `/thing` responses are cached.
 * @param {object} options
 * @param {string} options.dataDir
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {typeof fetch} [options.fetchImpl] injected in tests
 * @param {() => number} [options.now] injected clock
 * @param {(ms: number) => Promise<void>} [options.sleep] injected timer
 * @param {number} [options.minGapMs]
 * @param {number} [options.backoffMs]
 */
export function createBggClient({
  dataDir,
  env,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  sleep = defaultSleep,
  minGapMs = MIN_GAP_MS,
  backoffMs = 2000,
} = {}) {
  const cache = new Map();
  let queue = Promise.resolve();
  let lastStart = -Infinity;

  const enqueue = (task) => {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  };

  async function send(url, token) {
    for (let attempt = 1; ; attempt += 1) {
      const wait = lastStart + minGapMs - now();
      if (wait > 0) await sleep(wait);
      lastStart = now();

      let res;
      try {
        res = await fetchImpl(url, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/xml' },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        console.error('BGG request failed:', err.name);
        throw fail('BGG_BUSY', 'BoardGameGeek is not reachable right now');
      }

      if (res.ok) return res.text();
      if (res.status === 401 || res.status === 403) {
        throw fail('BGG_AUTH', 'BoardGameGeek rejected the token');
      }
      if (!RETRYABLE_STATUS.has(res.status)) {
        throw fail('INTERNAL', `Unexpected BGG status ${res.status}`);
      }
      if (attempt >= MAX_ATTEMPTS) throw fail('BGG_BUSY', 'BoardGameGeek is busy, try again later');
      await sleep(backoffMs * 2 ** (attempt - 1));
    }
  }

  async function get(endpoint, params, ttlMs = 0) {
    const key = `${endpoint}?${new URLSearchParams(params)}`;
    const cached = cache.get(key);
    if (cached && cached.expires > now()) return cached.text;

    const token = await readBggToken({ dataDir, env });
    if (!token) {
      throw fail('BGG_AUTH', 'Add a BGG token (BGG_TOKEN or token.txt) to use BoardGameGeek data');
    }
    const text = await enqueue(() => send(`${BGG_BASE_URL}/${key}`, token));
    if (ttlMs > 0) cache.set(key, { text, expires: now() + ttlMs });
    return text;
  }

  return {
    /**
     * @param {string[]} ids numeric id strings, max THING_BATCH_MAX
     * @returns {Promise<string>} raw /thing XML
     */
    async thing(ids) {
      if (!Array.isArray(ids) || ids.length === 0 || ids.length > THING_BATCH_MAX || !ids.every(isGameId)) {
        throw fail('BAD_INPUT', `Provide 1 to ${THING_BATCH_MAX} numeric ids`);
      }
      return get('thing', { id: ids.join(',') }, THING_TTL_MS);
    },
  };
}
