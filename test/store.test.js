import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStore, MANUAL_ID_BASE, toGamePatch, toGameRecord, toManualRecord } from '../src/store.js';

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

  it('keeps a game in the collection by default and moves it to the wish list', async () => {
    const store = createStore(path.join(dir, 'move'));
    await store.add(toGameRecord({ id: '13', name: 'CATAN' }));
    assert.equal((await store.list())[0].list, undefined);

    const moved = await store.update('13', toGamePatch({ list: 'wishlist' }));
    assert.equal(moved.list, 'wishlist');
    assert.equal(moved.edited?.list, undefined, 'list is not stored as an edit');

    await store.update('13', toGamePatch({ list: 'collection' }));
    assert.equal((await store.list())[0].list, 'collection');
  });

  it('rejects an unknown main list and an unknown custom list id', async () => {
    const store = createStore(path.join(dir, 'bad-list'));
    await store.add(toGameRecord({ id: '13', name: 'CATAN' }));
    assert.throws(() => toGamePatch({ list: 'shelf' }), { code: 'BAD_INPUT' });
    await assert.rejects(
      store.update('13', toGamePatch({ lists: ['aaaaaaaaaaaa'] })),
      { code: 'BAD_INPUT' },
    );
  });

  it('creates, renames and deletes custom lists, keeping the games on delete', async () => {
    const store = createStore(path.join(dir, 'lists'));
    await store.add(toGameRecord({ id: '13', name: 'CATAN' }));
    const list = await store.createList({ name: '  Two player  ' });
    assert.equal(list.name, 'Two player');
    assert.match(list.id, /^[0-9a-f]{12}$/);

    await store.update('13', toGamePatch({ lists: [list.id] }));
    const renamed = await store.renameList(list.id, { name: 'Couples' });
    assert.equal(renamed.name, 'Couples');
    assert.deepEqual((await store.listLists()).map((l) => l.name), ['Couples']);

    await store.deleteList(list.id);
    assert.deepEqual(await store.listLists(), []);
    const [game] = await store.list();
    assert.equal(game.name, 'CATAN', 'the game is kept');
    assert.deepEqual(game.lists, []);
    await store.deleteList(list.id); // missing id is a no-op
  });

  it('rejects duplicate list names ignoring case, and reserved names', async () => {
    const store = createStore(path.join(dir, 'list-names'));
    await store.createList({ name: 'Party' });
    await assert.rejects(store.createList({ name: 'party' }), { code: 'BAD_INPUT' });
    await assert.rejects(store.createList({ name: 'Wish list' }), { code: 'BAD_INPUT' });
    await assert.rejects(store.createList({ name: '   ' }), { code: 'BAD_INPUT' });
  });

  it('keeps list membership when a BGG game is reset', async () => {
    const store = createStore(path.join(dir, 'reset-lists'));
    const list = await store.createList({ name: 'Favourites' });
    await store.add(toGameRecord({ id: '13', name: 'CATAN' }));
    await store.update('13', toGamePatch({ year: '1999', lists: [list.id], list: 'wishlist' }));
    const reset = await store.update('13', toGamePatch({ reset: true }));
    assert.equal(reset.year, undefined);
    assert.equal(reset.list, 'wishlist');
    assert.deepEqual(reset.lists, [list.id]);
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

describe('manual games and edits', () => {
  let dir;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'bgc-edit-'));
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('assigns manual ids above the BGG range, one after another', async () => {
    const store = createStore(path.join(dir, 'manual-ids'));
    const first = await store.addManual(toManualRecord({ name: 'Home game' }));
    const second = await store.addManual(toManualRecord({ name: 'Another' }));
    assert.equal(first.id, String(MANUAL_ID_BASE + 1));
    assert.equal(second.id, String(MANUAL_ID_BASE + 2));
    assert.equal(first.source, 'manual');
  });

  it('keeps BGG base fields and records edits in `edited`, then resets them', async () => {
    const store = createStore(path.join(dir, 'overlay'));
    await store.add(toGameRecord({ id: '13', name: 'CATAN', year: '1995' }));
    const edited = await store.update('13', toGamePatch({ year: '1996', playTime: '' }));
    assert.deepEqual(edited.edited, { year: '1996', playTime: null });
    assert.equal(edited.name, 'CATAN');
    assert.equal(edited.year, '1995');

    const reset = await store.update('13', toGamePatch({ reset: true }));
    assert.equal(reset.edited, undefined);
    assert.equal(reset.year, '1995');
  });

  it('edits a manual game in place and clears fields set to null', async () => {
    const store = createStore(path.join(dir, 'manual-edit'));
    const game = await store.addManual(toManualRecord({ name: 'Home game', year: '2020' }));
    const updated = await store.update(game.id, toGamePatch({ name: 'Home game v2', year: null }));
    assert.equal(updated.name, 'Home game v2');
    assert.equal('year' in updated, false);
    assert.equal(updated.id, game.id);
    await assert.rejects(store.update(game.id, toGamePatch({ reset: true })), { code: 'BAD_INPUT' });
  });

  it('returns NOT_FOUND when editing an unknown id', async () => {
    const store = createStore(path.join(dir, 'missing'));
    await assert.rejects(store.update('13', toGamePatch({ year: '1995' })), { code: 'NOT_FOUND' });
  });
});

describe('toGamePatch and toManualRecord', () => {
  it('treats empty values as clears and refuses to clear the name', () => {
    assert.deepEqual(toGamePatch({ year: '', image: null }), { year: null, image: null });
    assert.throws(() => toGamePatch({ name: '  ' }), { code: 'BAD_INPUT' });
  });

  it('accepts reset only as {reset: true}', () => {
    assert.deepEqual(toGamePatch({ reset: true }), { reset: true });
  });

  it('requires a name for manual games and never takes a client id', () => {
    assert.throws(() => toManualRecord({ name: '' }), { code: 'BAD_INPUT' });
    assert.deepEqual(toManualRecord({ name: 'Home', id: '13' }), { source: 'manual', name: 'Home' });
  });
});
