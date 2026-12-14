import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { saveToken, validateToken } from '../src/token.js';

describe('token', () => {
  let dir;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'bgc-token-'));
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('rejects empty, spaced, non-string and oversized tokens', () => {
    for (const bad of ['', '   ', 'abc def', 42, null, 'x'.repeat(201)]) {
      assert.throws(() => validateToken(bad), { code: 'BAD_INPUT' });
    }
  });

  it('trims surrounding whitespace from a pasted token', () => {
    assert.equal(validateToken('  abc123 \n'), 'abc123');
  });

  it('writes the trimmed token to DATA_DIR/token.txt, replacing an old one', async () => {
    const dataDir = path.join(dir, 'data');
    await saveToken(dataDir, 'first');
    await saveToken(dataDir, '  second\n');
    assert.equal(await readFile(path.join(dataDir, 'token.txt'), 'utf8'), 'second\n');
  });

  it('leaves the old token untouched when the new one is invalid', async () => {
    const dataDir = path.join(dir, 'keep');
    await saveToken(dataDir, 'original');
    await assert.rejects(saveToken(dataDir, 'bad token'), { code: 'BAD_INPUT' });
    assert.equal(await readFile(path.join(dataDir, 'token.txt'), 'utf8'), 'original\n');
  });
});
