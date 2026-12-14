import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';

import os from 'node:os';
import path from 'node:path';
import {
  fitToDisplays,
  readWindowState,
  sanitizeWindowState,
  writeWindowState,
} from '../src/windowState.js';

describe('windowState', () => {
  let dir;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'bgc-window-'));
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('rejects non-numeric and too-small sizes, and clamps huge ones', () => {
    assert.equal(sanitizeWindowState({ width: 'big', height: 800 }), null);
    assert.equal(sanitizeWindowState({ width: 200, height: 800 }), null);
    assert.equal(sanitizeWindowState(null), null);
    assert.equal(sanitizeWindowState({ width: 99999, height: 800 }).width, 10000);
  });

  it('drops a position that is only a partial pair', () => {
    const state = sanitizeWindowState({ width: 900, height: 700, x: 10 });
    assert.equal('x' in state, false);
  });

  it('keeps a position that is on a display and drops one that is not', () => {
    const areas = [{ x: 0, y: 0, width: 1920, height: 1040 }];
    const onScreen = { width: 900, height: 700, x: 100, y: 100, maximized: false };
    const offScreen = { width: 900, height: 700, x: 5000, y: 100, maximized: false };
    assert.deepEqual(fitToDisplays(onScreen, areas), onScreen);
    assert.equal('x' in fitToDisplays(offScreen, areas), false);
  });

  it('round-trips through window.json and treats corrupt files as absent', async () => {
    const dataDir = path.join(dir, 'data');
    await writeWindowState(dataDir, { width: 1000, height: 720, x: 20, y: 30, maximized: true });
    assert.deepEqual(await readWindowState(dataDir), {
      width: 1000, height: 720, x: 20, y: 30, maximized: true,
    });

    const corruptDir = path.join(dir, 'corrupt');
    await writeWindowState(corruptDir, { width: 1000, height: 720 });
    await writeFile(path.join(corruptDir, 'window.json'), '{not json');
    assert.equal(await readWindowState(corruptDir), null);
  });
});
