import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { BOARD, connectWizard, engineWorld, fire, submit, text } from './setup-wizard-fixture.mjs';

// Board rows 1-3a to 1-3e (.work\board\frames\dev-r1.mjs:104-108): step 2 of 2, "Additionals". Reached from the folder screen with Continue,
// which makes no request; the answers go with the Install request.

async function additionals(context, language = 'en', options = {}) {
  const world = await engineWorld(context, { sessionOptions: { language, ...options } });
  const wizard = await connectWizard(context, world);
  await submit(wizard.document); // Continue on the folder screen
  return { world, wizard, document: wizard.document };
}
const box = (document, id) => document.getElementById(id);
const modulesOpen = (document) => !document.getElementById('modules-list').hidden;
const rowText = (document, id) => box(document, id).parent.parent.textContent; // the row of a checkbox: name and line

for (const language of ['en', 'es']) {
  const words = BOARD[language];

  test(`1-3a defaults (${language}): modules on and closed, Ollama and Lyra off, shortcut on, sharing off`, async context => {
    const { world, wizard, document } = await additionals(context, language);
    assert.equal(wizard.calls.some(call => call.route === 'answer' || call.route === 'install'), false, 'Continue made no request');
    assert.equal(document.getElementById('step-title').textContent, words.additionals);
    assert.equal(text(document, '.step-count'), words.step2);
    assert.equal(document.getElementById('progress').children.length, 2);
    // The group row: checked, not partial, the count and a closed list.
    const all = box(document, 'modules-all');
    assert.equal(all.checked, true);
    assert.equal(all.indeterminate, false);
    assert.equal(document.getElementById('modules-toggle').textContent, `${words.knowledge}${words.count(4)}`);
    assert.equal(document.getElementById('modules-toggle').getAttribute('aria-expanded'), 'false');
    assert.equal(modulesOpen(document), false);
    // Opened, the four modules are the board's, in its order, each on, each with its line.
    fire(document.getElementById('modules-toggle'), 'click');
    assert.equal(modulesOpen(document), true);
    assert.deepEqual(world.modules.map(name => box(document, `module-${name}`)?.checked), [true, true, true, true]);
    assert.deepEqual(document.getElementById('modules-list').children.map(row => row.textContent), words.modules.map(([name, line]) => `${name}${line}`));
    // Local AI: both off. Then the shortcut on, sharing off.
    assert.equal(text(document, '.nx-label'), words.localAi);
    assert.equal(rowText(document, 'local-ollama'), `Ollama${words.ollamaLine}`);
    assert.equal(rowText(document, 'local-lyra'), `Lyra${words.lyraLine}`);
    assert.deepEqual(['local-ollama', 'local-lyra', 'desktop-shortcut', 'share-data'].map(id => box(document, id).checked), [false, false, true, false]);
    assert.equal(box(document, 'local-ollama').disabled, false);
    assert.equal(rowText(document, 'desktop-shortcut'), words.shortcut);
    assert.equal(rowText(document, 'share-data'), `${words.share}${words.shareHint}`, 'the hint is on the row, shown on hover');
    assert.equal(document.getElementById('share-hint').getAttribute('aria-label'), words.shareHint);
    // Back and Install; Install is the only action.
    assert.equal(document.getElementById('back-button').hidden, false);
    assert.equal(document.getElementById('back-button').textContent, words.back);
    assert.equal(document.getElementById('continue-button').textContent, words.install);
  });

  test(`1-3b the group checkbox has three states (${language}): all ticked, some (a line), none`, async context => {
    const { document } = await additionals(context, language);
    const all = box(document, 'modules-all');
    const state = () => [all.checked, all.indeterminate, document.getElementById('modules-toggle').textContent.slice(-words.count(0).length)];
    fire(document.getElementById('modules-toggle'), 'click'); // open
    assert.deepEqual(state(), [true, false, words.count(4)]);
    // One module off: the line, "3 of 4" (board 1-3b: Copy off).
    const copy = box(document, 'module-copy'); copy.checked = false; fire(copy);
    assert.deepEqual(state(), [false, true, words.count(3)]);
    assert.equal(modulesOpen(document), true, 'the list stays open');
    // The group checkbox on a partial group turns all on; on a full group turns all off (board 1-3e: empty, "0 of 4").
    fire(all);
    assert.deepEqual(state(), [true, false, words.count(4)]);
    fire(all);
    assert.deepEqual(state(), [false, false, words.count(0)]);
    assert.deepEqual(['security', 'design', 'copy', 'product'].map(name => box(document, `module-${name}`).checked), [false, false, false, false]);
    // The last module turned on again makes a partial group, and every module on makes a full one.
    const product = box(document, 'module-product'); product.checked = true; fire(product);
    assert.deepEqual(state(), [false, true, words.count(1)]);
    for (const name of ['security', 'design', 'copy']) { const item = box(document, `module-${name}`); item.checked = true; fire(item); }
    assert.deepEqual(state(), [true, false, words.count(4)]);
    // The chevron closes the list again.
    fire(document.getElementById('modules-toggle'), 'click');
    assert.equal(modulesOpen(document), false);
  });

  test(`1-3c Lyra on forces and locks Ollama (${language})`, async context => {
    const { document } = await additionals(context, language);
    const lyra = box(document, 'local-lyra'), ollama = box(document, 'local-ollama');
    assert.deepEqual([ollama.checked, ollama.disabled], [false, false]);
    lyra.checked = true; fire(lyra);
    assert.deepEqual([ollama.checked, ollama.disabled, ollama.dataset.permanentDisabled], [true, true, 'true'], 'ticked and locked');
    assert.equal(rowText(document, 'local-ollama'), `Ollama${words.ollamaIncluded}`);
    assert.equal(ollama.parent.parent.className, 'nx-row is-locked');
    // Lyra off unlocks Ollama and leaves it ticked.
    lyra.checked = false; fire(lyra);
    assert.deepEqual([ollama.checked, ollama.disabled], [true, false]);
    assert.equal(rowText(document, 'local-ollama'), `Ollama${words.ollamaLine}`);
    // Ollama alone can be chosen and unchosen.
    ollama.checked = false; fire(ollama);
    assert.equal(ollama.checked, false);
    ollama.checked = true; fire(ollama);
    assert.equal(ollama.checked, true);
  });

  test(`1-3d the share-data hint (${language}): the (i) carries the sentence the board shows on hover`, async context => {
    const { document } = await additionals(context, language);
    const hint = document.getElementById('share-hint');
    assert.equal(hint.className, 'nx-info');
    assert.equal(hint.tabIndex, 0, 'it can be reached by keyboard, where focus shows the same sentence');
    assert.equal(hint.querySelector('.w-tip').textContent, words.shareHint);
    assert.equal(box(document, 'share-data').checked, false, 'sharing is off until chosen');
  });
}

