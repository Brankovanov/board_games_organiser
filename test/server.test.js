import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { start } from '../server.js';

describe('HTTP API', () => {
  let dir;
  let server;
  let base;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'bgc-api-'));
    server = await start(0, { dataDir: dir });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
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
});
