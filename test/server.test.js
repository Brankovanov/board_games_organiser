import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../server.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

describe('HTTP API', () => {
  let dir;
  let server;
  let base;
  let port;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'bgc-api-'));
    const thingXml = await readFile(path.join(FIXTURES, 'bgg-thing-13.xml'), 'utf8');
    const searchXml = await readFile(path.join(FIXTURES, 'bgg-search-catan.xml'), 'utf8');
    const bgg = {
      thing: async (ids) => (ids[0] === '13' ? thingXml : '<items></items>'),
      search: async (q) => (q === 'superseded' ? null : searchXml),
    };
    server = await start(0, { dataDir: dir, bgg });
    port = server.address().port;
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  /** Raw request so tests can set Host and Origin, which fetch controls. */
  const rawRequest = (method, reqPath, { headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end(body);
    });

  const post = (body, raw = false) =>
    fetch(`${base}/api/games`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: raw ? body : JSON.stringify(body),
    });

  it('creates a game (201), returns it idempotently (200), and lists it', async () => {
    const created = await post({ id: '13', name: 'CATAN', year: '1995' });
    assert.equal(created.status, 201);
    const game = await created.json();
    assert.equal(game.id, '13');
    assert.ok(game.addedAt);

    const again = await post({ id: '13', name: 'CATAN' });
    assert.equal(again.status, 200);
    assert.equal((await again.json()).addedAt, game.addedAt);

    const list = await (await fetch(`${base}/api/games`)).json();
    assert.equal(list.length, 1);
  });

  it('returns 204 on delete whether or not the game existed', async () => {
    await post({ id: '822', name: 'Carcassonne' });
    const first = await fetch(`${base}/api/games?id=822`, { method: 'DELETE' });
    const second = await fetch(`${base}/api/games?id=822`, { method: 'DELETE' });
    assert.equal(first.status, 204);
    assert.equal(second.status, 204);
  });

  it('rejects bad input with the documented error shape', async () => {
    const bad = await fetch(`${base}/api/games?id=abc`, { method: 'DELETE' });
    assert.equal(bad.status, 400);
    assert.deepEqual((await bad.json()).code, 'BAD_INPUT');

    const malformed = await post('{oops', true);
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).code, 'BAD_INPUT');

    const noName = await post({ id: '5' });
    assert.equal(noName.status, 400);
  });

  it('rejects bodies over the size cap with 413', async () => {
    const huge = JSON.stringify({ id: '1', name: 'x'.repeat(70 * 1024) });
    const res = await post(huge, true);
    assert.equal(res.status, 413);
    assert.equal((await res.json()).code, 'PAYLOAD_TOO_LARGE');
  });

  it('never serves files outside public/', async () => {
    const res = await fetch(`${base}/%2e%2e%2fserver.js`);
    assert.equal(res.status, 404);
    assert.equal((await res.json()).code, 'NOT_FOUND');
  });

  it('serves the static index page', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
  });

  it('normalises /api/thing results from the BGG client', async () => {
    const res = await fetch(`${base}/api/thing?id=13`);
    assert.equal(res.status, 200);
    const game = await res.json();
    assert.equal(game.name, 'CATAN');
    assert.equal(game.minPlayers, '3');
  });

  it('returns 404 from /api/thing for an unknown id and 400 for a bad id', async () => {
    const missing = await fetch(`${base}/api/thing?id=999999`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, 'NOT_FOUND');

    const bad = await fetch(`${base}/api/thing?id=abc`);
    assert.equal(bad.status, 400);
  });

  it('rejects a foreign Host header with 403', async () => {
    const status = await rawRequest('GET', '/api/games', { headers: { Host: 'evil.example' } });
    assert.equal(status, 403);
  });

  it('rejects a cross-origin write with 403', async () => {
    const status = await rawRequest('POST', '/api/games', {
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: 'http://evil.example',
        'Content-Type': 'application/json',
        'Content-Length': 2,
      },
      body: '{}',
    });
    assert.equal(status, 403);
  });

  it('rejects a non-JSON Content-Type with 400', async () => {
    const res = await fetch(`${base}/api/games`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{"id":"1","name":"x"}',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'BAD_INPUT');
  });

  it('reports index status as not ready before any import', async () => {
    const status = await (await fetch(`${base}/api/index/status`)).json();
    assert.deepEqual(status, { ready: false, count: 0, builtAt: null });
  });

  it('imports a CSV dump (text/csv), then searches it locally', async () => {
    const csv = await readFile(path.join(FIXTURES, 'bgg-dump-sample.csv'), 'utf8');
    const imported = await fetch(`${base}/api/index/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/csv' },
      body: csv,
    });
    assert.equal(imported.status, 200);
    assert.equal((await imported.json()).count, 6);

    const status = await (await fetch(`${base}/api/index/status`)).json();
    assert.equal(status.ready, true);

    const hits = await (await fetch(`${base}/api/search?q=pandemie`)).json();
    assert.equal(hits[0].name, 'Pandémie');
    assert.equal(hits[0].source, 'index');
  });

  it('rejects an import with the wrong Content-Type', async () => {
    const res = await fetch(`${base}/api/index/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(res.status, 400);
  });

  it('validates search length', async () => {
    const short = await fetch(`${base}/api/search?q=a`);
    assert.equal(short.status, 400);
    assert.equal((await short.json()).code, 'BAD_INPUT');
  });

  it('merges live results after local ones and tags their source', async () => {
    const hits = await (await fetch(`${base}/api/search?q=catan&live=1`)).json();
    assert.equal(hits[0].source, 'index');
    assert.ok(hits.some((h) => h.id === '9999' && h.source === 'live'));
    assert.equal(hits.filter((h) => h.id === '13').length, 1, 'no duplicate of a local hit');
  });

  it('returns 204 for a live search superseded by a newer one', async () => {
    const res = await fetch(`${base}/api/search?q=superseded&live=1`);
    assert.equal(res.status, 204);
  });

  it('adds a manual game with a new id and edits it with PATCH', async () => {
    const added = await fetch(`${base}/api/games`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'manual', name: 'Home game', year: '2024' }),
    });
    assert.equal(added.status, 201);
    const game = await added.json();
    assert.equal(game.source, 'manual');
    assert.ok(/^\d+$/.test(game.id));

    const patched = await fetch(`${base}/api/games?id=${game.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Home game v2', year: null }),
    });
    assert.equal(patched.status, 200);
    const body = await patched.json();
    assert.equal(body.name, 'Home game v2');
    assert.equal('year' in body, false);
  });

  it('rejects PATCH with a malformed id', async () => {
    const res = await fetch(`${base}/api/games?id=abc`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'BAD_INPUT');
  });
});
