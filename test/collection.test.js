import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffGame, effectiveGame, filterGames, readSortPreference, sortGames } from '../public/collection.js';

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
  { id: '1', name: 'Wingspan', year: '2019', addedAt: '2026-01-02T00:00:00.000Z' },
  { id: '2', name: 'Azul', year: '2017', addedAt: '2026-01-03T00:00:00.000Z' },
  { id: '3', name: 'Été Éclair', addedAt: '2026-01-01T00:00:00.000Z' },
  { id: '4', name: 'catan', year: '1995', addedAt: '2026-01-04T00:00:00.000Z' },
];

test('filterGames matches names ignoring case and diacritics', () => {
  assert.deepEqual(filterGames(games, '  ETE ').map((g) => g.id), ['3']);
  assert.deepEqual(filterGames(games, 'CATAN').map((g) => g.id), ['4']);
});

test('filterGames returns every game for a blank filter', () => {
  assert.equal(filterGames(games, '   ').length, games.length);
});

test('sortGames by name is case-insensitive and does not mutate the input', () => {
  const before = games.map((g) => g.id);
  assert.deepEqual(sortGames(games, 'name').map((g) => g.name), ['Azul', 'catan', 'Été Éclair', 'Wingspan']);
  assert.deepEqual(games.map((g) => g.id), before);
});

test('sortGames by year is newest first and puts games without a year last', () => {
  assert.deepEqual(sortGames(games, 'year').map((g) => g.id), ['1', '2', '4', '3']);
});

test('sortGames by date added is newest first', () => {
  assert.deepEqual(sortGames(games, 'added').map((g) => g.id), ['4', '2', '1', '3']);
});

test('sortGames falls back to name for an unknown key', () => {
  assert.deepEqual(sortGames(games, 'bogus').map((g) => g.id), ['2', '4', '3', '1']);
});

test('readSortPreference returns a saved valid key and defaults otherwise', () => {
  const storage = (value) => ({ getItem: () => value });
  assert.equal(readSortPreference(storage('year')), 'year');
  assert.equal(readSortPreference(storage('nonsense')), 'name');
  assert.equal(readSortPreference(storage(null)), 'name');
  const broken = { getItem: () => { throw new Error('denied'); } };
  assert.equal(readSortPreference(broken), 'name');
});
