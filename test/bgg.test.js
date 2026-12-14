import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBggClient, MAX_QUEUE_DEPTH, NEGATIVE_TTL_MS, THING_BATCH_MAX } from '../src/bggClient.js';
import { decodeEntities, parseThingItems } from '../src/xml.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const EMPTY_ITEMS = '<items></items>';

function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}

/** Fake fetch that records each call's time and returns scripted responses. */
function fakeFetch(clock, respond) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, auth: options.headers.Authorization, at: clock.now() });
    return respond(calls.length, url);
  };
  return { fetchImpl, calls };
}

const ok = (body) => new Response(body, { status: 200 });
const status = (code) => new Response('', { status: code });

describe('parseThingItems', () => {
  it('normalises a /thing item and decodes entities', async () => {
    const xml = await readFile(path.join(FIXTURES, 'bgg-thing-13.xml'), 'utf8');
    const [game] = parseThingItems(xml);
    assert.deepEqual(game, {
      id: '13',
      name: 'CATAN',
      year: '1995',
      image: 'https://cf.geekdo-images.com/img/example.jpg?a=1&b=2',
      minPlayers: '3',
      maxPlayers: '4',
      playTime: '120',
    });
  });

  it('returns an empty list for an unknown id', () => {
    assert.deepEqual(parseThingItems(EMPTY_ITEMS), []);
  });

  it('decodes numeric and named entities', () => {
    assert.equal(decodeEntities('Tom &amp; Jerry &#65; &#x42;'), 'Tom & Jerry A B');
  });
});

describe('bgg client', () => {
  let dir;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'bgc-bgg-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('spaces upstream calls by the minimum gap even under parallel load', async () => {
    const clock = fakeClock();
    const { fetchImpl, calls } = fakeFetch(clock, () => ok(EMPTY_ITEMS));
    const client = createBggClient({
      dataDir: dir, env: { BGG_TOKEN: 't' }, fetchImpl, now: clock.now, sleep: clock.sleep,
    });

    await Promise.all(Array.from({ length: MAX_QUEUE_DEPTH }, (_, i) => client.thing([String(i + 1)])));

    assert.equal(calls.length, MAX_QUEUE_DEPTH);
    for (let i = 1; i < calls.length; i += 1) {
      assert.ok(calls[i].at - calls[i - 1].at >= 5000, `call ${i} too soon`);
    }
    assert.equal(calls[0].auth, 'Bearer t');
  });

  it('retries 503 with backoff and then succeeds', async () => {
    const clock = fakeClock();
    const { fetchImpl, calls } = fakeFetch(clock, (n) => (n === 1 ? status(503) : ok(EMPTY_ITEMS)));
    const client = createBggClient({
      dataDir: dir, env: { BGG_TOKEN: 't' }, fetchImpl, now: clock.now, sleep: clock.sleep,
    });

    assert.equal(await client.thing(['13']), EMPTY_ITEMS);
    assert.equal(calls.length, 2);
  });

  it('maps a 401 to BGG_AUTH without retrying', async () => {
    const clock = fakeClock();
    const { fetchImpl, calls } = fakeFetch(clock, () => status(401));
    const client = createBggClient({
      dataDir: dir, env: { BGG_TOKEN: 't' }, fetchImpl, now: clock.now, sleep: clock.sleep,
    });

    await assert.rejects(client.thing(['13']), { code: 'BGG_AUTH' });
    assert.equal(calls.length, 1);
  });

  it('fails with BGG_AUTH and makes no request when no token is configured', async () => {
    const clock = fakeClock();
    const { fetchImpl, calls } = fakeFetch(clock, () => ok(EMPTY_ITEMS));
    const client = createBggClient({
      dataDir: dir, env: {}, fetchImpl, now: clock.now, sleep: clock.sleep,
    });

    await assert.rejects(client.thing(['13']), { code: 'BGG_AUTH' });
    assert.equal(calls.length, 0);
  });

  it('serves a repeated /thing request from cache', async () => {
    const clock = fakeClock();
    const { fetchImpl, calls } = fakeFetch(clock, () => ok(EMPTY_ITEMS));
    const client = createBggClient({
      dataDir: dir, env: { BGG_TOKEN: 't' }, fetchImpl, now: clock.now, sleep: clock.sleep,
    });

    await client.thing(['13']);
    await client.thing(['13']);
    assert.equal(calls.length, 1);
  });

  it('rejects batches over the BGG limit before any request', async () => {
    const clock = fakeClock();
    const { fetchImpl, calls } = fakeFetch(clock, () => ok(EMPTY_ITEMS));
    const client = createBggClient({
      dataDir: dir, env: { BGG_TOKEN: 't' }, fetchImpl, now: clock.now, sleep: clock.sleep,
    });
    const ids = Array.from({ length: THING_BATCH_MAX + 1 }, (_, i) => String(i + 1));

    await assert.rejects(client.thing(ids), { code: 'BAD_INPUT' });
    assert.equal(calls.length, 0);
  });

  it('caches an empty search for 24 h so repeated misses do not reach BGG', async () => {
    let t = 0;
    const clock = { now: () => t, sleep: async (ms) => { t += ms; } };
    const empty = await readFile(path.join(FIXTURES, 'bgg-search-empty.xml'), 'utf8');
    const { fetchImpl, calls } = fakeFetch(clock, () => ok(empty));
    const client = createBggClient({
      dataDir: dir, env: { BGG_TOKEN: 't' }, fetchImpl, now: clock.now, sleep: clock.sleep,
    });

    await client.search('Nonexistent Game');
    await client.search('nonexistent   game!');
    assert.equal(calls.length, 1, 'normalised repeat is served from cache');

    t += NEGATIVE_TTL_MS + 1;
    await client.search('Nonexistent Game');
    assert.equal(calls.length, 2, 'expired negative entry is refetched');
  });

  it('does not cache a non-empty search', async () => {
    const clock = fakeClock();
    const found = await readFile(path.join(FIXTURES, 'bgg-search-catan.xml'), 'utf8');
    const { fetchImpl, calls } = fakeFetch(clock, () => ok(found));
    const client = createBggClient({
      dataDir: dir, env: { BGG_TOKEN: 't' }, fetchImpl, now: clock.now, sleep: clock.sleep,
    });

    await client.search('catan');
    await client.search('catan');
    assert.equal(calls.length, 2);
  });

  it('resolves an older queued search to null when a newer one has arrived (latest wins)', async () => {
    const clock = fakeClock();
    const { fetchImpl, calls } = fakeFetch(clock, () => ok(EMPTY_ITEMS));
    const client = createBggClient({
      dataDir: dir, env: { BGG_TOKEN: 't' }, fetchImpl, now: clock.now, sleep: clock.sleep,
    });

    const older = client.search('alpha query');
    const newer = client.search('beta query');
    assert.equal(await older, null);
    assert.equal(await newer, EMPTY_ITEMS);
    assert.equal(calls.length, 1, 'the superseded search never reaches BGG');
  });

  it('answers BGG_BUSY once the queue is full', async () => {
    const clock = fakeClock();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { fetchImpl } = fakeFetch(clock, async () => {
      await gate;
      return ok(EMPTY_ITEMS);
    });
    const client = createBggClient({
      dataDir: dir, env: { BGG_TOKEN: 't' }, fetchImpl, now: clock.now, sleep: clock.sleep,
    });

    const pending = Array.from({ length: MAX_QUEUE_DEPTH }, (_, i) => client.thing([String(i + 1)]));
    await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(client.thing(['99']), { code: 'BGG_BUSY' });

    release();
    await Promise.all(pending);
  });
});
