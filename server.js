import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT, MAX_IMPORT_BYTES, resolveDataDir } from './src/config.js';
import { createBggClient } from './src/bggClient.js';
import { fail, readJson, readText, sendError, sendJson } from './src/http.js';
import { parseSearchItems, parseThingItems } from './src/xml.js';
import { buildIndex, loadIndex, MAX_RESULTS, queryIndex, saveIndex } from './src/searchIndex.js';
import { createStore, isGameId, isListId, toGamePatch, toGameRecord, toManualRecord } from './src/store.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function handleApi(req, res, url, { store, bgg, index, dataDir }) {
  const route = `${req.method} ${url.pathname}`;

  if (route === 'GET /api/games') {
    return sendJson(res, 200, await store.list());
  }

  if (route === 'POST /api/games') {
    const body = await readJson(req);
    if (body && body.source === 'manual') {
      return sendJson(res, 201, await store.addManual(toManualRecord(body)));
    }
    const { game, created } = await store.add(toGameRecord(body));
    return sendJson(res, created ? 201 : 200, game);
  }

  if (route === 'PATCH /api/games') {
    const id = url.searchParams.get('id');
    if (!isGameId(id)) throw fail('BAD_INPUT', 'id must be a string of digits');
    const patch = toGamePatch(await readJson(req));
    return sendJson(res, 200, await store.update(id, patch));
  }

  if (route === 'DELETE /api/games') {
    const id = url.searchParams.get('id');
    if (!isGameId(id)) throw fail('BAD_INPUT', 'id must be a string of digits');
    await store.remove(id);
    res.writeHead(204).end();
    return;
  }

  if (route === 'GET /api/lists') {
    return sendJson(res, 200, await store.listLists());
  }

  if (route === 'POST /api/lists') {
    return sendJson(res, 201, await store.createList(await readJson(req)));
  }

  if (route === 'PATCH /api/lists') {
    const id = url.searchParams.get('id');
    if (!isListId(id)) throw fail('BAD_INPUT', 'id must be 12 hex characters');
    return sendJson(res, 200, await store.renameList(id, await readJson(req)));
  }

  if (route === 'DELETE /api/lists') {
    const id = url.searchParams.get('id');
    if (!isListId(id)) throw fail('BAD_INPUT', 'id must be 12 hex characters');
    await store.deleteList(id);
    res.writeHead(204).end();
    return;
  }

  if (route === 'GET /api/thing') {
    const id = url.searchParams.get('id');
    if (!isGameId(id)) throw fail('BAD_INPUT', 'id must be a string of digits');
    const game = parseThingItems(await bgg.thing([id])).find((item) => item.id === id);
    if (!game) throw fail('NOT_FOUND', 'No game with that id');
    return sendJson(res, 200, game);
  }

  if (route === 'GET /api/index/status') {
    const current = index.current;
    return sendJson(res, 200, current
      ? { ready: true, count: current.entries.length, builtAt: current.builtAt }
      : { ready: false, count: 0, builtAt: null });
  }

  if (route === 'POST /api/index/import') {
    const built = buildIndex(await readText(req, MAX_IMPORT_BYTES));
    await saveIndex(dataDir, built);
    index.current = built;
    return sendJson(res, 200, { count: built.entries.length, builtAt: built.builtAt });
  }

  if (route === 'GET /api/search') {
    const q = (url.searchParams.get('q') ?? '').trim();
    if (q.length < 2 || q.length > 100) throw fail('BAD_INPUT', 'q must be 2 to 100 characters');
    const local = index.current
      ? queryIndex(index.current, q).map((r) => ({ ...r, source: 'index' }))
      : [];
    if (url.searchParams.get('live') !== '1') return sendJson(res, 200, local);

    const xml = await bgg.search(q);
    if (xml === null) {
      res.writeHead(204).end(); // a newer search superseded this one
      return;
    }
    const seen = new Set(local.map((r) => r.id));
    const live = parseSearchItems(xml)
      .filter((r) => !seen.has(r.id))
      .map((r) => ({ ...r, source: 'live' }));
    return sendJson(res, 200, [...local, ...live].slice(0, MAX_RESULTS));
  }

  throw fail('NOT_FOUND', 'Not found');
}

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw fail('NOT_FOUND', 'Not found');

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw fail('BAD_INPUT', 'Malformed URL');
  }
  if (pathname === '/') pathname = '/index.html';

  const file = path.resolve(PUBLIC, `.${pathname}`);
  if (!file.startsWith(PUBLIC + path.sep)) throw fail('NOT_FOUND', 'Not found');

  const type = MIME[path.extname(file)];
  if (!type) throw fail('NOT_FOUND', 'Not found');

  let body;
  try {
    body = await readFile(file);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'EISDIR') throw fail('NOT_FOUND', 'Not found');
    throw err;
  }
  res.writeHead(200, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
  res.end(req.method === 'HEAD' ? undefined : body);
}

/**
 * Starts the HTTP server on 127.0.0.1 only.
 * @param {number} [port] 0 picks a free port
 * @param {{dataDir?: string, bgg?: object}} [options] `bgg` overrides the BGG client (tests)
 * @returns {Promise<import('node:http').Server>}
 */
export async function start(port = DEFAULT_PORT, { dataDir = resolveDataDir(), bgg } = {}) {
  const store = createStore(dataDir);
  const client = bgg ?? createBggClient({ dataDir, env: process.env });
  const index = { current: await loadIndex(dataDir) };
  const allowedHosts = new Set();
  const allowedOrigins = () => [...allowedHosts].map((host) => `http://${host}`);

  const server = createServer(async (req, res) => {
    try {
      if (!allowedHosts.has(req.headers.host)) throw fail('FORBIDDEN', 'Host not allowed');
      const origin = req.headers.origin;
      const mutating = req.method !== 'GET' && req.method !== 'HEAD';
      if (mutating && origin && !allowedOrigins().includes(origin)) {
        throw fail('FORBIDDEN', 'Cross-origin request not allowed');
      }

      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url, { store, bgg: client, index, dataDir });
      } else {
        await serveStatic(req, res, url);
      }
    } catch (err) {
      sendError(res, err);
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const bound = server.address().port;
      allowedHosts.add(`127.0.0.1:${bound}`);
      allowedHosts.add(`localhost:${bound}`);
      resolve(server);
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const server = await start(port);
  console.log(`Board Game Catalogue running at http://127.0.0.1:${server.address().port}`);
}
