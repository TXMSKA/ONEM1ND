// Task 146: every board frame against the real app in the same state, measured pixel by pixel (test/visual/framediff.mjs).
// One subtest per row of the table; a row above the pass line fails and is named with its percent. A frame whose text a wording rule
// changed after it was drawn is compared anyway and the failure says "stale frame": redraw the board first.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { CHROME } from './visual/chrome.mjs';
import { FLOWS, FRAME_NOW, PASS_LINE, TABLE, TOLERANCE, comparePictures, decodePng, encodePng, loadFrame, runRows } from './visual/framediff.mjs';

const picture = (width, height, paint) => {
  const data = Buffer.alloc(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel++) { const [r, g, b] = paint(pixel % width, (pixel / width) | 0); data.set([r, g, b, 255], pixel * 4); }
  return { width, height, data };
};

test('the comparison counts differing pixels and ignores anti-aliasing noise', () => {
  const base = picture(100, 50, () => [40, 44, 40]);
  assert.equal(comparePictures(base, base).percent, 0);
  // 10 x 10 pixels changed: 100 of 5000 pixels, 2 percent.
  const block = picture(100, 50, (x, y) => x < 10 && y < 10 ? [200, 44, 40] : [40, 44, 40]);
  const result = comparePictures(base, block);
  assert.deepEqual([result.differing, result.total, result.percent, result.box], [100, 5000, 2, { left: 0, top: 0, right: 9, bottom: 9 }]);
  // Noise at or under the tolerance is not a difference; one step over it is.
  assert.equal(comparePictures(base, picture(100, 50, () => [40 + TOLERANCE, 44, 40])).percent, 0);
  assert.equal(comparePictures(base, picture(100, 50, () => [40 + TOLERANCE + 1, 44, 40])).percent, 100);
  assert.equal(comparePictures(base, picture(100, 50, () => [40, 44, 40]), { tolerance: 0 }).percent, 0);
  // Another size is never a pass.
  const wrong = comparePictures(base, picture(100, 51, () => [40, 44, 40]));
  assert.equal(wrong.percent, 100); assert.match(wrong.sizeMismatch, /100x50 against 100x51/);
});

test('PNG files survive a round trip, and the diff picture marks every differing pixel red', () => {
  const a = picture(31, 17, (x, y) => [x * 8, y * 15, (x + y) * 5]);
  const again = decodePng(encodePng(a));
  assert.deepEqual([again.width, again.height], [31, 17]);
  assert.equal(Buffer.compare(again.data, a.data), 0);
  const b = picture(31, 17, (x, y) => x === 3 && y === 4 ? [255, 255, 255] : [x * 8, y * 15, (x + y) * 5]);
  const { diff, differing } = comparePictures(a, b);
  assert.equal(differing, 1);
  const at = (4 * 31 + 3) * 4;
  assert.deepEqual([...diff.data.subarray(at, at + 4)], [255, 32, 32, 255]);
});

test('the table maps each Settings frame to one scene state, once', () => {
  assert.equal(TABLE.length, 28);
  assert.equal(new Set(TABLE.map(row => row.id)).size, 28);
  assert.equal(new Set(TABLE.map(row => row.file)).size, 28);
  assert.equal(new Set(TABLE.map(row => row.screen)).size, 28);
  for (const row of TABLE) assert.deepEqual([row.board, row.scene, row.viewport], ['onem1nd-relay-plus', 'settings', [1440, 900]]);
  assert.equal(FRAME_NOW.getHours() * 60 + FRAME_NOW.getMinutes(), 9 * 60 + 12);
});

const ready = existsSync(path.join(FLOWS, 'boards', 'onem1nd-relay-plus.json')) && existsSync(CHROME);
test('every frame against the app, in the frame state, English and Spanish', { skip: ready ? false : `needs the boards under ${FLOWS} and Chrome at ${CHROME}`, timeout: 900000 }, async t => {
  for (const row of TABLE) assert.ok((await loadFrame(row)).bytes.length > 1000, `${row.id}: the frame picture is empty`);
  const results = await runRows(TABLE);
  assert.equal(results.length, TABLE.length);
  for (const result of results) {
    await t.test(result.id, () => {
      assert.equal(result.sizeMismatch, null, `${result.id}: size ${result.sizeMismatch}`);
      assert.deepEqual(result.errors, [], `${result.id}: the page reported errors`);
      assert.ok(result.percent <= PASS_LINE, `${result.id} differs by ${result.percent}%, above the line of ${PASS_LINE}%${result.staleFrame ? ' (stale frame: redraw the board first, see .tmp/qa-candidate/146/framediff/redraw.md)' : ''}; diff picture ${result.diffImage}`);
    });
  }
});
