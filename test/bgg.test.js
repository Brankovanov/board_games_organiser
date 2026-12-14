import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBggClient, THING_BATCH_MAX } from '../src/bggClient.js';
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

    await Promise.all(Array.from({ length: 10 }, (_, i) => client.thing([String(i + 1)])));

    assert.equal(calls.length, 10);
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
});
