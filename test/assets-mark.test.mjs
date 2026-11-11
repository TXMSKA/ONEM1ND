import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const KIT_PATH = path.resolve(import.meta.dirname, '..');

test('the kit ships the six-node mark as its icon', async () => {
  const icon = await readFile(path.join(KIT_PATH, 'assets', 'installer.ico'));
  assert.equal(icon.readUInt16LE(0), 0);
  assert.equal(icon.readUInt16LE(2), 1);
  const sizes = Array.from({ length: icon.readUInt16LE(4) }, (_, index) => icon[6 + index * 16] || 256);
  for (const size of [16, 24, 32, 48, 64, 128, 256]) assert.ok(sizes.includes(size), `${size} px image is present in ${sizes}`);
  const mark = await readFile(path.join(KIT_PATH, 'assets', 'mark.svg'), 'utf8');
  const favicon = await readFile(path.join(KIT_PATH, 'gui', 'app', 'favicon.svg'), 'utf8');
  for (const hexagon of favicon.match(/d="[^"]+"/g)) assert.ok(mark.includes(hexagon), `mark.svg holds ${hexagon}`);
  assert.equal(mark.includes('M72 65'), false, 'the old H is gone');
  for (const paint of ['#82977a', '#688c3e', '#7b956e']) {
    assert.equal(mark.includes(paint), true, paint);
    assert.equal(favicon.includes(paint), true, paint);
  }
});
