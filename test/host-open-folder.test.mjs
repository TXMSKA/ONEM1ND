import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { hostFixture } from './host-fixture.mjs';

// The host calls openFolder (4-02e, "Open in explorer") and folderIsEmpty (6-02c, "The folder is empty."): an absolute path of a
// directory that exists, asked by the viewer frame only. A file is never opened.
async function folders() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-open-folder-'));
  const empty = path.join(root, 'empty'), full = path.join(root, 'full'), file = path.join(full, 'plants.json');
  await mkdir(empty); await mkdir(full); await writeFile(file, '{}');
  return { root, empty, full, file, missing: path.join(root, 'nothing-here') };
}

test('openFolder opens a directory and only a directory', async t => {
  const host = await hostFixture(t), place = await folders();
  assert.equal(await host.invoke('hivem1nd:open-folder', host.viewer(), place.full), true);
  assert.deepEqual(host.calls.openPath, [path.resolve(place.full)]);
  for (const refused of [place.file, 'plants', path.join('..', 'plants'), place.missing, '', null, 42, `${place.full}\0`, 'x'.repeat(5000)]) {
    assert.equal(await host.invoke('hivem1nd:open-folder', host.viewer(), refused), false, String(refused).slice(0, 40));
  }
  assert.equal(host.calls.openPath.length, 1, 'a file, a relative path and a missing path reach no explorer');
});

test('openFolder from a caller that is not the viewer frame is refused', async t => {
  const host = await hostFixture(t), place = await folders();
  await assert.rejects(async () => host.invoke('hivem1nd:open-folder', host.stranger(), place.full), /verified local Map/);
  const other = host.viewer();
  other.senderFrame = { url: other.senderFrame.url };
  await assert.rejects(async () => host.invoke('hivem1nd:open-folder', other, place.full), /verified local Map/);
  assert.equal(host.calls.openPath.length, 0);
});

test('openFolder reports false when the explorer cannot open it', async t => {
  const host = await hostFixture(t, { openError: 'Failed to open path' }), place = await folders();
  assert.equal(await host.invoke('hivem1nd:open-folder', host.viewer(), place.full), false);
  assert.equal(host.calls.openPath.length, 1);
});

test('folderIsEmpty: an empty directory is true, one with a file in it false, anything else null', async t => {
  const host = await hostFixture(t), place = await folders();
  assert.equal(await host.invoke('hivem1nd:folder-is-empty', host.viewer(), place.empty), true);
  assert.equal(await host.invoke('hivem1nd:folder-is-empty', host.viewer(), place.full), false);
  for (const refused of [place.file, 'plants', place.missing, '', undefined]) {
    assert.equal(await host.invoke('hivem1nd:folder-is-empty', host.viewer(), refused), null, String(refused));
  }
});

test('folderIsEmpty from a caller that is not the viewer frame is refused', async t => {
  const host = await hostFixture(t), place = await folders();
  await assert.rejects(async () => host.invoke('hivem1nd:folder-is-empty', host.stranger(), place.empty), /verified local Map/);
});

test('the bridge names the three new calls and folderIsEmpty beside browseFolder', async () => {
  const { readFile } = await import('node:fs/promises');
  const preload = await readFile(new URL('../gui/preload.cjs', import.meta.url), 'utf8');
  for (const name of ['onNoticeOpen', 'setTray', 'openFolder', 'folderIsEmpty']) assert.match(preload, new RegExp(`\\b${name}:`), name);
  assert.match(preload, /'hivem1nd:notice-open'/);
});
