import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStore, toGameRecord } from '../src/store.js';

describe('store', () => {
  let dir;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'bgc-store-'));
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('lists newest first and keeps the original addedAt on duplicate adds', async () => {
    const store = createStore(path.join(dir, 'a'));
    const first = await store.add(toGameRecord({ id: '13', name: 'CATAN' }));
    const second = await store.add(toGameRecord({ id: '13', name: 'CATAN renamed' }));
    await store.add(toGameRecord({ id: '822', name: 'Carcassonne' }));

    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal(second.game.addedAt, first.game.addedAt);
    const games = await store.list();
    assert.deepEqual(games.map((g) => g.id), ['822', '13']);
    assert.equal(games[1].name, 'CATAN');
  });

  it('does not lose updates under concurrent adds', async () => {
    const store = createStore(path.join(dir, 'concurrent'));
    const ids = Array.from({ length: 20 }, (_, i) => String(i + 1));
    await Promise.all(ids.map((id) => store.add(toGameRecord({ id, name: `Game ${id}` }))));
    assert.equal((await store.list()).length, 20);
  });

  it('removes a game and treats a missing id as a no-op', async () => {
    const store = createStore(path.join(dir, 'remove'));
    await store.add(toGameRecord({ id: '13', name: 'CATAN' }));
    await store.remove('13');
    await store.remove('13');
    assert.deepEqual(await store.list(), []);
  });

  it('leaves only games.json behind after writes (no temp files)', async () => {
    const sub = path.join(dir, 'atomic');
    const store = createStore(sub);
    await store.add(toGameRecord({ id: '13', name: 'CATAN' }));
    assert.deepEqual(await readdir(sub), ['games.json']);
  });

  it('fails with INTERNAL when games.json is corrupt', async () => {
    const sub = path.join(dir, 'corrupt');
    await mkdir(sub, { recursive: true });
    await writeFile(path.join(sub, 'games.json'), '{not json', 'utf8');
    await assert.rejects(createStore(sub).list(), { code: 'INTERNAL' });
  });
});

describe('toGameRecord', () => {
  it('rejects ids that are not digit strings', () => {
    assert.throws(() => toGameRecord({ id: 13, name: 'CATAN' }), { code: 'BAD_INPUT' });
    assert.throws(() => toGameRecord({ id: '1a', name: 'CATAN' }), { code: 'BAD_INPUT' });
  });

  it('drops unknown fields and requires a name', () => {
    assert.throws(() => toGameRecord({ id: '13', name: '   ' }), { code: 'BAD_INPUT' });
    const record = toGameRecord({ id: '13', name: ' CATAN ', year: 1995, rank: 4, addedAt: 'x' });
    assert.deepEqual(record, { id: '13', name: 'CATAN', year: '1995' });
  });
});
