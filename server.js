import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT, resolveDataDir } from './src/config.js';
import { fail, readJson, sendError, sendJson } from './src/http.js';
import { createStore, isGameId, toGameRecord } from './src/store.js';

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

async function handleApi(req, res, url, store) {
  const route = `${req.method} ${url.pathname}`;

  if (route === 'GET /api/games') {
    return sendJson(res, 200, await store.list());
  }

  if (route === 'POST /api/games') {
    const record = toGameRecord(await readJson(req));
    const { game, created } = await store.add(record);
    return sendJson(res, created ? 201 : 200, game);
  }

  if (route === 'DELETE /api/games') {
    const id = url.searchParams.get('id');
    if (!isGameId(id)) throw fail('BAD_INPUT', 'id must be a string of digits');
    await store.remove(id);
    res.writeHead(204).end();
    return;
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
 * @param {{dataDir?: string}} [options]
 * @returns {Promise<import('node:http').Server>}
 */
export function start(port = DEFAULT_PORT, { dataDir = resolveDataDir() } = {}) {
  const store = createStore(dataDir);
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url, store);
      } else {
        await serveStatic(req, res, url);
      }
    } catch (err) {
      sendError(res, err);
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const server = await start(port);
  console.log(`Board Game Catalogue running at http://127.0.0.1:${server.address().port}`);
}
