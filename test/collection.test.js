import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PREFS,
  diffGame,
  effectiveGame,
  filterGames,
  inList,
  listOf,
  readPreferences,
  savePreferences,
  sortGames,
} from '../public/collection.js';

test('games without a list field belong to the collection, not the wish list', () => {
  assert.equal(listOf({ id: '1' }), 'collection');
  assert.equal(listOf({ id: '1', list: 'wishlist' }), 'wishlist');
  assert.equal(inList({ id: '1' }, 'collection'), true);
  assert.equal(inList({ id: '1' }, 'wishlist'), false);
});

test('custom list tabs only show games that carry that list id', () => {
  const game = { id: '1', lists: ['aaaaaaaaaaaa'] };
  assert.equal(inList(game, 'aaaaaaaaaaaa'), true);
  assert.equal(inList(game, 'bbbbbbbbbbbb'), false);
  assert.equal(inList({ id: '2' }, 'aaaaaaaaaaaa'), false);
});

test('effectiveGame overlays edits on the BGG data and drops null edits', () => {
  const stored = { id: '13', name: 'CATAN', year: '1995', playTime: '120', edited: { year: '1996', playTime: null } };
  assert.deepEqual(effectiveGame(stored), { id: '13', name: 'CATAN', year: '1996' });
  const plain = { id: '13', name: 'CATAN' };
  assert.equal(effectiveGame(plain), plain);
});

test('diffGame returns only changed fields, with cleared fields as null', () => {
  const current = { name: 'CATAN', year: '1995', minPlayers: '3' };
  const values = { name: 'CATAN', year: '1996', minPlayers: '', maxPlayers: '4', playTime: '', image: '' };
  assert.deepEqual(diffGame(current, values), { year: '1996', minPlayers: null, maxPlayers: '4' });
});

const games = [
  { id: '1', name: 'Wingspan', year: '2019', minPlayers: '1', maxPlayers: '5', playTime: '70', addedAt: '2026-01-02T00:00:00.000Z' },
  { id: '2', name: 'Azul', year: '2017', minPlayers: '2', maxPlayers: '4', playTime: '45', addedAt: '2026-01-03T00:00:00.000Z', source: 'manual' },
  { id: '3', name: 'Été Éclair', addedAt: '2026-01-01T00:00:00.000Z', source: 'manual' },
  { id: '4', name: 'catan', year: '1995', minPlayers: '3', maxPlayers: '4', playTime: '120', addedAt: '2026-01-04T00:00:00.000Z' },
];
const ids = (list) => list.map((g) => g.id);

test('filterGames matches names ignoring case and diacritics', () => {
  assert.deepEqual(ids(filterGames(games, { name: '  ETE ' })), ['3']);
  assert.deepEqual(ids(filterGames(games, { name: 'CATAN' })), ['4']);
});

test('filterGames with no criteria returns every game', () => {
  assert.equal(filterGames(games, {}).length, games.length);
  assert.equal(filterGames(games, { name: '   ', yearFrom: '', source: 'all' }).length, games.length);
});

test('filterGames applies a year range and excludes games without a year when it is set', () => {
  assert.deepEqual(ids(filterGames(games, { yearFrom: '2000', yearTo: '2019' })), ['1', '2']);
  assert.deepEqual(ids(filterGames(games, { yearTo: '2017' })), ['2', '4']);
});

test('filterGames keeps games whose player range includes the count', () => {
  assert.deepEqual(ids(filterGames(games, { players: '4' })), ['1', '2', '4']);
  assert.deepEqual(ids(filterGames(games, { players: '6' })), []);
});

test('filterGames applies a maximum play time and excludes games without one', () => {
  assert.deepEqual(ids(filterGames(games, { maxTime: '60' })), ['2']);
});

test('filterGames combines criteria and filters by source', () => {
  assert.deepEqual(ids(filterGames(games, { source: 'manual' })), ['2', '3']);
  assert.deepEqual(ids(filterGames(games, { source: 'bgg', players: '4', maxTime: '100' })), ['1']);
  assert.deepEqual(ids(filterGames(games, { source: 'manual', yearFrom: '2018' })), []);
});

test('sortGames by a text key sorts A to Z or Z to A with name as the tie breaker', () => {
  const before = ids(games);
  assert.deepEqual(sortGames(games, 'name', 'asc').map((g) => g.name), ['Azul', 'catan', 'Été Éclair', 'Wingspan']);
  assert.deepEqual(sortGames(games, 'name', 'desc').map((g) => g.name), ['Wingspan', 'Été Éclair', 'catan', 'Azul']);
  assert.deepEqual(ids(games), before, 'input is not mutated');
});

test('sortGames by a number key in both directions keeps games without a value last', () => {
  assert.deepEqual(ids(sortGames(games, 'year', 'asc')), ['4', '2', '1', '3']);
  assert.deepEqual(ids(sortGames(games, 'year', 'desc')), ['1', '2', '4', '3']);
  assert.deepEqual(ids(sortGames(games, 'playTime', 'desc')), ['4', '1', '2', '3']);
});

test('sortGames by date added and by source', () => {
  assert.deepEqual(ids(sortGames(games, 'added', 'desc')), ['4', '2', '1', '3']);
  assert.deepEqual(ids(sortGames(games, 'source', 'asc')), ['4', '1', '2', '3']);
});

test('sortGames falls back to name for an unknown key', () => {
  assert.deepEqual(ids(sortGames(games, 'bogus')), ['2', '4', '3', '1']);
});

test('readPreferences returns saved valid values and defaults for anything else', () => {
  const storage = (value) => ({ getItem: () => value });
  assert.deepEqual(
    readPreferences(storage('{"sort":"year","dir":"desc","view":"cards"}')),
    { sort: 'year', dir: 'desc', view: 'cards' },
  );
  assert.deepEqual(readPreferences(storage('{"sort":"nonsense","dir":"up","view":"grid"}')), DEFAULT_PREFS);
  assert.deepEqual(readPreferences(storage('not json')), DEFAULT_PREFS);
  assert.deepEqual(readPreferences(storage(null)), DEFAULT_PREFS);
  const broken = { getItem: () => { throw new Error('denied'); } };
  assert.deepEqual(readPreferences(broken), DEFAULT_PREFS);
});

test('savePreferences writes JSON that readPreferences reads back', () => {
  const stored = {};
  const storage = { setItem: (key, value) => { stored[key] = value; }, getItem: (key) => stored[key] };
  savePreferences({ sort: 'added', dir: 'desc', view: 'table' }, storage);
  assert.deepEqual(readPreferences(storage), { sort: 'added', dir: 'desc', view: 'table' });
});