test('the Install request carries the choices; the defaults go as the board shows them', async context => {
  const { wizard, world, document } = await additionals(context);
  // The wizard asks the engine once, with every choice; the answer moves the engine to the installing step.
  await submit(document);
  const answer = wizard.calls.find(call => call.route === 'answer');
  assert.deepEqual(answer.body.values, { mindPath: world.mindPath, desktopShortcut: true, modules: ['security', 'design', 'copy', 'product'], lyra: false, ollama: false, share: false });
});

test('1-3e everything off still gives a valid answer, and the engine installs none of the modules', async context => {
  const world = await engineWorld(context);
  const wizard = await connectWizard(context, world);
  const { document } = wizard;
  await submit(document);
  fire(box(document, 'modules-all')); // all four off
  const shortcut = box(document, 'desktop-shortcut'); shortcut.checked = false; fire(shortcut);
  assert.deepEqual(['modules-all', 'local-ollama', 'local-lyra', 'desktop-shortcut', 'share-data'].map(id => box(document, id).checked), [false, false, false, false, false]);
  assert.equal(box(document, 'modules-all').indeterminate, false);
  assert.equal(document.getElementById('continue-button').disabled, false, 'nothing chosen is still installable');
  // The request the wizard sends for it is accepted and moves to the installing step.
  const body = (await (async () => {
    const reply = await wizard.call('answer', { values: { mindPath: world.mindPath, desktopShortcut: false, modules: [], lyra: false, ollama: false, share: false } });
    return { status: reply.status, step: (await reply.json()).data };
  })());
  assert.equal(body.status, 200);
  assert.equal(body.step.id, 'service');
  const files = (await world.session.preview()).files.map(file => path.relative(world.mindPath, file.path).replaceAll('\\', '/'));
  assert.deepEqual(files.filter(file => file.startsWith('knowledge/')), [], 'no module is installed');
  assert.ok(files.includes('rules.md'), 'the rest of the kit still is');
  await world.session.answer({ confirm: true });
  assert.equal((await world.session.install()).completed, true);
  for (const name of world.modules) await assert.rejects(stat(path.join(world.mindPath, 'knowledge', name)), { code: 'ENOENT' });
});

