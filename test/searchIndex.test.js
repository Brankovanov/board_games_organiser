import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildIndex,
  loadIndex,
  normalise,
  parseCsv,
  queryIndex,
  saveIndex,
} from '../src/searchIndex.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

describe('parseCsv', () => {
  it('handles quoted commas, doubled quotes, CRLF, BOM and embedded newlines', () => {
    const rows = parseCsv('\uFEFFa,b\r\n"x, y","say ""hi"""\r\n"multi\nline",z\r\n');
    assert.deepEqual(rows, [
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['multi\nline', 'z'],
    ]);
  });

  it('keeps empty fields and skips blank lines', () => {
    assert.deepEqual(parseCsv('a,,c\n\n,\n'), [['a', '', 'c'], ['', '']]);
  });
});

describe('normalise', () => {
  it('strips diacritics and punctuation and lowercases', () => {
    assert.equal(normalise('Pandémie!'), 'pandemie');
    assert.equal(normalise('  Ticket to Ride:  Europe '), 'ticket to ride europe');
  });
});

describe('buildIndex and queryIndex', () => {
  let index;
  before(async () => {
    index = buildIndex(await readFile(path.join(FIXTURES, 'bgg-dump-sample.csv'), 'utf8'));
  });

  it('sorts by usersrated and keeps missing rank as null', () => {
    assert.equal(index.entries[0].name, 'CATAN');
    const unranked = index.entries.find((e) => e.id === '99999');
    assert.equal(unranked.rank, null);
    assert.equal(unranked.year, undefined);
  });

  it('rejects a CSV without id and name columns', () => {
    assert.throws(() => buildIndex('foo,bar\n1,2\n'), { code: 'BAD_INPUT' });
  });

  it('ranks an exact match first, then name prefixes', () => {
    const ids = queryIndex(index, 'catan').map((r) => r.id);
    assert.equal(ids[0], '13');
    assert.ok(ids.includes('70000') === false, 'expansions hidden for short queries');
  });

  it('matches across diacritics both ways', () => {
    assert.equal(queryIndex(index, 'Pandemie')[0].name, 'Pandémie');
    assert.equal(queryIndex(index, 'pandémie')[0].name, 'Pandémie');
  });

  it('matches word prefixes in any position', () => {
    assert.equal(queryIndex(index, 'europe ticket')[0].id, '50000');
  });

  it('shows expansions when the query is long or nothing else matches', () => {
    assert.equal(queryIndex(index, 'catan seafarers')[0].id, '70000');
  });

  it('returns nothing for a query with no letters or digits', () => {
    assert.deepEqual(queryIndex(index, '!!!'), []);
  });

  it('answers a 150k-row query within the interactive budget', () => {
    const rows = ['id,name,yearpublished,rank,usersrated,is_expansion'];
    for (let i = 1; i <= 150000; i += 1) {
      rows.push(`${i},Game ${i} ${(i * 7919) % 1000} Quest,${2000 + (i % 20)},${i},${i % 5000},0`);
    }
    rows.push('999999,Catanesque Special,2020,1,1,0');
    const big = buildIndex(rows.join('\n'));
    // Linear scan: best of several runs keeps the check stable on a busy machine.
    let best = Infinity;
    let hits;
    for (let run = 0; run < 5; run += 1) {
      const start = performance.now();
      hits = queryIndex(big, 'catan');
      best = Math.min(best, performance.now() - start);
    }
    assert.equal(hits[0].id, '999999');
    assert.ok(best < 50, `query took ${best.toFixed(1)} ms`);
  });
});

describe('index persistence', () => {
  let dir;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'bgc-index-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('round-trips through saveIndex and loadIndex', async () => {
    const index = buildIndex('id,name\n13,CATAN\n');
    assert.equal(await loadIndex(dir), null);
    await saveIndex(dir, index);
    assert.deepEqual(await loadIndex(dir), index);
  });

  it('treats a corrupt file as not imported and logs it', async () => {
    const log = mock.method(console, 'error', () => {});
    try {
      await writeFile(path.join(dir, 'index', 'bgg-index.json'), '{not json', 'utf8');
      assert.equal(await loadIndex(dir), null);
      assert.equal(log.mock.callCount(), 1);
    } finally {
      log.mock.restore();
    }
  });
});
