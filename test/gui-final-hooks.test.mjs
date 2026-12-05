import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { BROWSER_STATIC_FILES } from '../engine/service/http.mjs';
import { applyFinal, finalHook, setFinalHook } from '../gui/app/final-hooks.mjs';

const NEW_FILES = ['final-hooks.mjs', 'final-shell.css', 'final-list.css', 'final-chat.css', 'final-map.css', 'history-view.mjs', 'model-chip.mjs', 'list-copy.mjs'];

test('with no hook registered applyFinal returns the same node', () => {
  const node = { tag: 'bar' };
  assert.equal(finalHook('bar'), undefined);
  assert.equal(applyFinal('bar', node, { language: 'en' }), node);
  for (const name of ['bar', 'list', 'header', 'conversationMenu', 'transcript', 'composer']) assert.equal(applyFinal(name, node, {}), node, name);
});

test('a registered hook replaces the node with what it returns, and a hook that returns nothing keeps it', () => {
  const node = { tag: 'list' }, replacement = { tag: 'replacement' }, seen = [];
  try {
    setFinalHook('list', (given, ctx) => { seen.push([given, ctx]); return replacement; });
    const ctx = { language: 'es' };
    assert.equal(applyFinal('list', node, ctx), replacement);
    assert.deepEqual(seen, [[node, ctx]]);
    assert.equal(applyFinal('header', node, ctx), node, 'another name is untouched');
    setFinalHook('list', () => undefined);
    assert.equal(applyFinal('list', node, ctx), node);
  } finally { setFinalHook('list', null); }
  assert.equal(applyFinal('list', node, {}), node);
});

test('every file the final screens add is in the browser manifest and exists', async () => {
  for (const name of NEW_FILES) {
    assert.ok(BROWSER_STATIC_FILES.includes(name), `${name} is in BROWSER_STATIC_FILES`);
    await access(resolve('gui/app', name));
  }
  assert.equal(new Set(BROWSER_STATIC_FILES).size, BROWSER_STATIC_FILES.length, 'no name is listed twice');
});