test('a module left on is installed and a module turned off is not', async context => {
  const world = await engineWorld(context);
  await world.session.answer({ mindPath: world.mindPath, modules: ['security', 'product'], lyra: true, share: true });
  const files = (await world.session.preview()).files.map(file => path.relative(world.mindPath, file.path).replaceAll('\\', '/'));
  assert.deepEqual(files.filter(file => file.startsWith('knowledge/')).sort(), ['knowledge/product/INDEX.md', 'knowledge/security/INDEX.md']);
  await world.session.answer({ confirm: true });
  assert.equal((await world.session.install()).completed, true);
  assert.equal(await readFile(path.join(world.mindPath, 'knowledge', 'security', 'INDEX.md'), 'utf8'), 'module: security\n');
  await assert.rejects(stat(path.join(world.mindPath, 'knowledge', 'copy')), { code: 'ENOENT' });
});

test('the engine keeps Lyra and Ollama together, and the server refuses answers that are not valid', async context => {
  const world = await engineWorld(context);
  const wizard = await connectWizard(context, world);
  const first = await world.session.getStep();
  assert.deepEqual(first.additionals, { modules: [{ id: 'security', on: true }, { id: 'design', on: true }, { id: 'copy', on: true }, { id: 'product', on: true }], ollama: false, lyra: false, shortcut: true, share: false });
  await world.session.answer({ mindPath: world.mindPath, changeFolder: true, lyra: true });
  assert.deepEqual([(await world.session.getStep()).additionals.lyra, (await world.session.getStep()).additionals.ollama], [true, true], 'Lyra includes Ollama');
  await world.session.answer({ mindPath: world.mindPath, changeFolder: true, lyra: false });
  assert.equal((await world.session.getStep()).additionals.ollama, true, 'Ollama stays chosen when Lyra is turned off');
  for (const values of [{ lyra: 'yes' }, { share: 1 }, { ollama: null }]) {
    const reply = await wizard.call('answer', { values: { mindPath: world.mindPath, ...values } });
    assert.equal(reply.status, 400, JSON.stringify(values));
  }
  for (const values of [{ modules: 'security' }, { modules: [1] }, { modules: ['security', 'unknown'] }]) {
    const reply = await wizard.call('answer', { values: { mindPath: world.mindPath, ...values } });
    assert.equal(reply.status, 422, JSON.stringify(values));
  }
  const reply = await wizard.call('answer', { values: { mindPath: world.mindPath, other: true } });
  assert.equal(reply.status, 400, 'an unknown field is still refused');
  assert.equal((await world.session.getStep()).id, 'location', 'nothing refused moved the installer');
});

test('Back from the Additionals returns to the folder screen with the folder kept, and the choices are kept for the way forward', async context => {
  const { document, wizard, world } = await additionals(context, 'en');
  const lyra = box(document, 'local-lyra'); lyra.checked = true; fire(lyra);
  await document.getElementById('back-button').listeners.get('click')[0]();
  assert.equal(document.getElementById('step-title').textContent, BOARD.en.location);
  assert.equal(document.getElementById('mind-path').value, world.mindPath);
  assert.equal(document.getElementById('back-button').hidden, true);
  assert.equal(wizard.calls.some(call => call.route === 'back'), false, 'Back between the two screens makes no request');
  await submit(document);
  assert.equal(box(document, 'local-lyra').checked, true);
  assert.equal(box(document, 'local-ollama').disabled, true);
});

test('where setup makes no shortcut the Additionals leave the row out and send no shortcut value', async context => {
  const world = await engineWorld(context, { sessionOptions: { shortcuts: false } });
  const wizard = await connectWizard(context, world);
  await submit(wizard.document);
  assert.equal(wizard.document.getElementById('desktop-shortcut'), null);
  await submit(wizard.document);
  const answer = wizard.calls.find(call => call.route === 'answer');
  assert.equal(Object.hasOwn(answer.body.values, 'desktopShortcut'), false);
  assert.deepEqual(answer.body.values.modules, ['security', 'design', 'copy', 'product']);
});
